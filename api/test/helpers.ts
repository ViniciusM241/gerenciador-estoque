import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/sequelize';
import bcrypt from 'bcryptjs';
import { createHash, randomUUID } from 'node:crypto';
import type { Sequelize } from 'sequelize';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import type { ImportRow } from '../src/imports/import.schema.js';

export interface Ctx {
  app: INestApplication;
  db: Sequelize;
  token: string;
  api: ReturnType<typeof makeApi>;
}

export async function createContext(): Promise<Ctx> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  (app as unknown as { useBodyParser: (t: string, o: object) => void }).useBodyParser('json', { limit: '20mb' });
  await app.init();
  const db = app.get<Sequelize>(getConnectionToken());
  await resetData(db);
  const token = await createUser(app, db, 'membro@teste.local', true);
  return { app, db, token, api: makeApi(app, token) };
}

/** Limpa os dados transacionais mantendo o seed das migrations. */
export async function resetData(db: Sequelize) {
  // stock_movements bloqueia TRUNCATE por trigger; desliga-o só no teste.
  await db.query(`
    ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_no_truncate;
    TRUNCATE return_reviews, finished_pieces, batch_orders, batches, stock_movements, order_pieces,
             order_lines, order_tracking_codes, orders, imports, sku_components, skus, listing_print_codes,
             listings, purchase_items, purchases, stock_balances, stock_items, prints, colors,
             app_members, users CASCADE;
    ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_no_truncate;
    UPDATE settings SET stock_cutoff_at = NULL;
    DELETE FROM status_map WHERE created_at > (SELECT min(created_at) FROM status_map);
  `);
}

export async function createUser(app: INestApplication, db: Sequelize, email: string, member: boolean): Promise<string> {
  const hash = await bcrypt.hash('senha-teste-123', 4);
  const [rows] = await db.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', { bind: [email, hash] });
  const id = (rows as { id: string }[])[0].id;
  if (member) await db.query('INSERT INTO app_members (user_id) VALUES ($1)', { bind: [id] });
  const jwt = await import('@nestjs/jwt');
  return app.get(jwt.JwtService).signAsync({ sub: id });
}

export function makeApi(app: INestApplication, token: string) {
  const server = app.getHttpServer();
  const auth = (r: request.Test) => r.set('authorization', `Bearer ${token}`);
  return {
    get: (url: string) => auth(request(server).get(`/api${url}`)),
    post: (url: string, body?: object) => auth(request(server).post(`/api${url}`)).send(body ?? {}),
    patch: (url: string, body?: object) => auth(request(server).patch(`/api${url}`)).send(body ?? {}),
    del: (url: string) => auth(request(server).delete(`/api${url}`)),
  };
}

export const key = () => randomUUID();

/** Linha de planilha fictícia, já filtrada (sem dados de comprador). */
export function row(partial: Partial<ImportRow> & Pick<ImportRow, 'externalId'>): ImportRow {
  return {
    externalStatus: 'A Enviar',
    returnStatus: null,
    tracking: null,
    shipBy: '2026-12-24T12:00:00-03:00',
    orderedAt: '2026-12-20T10:00:00-03:00',
    paidAt: '2026-12-20T10:05:00-03:00',
    productRef: 'PROD-1',
    productTitle: 'Camiseta lisa',
    skuRaw: 'SKU-PRETO-G',
    variationName: 'Preto,G',
    qty: 1,
    returnedQty: 0,
    ...partial,
  };
}

export function payload(rows: ImportRow[], name = 'teste.xlsx') {
  const fileHash = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return { fileName: name, fileHash, rows };
}

export async function balance(db: Sequelize, itemId: string) {
  const [rows] = await db.query('SELECT on_hand, reserved, incoming FROM stock_balances WHERE item_id = $1', { bind: [itemId] });
  return (rows as { on_hand: number; reserved: number; incoming: number }[])[0];
}

export async function movementCount(db: Sequelize): Promise<number> {
  const [rows] = await db.query('SELECT count(*)::int AS n FROM stock_movements');
  return (rows as { n: number }[])[0].n;
}
