/**
 * Testes locais com as planilhas reais (Fase 2). Os arquivos ficam em
 * private/ (fora do git) e o teste é ignorado quando eles não existem.
 * Só imprime contagens; nenhum dado pessoal é exibido.
 *
 *   private/Order.toship.xlsx  e  private/Order.all.xlsx
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSheet } from 'read-excel-file/node';
import { extractRows, type Cell } from './spreadsheet';
import { normalizeTracking } from './tracking';

const dir = path.resolve(import.meta.dirname, '../../../private');
const find = (prefix: string) => (existsSync(dir) ? readdirSync(dir).find((f) => f.startsWith(prefix) && f.endsWith('.xlsx')) : undefined);

const STATUS_EXACT = ['Não pago', 'A Enviar', 'Enviado', 'Entregue', 'Pedido Recebido', 'Concluído', 'Cancelado'];
const STATUS_PREFIX = ['O comprador pode pedir uma devolução até'];
const known = (s: string) => STATUS_EXACT.includes(s) || STATUS_PREFIX.some((p) => s.startsWith(p));

async function load(file: string) {
  const data = (await readSheet(path.join(dir, file), 'orders')) as Cell[][];
  return extractRows(data);
}

const toship = find('Order.toship');
const all = find('Order.all');

describe.skipIf(!toship)('planilha real Order.toship', () => {
  it('36 pedidos, 37 linhas, 34 SKUs, 39 unidades', async () => {
    const r = await load(toship!);
    expect(r.errors).toEqual([]);
    expect(r.stats).toMatchObject({ orders: 36, lines: 37, skus: 34, units: 39 });
  });
});

describe.skipIf(!all)('planilha real Order.all', () => {
  it('972 pedidos, 1.076 linhas, 302 SKUs, nenhum status desconhecido', async () => {
    const r = await load(all!);
    expect(r.errors).toEqual([]);
    expect(r.stats).toMatchObject({ orders: 972, lines: 1076, skus: 302 });
    const unknown = [...new Set(r.rows.map((x) => x.externalStatus))].filter((s) => !known(s));
    expect(unknown).toEqual([]);
  });

  it('775 rastreios distintos, todos em formato aceito e sem conflito', async () => {
    const r = await load(all!);
    const codes = r.rows.filter((x) => x.tracking).map((x) => normalizeTracking(x.tracking!));
    expect(new Set(codes.map((c) => c.code)).size).toBe(775);
    expect(codes.every((c) => c.valid)).toBe(true);
    expect(r.stats.trackingConflicts).toBe(0);
  });
});
