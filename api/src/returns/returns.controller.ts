import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { z } from 'zod';
import { exec, sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { OrderEngine } from '../orders/order-engine.service.js';

const resolveSchema = z.object({
  resolution: z.enum(['restock_plain', 'finished_piece', 'discard', 'not_returned']),
});
const listQuery = z.object({ open: z.enum(['true', 'false']).default('true') });

@Controller()
export class ReturnsController {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly engine: OrderEngine,
  ) {}

  @Get('return-reviews')
  list(@Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return sql(
      this.sequelize,
      `SELECT r.id, r.reason, r.resolution, r.resolved_at, r.created_at, o.id AS order_id, o.external_id,
              o.external_status, o.return_status, g.label AS garment_label, pr.print_code, p.custom_print_note,
              p.print_status, p.state
         FROM return_reviews r
         JOIN order_pieces p ON p.id = r.order_piece_id
         JOIN order_lines ol ON ol.id = p.order_line_id
         JOIN orders o ON o.id = ol.order_id
         JOIN v_stock_items g ON g.id = p.garment_item_id
         LEFT JOIN v_stock_items pr ON pr.id = p.print_item_id
        WHERE ($1 = 'false' OR r.resolution IS NULL)
        ORDER BY r.created_at DESC LIMIT 500`,
      [q.open],
    );
  }

  /**
   * resolve_return. Camiseta lisa boa volta ao estoque liso; camiseta estampada
   * NÃO volta como lisa: vira peça pronta (finished_pieces) ou é descartada.
   */
  @Post('return-reviews/:id/resolve')
  @HttpCode(200)
  async resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(resolveSchema)) body: z.infer<typeof resolveSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.sequelize.transaction(async (t) => {
      const [ref] = await sql<{ order_id: string }>(
        this.sequelize,
        `SELECT ol.order_id FROM return_reviews r JOIN order_pieces p ON p.id = r.order_piece_id
           JOIN order_lines ol ON ol.id = p.order_line_id WHERE r.id = $1`,
        [id],
        t,
      );
      if (!ref) notFound('Revisão');
      await this.engine.lockOrder(t, ref.order_id);
      const [review] = await sql<{
        id: string;
        resolution: string | null;
        piece_id: string;
        state: string;
        garment_item_id: string;
        print_item_id: string | null;
        custom_print_note: string | null;
        print_status: string;
      }>(
        this.sequelize,
        `SELECT r.id, r.resolution, p.id AS piece_id, p.state, p.garment_item_id, p.print_item_id,
                p.custom_print_note, p.print_status
           FROM return_reviews r JOIN order_pieces p ON p.id = r.order_piece_id
          WHERE r.id = $1 FOR UPDATE OF r`,
        [id],
        t,
      );
      if (review.resolution) return { id, resolution: review.resolution, alreadyResolved: true };
      if (review.state !== 'consumed') businessError('A peça não está baixada');

      const printed = !!review.print_item_id || !!review.custom_print_note;
      const batch = this.engine.newBatch(t, user.id);
      if (body.resolution === 'restock_plain') {
        if (printed) businessError('Camiseta estampada não volta como lisa: use "Peça pronta" ou "Descartar"');
        batch.add({ itemId: review.garment_item_id, type: 'return', deltaOnHand: 1, orderPieceId: review.piece_id, reason: 'Devolução recebida' });
      }
      if (body.resolution === 'finished_piece') {
        if (!printed) businessError('Camiseta lisa deve voltar ao estoque liso');
        await exec(
          this.sequelize,
          `INSERT INTO finished_pieces (garment_item_id, print_item_id, custom_print_note, qty, return_review_id)
           VALUES ($1, $2, $3, 1, $4)`,
          [review.garment_item_id, review.print_item_id, review.custom_print_note, id],
          t,
        );
      }
      if (body.resolution !== 'not_returned') {
        await exec(this.sequelize, `UPDATE order_pieces SET state = 'returned', updated_at = now() WHERE id = $1`, [review.piece_id], t);
      }
      await exec(
        this.sequelize,
        'UPDATE return_reviews SET resolution = $2, resolved_at = now(), resolved_by = $3 WHERE id = $1',
        [id, body.resolution, user.id],
        t,
      );
      await batch.flush();
      return { id, resolution: body.resolution, alreadyResolved: false };
    });
  }

  @Get('finished-pieces')
  finished() {
    return sql(
      this.sequelize,
      `SELECT f.id, g.label AS garment_label, pr.print_code, f.custom_print_note, f.qty, f.used, f.available, f.created_at
         FROM v_finished_pieces f
         JOIN v_stock_items g ON g.id = f.garment_item_id
         LEFT JOIN v_stock_items pr ON pr.id = f.print_item_id
        ORDER BY f.created_at DESC`,
    );
  }
}
