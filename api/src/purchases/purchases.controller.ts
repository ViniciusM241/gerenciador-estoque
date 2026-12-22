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

const receiveSchema = z
  .object({
    // Conferência linha a linha: 0 = não chegou; pode passar do pedido (veio a mais).
    items: z.array(z.object({ purchaseItemId: z.string().uuid(), qty: z.number().int().min(0).max(100000) })).max(1000),
    /** Itens que chegaram sem estar na compra. */
    extra: z.array(z.object({ itemId: z.string().uuid(), qty: z.number().int().positive().max(100000) })).max(200).optional(),
    /** O que não chegou deixa de estar a caminho (cancelado). Sem isso, continua pendente. */
    cancelRest: z.boolean().optional(),
    idempotencyKey: z.string().uuid(),
  })
  .strict()
  .refine((b) => b.cancelRest || b.items.some((i) => i.qty > 0) || (b.extra?.length ?? 0) > 0, { message: 'Informe ao menos uma quantidade recebida' });

const cancelSchema = z.object({ idempotencyKey: z.string().uuid() });

/** O que ainda falta chegar (recebido a mais não gera saldo negativo). */
const openQty = (pi: PurchaseItemRow) => Math.max(0, pi.qty_ordered - pi.qty_received - pi.qty_cancelled);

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

  /** Listagem: totais por compra (os itens ficam no detalhe). */
  @Get()
  list() {
    return sql(
      this.sequelize,
      `SELECT p.id, p.supplier, p.status, p.ordered_at, p.notes, p.created_at,
              count(*)::int AS items,
              count(*) FILTER (WHERE v.kind = 'garment')::int AS garments,
              count(*) FILTER (WHERE v.kind <> 'garment')::int AS prints,
              sum(pi.qty_ordered)::int AS qty_ordered,
              sum(pi.qty_received)::int AS qty_received,
              sum(pi.qty_cancelled)::int AS qty_cancelled,
              sum(GREATEST(0, pi.qty_ordered - pi.qty_received - pi.qty_cancelled))::int AS qty_pending
         FROM purchases p
         JOIN purchase_items pi ON pi.purchase_id = p.id AND pi.merged_into_id IS NULL
         JOIN v_stock_items v ON v.id = pi.item_id
        GROUP BY p.id
        ORDER BY p.ordered_at DESC
        LIMIT 200`,
    );
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const [p] = await sql(
      this.sequelize,
      `SELECT p.id, p.supplier, p.status, p.ordered_at, p.notes, p.created_at,
              COALESCE(json_agg(json_build_object(
                'id', pi.id, 'item_id', pi.item_id, 'label', v.label, 'kind', v.kind, 'qty_ordered', pi.qty_ordered,
                'qty_received', pi.qty_received, 'qty_cancelled', pi.qty_cancelled
              ) ORDER BY v.kind, v.label), '[]') AS items
         FROM purchases p
         JOIN purchase_items pi ON pi.purchase_id = p.id AND pi.merged_into_id IS NULL
         JOIN v_stock_items v ON v.id = pi.item_id
        WHERE p.id = $1
        GROUP BY p.id`,
      [id],
    );
    if (!p) notFound('Compra');
    return p;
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

  /**
   * Compra recebida (total ou parcial): on_hand + exatamente o que chegou;
   * incoming − só até o que estava a caminho. Aceita quantidade acima do
   * pedido e itens não previstos. Com cancelRest, o que não chegou é cancelado
   * na mesma transação.
   */
  @Post(':id/receive')
  @HttpCode(200)
  async receive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(receiveSchema)) body: z.infer<typeof receiveSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.sequelize.transaction(async (t) => {
      const items = await this.lockPurchase(t, id);
      const [{ status }] = await sql<{ status: string }>(this.sequelize, 'SELECT status FROM purchases WHERE id = $1', [id], t);
      if (status !== 'open' && status !== 'partial') {
        // Repetição de uma confirmação que já fechou a compra: responde igual, sem efeito.
        const [same] = await sql(
          this.sequelize,
          'SELECT 1 FROM stock_movements WHERE idempotency_key LIKE $1 OR idempotency_key LIKE $2 LIMIT 1',
          [`receive:${body.idempotencyKey}:%`, `receive-cancel:${body.idempotencyKey}:%`],
          t,
        );
        if (same) return { ok: true };
        businessError('Compra já finalizada');
      }
      const batch = new MovementBatch(this.sequelize, t, user.id);
      const ids = body.items.map((r) => r.purchaseItemId);
      if (new Set(ids).size !== ids.length) businessError('Item repetido no recebimento');
      for (const r of body.items) {
        const pi = items.find((i) => i.id === r.purchaseItemId) ?? businessError('Item não pertence à compra');
        if (r.qty === 0) continue;
        const key = `receive:${body.idempotencyKey}:${pi.id}`;
        const [seen] = await sql(this.sequelize, 'SELECT 1 FROM stock_movements WHERE idempotency_key = $1', [key], t);
        if (seen) continue;
        const fromIncoming = Math.min(r.qty, openQty(pi));
        await exec(this.sequelize, 'UPDATE purchase_items SET qty_received = qty_received + $2 WHERE id = $1', [pi.id, r.qty], t);
        pi.qty_received += r.qty;
        batch.add({
          itemId: pi.item_id,
          type: 'purchase_received',
          deltaOnHand: r.qty,
          deltaIncoming: -fromIncoming,
          purchaseItemId: pi.id,
          idempotencyKey: key,
        });
      }

      // Itens fora da compra: entram como linha nova (pedido 0) e só somam no físico.
      const extra = body.extra ?? [];
      const extraIds = extra.map((e) => e.itemId);
      if (new Set(extraIds).size !== extraIds.length) businessError('Item repetido nos não previstos');
      if (extra.some((e) => items.some((i) => i.item_id === e.itemId))) businessError('Item já está na compra: preencha na linha dele');
      if (extra.length) {
        const ok = await sql<{ id: string }>(
          this.sequelize,
          'SELECT id FROM stock_items WHERE id = ANY($1::uuid[]) AND active',
          [extraIds],
          t,
        );
        if (ok.length !== extra.length) businessError('Item não previsto inexistente ou inativo');
      }
      for (const e of extra) {
        const key = `receive:${body.idempotencyKey}:extra:${e.itemId}`;
        const [seen] = await sql(this.sequelize, 'SELECT 1 FROM stock_movements WHERE idempotency_key = $1', [key], t);
        if (seen) continue;
        const [pi] = await sql<{ id: string }>(
          this.sequelize,
          'INSERT INTO purchase_items (purchase_id, item_id, qty_ordered, qty_received) VALUES ($1, $2, 0, $3) RETURNING id',
          [id, e.itemId, e.qty],
          t,
        );
        batch.add({ itemId: e.itemId, type: 'purchase_received', deltaOnHand: e.qty, purchaseItemId: pi.id, idempotencyKey: key });
      }
      if (body.cancelRest) {
        for (const pi of items) {
          const open = openQty(pi);
          if (open <= 0) continue;
          await exec(this.sequelize, 'UPDATE purchase_items SET qty_cancelled = qty_cancelled + $2 WHERE id = $1', [pi.id, open], t);
          batch.add({
            itemId: pi.item_id,
            type: 'purchase_cancelled',
            deltaIncoming: -open,
            purchaseItemId: pi.id,
            idempotencyKey: `receive-cancel:${body.idempotencyKey}:${pi.id}`,
          });
        }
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
        const open = openQty(pi);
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
      'SELECT id, item_id, qty_ordered, qty_received, qty_cancelled FROM purchase_items WHERE purchase_id = $1 AND merged_into_id IS NULL',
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
         FROM (SELECT sum(GREATEST(0, qty_ordered - qty_received - qty_cancelled)) AS open, sum(qty_received) AS received
                 FROM purchase_items WHERE purchase_id = $1) s
        WHERE p.id = $1`,
      [id],
      t,
    );
  }
}
