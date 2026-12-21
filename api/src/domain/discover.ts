import { suggestPiecesPerUnit } from './listing.js';
import { normCode, normText } from '../common/text.js';
import type { PrintMode } from './variation.js';

/**
 * Descobre, a partir dos SKUs importados, os cadastros que faltam: cores,
 * tamanhos, estampas e as combinações tipo × cor × tamanho e os itens de
 * estampa. Função pura: apenas SUGERE; o usuário revisa antes de criar.
 *
 * Segue a seção 7 (tamanho após a última vírgula; peças separadas por "/" ou
 * "+"). Como a cor ainda pode não estar cadastrada, a sigla é reconhecida pela
 * forma: último termo da peça em maiúsculas/dígitos com até 4 caracteres
 * ("NY", "CR", "1") ou uma sigla já conhecida. "Azul royal" continua sendo
 * uma cor; "Azul NY" é Azul com a sigla NY.
 */

export interface DiscoverListing {
  id: string;
  title: string;
  configured: boolean;
  garmentTypeId: string | null;
  piecesPerUnit: number | null;
  printMode: PrintMode | null;
  printCodes: { codeNorm: string; printId: string }[];
}

export interface DiscoverSku {
  id: string;
  listingId: string;
  variationName: string;
  units: number;
}

export interface DiscoverCatalog {
  defaultGarmentTypeId: string | null;
  garmentTypes: { id: string; name: string }[];
  colors: { id: string; name: string; nameNorm: string }[];
  sizes: { id: string; code: string }[];
  prints: { id: string; code: string; codeNorm: string }[];
  items: { kind: 'garment' | 'print'; garmentTypeId: string | null; colorId: string | null; sizeId: string | null; printId: string | null }[];
}

interface Usage {
  skus: number;
  units: number;
}

export interface NewColor extends Usage {
  key: string;
  name: string;
}
export interface NewSize extends Usage {
  code: string;
}
export interface NewPrint extends Usage {
  code: string;
  /** Siglas só com dígitos costumam ser próprias de cada anúncio ("1" ≠ "1"). */
  numeric: boolean;
}
export interface NewGarment extends Usage {
  key: string;
  garmentTypeId: string;
  garmentTypeName: string;
  colorKey: string;
  colorName: string;
  sizeCode: string;
  /** Cor/tamanho que ainda serão criados (desmarcá-los desmarca a combinação). */
  needsColor: boolean;
  needsSize: boolean;
}
export interface NewPrintItem extends Usage {
  code: string;
  needsPrint: boolean;
}
export interface Unread {
  skuId: string;
  variationName: string;
  reason: string;
  units: number;
}

export interface Discovery {
  colors: NewColor[];
  sizes: NewSize[];
  prints: NewPrint[];
  garments: NewGarment[];
  printItems: NewPrintItem[];
  unread: Unread[];
}

interface ReadPiece {
  colorText: string;
  code: string | null;
}

const CUSTOM_WORD = 'PERSONALIZADO';
const CODE_SHAPE = /^[\p{Lu}0-9]{1,4}$/u;

function displayName(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1);
}

/** Separa "Azul NY" em cor + sigla. Retorna null se não sobrar cor. */
export function splitPiece(raw: string, printMode: PrintMode | null, knownCodes: Set<string>): ReadPiece | null {
  const dropCustom = (t: string[]) => (t.length > 1 && normCode(t.at(-1)!) === CUSTOM_WORD ? t.slice(0, -1) : t);
  const words = dropCustom(raw.trim().split(/\s+/).filter(Boolean));
  let tokens = words;
  // "Preto-CR" / "Preto-PERSONALIZADO": hífen antes do último termo também separa a sigla.
  let keepHyphen = false;
  const lastTok = tokens.at(-1);
  if (lastTok && lastTok.includes('-')) {
    const i = lastTok.lastIndexOf('-');
    const parts = [...tokens.slice(0, -1), ...[lastTok.slice(0, i), lastTok.slice(i + 1)].filter(Boolean)];
    tokens = dropCustom(parts);
    keepHyphen = tokens.length === parts.length;
  }
  if (tokens.length === 0) return null;

  let code: string | null = null;
  if (tokens.length > 1 && printMode !== 'none') {
    const last = tokens.at(-1)!;
    if (CODE_SHAPE.test(last) || knownCodes.has(normCode(last))) {
      code = normCode(last);
      tokens = tokens.slice(0, -1);
    }
  }
  // Sem sigla depois do hífen, o hífen é parte da cor ("Off-white"): mantém o texto como veio.
  if (!code && keepHyphen) tokens = words;
  const colorText = tokens.join(' ').replace(/^[\s-]+|[\s-]+$/g, '');
  return colorText ? { colorText, code } : null;
}

