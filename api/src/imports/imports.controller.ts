import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { sql } from '../common/db.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { importPayloadSchema, type ImportPayload } from './import.schema.js';
import { ImportService } from './import.service.js';

@Controller('imports')
export class ImportsController {
  constructor(
    private readonly imports: ImportService,
    @InjectConnection() private readonly sequelize: Sequelize,
  ) {}

  /** Prévia: aplica tudo numa transação revertida e devolve o resumo. */
  @Post('preview')
  @HttpCode(200)
  preview(@Body(new ZodPipe(importPayloadSchema)) body: ImportPayload, @CurrentUser() user: AuthUser) {
    return this.imports.run(body, user.id, true);
  }

  @Post()
  @HttpCode(200)
  commit(@Body(new ZodPipe(importPayloadSchema)) body: ImportPayload, @CurrentUser() user: AuthUser) {
    return this.imports.run(body, user.id, false);
  }

  @Get()
  list() {
    return sql(
      this.sequelize,
      `SELECT i.id, i.file_name, i.file_hash, i.summary, i.created_at, u.email AS user_email
         FROM imports i LEFT JOIN users u ON u.id = i.user_id
        ORDER BY i.created_at DESC LIMIT 50`,
    );
  }

  @Get('last')
  async last() {
    const [row] = await sql(this.sequelize, 'SELECT id, file_name, created_at FROM imports ORDER BY created_at DESC LIMIT 1');
    return row ?? null;
  }
}
