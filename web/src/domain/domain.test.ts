import { describe, expect, it } from 'vitest';
import { parseShopeeDate } from './dates';
import { suggestPiecesPerUnit } from './listing';
import { COLUMNS, MissingColumnError, extractRows, type Cell } from './spreadsheet';
import { normalizeTracking } from './tracking';

describe('normalizeTracking (seção 10.1)', () => {
  it('etiqueta, planilha de retirada e Shopee Xpress', () => {
    expect(normalizeTracking('BR000000000001R')).toEqual({ code: 'BR000000000001R', valid: true });
    expect(normalizeTracking('BR000000000001RSPXLM00000000')).toEqual({ code: 'BR000000000001R', valid: true });
    expect(normalizeTracking('BR0000000000015')).toEqual({ code: 'BR0000000000015', valid: true });
  });

  it('formato dos Correios, espaços e minúsculas', () => {
    expect(normalizeTracking(' ab 123456789 br ')).toEqual({ code: 'AB123456789BR', valid: true });
  });

  it('rejeita URL da declaração de conteúdo e lixo', () => {
    expect(normalizeTracking('https://exemplo.invalid/declaracao?id=1').valid).toBe(false);
    expect(normalizeTracking('BR00000000001R').valid).toBe(false);
  });
});

describe('parseShopeeDate', () => {
  it('interpreta como America/Sao_Paulo', () => {
    expect(parseShopeeDate('2026-12-21 10:30')).toBe('2026-12-21T10:30:00-03:00');
    expect(new Date(parseShopeeDate('2026-12-21 10:30')!).toISOString()).toBe('2026-12-21T13:30:00.000Z');
  });
  it('vazio vira null; formato inválido lança erro', () => {
    expect(parseShopeeDate('')).toBeNull();
    expect(parseShopeeDate('-')).toBeNull();
    expect(parseShopeeDate(' - ')).toBeNull();
    expect(() => parseShopeeDate('21/12/2026')).toThrow();
  });
});

describe('suggestPiecesPerUnit', () => {
  it('Kit 3 → 3', () => {
    expect(suggestPiecesPerUnit('Kit 3 Camisetas Básicas')).toBe(3);
    expect(suggestPiecesPerUnit('KIT com 5 camisetas')).toBe(5);
    expect(suggestPiecesPerUnit('Camiseta lisa')).toBe(1);
  });
});

/** Planilha fictícia com colunas pessoais e cabeçalhos repetidos. */
function sheet(rows: Record<string, string>[], extraHeaders = ['Nome de usuário (comprador)', 'Telefone', 'Cidade', 'CEP', 'Cidade']): Cell[][] {
  const headers = [...extraHeaders.slice(0, 2), ...Object.values(COLUMNS).map((c) => c.header).reverse(), ...extraHeaders.slice(2)];
  return [headers, ...rows.map((r) => headers.map((h) => r[h] ?? 'DADO PESSOAL'))];
}

const base = {
  'ID do pedido': '2612ABCDA7K2',
  'Status do pedido': 'A Enviar',
  'Status da Devolução / Reembolso': '',
  'Número de rastreamento': 'BR000000000001RSPXLM00000000',
  'Data prevista de envio': '2026-12-24 23:59',
  'Data de criação do pedido': '2026-12-20 10:00',
  'Hora do pagamento do pedido': '2026-12-20 10:05',
  'Nº de referência do SKU principal': 'PROD-1',
  'Nome do Produto': 'Kit 3 camisetas',
  'Número de referência SKU': 'KIT-PBC-G',
  'Nome da variação': 'Preto/branco/cinza,G',
  Quantidade: '1',
  'Returned quantity': '0',
};

describe('extractRows (seção 6)', () => {
  it('localiza pelo cabeçalho e descarta colunas pessoais', () => {
    const r = extractRows(sheet([base]));
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(1);
    const json = JSON.stringify(r.rows);
    expect(json).not.toContain('DADO PESSOAL');
    expect(Object.keys(r.rows[0]).sort()).toEqual(Object.keys(COLUMNS).sort());
    expect(r.rows[0].orderedAt).toBe('2026-12-20T10:00:00-03:00');
  });

  it('soma linhas repetidas do mesmo pedido + SKU', () => {
    const r = extractRows(sheet([base, { ...base, Quantidade: '2' }]));
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].qty).toBe(3);
    expect(r.stats).toMatchObject({ orders: 1, lines: 1, skus: 1, units: 3, trackingDistinct: 1 });
  });

  it('coluna obrigatória ausente interrompe e informa qual falta', () => {
    const s = sheet([base]);
    s[0] = s[0].map((h) => (h === 'Quantidade' ? 'Qtd' : h));
    expect(() => extractRows(s)).toThrow(MissingColumnError);
    expect(() => extractRows(s)).toThrow(/Quantidade/);
  });

  it('erro em uma linha não impede as demais', () => {
    const r = extractRows(sheet([base, { ...base, 'ID do pedido': '2612OTHER001', Quantidade: 'x' }]));
    expect(r.rows).toHaveLength(1);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].line).toBe(3);
  });

  it('detecta rastreio em conflito entre pedidos', () => {
    const r = extractRows(sheet([base, { ...base, 'ID do pedido': '2612OTHER001', 'Número de referência SKU': 'X' }]));
    expect(r.stats.trackingConflicts).toBe(1);
  });
});