export function discoverCatalog(listings: DiscoverListing[], skus: DiscoverSku[], catalog: DiscoverCatalog): Discovery {
  const listingById = new Map(listings.map((l) => [l.id, l]));
  const typeName = new Map(catalog.garmentTypes.map((t) => [t.id, t.name]));
  const colorByNorm = new Map(catalog.colors.map((c) => [c.nameNorm, c]));
  const sizeByCode = new Map(catalog.sizes.map((s) => [normCode(s.code), s]));
  const printByCode = new Map(catalog.prints.map((p) => [p.codeNorm, p]));
  const garmentExists = new Set(
    catalog.items.filter((i) => i.kind === 'garment').map((i) => `${i.garmentTypeId}|${i.colorId}|${i.sizeId}`),
  );
  const printItemExists = new Set(catalog.items.filter((i) => i.kind === 'print').map((i) => i.printId));
  const globalCodes = new Set(catalog.prints.map((p) => p.codeNorm));

  const colors = new Map<string, NewColor>();
  const sizes = new Map<string, NewSize>();
  const prints = new Map<string, NewPrint>();
  const garments = new Map<string, NewGarment>();
  const printItems = new Map<string, NewPrintItem>();
  const unread: Unread[] = [];

  const bump = <T extends Usage>(map: Map<string, T>, key: string, make: () => Omit<T, keyof Usage>, seen: Set<Usage>, units: number) => {
    let e = map.get(key);
    if (!e) {
      e = { ...make(), skus: 0, units: 0 } as T;
      map.set(key, e);
    }
    // Peças vendidas: soma por peça; SKUs: uma vez por SKU em cada lista.
    e.units += units;
    if (!seen.has(e)) {
      seen.add(e);
      e.skus++;
    }
  };

  for (const sku of skus) {
    const listing = listingById.get(sku.listingId);
    const fail = (reason: string) => unread.push({ skuId: sku.id, variationName: sku.variationName, reason, units: sku.units });
    if (!listing) {
      fail('Anúncio não encontrado');
      continue;
    }
    const garmentTypeId = listing.garmentTypeId ?? catalog.defaultGarmentTypeId;
    if (!garmentTypeId) {
      fail('Sem tipo de peça padrão');
      continue;
    }
    const comma = sku.variationName.lastIndexOf(',');
    if (comma < 0) {
      fail('Sem vírgula antes do tamanho');
      continue;
    }
    const sizeCode = normCode(sku.variationName.slice(comma + 1));
    if (!sizeCode) {
      fail('Tamanho vazio');
      continue;
    }
    const body = sku.variationName.slice(0, comma).trim();
    const knownCodes = new Set([...globalCodes, ...listing.printCodes.map((c) => c.codeNorm)]);
    const expected = listing.configured ? listing.piecesPerUnit ?? 1 : null;

    let rawPieces = body.split(/[/+]/).map((p) => p.trim());
    const wanted = expected ?? (rawPieces.length > 1 ? rawPieces.length : suggestPiecesPerUnit(listing.title));
    if (rawPieces.length === 1 && wanted > 1) {
      // "Bordô Preto Azul": um termo por peça, somente se a conta fecha.
      const tokens = body.split(/\s+/).filter(Boolean);
      if (tokens.length === wanted) rawPieces = tokens;
    }
    if (rawPieces.length !== wanted) {
      fail(`Esperava ${wanted} peça(s), encontrou ${rawPieces.length}: monte manualmente`);
      continue;
    }

    const read = rawPieces.map((p) => splitPiece(p, listing.printMode, knownCodes));
    if (read.some((r) => r === null)) {
      fail('Peça sem cor');
      continue;
    }

    const seen = new Set<Usage>();
    const size = sizeByCode.get(sizeCode);
    if (!size) bump(sizes, sizeCode, () => ({ code: sizeCode }), seen, sku.units);

    for (const piece of read as ReadPiece[]) {
      const colorKey = normText(piece.colorText);
      const color = colorByNorm.get(colorKey);
      if (!color) bump(colors, colorKey, () => ({ key: colorKey, name: displayName(piece.colorText) }), seen, sku.units);

      if (!color || !size || !garmentExists.has(`${garmentTypeId}|${color.id}|${size.id}`)) {
        const key = `${garmentTypeId}|${colorKey}|${sizeCode}`;
        bump(
          garments,
          key,
          () => ({
            key,
            garmentTypeId,
            garmentTypeName: typeName.get(garmentTypeId) ?? '?',
            colorKey,
            colorName: color?.name ?? displayName(piece.colorText),
            sizeCode,
            needsColor: !color,
            needsSize: !size,
          }),
          seen,
          sku.units,
        );
      }

      if (piece.code) {
        // Sigla própria do anúncio aponta para uma estampa já cadastrada.
        const own = listing.printCodes.find((c) => c.codeNorm === piece.code);
        const print = own ? catalog.prints.find((p) => p.id === own.printId) : printByCode.get(piece.code);
        if (!print) {
          bump(prints, piece.code, () => ({ code: piece.code!, numeric: /^\d+$/.test(piece.code!) }), seen, sku.units);
        }
        if (!print || !printItemExists.has(print.id)) {
          const code = print?.codeNorm ?? piece.code;
          bump(printItems, code, () => ({ code, needsPrint: !print }), seen, sku.units);
        }
      }
    }
  }

  const byUse = <T extends Usage>(a: T, b: T) => b.units - a.units || b.skus - a.skus;
  return {
    colors: [...colors.values()].sort((a, b) => byUse(a, b) || a.name.localeCompare(b.name, 'pt-BR')),
    sizes: [...sizes.values()].sort((a, b) => byUse(a, b) || a.code.localeCompare(b.code)),
    prints: [...prints.values()].sort((a, b) => byUse(a, b) || a.code.localeCompare(b.code)),
    garments: [...garments.values()].sort(
      (a, b) => a.garmentTypeName.localeCompare(b.garmentTypeName) || a.colorName.localeCompare(b.colorName, 'pt-BR') || a.sizeCode.localeCompare(b.sizeCode),
    ),
    printItems: [...printItems.values()].sort((a, b) => a.code.localeCompare(b.code)),
    unread: unread.sort((a, b) => b.units - a.units),
  };
}

