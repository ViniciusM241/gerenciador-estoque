import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { z } from 'zod';
import { sql } from '../common/db.js';
import { businessError } from '../common/errors.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { MovementBatch } from './ledger.js';

const adjustSchema = z.object({
  itemId: z.string().uuid(),
  delta: z.number().int().refine((v) => v !== 0, 'O ajuste não pode ser zero'),
  reason: z.string().trim().min(3).max(300),
  idempotencyKey: z.string().uuid(),
});

const countSchema = z.object({
  counts: z.array(z.object({ itemId: z.string().uuid(), qty: z.number().int().min(0) })).min(1),
  reason: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().uuid(),
});

const movementsQuery = z.object({
  itemId: z.string().uuid().optional(),
  type: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

@Controller('stock')
export class StockController {
  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  @Get('balances')
  balances() {
    return sql(
      this.sequelize,
      `SELECT * FROM v_stock_items WHERE NOT archived
        ORDER BY kind, garment_type_name, color_name, size_sort, print_code`,
    );
  }

  @Get('movements')
  movements(@Query(new ZodPipe(movementsQuery)) q: z.infer<typeof movementsQuery>) {
    return sql(
      this.sequelize,
      // Item migrado: o histórico aparece como do destino (com o nome antigo ao lado).
      `SELECT m.id, COALESCE(si.merged_into_id, m.item_id) AS item_id, v.label,
              CASE WHEN si.merged_into_id IS NOT NULL THEN orig.label END AS migrated_from,
              m.type, m.delta_on_hand, m.delta_reserved, m.delta_incoming,
              m.reason, m.created_at, u.email AS user_email, o.external_id AS order_external_id
         FROM stock_movements m
         JOIN stock_items si ON si.id = m.item_id
         JOIN v_stock_items v ON v.id = COALESCE(si.merged_into_id, m.item_id)
         JOIN v_stock_items orig ON orig.id = m.item_id
         LEFT JOIN users u ON u.id = m.user_id
         LEFT JOIN order_pieces p ON p.id = m.order_piece_id
         LEFT JOIN order_lines l ON l.id = p.order_line_id
         LEFT JOIN orders o ON o.id = l.order_id
        WHERE ($1::uuid IS NULL OR m.item_id = $1 OR si.merged_into_id = $1) AND ($2::text IS NULL OR m.type = $2)
        ORDER BY m.created_at DESC, m.id
        LIMIT $3`,
      [q.itemId ?? null, q.type ?? null, q.limit],
    );
  }

  /** Ajuste manual (±). Idempotente pela chave enviada pelo formulário. */
  @Post('adjust')
  @HttpCode(200)
  async adjust(@Body(new ZodPipe(adjustSchema)) body: z.infer<typeof adjustSchema>, @CurrentUser() user: AuthUser) {
    return this.sequelize.transaction(async (t) => {
      const batch = new MovementBatch(this.sequelize, t, user.id);
      batch.add({
        itemId: body.itemId,
        type: 'adjustment',
        deltaOnHand: body.delta,
        reason: body.reason,
        idempotencyKey: `adjust:${body.idempotencyKey}`,
      });
      return { movements: await batch.flush() };
    });
  }

  /** Contagem: grava a diferença entre o contado e o físico atual. */
  @Post('count')
  @HttpCode(200)
  async count(@Body(new ZodPipe(countSchema)) body: z.infer<typeof countSchema>, @CurrentUser() user: AuthUser) {
    const ids = body.counts.map((c) => c.itemId);
    if (new Set(ids).size !== ids.length) businessError('Item repetido na contagem');
    return this.sequelize.transaction(async (t) => {
      const balances = await sql<{ item_id: string; on_hand: number }>(
        this.sequelize,
        'SELECT item_id, on_hand FROM stock_balances WHERE item_id = ANY($1::uuid[]) ORDER BY item_id FOR UPDATE',
        [ids],
        t,
      );
      const onHand = new Map(balances.map((b) => [b.item_id, b.on_hand]));
      const batch = new MovementBatch(this.sequelize, t, user.id);
      for (const c of body.counts) {
        if (!onHand.has(c.itemId)) businessError('Item inexistente na contagem');
        batch.add({
          itemId: c.itemId,
          type: 'initial_count',
          deltaOnHand: c.qty - onHand.get(c.itemId)!,
          reason: body.reason ?? 'Contagem',
          idempotencyKey: `count:${body.idempotencyKey}:${c.itemId}`,
        });
      }
      return { movements: await batch.flush() };
    });
  }

  /** Saldos devem ser iguais à soma das movimentações. Lista as diferenças. */
  @Get('check')
  check() {
    return sql(this.sequelize, 'SELECT * FROM check_balances()');
  }
}
