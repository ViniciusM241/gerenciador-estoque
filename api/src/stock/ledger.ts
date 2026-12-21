import type { Sequelize, Transaction } from 'sequelize';
import type { MovementType } from '../database/models/index.js';

export interface MovementInput {
  itemId: string;
  type: MovementType;
  deltaOnHand?: number;
  deltaReserved?: number;
  deltaIncoming?: number;
  orderPieceId?: string | null;
  purchaseItemId?: string | null;
  reason?: string | null;
  idempotencyKey?: string | null;
}

/**
 * Acumula movimentações de uma transação e as grava de uma vez em flush():
 * 1. bloqueia os saldos envolvidos com SELECT ... FOR UPDATE, em ordem de item_id
 *    (ordem global única, evita deadlock);
 * 2. insere as movimentações; o trigger do banco atualiza stock_balances.
 *
 * Movimentações com idempotency_key já existente são ignoradas (ON CONFLICT).
 * Violação de reserved >= 0 ou incoming >= 0 aborta a transação inteira.
 */
export class MovementBatch {
  private readonly items: MovementInput[] = [];

  constructor(
    private readonly sequelize: Sequelize,
    private readonly t: Transaction,
    private readonly userId: string | null,
  ) {}

  add(m: MovementInput): void {
    const d = Math.trunc(m.deltaOnHand ?? 0);
    const r = Math.trunc(m.deltaReserved ?? 0);
    const i = Math.trunc(m.deltaIncoming ?? 0);
    if (d === 0 && r === 0 && i === 0) return;
    this.items.push({ ...m, deltaOnHand: d, deltaReserved: r, deltaIncoming: i });
  }

  get size(): number {
    return this.items.length;
  }

  async flush(): Promise<number> {
    if (this.items.length === 0) return 0;
    const pending = this.items.splice(0, this.items.length);
    pending.sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
    const ids = [...new Set(pending.map((m) => m.itemId))];

    await this.sequelize.query(
      'SELECT item_id FROM stock_balances WHERE item_id = ANY($1::uuid[]) ORDER BY item_id FOR UPDATE',
      { bind: [ids], transaction: this.t },
    );

    const [rows] = await this.sequelize.query(
      `INSERT INTO stock_movements
         (item_id, type, delta_on_hand, delta_reserved, delta_incoming,
          order_piece_id, purchase_item_id, reason, idempotency_key, user_id)
       SELECT u.item_id, u.type, u.d, u.r, u.i, u.piece, u.pitem, u.reason, u.ikey, $10::uuid
         FROM unnest($1::uuid[], $2::text[], $3::int[], $4::int[], $5::int[],
                     $6::uuid[], $7::uuid[], $8::text[], $9::text[])
              WITH ORDINALITY AS u(item_id, type, d, r, i, piece, pitem, reason, ikey, ord)
        ORDER BY u.ord
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      {
        bind: [
          pending.map((m) => m.itemId),
          pending.map((m) => m.type),
          pending.map((m) => m.deltaOnHand),
          pending.map((m) => m.deltaReserved),
          pending.map((m) => m.deltaIncoming),
          pending.map((m) => m.orderPieceId ?? null),
          pending.map((m) => m.purchaseItemId ?? null),
          pending.map((m) => m.reason ?? null),
          pending.map((m) => m.idempotencyKey ?? null),
          this.userId,
        ],
        transaction: this.t,
      },
    );
    return (rows as unknown[]).length;
  }
}
