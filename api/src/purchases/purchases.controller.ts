import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize, Transaction } from 'sequelize';
import { z } from 'zod';
import { exec, sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { MovementBatch } from '../stock/ledger.js';

const registerSchema = z.object({
  supplier: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  items: z.array(z.object({ itemId: z.string().uuid(), qty: z.number().int().positive() })).min(1),
  idempotencyKey: z.string().uuid(),
});

const receiveSchema = z.object({
  items: z.array(z.object({ purchaseItemId: z.string().uuid(), qty: z.number().int().positive() })).min(1),
  idempotencyKey: z.string().uuid(),
});

const cancelSchema = z.object({ idempotencyKey: z.string().uuid() });

interface PurchaseItemRow {
  id: string;
  item_id: string;
  qty_ordered: number;
  qty_received: number;
  qty_cancelled: number;
}

@Controller('purchases')
export class PurchasesController {
  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  @Get()
  list() {
    return sql(
      this.sequelize,
      `SELECT p.id, p.supplier, p.status, p.ordered_at, p.notes, p.created_at,
              COALESCE(json_agg(json_build_object(
                'id', pi.id, 'item_id', pi.item_id, 'label', v.label, 'qty_ordered', pi.qty_ordered,
                'qty_received', pi.qty_received, 'qty_cancelled', pi.qty_cancelled
              ) ORDER BY v.label), '[]') AS items
         FROM purchases p
         JOIN purchase_items pi ON pi.purchase_id = p.id
         JOIN v_stock_items v ON v.id = pi.item_id
        GROUP BY p.id
        ORDER BY p.ordered_at DESC
        LIMIT 200`,
    );
  }

  /** Compra registrada: incoming +. */
  @Post()
  @HttpCode(200)
  async register(@Body(new ZodPipe(registerSchema)) body: z.infer<typeof registerSchema>, @CurrentUser() user: AuthUser) {
    const ids = body.items.map((i) => i.itemId);
    if (new Set(ids).size !== ids.length) businessError('Item repetido na compra');
    return this.sequelize.transaction(async (t) => {
      // Idempotência: a mesma chave não cria outra compra.
      const [dup] = await sql<{ purchase_id: string }>(
        this.sequelize,
        `SELECT pi.purchase_id FROM stock_movements m JOIN purchase_items pi ON pi.id = m.purchase_item_id
          WHERE m.idempotency_key LIKE $1 LIMIT 1`,
        [`purchase:${body.idempotencyKey}:%`],
        t,
      );
      if (dup) return { id: dup.purchase_id, duplicated: true };

      const [p] = await sql<{ id: string }>(
        this.sequelize,
        `INSERT INTO purchases (supplier, notes, user_id) VALUES ($1, $2, $3) RETURNING id`,
        [body.supplier ?? null, body.notes ?? null, user.id],
        t,
      );
      const batch = new MovementBatch(this.sequelize, t, user.id);
      for (const i of body.items) {
        const [pi] = await sql<{ id: string }>(
          this.sequelize,
          `INSERT INTO purchase_items (purchase_id, item_id, qty_ordered) VALUES ($1, $2, $3) RETURNING id`,
          [p.id, i.itemId, i.qty],
          t,
        );
        batch.add({
          itemId: i.itemId,
          type: 'purchase_ordered',
          deltaIncoming: i.qty,
          purchaseItemId: pi.id,
          idempotencyKey: `purchase:${body.idempotencyKey}:${i.itemId}`,
        });
      }
      await batch.flush();
      return { id: p.id, duplicated: false };
    });
  }

  /** Compra recebida (total ou parcial): on_hand +, incoming −. */
  @Post(':id/receive')
  @HttpCode(200)
  async receive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(receiveSchema)) body: z.infer<typeof receiveSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.sequelize.transaction(async (t) => {
      const items = await this.lockPurchase(t, id);
      const batch = new MovementBatch(this.sequelize, t, user.id);
      for (const r of body.items) {
        const pi = items.find((i) => i.id === r.purchaseItemId) ?? businessError('Item não pertence à compra');
        const key = `receive:${body.idempotencyKey}:${pi.id}`;
        const [seen] = await sql(this.sequelize, 'SELECT 1 FROM stock_movements WHERE idempotency_key = $1', [key], t);
        if (seen) continue;
        if (r.qty > pi.qty_ordered - pi.qty_received - pi.qty_cancelled) {
          businessError('Quantidade recebida maior que a pendente');
        }
        await exec(this.sequelize, 'UPDATE purchase_items SET qty_received = qty_received + $2 WHERE id = $1', [pi.id, r.qty], t);
        batch.add({
          itemId: pi.item_id,
          type: 'purchase_received',
          deltaOnHand: r.qty,
          deltaIncoming: -r.qty,
          purchaseItemId: pi.id,
          idempotencyKey: key,
        });
      }
      await batch.flush();
      await this.refreshStatus(t, id);
      return { ok: true };
    });
  }

  /** Cancela o saldo ainda não recebido: incoming −. */
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(cancelSchema)) body: z.infer<typeof cancelSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.sequelize.transaction(async (t) => {
      const items = await this.lockPurchase(t, id);
      const batch = new MovementBatch(this.sequelize, t, user.id);
      for (const pi of items) {
        const open = pi.qty_ordered - pi.qty_received - pi.qty_cancelled;
        if (open <= 0) continue;
        await exec(this.sequelize, 'UPDATE purchase_items SET qty_cancelled = qty_cancelled + $2 WHERE id = $1', [pi.id, open], t);
        batch.add({
          itemId: pi.item_id,
          type: 'purchase_cancelled',
          deltaIncoming: -open,
          purchaseItemId: pi.id,
          idempotencyKey: `purchase-cancel:${body.idempotencyKey}:${pi.id}`,
        });
      }
      await batch.flush();
      await this.refreshStatus(t, id);
      return { ok: true };
    });
  }

  private async lockPurchase(t: Transaction, id: string): Promise<PurchaseItemRow[]> {
    const [p] = await sql(this.sequelize, 'SELECT id FROM purchases WHERE id = $1 FOR UPDATE', [id], t);
    if (!p) notFound('Compra');
    return sql<PurchaseItemRow>(
      this.sequelize,
      'SELECT id, item_id, qty_ordered, qty_received, qty_cancelled FROM purchase_items WHERE purchase_id = $1',
      [id],
      t,
    );
  }

  private async refreshStatus(t: Transaction, id: string) {
    await exec(
      this.sequelize,
      `UPDATE purchases p SET status = CASE
          WHEN s.open = 0 AND s.received = 0 THEN 'cancelled'
          WHEN s.open = 0 THEN 'received'
          WHEN s.received > 0 THEN 'partial'
          ELSE 'open' END
         FROM (SELECT sum(qty_ordered - qty_received - qty_cancelled) AS open, sum(qty_received) AS received
                 FROM purchase_items WHERE purchase_id = $1) s
        WHERE p.id = $1`,
      [id],
      t,
    );
  }
}
