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

/** "https://Site.vercel.app/" e "https://site.vercel.app" são a mesma origem. */
export function normalizeOrigin(value: string): string {
  try {
    return new URL(value.trim()).origin.toLowerCase();
  } catch {
    return value.trim().replace(/\/+$/, '').toLowerCase();
  }
}

export function allowedOrigins(list: string): Set<string> {
  return new Set(list.split(',').map(normalizeOrigin).filter(Boolean));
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
  const allowed = allowedOrigins(process.env.WEB_ORIGIN ?? 'http://localhost:5173');
  app.enableCors({
    origin: (origin, done) => {
      // Sem Origin: chamada direta (barra de endereço, curl, sonda), não é CORS.
      if (!origin || allowed.has(normalizeOrigin(origin))) return done(null, true);
      console.warn(`CORS: origem recusada ${origin}. Permitidas: ${[...allowed].join(', ')} (ajuste WEB_ORIGIN)`);
      return done(null, false);
    },
    credentials: false,
    maxAge: 600,
  });
  app.disable('x-powered-by');
  return app;
}
