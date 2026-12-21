import { z } from 'zod';
import { parseShopeeDate } from './dates';
import { normalizeTracking } from './tracking';
import { normCode, normText } from './text';

/**
 * Seção 6.1. Somente estas colunas são lidas, localizadas pelo cabeçalho.
 * Todas as outras (nome, telefone, CPF, endereço...) são descartadas logo
 * após a leitura e nunca chegam ao estado global, à rede, ao log nem ao
 * armazenamento do navegador.
 */
export const COLUMNS = {
  externalId: { header: 'ID do pedido', required: true },
  externalStatus: { header: 'Status do pedido', required: true },
  returnStatus: { header: 'Status da Devolução / Reembolso', required: false },
  tracking: { header: 'Número de rastreamento', required: true },
  shipBy: { header: 'Data prevista de envio', required: true },
  orderedAt: { header: 'Data de criação do pedido', required: true },
  paidAt: { header: 'Hora do pagamento do pedido', required: false },
  productRef: { header: 'Nº de referência do SKU principal', required: true },
  productTitle: { header: 'Nome do Produto', required: true },
  skuRaw: { header: 'Número de referência SKU', required: true },
  variationName: { header: 'Nome da variação', required: true },
  qty: { header: 'Quantidade', required: true },
  returnedQty: { header: 'Returned quantity', required: false },
} as const;

type Field = keyof typeof COLUMNS;
export type Cell = string | number | boolean | Date | null;

export const importRowSchema = z
  .object({
    externalId: z.string().min(1, 'ID do pedido vazio').max(64),
    externalStatus: z.string().min(1, 'Status do pedido vazio').max(300),
    returnStatus: z.string().max(300).nullable(),
    tracking: z.string().max(120).nullable(),
    shipBy: z.string().nullable(),
    orderedAt: z.string(),
    paidAt: z.string().nullable(),
    productRef: z.string().min(1).max(120),
    productTitle: z.string().min(1, 'Nome do Produto vazio').max(500),
    skuRaw: z.string().max(200),
    variationName: z.string().max(300),
    qty: z.number().int().positive('Quantidade inválida'),
    returnedQty: z.number().int().min(0),
  })
  .strict();

export type ImportRow = z.infer<typeof importRowSchema>;

export class MissingColumnError extends Error {
  constructor(readonly columns: string[]) {
    super(`Coluna obrigatória ausente: ${columns.join(', ')}`);
  }
}

export interface RowError {
  /** Número da linha na planilha (1 = cabeçalho). */
  line: number;
  message: string;
}

export interface ExtractResult {
  report: 'all' | 'toship' | 'unknown';
  rows: ImportRow[];
  errors: RowError[];
  warnings: string[];
  stats: {
    orders: number;
    lines: number;
    skus: number;
    units: number;
    trackingDistinct: number;
    trackingInvalid: number;
    trackingConflicts: number;
  };
}

function text(v: Cell | undefined): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    // Algumas planilhas podem vir com células de data; converte para o formato da Shopee.
    const p = (n: number) => String(n).padStart(2, '0');
    return `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())} ${p(v.getUTCHours())}:${p(v.getUTCMinutes())}`;
  }
  return String(v).trim();
}

const EMPTY_MARK = /^[-–—]$/;

function int(v: string, fallback: number | null): number {
  if (v === '') return fallback ?? NaN;
  const n = Number(v.replace(',', '.'));
  return Number.isInteger(n) ? n : NaN;
}

/**
 * Localiza as colunas pelo cabeçalho (nunca por posição: "Todos" tem 70
 * colunas e "A Enviar" 69, em posições diferentes) e extrai somente os campos
 * necessários. Cabeçalhos repetidos (Cidade, Desconto do vendedor) são
 * irrelevantes porque a planilha nunca é convertida em objetos por cabeçalho.
 */
