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
    return (await this.applyEffectsMany(t, [order], batch)).get(order.id)!;
  }

  /**
   * Mesmo efeito de applyEffects para vários pedidos, com poucas consultas no
   * total (não uma por pedido). Os pedidos já devem estar bloqueados.
   */
  async applyEffectsMany(t: Transaction, orders: EngineOrder[], batch: MovementBatch): Promise<Map<string, EffectResult>> {
    const results = new Map<string, EffectResult>(orders.map((o) => [o.id, { reserved: 0, consumed: 0, released: 0, reviewsOpened: 0 }]));
    const active = orders.filter((o) => !o.is_historical && o.status !== 'unknown');
    const cancelled = active.filter((o) => o.status === 'cancelled').map((o) => o.id);
    const open = active.filter((o) => o.status !== 'cancelled');

    if (cancelled.length) {
      for (const [id, n] of countBy(await this.updatePiecesMany(t, cancelled, 'reserved', 'released'), (p) => {
        batch.add({ itemId: p.garment_item_id, type: 'release', deltaReserved: -1, orderPieceId: p.id });
        if (p.print_item_id) batch.add({ itemId: p.print_item_id, type: 'release', deltaReserved: -1, orderPieceId: p.id });
      })) {
        results.get(id)!.released = n;
      }
      for (const [id, n] of await this.openReviewsMany(t, cancelled, 'cancelled_after_pack')) results.get(id)!.reviewsOpened = n;
    }

    if (open.length) {
      for (const [id, n] of await this.expandPendingLinesMany(t, open.map((o) => o.id), batch)) results.get(id)!.reserved = n;
      const consuming = open.filter((o) => CONSUME_STATUSES.includes(o.status)).map((o) => o.id);
      if (consuming.length) {
        for (const [id, n] of countBy(await this.updatePiecesMany(t, consuming, 'reserved', 'consumed'), (p) => {
          batch.add({ itemId: p.garment_item_id, type: 'consume', deltaOnHand: -1, deltaReserved: -1, orderPieceId: p.id });
          if (p.print_item_id) batch.add({ itemId: p.print_item_id, type: 'consume', deltaOnHand: -1, deltaReserved: -1, orderPieceId: p.id });
        })) {
          results.get(id)!.consumed = n;
        }
      }
    }
    return results;
  }

  /** Expande linhas pendentes cujo SKU tem composição confirmada; reserva as peças. */
  async expandPendingLines(t: Transaction, orderId: string, batch: MovementBatch): Promise<number> {
    return (await this.expandPendingLinesMany(t, [orderId], batch)).get(orderId) ?? 0;
  }

  private async expandPendingLinesMany(t: Transaction, orderIds: string[], batch: MovementBatch): Promise<Map<string, number>> {
    const lines = await sql<{ id: string; order_id: string; sku_id: string; qty: number }>(
      this.sequelize,
      `SELECT ol.id, ol.order_id, ol.sku_id, ol.qty
         FROM order_lines ol
         JOIN skus s ON s.id = ol.sku_id
        WHERE ol.order_id = ANY($1::uuid[]) AND ol.status = 'pending' AND s.composition_status = 'confirmed'
        ORDER BY ol.order_id, ol.created_at, ol.id`,
      [orderIds],
      t,
    );
    const counts = new Map<string, number>();
    if (lines.length === 0) return counts;

    const comps = await sql<{ sku_id: string; position: number; garment_item_id: string; print_item_id: string | null; requires_custom_print: boolean }>(
      this.sequelize,
      `SELECT sku_id, position, garment_item_id, print_item_id, requires_custom_print
         FROM sku_components WHERE sku_id = ANY($1::uuid[]) ORDER BY sku_id, position`,
      [[...new Set(lines.map((l) => l.sku_id))]],
      t,
    );
    const bySku = new Map<string, typeof comps>();
    for (const c of comps) bySku.set(c.sku_id, [...(bySku.get(c.sku_id) ?? []), c]);

    const lineIds: string[] = [];
    const unit: number[] = [];
    const pos: number[] = [];
    const garment: string[] = [];
    const print: (string | null)[] = [];
    const status: string[] = [];
    const expanded: string[] = [];
    const orderOfLine = new Map<string, string>();
    for (const line of lines) {
      const list = bySku.get(line.sku_id);
      if (!list?.length) continue;
      expanded.push(line.id);
      orderOfLine.set(line.id, line.order_id);
      for (let u = 1; u <= line.qty; u++) {
        for (const c of list) {
          lineIds.push(line.id);
          unit.push(u);
          pos.push(c.position);
          garment.push(c.garment_item_id);
          print.push(c.print_item_id);
          status.push(c.print_item_id ? 'defined' : c.requires_custom_print ? 'awaiting_customer' : 'none');
        }
      }
    }
    if (expanded.length === 0) return counts;

    // A peça é uma fotografia da composição: mudanças futuras no SKU não a alteram.
    const created = await sql<PieceRow & { order_line_id: string }>(
      this.sequelize,
      `INSERT INTO order_pieces (order_line_id, unit_index, position, garment_item_id, print_item_id, print_status, state)
       SELECT u.line, u.unit, u.pos, u.garment, u.print, u.status, 'reserved'
         FROM unnest($1::uuid[], $2::int[], $3::int[], $4::uuid[], $5::uuid[], $6::text[])
              WITH ORDINALITY AS u(line, unit, pos, garment, print, status, ord)
        ORDER BY u.ord
       ON CONFLICT (order_line_id, unit_index, position) DO NOTHING
       RETURNING id, order_line_id, garment_item_id, print_item_id, state`,
      [lineIds, unit, pos, garment, print, status],
      t,
    );
    for (const p of created) {
      batch.add({ itemId: p.garment_item_id, type: 'reserve', deltaReserved: 1, orderPieceId: p.id });
      if (p.print_item_id) batch.add({ itemId: p.print_item_id, type: 'reserve', deltaReserved: 1, orderPieceId: p.id });
      const orderId = orderOfLine.get(p.order_line_id)!;
      counts.set(orderId, (counts.get(orderId) ?? 0) + 1);
    }
    await exec(this.sequelize, `UPDATE order_lines SET status = 'expanded' WHERE id = ANY($1::uuid[])`, [expanded], t);
    return counts;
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
  async openReviewsForConsumed(t: Transaction, orderId: string, reason: 'return_request' | 'cancelled_after_pack'): Promise<number> {
    return (await this.openReviewsMany(t, [orderId], reason)).get(orderId) ?? 0;
  }

  async openReviewsMany(t: Transaction, orderIds: string[], reason: 'return_request' | 'cancelled_after_pack'): Promise<Map<string, number>> {
    const rows = await sql<{ order_id: string }>(
      this.sequelize,
      `WITH opened AS (
         INSERT INTO return_reviews (order_piece_id, reason)
         SELECT p.id, $2
           FROM order_pieces p JOIN order_lines l ON l.id = p.order_line_id
          WHERE l.order_id = ANY($1::uuid[]) AND p.state = 'consumed'
         ON CONFLICT (order_piece_id) DO NOTHING
         RETURNING order_piece_id
       )
       SELECT l.order_id FROM opened o JOIN order_pieces p ON p.id = o.order_piece_id JOIN order_lines l ON l.id = p.order_line_id`,
      [orderIds, reason],
      t,
    );
    return countBy(rows, () => undefined);
  }

  private async updatePiecesMany(t: Transaction, orderIds: string[], from: string, to: string): Promise<(PieceRow & { order_id: string })[]> {
    return sql(
      this.sequelize,
      `UPDATE order_pieces p SET state = $3, updated_at = now()
         FROM order_lines l
        WHERE l.id = p.order_line_id AND l.order_id = ANY($1::uuid[]) AND p.state = $2
        RETURNING l.order_id, p.id, p.garment_item_id, p.print_item_id, p.state`,
      [orderIds, from, to],
      t,
    );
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

/** Conta linhas por pedido, chamando fn para cada uma. */
function countBy<T extends { order_id: string }>(rows: T[], fn: (row: T) => void): Map<string, number> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    fn(r);
    counts.set(r.order_id, (counts.get(r.order_id) ?? 0) + 1);
  }
  return counts;
}
