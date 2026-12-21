import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize, Transaction } from 'sequelize';
import { exec, sql } from '../common/db.js';
import type { OrderStatus } from '../database/models/index.js';
import { MovementBatch } from '../stock/ledger.js';

export const RESERVE_STATUSES: OrderStatus[] = ['unpaid', 'to_ship'];
export const CONSUME_STATUSES: OrderStatus[] = ['shipped', 'delivered', 'completed'];

/** Ordem de progressão (seção 6.3). cancelled é final e fica fora da escala. */
const RANK: Record<string, number> = { unpaid: 1, to_ship: 2, shipped: 3, delivered: 4, completed: 5 };

export function canTransition(current: OrderStatus, next: OrderStatus): boolean {
  if (next === 'unknown') return false;
  if (current === 'cancelled') return false;
  if (current === 'unknown') return true;
  if (next === 'cancelled') return true;
  return RANK[next] > RANK[current];
}

export interface EngineOrder {
  id: string;
  status: OrderStatus;
  is_historical: boolean;
}

export interface EffectResult {
  reserved: number;
  consumed: number;
  released: number;
  reviewsOpened: number;
}

interface PieceRow {
  id: string;
  garment_item_id: string;
  print_item_id: string | null;
  state: string;
}

/**
 * Regras de estoque dos pedidos (seção 8). Todas as funções supõem que a
 * linha do pedido já foi bloqueada (SELECT ... FOR UPDATE) pelo chamador e que
 * batch.flush() será chamado antes do commit.
 */
@Injectable()
export class OrderEngine {
  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  newBatch(t: Transaction, userId: string | null): MovementBatch {
    return new MovementBatch(this.sequelize, t, userId);
  }

  async lockOrder(t: Transaction, orderId: string): Promise<EngineOrder & Record<string, unknown>> {
    const [order] = await sql<EngineOrder & Record<string, unknown>>(
      this.sequelize,
      'SELECT * FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
      t,
    );
    return order;
  }

  /** Aplica o efeito do status atual do pedido. Idempotente. */
  async applyEffects(t: Transaction, order: EngineOrder, batch: MovementBatch): Promise<EffectResult> {
    const result: EffectResult = { reserved: 0, consumed: 0, released: 0, reviewsOpened: 0 };
    if (order.is_historical || order.status === 'unknown') return result;

    if (order.status === 'cancelled') {
      result.released = await this.releaseReserved(t, order.id, batch);
      result.reviewsOpened = await this.openReviewsForConsumed(t, order.id, 'cancelled_after_pack');
      return result;
    }

    result.reserved = await this.expandPendingLines(t, order.id, batch);
    if (CONSUME_STATUSES.includes(order.status)) {
      result.consumed = await this.consumeReserved(t, order.id, batch);
    }
    return result;
  }

  /** Expande linhas pendentes cujo SKU tem composição confirmada; reserva as peças. */
  async expandPendingLines(t: Transaction, orderId: string, batch: MovementBatch): Promise<number> {
    const lines = await sql<{ id: string; sku_id: string; qty: number }>(
      this.sequelize,
      `SELECT ol.id, ol.sku_id, ol.qty
         FROM order_lines ol
         JOIN skus s ON s.id = ol.sku_id
        WHERE ol.order_id = $1 AND ol.status = 'pending' AND s.composition_status = 'confirmed'
        ORDER BY ol.created_at, ol.id`,
      [orderId],
      t,
    );
    let pieces = 0;
    for (const line of lines) {
      const comps = await sql<{
        position: number;
        garment_item_id: string;
        print_item_id: string | null;
        requires_custom_print: boolean;
      }>(
        this.sequelize,
        `SELECT position, garment_item_id, print_item_id, requires_custom_print
           FROM sku_components WHERE sku_id = $1 ORDER BY position`,
        [line.sku_id],
        t,
      );
      if (comps.length === 0) continue;

      const unit: number[] = [];
      const pos: number[] = [];
      const garment: string[] = [];
      const print: (string | null)[] = [];
      const status: string[] = [];
      for (let u = 1; u <= line.qty; u++) {
        for (const c of comps) {
          unit.push(u);
          pos.push(c.position);
          garment.push(c.garment_item_id);
          print.push(c.print_item_id);
          status.push(c.print_item_id ? 'defined' : c.requires_custom_print ? 'awaiting_customer' : 'none');
        }
      }
      // A peça é uma fotografia da composição: mudanças futuras no SKU não a alteram.
      const created = await sql<PieceRow>(
        this.sequelize,
        `INSERT INTO order_pieces (order_line_id, unit_index, position, garment_item_id, print_item_id, print_status, state)
         SELECT $1, u.unit, u.pos, u.garment, u.print, u.status, 'reserved'
           FROM unnest($2::int[], $3::int[], $4::uuid[], $5::uuid[], $6::text[]) AS u(unit, pos, garment, print, status)
         ON CONFLICT (order_line_id, unit_index, position) DO NOTHING
         RETURNING id, garment_item_id, print_item_id, state`,
        [line.id, unit, pos, garment, print, status],
        t,
      );
      for (const p of created) {
        batch.add({ itemId: p.garment_item_id, type: 'reserve', deltaReserved: 1, orderPieceId: p.id });
        if (p.print_item_id) {
          batch.add({ itemId: p.print_item_id, type: 'reserve', deltaReserved: 1, orderPieceId: p.id });
        }
      }
      pieces += created.length;
      await exec(this.sequelize, `UPDATE order_lines SET status = 'expanded' WHERE id = $1`, [line.id], t);
    }
    return pieces;
  }

