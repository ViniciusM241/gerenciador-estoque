import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

const WEAK_SECRETS = new Set(['troque-este-segredo', 'segredo', 'secret', 'changeme']);

/** Falha cedo, em produção, com configuração insegura. */
function checkProductionEnv() {
  const production = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
  if (!production) return;
  const secret = process.env.JWT_SECRET ?? '';
  if (secret.length < 32 || WEAK_SECRETS.has(secret)) {
    throw new Error('JWT_SECRET fraco: use 32+ caracteres aleatórios em produção');
  }
  if (!process.env.WEB_ORIGIN) throw new Error('WEB_ORIGIN não definida: informe a URL do site (CORS)');
}

/**
 * Cria e configura a aplicação, sem abrir porta. Usada por main.ts (servidor
 * Node comum) e por serverless.ts (função da Vercel): o código é o mesmo.
 */
export async function createApp(): Promise<NestExpressApplication> {
  checkProductionEnv();
  // Sem logger de requisições: corpos podem conter dados da planilha.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.setGlobalPrefix('api');
  app.useBodyParser('json', { limit: '20mb' });
  app.enableCors({ origin: (process.env.WEB_ORIGIN ?? 'http://localhost:5173').split(',').map((o) => o.trim()), credentials: false });
  app.disable('x-powered-by');
  return app;
}
