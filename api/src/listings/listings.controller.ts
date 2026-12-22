import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize, Transaction } from 'sequelize';
import { z } from 'zod';
import { exec, lockOrdersGlobally, sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { normCode } from '../common/text.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { OrderEngine } from '../orders/order-engine.service.js';
import type { OrderStatus } from '../database/models/index.js';
import type { MovementBatch } from '../stock/ledger.js';

const listingConfig = z
  .object({
    garmentTypeId: z.string().uuid(),
    piecesPerUnit: z.number().int().min(1).max(50),
    printMode: z.enum(['none', 'in_variation', 'fixed', 'custom', 'sequence']),
    defaultPrintId: z.string().uuid().nullable().optional(),
    /** Modo sequence: estampa de cada posição (null = lisa). */
    printSequence: z.array(z.string().uuid().nullable()).max(50).nullable().optional(),
  })
  .refine((v) => v.printMode !== 'fixed' || !!v.defaultPrintId, {
    message: 'Modo "fixa" exige a estampa padrão',
    path: ['defaultPrintId'],
  })
  .refine((v) => v.printMode !== 'sequence' || v.printSequence?.length === v.piecesPerUnit, {
    message: 'Informe a estampa de cada peça do kit',
    path: ['printSequence'],
  });

const printCode = z.object({ code: z.string().trim().min(1).max(60), printId: z.string().uuid() });

const component = z
  .object({
    garmentItemId: z.string().uuid(),
    printItemId: z.string().uuid().nullable(),
    requiresCustomPrint: z.boolean(),
  })
  .refine((c) => !(c.requiresCustomPrint && c.printItemId), 'Peça não pode ter estampa definida e aguardar cliente');

const compositions = z.object({
  items: z
    .array(z.object({ skuId: z.string().uuid(), components: z.array(component).min(1).max(50) }))
    .min(1)
    .max(1000),
  /**
   * Manutenção de composição já confirmada: troca também as peças reservadas
   * dos pedidos a enviar (ainda não embalados) que seguem a composição antiga.
   */
  applyToOpen: z.boolean().optional(),
});

type Comp = { garment_item_id: string; print_item_id: string | null; requires_custom_print: boolean };

/** A peça ainda está como a composição antiga mandava (não foi ajustada à mão). */
function followsComponent(p: { garment_item_id: string; print_item_id: string | null; print_status: string; custom_print_note: string | null }, c: Comp): boolean {
  if (p.garment_item_id !== c.garment_item_id || p.custom_print_note !== null) return false;
  if (c.print_item_id) return p.print_item_id === c.print_item_id;
  return p.print_status === (c.requires_custom_print ? 'awaiting_customer' : 'none');
}

const skusQuery = z.object({
  status: z.enum(['pending', 'confirmed', 'all']).default('pending'),
  listingId: z.string().uuid().optional(),
});

const published = z.object({ qty: z.number().int().min(0) });

@Controller()
export class ListingsController {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly engine: OrderEngine,
  ) {}

  @Get('listings')
  listings() {
    return sql(
      this.sequelize,
      `SELECT l.*,
              (SELECT count(*) FROM skus s WHERE s.listing_id = l.id)::int AS sku_count,
              (SELECT count(*) FROM skus s WHERE s.listing_id = l.id AND s.composition_status = 'pending')::int AS pending_skus,
              (SELECT COALESCE(json_agg(json_build_object('id', c.id, 'code_norm', c.code_norm, 'print_id', c.print_id)
                       ORDER BY c.code_norm), '[]')
                 FROM listing_print_codes c WHERE c.listing_id = l.id) AS print_codes,
              EXISTS (
                SELECT 1 FROM skus s JOIN order_lines ol ON ol.sku_id = s.id JOIN orders o ON o.id = ol.order_id
                 WHERE s.listing_id = l.id AND ol.status = 'pending' AND NOT o.is_historical
                   AND o.status NOT IN ('unknown', 'cancelled')
              ) AS needs_attention
         FROM listings l
        ORDER BY needs_attention DESC, l.title`,
    );
  }

  @Patch('listings/:id')
  async configure(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(listingConfig)) body: z.infer<typeof listingConfig>) {
    const sequence = body.printMode === 'sequence' ? body.printSequence! : null;
    const printIds = [...new Set((sequence ?? []).filter((p): p is string => !!p))];
    if (printIds.length) {
      const found = await sql<{ id: string }>(this.sequelize, 'SELECT id FROM prints WHERE id = ANY($1::uuid[]) AND merged_into_id IS NULL', [printIds]);
      if (found.length !== printIds.length) businessError('Estampa inválida na sequência');
    }
    const rows = await sql(
      this.sequelize,
      `UPDATE listings SET garment_type_id = $2, pieces_per_unit = $3, print_mode = $4,
              default_print_id = $5, print_sequence = $6::uuid[], configured = true
        WHERE id = $1 RETURNING *`,
      [id, body.garmentTypeId, body.piecesPerUnit, body.printMode, body.defaultPrintId ?? null, sequence],
    );
    return rows[0] ?? notFound('Anúncio');
  }

  /** "1" ou "estampa 1" significam estampas diferentes em cada anúncio. */
  @Post('listings/:id/print-codes')
  async addPrintCode(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(printCode)) body: z.infer<typeof printCode>) {
    const rows = await sql(
      this.sequelize,
      `INSERT INTO listing_print_codes (listing_id, code_norm, print_id) VALUES ($1, $2, $3)
       ON CONFLICT (listing_id, code_norm) DO UPDATE SET print_id = EXCLUDED.print_id
       RETURNING *`,
      [id, normCode(body.code), body.printId],
    );
    return rows[0];
  }

  @Delete('listings/:id/print-codes/:codeId')
  async removePrintCode(@Param('id', ParseUUIDPipe) id: string, @Param('codeId', ParseUUIDPipe) codeId: string) {
    await exec(this.sequelize, 'DELETE FROM listing_print_codes WHERE id = $1 AND listing_id = $2', [codeId, id]);
    return { ok: true };
  }

  /**
   * SKUs com os pedidos afetados. Por padrão, só os pendentes que aparecem em
   * pedidos com efeito no estoque (histórico não gera pendência).
   */
  @Get('skus')
  skus(@Query(new ZodPipe(skusQuery)) q: z.infer<typeof skusQuery>) {
    return sql(
      this.sequelize,
      `WITH effect AS (
         SELECT ol.sku_id, count(*)::int AS lines, sum(ol.qty)::int AS units,
                count(*) FILTER (WHERE ol.status = 'pending')::int AS pending_lines
           FROM order_lines ol JOIN orders o ON o.id = ol.order_id
          WHERE NOT o.is_historical AND o.status NOT IN ('unknown', 'cancelled')
          GROUP BY ol.sku_id
       )
       SELECT s.id, s.listing_id, s.sku_raw, s.sku_norm, s.variation_name, s.size_code, s.composition_status,
              s.last_published_qty,
              COALESCE(e.lines, 0) AS effect_lines, COALESCE(e.units, 0) AS effect_units,
              COALESCE(e.pending_lines, 0) AS pending_lines,
              (SELECT count(*)::int FROM order_pieces p JOIN order_lines ol ON ol.id = p.order_line_id JOIN orders o ON o.id = ol.order_id
                WHERE ol.sku_id = s.id AND p.state = 'reserved' AND o.status = 'to_ship' AND NOT o.is_historical) AS open_pieces,
              (SELECT COALESCE(json_agg(json_build_object(
                        'position', c.position, 'garment_item_id', c.garment_item_id,
                        'print_item_id', c.print_item_id, 'requires_custom_print', c.requires_custom_print)
                      ORDER BY c.position), '[]')
                 FROM sku_components c WHERE c.sku_id = s.id) AS components
         FROM skus s
         LEFT JOIN effect e ON e.sku_id = s.id
        WHERE ($1 = 'all' OR s.composition_status = $1)
          AND ($2::uuid IS NULL OR s.listing_id = $2)
          AND ($1 <> 'pending' OR COALESCE(e.pending_lines, 0) > 0)
        ORDER BY s.listing_id, s.variation_name`,
      [q.status, q.listingId ?? null],
    );
  }

  /**
   * confirm_sku_composition: grava a composição (uma ou várias, em massa) e
   * expande as linhas pendentes desses SKUs, reservando as peças.
   */
  @Post('skus/compositions')
  @HttpCode(200)
  async confirm(@Body(new ZodPipe(compositions)) body: z.infer<typeof compositions>, @CurrentUser() user: AuthUser) {
    return this.sequelize.transaction(async (t) => {
      await lockOrdersGlobally(this.sequelize, t);

      const itemIds = [
        ...new Set(body.items.flatMap((i) => i.components.flatMap((c) => [c.garmentItemId, c.printItemId].filter(Boolean) as string[]))),
      ];
      const kinds = new Map(
        (await sql<{ id: string; kind: string }>(this.sequelize, 'SELECT id, kind FROM stock_items WHERE id = ANY($1::uuid[])', [itemIds], t)).map(
          (r) => [r.id, r.kind],
        ),
      );
      for (const item of body.items) {
        for (const c of item.components) {
          if (kinds.get(c.garmentItemId) !== 'garment') businessError('Componente com camiseta inválida');
          if (c.printItemId && kinds.get(c.printItemId) !== 'print') businessError('Componente com estampa inválida');
        }
      }

      const skuIds = body.items.map((i) => i.skuId);
      if (new Set(skuIds).size !== skuIds.length) businessError('SKU repetido');
      const previous = new Map<string, Comp[]>();
      if (body.applyToOpen) {
        for (const c of await sql<Comp & { sku_id: string }>(
          this.sequelize,
          'SELECT sku_id, garment_item_id, print_item_id, requires_custom_print FROM sku_components WHERE sku_id = ANY($1::uuid[]) ORDER BY sku_id, position',
          [skuIds],
          t,
        )) {
          previous.set(c.sku_id, [...(previous.get(c.sku_id) ?? []), c]);
        }
      }
      for (const item of body.items) {
        await exec(this.sequelize, 'DELETE FROM sku_components WHERE sku_id = $1', [item.skuId], t);
        await exec(
          this.sequelize,
          `INSERT INTO sku_components (sku_id, position, garment_item_id, print_item_id, requires_custom_print)
           SELECT $1, u.ord, u.garment, u.print, u.custom
             FROM unnest($2::uuid[], $3::uuid[], $4::boolean[]) WITH ORDINALITY AS u(garment, print, custom, ord)`,
          [
            item.skuId,
            item.components.map((c) => c.garmentItemId),
            item.components.map((c) => c.printItemId),
            item.components.map((c) => c.requiresCustomPrint),
          ],
          t,
        );
        const updated = await sql(
          this.sequelize,
          `UPDATE skus SET composition_status = 'confirmed' WHERE id = $1 RETURNING id`,
          [item.skuId],
          t,
        );
        if (updated.length === 0) notFound('SKU');
      }

      const orders = await sql<{ id: string; status: 'to_ship'; is_historical: boolean }>(
        this.sequelize,
        `SELECT DISTINCT o.id, o.status, o.is_historical
           FROM orders o JOIN order_lines ol ON ol.order_id = o.id
          WHERE ol.sku_id = ANY($1::uuid[]) AND ol.status = 'pending'
            AND NOT o.is_historical AND o.status NOT IN ('unknown', 'cancelled')
          ORDER BY o.id`,
        [skuIds],
        t,
      );
      const batch = this.engine.newBatch(t, user.id);
      const swap = body.applyToOpen ? await this.swapOpenPieces(t, body.items, previous, batch) : { updated: 0, skipped: 0 };
      let reserved = 0;
      let consumed = 0;
      if (orders.length) {
        const locked = await sql<{ id: string; status: OrderStatus; is_historical: boolean }>(
          this.sequelize,
          'SELECT id, status, is_historical FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
          [orders.map((o) => o.id)],
          t,
        );
        for (const r of (await this.engine.applyEffectsMany(t, locked, batch)).values()) {
          reserved += r.reserved;
          consumed += r.consumed;
        }
      }
      const movements = await batch.flush();
      return { skus: skuIds.length, orders: orders.length, reserved, consumed, movements, openPieces: swap };
    });
  }

  /**
   * Peças reservadas de pedidos a enviar passam para a composição nova: libera a
   * reserva do item antigo e reserva o novo. Peças ajustadas à mão (estampa
   * definida com o cliente, por exemplo) e SKUs que mudaram o número de peças
   * ficam como estão.
   */
  private async swapOpenPieces(
    t: Transaction,
    items: { skuId: string; components: { garmentItemId: string; printItemId: string | null; requiresCustomPrint: boolean }[] }[],
    previous: Map<string, Comp[]>,
    batch: MovementBatch,
  ): Promise<{ updated: number; skipped: number }> {
    const pieces = await sql<{
      id: string;
      sku_id: string;
      position: number;
      garment_item_id: string;
      print_item_id: string | null;
      print_status: string;
      custom_print_note: string | null;
      finished_piece_id: string | null;
    }>(
      this.sequelize,
      `SELECT p.id, ol.sku_id, p.position, p.garment_item_id, p.print_item_id, p.print_status, p.custom_print_note, p.finished_piece_id
         FROM order_pieces p JOIN order_lines ol ON ol.id = p.order_line_id JOIN orders o ON o.id = ol.order_id
        WHERE ol.sku_id = ANY($1::uuid[]) AND p.state = 'reserved' AND o.status = 'to_ship' AND NOT o.is_historical
        ORDER BY p.id FOR UPDATE OF p`,
      [items.map((i) => i.skuId)],
      t,
    );
    const next = new Map(items.map((i) => [i.skuId, i.components]));
    const changes: { id: string; garment: string; print: string | null; status: string }[] = [];
    let skipped = 0;
    const reason = 'Composição alterada';
    for (const p of pieces) {
      const old = previous.get(p.sku_id);
      const neu = next.get(p.sku_id)!;
      const was = old?.[p.position - 1];
      const now = neu[p.position - 1];
      // Peça que usa uma peça pronta já está montada: não muda com a composição.
      if (p.finished_piece_id || !old || old.length !== neu.length || !was || !now || !followsComponent(p, was)) {
        skipped++;
        continue;
      }
      const status = now.printItemId ? 'defined' : now.requiresCustomPrint ? 'awaiting_customer' : 'none';
      if (now.garmentItemId === p.garment_item_id && now.printItemId === p.print_item_id && status === p.print_status) continue;
      if (now.garmentItemId !== p.garment_item_id) {
        batch.add({ itemId: p.garment_item_id, type: 'release', deltaReserved: -1, orderPieceId: p.id, reason });
        batch.add({ itemId: now.garmentItemId, type: 'reserve', deltaReserved: 1, orderPieceId: p.id, reason });
      }
      if (now.printItemId !== p.print_item_id) {
        if (p.print_item_id) batch.add({ itemId: p.print_item_id, type: 'release', deltaReserved: -1, orderPieceId: p.id, reason });
        if (now.printItemId) batch.add({ itemId: now.printItemId, type: 'reserve', deltaReserved: 1, orderPieceId: p.id, reason });
      }
      changes.push({ id: p.id, garment: now.garmentItemId, print: now.printItemId, status });
    }
    if (changes.length) {
      await exec(
        this.sequelize,
        `UPDATE order_pieces p SET garment_item_id = u.garment, print_item_id = u.print, print_status = u.status,
                custom_print_ready = false, updated_at = now()
           FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[]) AS u(id, garment, print, status)
          WHERE p.id = u.id`,
        [changes.map((c) => c.id), changes.map((c) => c.garment), changes.map((c) => c.print), changes.map((c) => c.status)],
        t,
      );
    }
    return { updated: changes.length, skipped };
  }

  /** Ajustes na Shopee: grava a quantidade publicada. */
  @Patch('skus/:id/published')
  async markPublished(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(published)) body: z.infer<typeof published>) {
    const rows = await sql(this.sequelize, 'UPDATE skus SET last_published_qty = $2 WHERE id = $1 RETURNING id, last_published_qty', [id, body.qty]);
    return rows[0] ?? notFound('SKU');
  }

  /**
   * Seção 11. capacidade = min(floor(max(0, livre) / qtd do item na composição)).
   * Lista apenas os SKUs cuja capacidade difere da última publicada; zeros no topo.
   */
  @Get('shopee-adjustments')
  adjustments() {
    return sql(
      this.sequelize,
      `WITH needs AS (
         SELECT c.sku_id, x.item_id, count(*) AS qty
           FROM sku_components c
           CROSS JOIN LATERAL (VALUES (c.garment_item_id), (c.print_item_id)) AS x(item_id)
          WHERE x.item_id IS NOT NULL
          GROUP BY c.sku_id, x.item_id
       ), cap AS (
         SELECT n.sku_id, min(floor(GREATEST(0, v.free)::numeric / n.qty))::int AS capacity
           FROM needs n JOIN v_stock_items v ON v.id = n.item_id
          GROUP BY n.sku_id
       )
       SELECT s.id, s.sku_raw, s.variation_name, s.last_published_qty, cap.capacity,
              l.title AS listing_title, l.external_product_id
         FROM skus s
         JOIN cap ON cap.sku_id = s.id
         JOIN listings l ON l.id = s.listing_id
        WHERE s.composition_status = 'confirmed'
          AND cap.capacity IS DISTINCT FROM s.last_published_qty
        ORDER BY (cap.capacity = 0) DESC, l.title, s.variation_name`,
    );
  }
}
