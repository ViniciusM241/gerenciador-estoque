import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { z } from 'zod';
import { sql } from '../common/db.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { OrdersService } from './orders.service.js';

const listQuery = z.object({
  status: z.string().optional(),
  q: z.string().trim().max(64).optional(),
  listingId: z.string().uuid().optional(),
  includeHistorical: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
const lookupQuery = z.object({ q: z.string().max(200) });
const trackingBody = z.object({ code: z.string().trim().min(5).max(120) });
const printBody = z.union([
  z.object({ printItemId: z.string().uuid() }).strict(),
  z.object({ customNote: z.string().trim().min(1).max(300) }).strict(),
]);
const readyBody = z.object({ ready: z.boolean() });

@Controller()
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    @InjectConnection() private readonly sequelize: Sequelize,
  ) {}

  @Get('orders')
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return sql(
      this.sequelize,
      `SELECT o.id, o.external_id, o.status, o.external_status, o.ordered_at, o.ship_by, o.packed_at, o.is_historical,
              (SELECT count(*)::int FROM order_lines ol WHERE ol.order_id = o.id AND ol.status = 'pending') AS pending_lines,
              (SELECT count(*)::int FROM order_pieces p JOIN order_lines ol ON ol.id = p.order_line_id
                WHERE ol.order_id = o.id AND p.state IN ('reserved', 'consumed')) AS pieces,
              (SELECT string_agg(DISTINCT l.title, ' · ') FROM order_lines ol
                 JOIN skus s ON s.id = ol.sku_id JOIN listings l ON l.id = s.listing_id
                WHERE ol.order_id = o.id) AS listings
         FROM orders o
        WHERE ($1::text IS NULL OR o.status = $1)
          AND ($2::text IS NULL OR o.external_id ILIKE '%' || $2 || '%')
          AND ($3 OR NOT o.is_historical)
          AND ($5::uuid IS NULL OR EXISTS (
                SELECT 1 FROM order_lines ol JOIN skus s ON s.id = ol.sku_id
                 WHERE ol.order_id = o.id AND s.listing_id = $5))
        ORDER BY o.ordered_at DESC
        LIMIT $4`,
      [q.status ?? null, q.q || null, q.includeHistorical, q.limit, q.listingId ?? null],
    );
  }

  @Get('orders/lookup')
  lookup(@Query(new ZodPipe(lookupQuery)) q: z.infer<typeof lookupQuery>) {
    return this.orders.lookup(q.q);
  }

  @Get('orders/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.detail(id);
  }

  @Post('orders/:id/pack')
  @HttpCode(200)
  pack(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.orders.pack(id, user.id);
  }

  @Post('orders/:id/undo-pack')
  @HttpCode(200)
  undoPack(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.orders.undoPack(id, user.id);
  }

  @Post('orders/:id/tracking-codes')
  @HttpCode(200)
  learn(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(trackingBody)) body: z.infer<typeof trackingBody>) {
    return this.orders.learnTracking(id, body.code);
  }

  @Post('order-pieces/:id/print')
  @HttpCode(200)
  definePrint(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(printBody)) body: z.infer<typeof printBody>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.definePiecePrint(id, user.id, body);
  }

  @Post('order-pieces/:id/use-finished')
  @HttpCode(200)
  useFinished(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.orders.useFinishedPiece(id, user.id);
  }

  @Post('order-pieces/:id/unuse-finished')
  @HttpCode(200)
  unuseFinished(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.orders.unuseFinishedPiece(id, user.id);
  }

  @Post('order-pieces/:id/custom-ready')
  @HttpCode(200)
  ready(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(readyBody)) body: z.infer<typeof readyBody>) {
    return this.orders.setCustomReady(id, body.ready);
  }
}