  /** Baixa única: somente peças 'reserved' viram 'consumed'. */
  async consumeReserved(t: Transaction, orderId: string, batch: MovementBatch, reason?: string): Promise<number> {
    const pieces = await this.updatePieces(t, orderId, 'reserved', 'consumed');
    for (const p of pieces) {
      batch.add({ itemId: p.garment_item_id, type: 'consume', deltaOnHand: -1, deltaReserved: -1, orderPieceId: p.id, reason });
      if (p.print_item_id) {
        batch.add({ itemId: p.print_item_id, type: 'consume', deltaOnHand: -1, deltaReserved: -1, orderPieceId: p.id, reason });
      }
    }
    return pieces.length;
  }

  async undoConsume(t: Transaction, orderId: string, batch: MovementBatch, reason?: string): Promise<number> {
    const pieces = await this.updatePieces(t, orderId, 'consumed', 'reserved');
    for (const p of pieces) {
      batch.add({ itemId: p.garment_item_id, type: 'undo_consume', deltaOnHand: 1, deltaReserved: 1, orderPieceId: p.id, reason });
      if (p.print_item_id) {
        batch.add({ itemId: p.print_item_id, type: 'undo_consume', deltaOnHand: 1, deltaReserved: 1, orderPieceId: p.id, reason });
      }
    }
    return pieces.length;
  }

  async releaseReserved(t: Transaction, orderId: string, batch: MovementBatch): Promise<number> {
    const pieces = await this.updatePieces(t, orderId, 'reserved', 'released');
    for (const p of pieces) {
      batch.add({ itemId: p.garment_item_id, type: 'release', deltaReserved: -1, orderPieceId: p.id });
      if (p.print_item_id) {
        batch.add({ itemId: p.print_item_id, type: 'release', deltaReserved: -1, orderPieceId: p.id });
      }
    }
    return pieces.length;
  }

  /** Abre revisão para peças já baixadas. A peça só volta ao estoque quando o usuário confirmar. */
  async openReviewsForConsumed(
    t: Transaction,
    orderId: string,
    reason: 'return_request' | 'cancelled_after_pack',
  ): Promise<number> {
    const rows = await sql(
      this.sequelize,
      `INSERT INTO return_reviews (order_piece_id, reason)
       SELECT p.id, $2
         FROM order_pieces p JOIN order_lines l ON l.id = p.order_line_id
        WHERE l.order_id = $1 AND p.state = 'consumed'
       ON CONFLICT (order_piece_id) DO NOTHING
       RETURNING id`,
      [orderId, reason],
      t,
    );
    return rows.length;
  }

  private async updatePieces(t: Transaction, orderId: string, from: string, to: string): Promise<PieceRow[]> {
    return sql<PieceRow>(
      this.sequelize,
      `UPDATE order_pieces p SET state = $3, updated_at = now()
         FROM order_lines l
        WHERE l.id = p.order_line_id AND l.order_id = $1 AND p.state = $2
        RETURNING p.id, p.garment_item_id, p.print_item_id, p.state`,
      [orderId, from, to],
      t,
    );
  }
}