export function extractRows(sheet: Cell[][]): ExtractResult {
  const header = (sheet[0] ?? []).map((h) => text(h));
  const index = {} as Record<Field, number>;
  const missing: string[] = [];
  for (const [field, col] of Object.entries(COLUMNS) as [Field, (typeof COLUMNS)[Field]][]) {
    const i = header.indexOf(col.header);
    index[field] = i;
    if (i < 0 && col.required) missing.push(col.header);
  }
  if (missing.length) throw new MissingColumnError(missing);

  const report = header.length === 70 ? 'all' : header.length === 69 ? 'toship' : 'unknown';
  const errors: RowError[] = [];
  const warnings: string[] = [];
  // A Shopee exporta "-" no lugar de célula vazia (ex.: pagamento de pedido não pago).
  const get = (r: Cell[], f: Field) => {
    const v = index[f] >= 0 ? text(r[index[f]]) : '';
    return EMPTY_MARK.test(v) ? '' : v;
  };

  const merged = new Map<string, ImportRow>();
  let emptyRef = 0;
  for (let n = 1; n < sheet.length; n++) {
    const r = sheet[n];
    if (!r || r.every((c) => c === null || c === '')) continue;
    try {
      const productTitle = get(r, 'productTitle');
      let productRef = get(r, 'productRef');
      if (!productRef) {
        emptyRef++;
        productRef = `TITULO:${normText(productTitle)}`.slice(0, 120);
      }
      const candidate = {
        externalId: get(r, 'externalId'),
        externalStatus: get(r, 'externalStatus'),
        returnStatus: get(r, 'returnStatus') || null,
        tracking: get(r, 'tracking') || null,
        shipBy: parseShopeeDate(get(r, 'shipBy')),
        orderedAt: parseShopeeDate(get(r, 'orderedAt')),
        paidAt: parseShopeeDate(get(r, 'paidAt')),
        productRef,
        productTitle,
        skuRaw: get(r, 'skuRaw'),
        variationName: get(r, 'variationName'),
        qty: int(get(r, 'qty'), null),
        returnedQty: int(get(r, 'returnedQty'), 0),
      };
      if (!candidate.orderedAt) throw new Error('Data de criação do pedido vazia');
      const parsed = importRowSchema.safeParse(candidate);
      if (!parsed.success) {
        errors.push({ line: n + 1, message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
        continue;
      }
      // Linhas repetidas: soma as quantidades de mesmo pedido + SKU.
      const row = parsed.data;
      const key = `${row.externalId}|${skuKey(row)}`;
      const prev = merged.get(key);
      if (prev) {
        prev.qty += row.qty;
        prev.returnedQty += row.returnedQty;
        prev.tracking = prev.tracking || row.tracking;
      } else merged.set(key, row);
    } catch (e) {
      errors.push({ line: n + 1, message: e instanceof Error ? e.message : 'Linha inválida' });
    }
  }
  if (emptyRef) warnings.push(`${emptyRef} linha(s) sem "Nº de referência do SKU principal": o anúncio foi identificado pelo título.`);
  if (report === 'toship') warnings.push('Relatório "A Enviar": prefira exportar em "Todos", um mês por vez.');

  const rows = [...merged.values()];
  const trackingOwner = new Map<string, string>();
  let trackingInvalid = 0;
  let trackingConflicts = 0;
  for (const r of rows) {
    if (!r.tracking) continue;
    const { code, valid } = normalizeTracking(r.tracking);
    if (!valid) trackingInvalid++;
    const owner = trackingOwner.get(code);
    if (owner && owner !== r.externalId) trackingConflicts++;
    else trackingOwner.set(code, r.externalId);
  }

  return {
    report,
    rows,
    errors,
    warnings,
    stats: {
      orders: new Set(rows.map((r) => r.externalId)).size,
      lines: rows.length,
      skus: new Set(rows.map(skuKey)).size,
      units: rows.reduce((s, r) => s + r.qty, 0),
      trackingDistinct: trackingOwner.size,
      trackingInvalid,
      trackingConflicts,
    },
  };
}

/** Mesma regra do servidor para identificar o SKU. */
export function skuKey(r: Pick<ImportRow, 'skuRaw' | 'productRef' | 'variationName'>): string {
  return r.skuRaw ? normCode(r.skuRaw) : `${normCode(r.productRef)}#${normText(r.variationName)}`;
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
