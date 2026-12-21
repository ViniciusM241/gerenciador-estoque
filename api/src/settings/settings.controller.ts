import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { z } from 'zod';
import { exec, sql } from '../common/db.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { INTERNAL_STATUSES } from '../database/models/index.js';
import { ImportService } from '../imports/import.service.js';

const settingsSchema = z.object({
  stockCutoffAt: z.string().datetime({ offset: true }).nullable().optional(),
  customerMessage: z.string().trim().min(1).max(2000).optional(),
});
const statusSchema = z.object({
  pattern: z.string().trim().min(1).max(300),
  match: z.enum(['exact', 'prefix']),
  internalStatus: z.enum(INTERNAL_STATUSES),
});

@Controller()
export class SettingsController {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly imports: ImportService,
  ) {}

  @Get('settings')
  async get() {
    const [s] = await sql(this.sequelize, 'SELECT stock_cutoff_at, customer_message, updated_at FROM settings WHERE id = 1');
    return s;
  }

  @Patch('settings')
  async update(@Body(new ZodPipe(settingsSchema)) body: z.infer<typeof settingsSchema>) {
    const [s] = await sql(
      this.sequelize,
      `UPDATE settings SET
          stock_cutoff_at = CASE WHEN $1 THEN $2::timestamptz ELSE stock_cutoff_at END,
          customer_message = COALESCE($3, customer_message),
          updated_at = now()
        WHERE id = 1 RETURNING stock_cutoff_at, customer_message, updated_at`,
      [body.stockCutoffAt !== undefined, body.stockCutoffAt ?? null, body.customerMessage ?? null],
    );
    return s;
  }

  @Get('status-map')
  statusMap() {
    return sql(this.sequelize, 'SELECT id, pattern, match, internal_status FROM status_map ORDER BY created_at');
  }

  /** Associa um status novo da Shopee e aplica aos pedidos que estavam com status desconhecido. */
  @Post('status-map')
  async addStatus(@Body(new ZodPipe(statusSchema)) body: z.infer<typeof statusSchema>, @CurrentUser() user: AuthUser) {
    return this.sequelize.transaction(async (t) => {
      await exec(
        this.sequelize,
        `INSERT INTO status_map (pattern, match, internal_status) VALUES ($1, $2, $3)
         ON CONFLICT (pattern, match) DO UPDATE SET internal_status = EXCLUDED.internal_status`,
        [body.pattern, body.match, body.internalStatus],
        t,
      );
      const applied = await this.imports.reevaluateUnknown(t, user.id);
      return { applied };
    });
  }

  @Delete('status-map/:id')
  async removeStatus(@Param('id', ParseUUIDPipe) id: string) {
    await exec(this.sequelize, 'DELETE FROM status_map WHERE id = $1', [id]);
    return { ok: true };
  }
}