export interface ListingInference {
  piecesPerUnit: number;
  /** null = não dá para deduzir: o usuário escolhe na prévia. */
  printMode: PrintMode | null;
  reason: string;
}

const PLAIN_TITLE = /\b(lisas?|lisos?|b[áa]sicas?|b[áa]sicos?|sem estampa)\b/i;
const CUSTOM_TEXT = /personaliz/i;

/**
 * Sugere a configuração de um anúncio novo a partir do título e das variações.
 * Nunca deduz "lisa" só pela falta de sigla (seção 7): sem sigla e sem
 * "lisa/básica" no título, o modo fica em aberto.
 */
export function inferListing(title: string, variations: string[], knownCodes: Set<string>): ListingInference {
  const counts = new Map<number, number>();
  let hasCode = false;
  let custom = CUSTOM_TEXT.test(title);
  const suggested = suggestPiecesPerUnit(title);
  for (const v of variations) {
    const comma = v.lastIndexOf(',');
    if (comma < 0) continue;
    const body = v.slice(0, comma).trim();
    if (CUSTOM_TEXT.test(body)) custom = true;
    let parts = body.split(/[/+]/).map((p) => p.trim());
    if (parts.length === 1 && suggested > 1) {
      const tokens = body.split(/\s+/).filter(Boolean);
      if (tokens.length === suggested) parts = tokens;
    }
    counts.set(parts.length, (counts.get(parts.length) ?? 0) + 1);
    if (parts.some((p) => splitPiece(p, null, knownCodes)?.code)) hasCode = true;
  }
  const piecesPerUnit = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? suggested;
  if (custom) return { piecesPerUnit, printMode: 'custom', reason: 'Personalizado no título ou na variação' };
  if (hasCode) return { piecesPerUnit, printMode: 'in_variation', reason: 'Siglas de estampa nas variações' };
  if (PLAIN_TITLE.test(title)) return { piecesPerUnit, printMode: 'none', reason: 'Título indica camiseta lisa' };
  return { piecesPerUnit, printMode: null, reason: 'Sem sigla nas variações: lisa, estampa fixa ou personalizada?' };
}
