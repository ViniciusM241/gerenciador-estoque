import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { z } from 'zod';
import { sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { last4 } from '../common/text.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { OrdersService, packBlockers } from '../orders/orders.service.js';

const createSchema = z.object({
  name: z.string().trim().max(80).optional(),
  orderIds: z.array(z.string().uuid()).min(1).max(500),
});

@Controller('batches')
export class BatchesController {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly orders: OrdersService,
  ) {}

  @Get()
  list() {
    return sql(
      this.sequelize,
      `SELECT b.id, b.name, b.created_at,
              count(bo.order_id)::int AS total,
              count(o.packed_at)::int AS packed
         FROM batches b
         JOIN batch_orders bo ON bo.batch_id = b.id
         JOIN orders o ON o.id = bo.order_id
        GROUP BY b.id ORDER BY b.created_at DESC LIMIT 100`,
    );
  }

  /** Fichas ordenadas pelos últimos 4 caracteres do ID, para facilitar a busca manual. */
  @Post()
  async create(@Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>, @CurrentUser() user: AuthUser) {
    return this.sequelize.transaction(async (t) => {
      const orders = await sql<{ id: string; external_id: string; status: string; packed_at: string | null }>(
        this.sequelize,
        'SELECT id, external_id, status, packed_at FROM orders WHERE id = ANY($1::uuid[])',
        [body.orderIds],
        t,
      );
      if (orders.length !== new Set(body.orderIds).size) businessError('Pedido inexistente no lote');
      const invalid = orders.filter((o) => o.status !== 'to_ship' || o.packed_at);
      if (invalid.length) businessError(`Pedidos que não podem entrar no lote: ${invalid.map((o) => o.external_id).join(', ')}`);
      orders.sort((a, b) => last4(a.external_id).localeCompare(last4(b.external_id)) || a.external_id.localeCompare(b.external_id));
      const name =
        body.name ||
        `Lote ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date())}`;
      const [batch] = await sql<{ id: string }>(
        this.sequelize,
        'INSERT INTO batches (name, created_by) VALUES ($1, $2) RETURNING id',
        [name, user.id],
        t,
      );
      await sql(
        this.sequelize,
        `INSERT INTO batch_orders (batch_id, order_id, sequence)
         SELECT $1, u.id, u.ord FROM unnest($2::uuid[]) WITH ORDINALITY AS u(id, ord) RETURNING order_id`,
        [batch.id, orders.map((o) => o.id)],
        t,
      );
      return { id: batch.id, name, total: orders.length };
    });
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const [batch] = await sql(this.sequelize, 'SELECT id, name, created_at FROM batches WHERE id = $1', [id]);
    if (!batch) notFound('Lote');
    const orders = await sql(
      this.sequelize,
      `SELECT bo.sequence, o.id, o.external_id, o.status, o.packed_at, u.email AS packed_by_email
         FROM batch_orders bo JOIN orders o ON o.id = bo.order_id LEFT JOIN users u ON u.id = o.packed_by
        WHERE bo.batch_id = $1 ORDER BY bo.sequence`,
      [id],
    );
    return { ...batch, orders };
  }

  /** Folha A4: coleta, estampar e fichas de reserva. Sem nome nem endereço. */
  @Get(':id/sheet')
  async sheet(@Param('id', ParseUUIDPipe) id: string) {
    const [batch] = await sql<{ id: string; name: string; created_at: string }>(
      this.sequelize,
      'SELECT id, name, created_at FROM batches WHERE id = $1',
      [id],
    );
    if (!batch) notFound('Lote');
    const orderRows = await sql<{ id: string; sequence: number }>(
      this.sequelize,
      'SELECT order_id AS id, sequence FROM batch_orders WHERE batch_id = $1 ORDER BY sequence',
      [id],
    );
    const details = await Promise.all(orderRows.map((o) => this.orders.detail(o.id)));

    const collect = new Map<string, { item_id: string; type: string; color: string; color_hex: string | null; size: string; qty: number }>();
    const stamp = new Map<string, { key: string; garment: string; print: string; qty: number; orders: Set<string> }>();
    // Peças prontas (devolução): pegar na prateleira de peças prontas, sem coletar nem estampar.
    const finished = new Map<string, { key: string; garment: string; print: string; qty: number; orders: Set<string> }>();
    const cards = details.map((d, i) => {
      const pieces = d.pieces.filter((p) => p.state === 'reserved' || p.state === 'consumed');
      const blockers = d.packed_at ? [] : packBlockers(d);
      if (!d.packed_at && blockers.length === 0) {
        for (const p of pieces) {
          if (p.finished_piece_id) {
            const fk = `${p.garment_item_id}|${p.print_item_id}`;
            const f = finished.get(fk) ?? { key: fk, garment: `${p.color_name} ${p.size_code}`, print: p.print_code ?? '', qty: 0, orders: new Set<string>() };
            f.qty++;
            f.orders.add(`...${last4(d.external_id)}`);
            finished.set(fk, f);
            continue;
          }
          const key = p.garment_item_id;
          const c = collect.get(key) ?? { item_id: key, type: p.garment_type_name, color: p.color_name, color_hex: p.color_hex, size: p.size_code, qty: 0 };
          c.qty++;
          collect.set(key, c);
          const printLabel = p.print_code ?? (p.custom_print_note ? `Sob medida: ${p.custom_print_note}` : null);
          if (printLabel) {
            const sk = `${p.garment_item_id}|${printLabel}`;
            const s = stamp.get(sk) ?? { key: sk, garment: `${p.color_name} ${p.size_code}`, print: printLabel, qty: 0, orders: new Set<string>() };
            s.qty++;
            s.orders.add(`...${last4(d.external_id)}`);
            stamp.set(sk, s);
          }
        }
      }
      return {
        sequence: orderRows[i].sequence,
        order_id: d.id,
        external_id: d.external_id,
        last4: last4(d.external_id),
        packed_at: d.packed_at,
        blockers,
        pieces: pieces.map((p) => ({
          color: p.color_name,
          size: p.size_code,
          type: p.garment_type_name,
          print: p.print_code ?? (p.custom_print_note ? 'sob medida' : null),
          finished: !!p.finished_piece_id,
        })),
      };
    });

    return {
      batch,
      collect: [...collect.values()].sort((a, b) => a.type.localeCompare(b.type) || a.color.localeCompare(b.color) || a.size.localeCompare(b.size)),
      stamp: [...stamp.values()]
        .map((s) => ({ ...s, orders: [...s.orders] }))
        .sort((a, b) => a.print.localeCompare(b.print) || a.garment.localeCompare(b.garment)),
      finished: [...finished.values()]
        .map((f) => ({ ...f, orders: [...f.orders] }))
        .sort((a, b) => a.print.localeCompare(b.print) || a.garment.localeCompare(b.garment)),
      cards,
    };
  }
}
