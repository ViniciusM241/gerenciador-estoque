import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app.factory.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * Entrada para funções serverless (Vercel). A aplicação é criada uma vez por
 * instância e reaproveitada nas requisições seguintes. Nada aqui é exclusivo da
 * Vercel: qualquer plataforma que chame (req, res) do Node serve.
 */
let server: Promise<Handler> | null = null;

async function boot(): Promise<Handler> {
  const app = await createApp();
  await app.init();
  return app.getHttpAdapter().getInstance() as Handler;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  server ??= boot().catch((err: unknown) => {
    server = null; // tenta de novo na próxima requisição
    throw err;
  });
  const app = await server;
  app(req, res);
}
