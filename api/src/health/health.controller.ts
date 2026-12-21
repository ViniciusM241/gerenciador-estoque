import { Controller, Get, Headers, HttpCode, Post, UnauthorizedException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { timingSafeEqual } from 'node:crypto';
import type { Sequelize } from 'sequelize';
import { sql } from '../common/db.js';
import { Public } from '../common/user.decorator.js';

@Controller('health')
export class HealthController {
  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  @Public()
  @Get()
  async health() {
    await sql(this.sequelize, 'SELECT 1');
    return { ok: true };
  }

  /** Sonda diária: atualiza e lê heartbeats. Protegida por token próprio. */
  @Public()
  @Post('heartbeat')
  @HttpCode(200)
  async heartbeat(@Headers('x-heartbeat-token') token?: string) {
    const expected = process.env.HEARTBEAT_TOKEN ?? '';
    const ok =
      !!token && expected.length > 0 && token.length === expected.length && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
    if (!ok) throw new UnauthorizedException({ message: 'Token inválido' });
    const [row] = await sql(this.sequelize, 'UPDATE heartbeats SET last_seen_at = now() WHERE id = 1 RETURNING last_seen_at');
    return row;
  }
}
