import { normCode, normText } from '../common/text.js';

export type PrintMode = 'none' | 'in_variation' | 'fixed' | 'custom' | 'sequence';

export interface VariationListing {
  piecesPerUnit: number;
  printMode: PrintMode;
  defaultPrintId: string | null;
  /** Siglas próprias do anúncio ("1", "ESTAMPA 1"...), já normalizadas. */
  printCodes: { codeNorm: string; printId: string }[];
  /** Modo sequence: estampa de cada posição (null = lisa), igual em todas as variações. */
  printSequence?: (string | null)[] | null;
}

export interface VariationCatalog {
  colors: { id: string; name: string; nameNorm: string }[];
  sizes: { id: string; code: string }[];
  prints: { id: string; code: string; codeNorm: string }[];
}

export type IssueKind =
  | 'no_comma'
  | 'unknown_size'
  | 'piece_count'
  | 'unknown_color'
  | 'unknown_print'
  | 'unexpected_print'
  | 'missing_print';

export interface Issue {
  kind: IssueKind;
  /** Texto exato que gerou o problema. */
  text: string;
  piece?: number;
}

export interface ParsedPiece {
  text: string;
  colorId: string | null;
  colorName: string | null;
  code: string | null;
  printId: string | null;
  /** none = lisa; defined = estampa cadastrada; awaiting_customer = definida com o cliente; missing = pendente */
  print: 'none' | 'defined' | 'awaiting_customer' | 'missing';
}

export interface ParseResult {
  ok: boolean;
  sizeText: string | null;
  sizeId: string | null;
  pieces: ParsedPiece[];
  issues: Issue[];
}

const CUSTOM_WORD = 'PERSONALIZADO';

/**
 * Seção 7. Função pura: SUGERE a composição de um SKU a partir do nome da
 * variação. O usuário confirma uma vez por SKU. Nada é criado automaticamente.
 */
export function parseVariation(listing: VariationListing, variationName: string, catalog: VariationCatalog): ParseResult {
  const issues: Issue[] = [];
  const result: ParseResult = { ok: false, sizeText: null, sizeId: null, pieces: [], issues };

  // 1. Tamanho: texto após a ÚLTIMA vírgula.
  const comma = variationName.lastIndexOf(',');
  if (comma < 0) {
    issues.push({ kind: 'no_comma', text: variationName });
    return result;
  }
  const sizeText = normCode(variationName.slice(comma + 1));
  result.sizeText = sizeText || null;
  const size = catalog.sizes.find((s) => normCode(s.code) === sizeText);
  result.sizeId = size?.id ?? null;
  if (!size) issues.push({ kind: 'unknown_size', text: sizeText });

  const body = variationName.slice(0, comma);
  const colors = [...catalog.colors].sort((a, b) => b.nameNorm.length - a.nameNorm.length);

  // 2. Peças
  let parts: string[];
  if (listing.piecesPerUnit > 1) {
    parts = body.split(/[/+]/).map((p) => normText(p));
    if (parts.length === 1) {
      const seq = colorSequence(parts[0], colors);
      if (seq && seq.length === listing.piecesPerUnit) parts = seq;
    }
  } else {
    parts = [normText(body)];
  }
  if (parts.length !== listing.piecesPerUnit) {
    issues.push({ kind: 'piece_count', text: body.trim() });
    return result;
  }

  // 3–6. Cor, sigla e modo de estampa por peça
  parts.forEach((text, i) => {
    const piece: ParsedPiece = { text, colorId: null, colorName: null, code: null, printId: null, print: 'missing' };
    const color = matchColor(text, colors);
    if (!color) {
      issues.push({ kind: 'unknown_color', text, piece: i + 1 });
      result.pieces.push(piece);
      return;
    }
    piece.colorId = color.id;
    piece.colorName = color.name;
    const rest = text
      .slice(color.nameNorm.length)
      .replace(/^[\s-]+|[\s-]+$/g, '');
    const code = rest ? normCode(rest) : null;
    piece.code = code;
    applyPrintMode(piece, code, listing, catalog, issues, i + 1);
    result.pieces.push(piece);
  });

  result.ok = issues.length === 0;
  return result;
}

/** O MAIOR nome cadastrado que seja o texto inteiro ou um prefixo seguido de espaço ou hífen. */
function matchColor<C extends { nameNorm: string }>(text: string, colorsByLength: C[]): C | null {
  for (const c of colorsByLength) {
    if (text === c.nameNorm) return c;
    if (text.startsWith(c.nameNorm)) {
      const next = text.charAt(c.nameNorm.length);
      if (next === ' ' || next === '-') return c;
    }
  }
  return null;
}

/** "bordô preto azul" → ["bordô", "preto", "azul"] se for exatamente uma sequência de cores cadastradas. */
function colorSequence(text: string, colorsByLength: { nameNorm: string }[]): string[] | null {
  if (text === '') return [];
  for (const c of colorsByLength) {
    if (text === c.nameNorm) return [c.nameNorm];
    if (text.startsWith(c.nameNorm + ' ')) {
      const rest = colorSequence(text.slice(c.nameNorm.length + 1), colorsByLength);
      if (rest) return [c.nameNorm, ...rest];
    }
  }
  return null;
}

function lookupPrint(code: string, listing: VariationListing, catalog: VariationCatalog): string | null {
  const own = listing.printCodes.find((p) => p.codeNorm === code);
  if (own) return own.printId;
  return catalog.prints.find((p) => p.codeNorm === code)?.id ?? null;
}

function applyPrintMode(
  piece: ParsedPiece,
  code: string | null,
  listing: VariationListing,
  catalog: VariationCatalog,
  issues: Issue[],
  index: number,
) {
  const resolve = () => {
    const id = lookupPrint(code!, listing, catalog);
    if (id) {
      piece.printId = id;
      piece.print = 'defined';
    } else {
      issues.push({ kind: 'unknown_print', text: code!, piece: index });
    }
  };

  switch (listing.printMode) {
    case 'none':
      if (code) issues.push({ kind: 'unexpected_print', text: code, piece: index });
      else piece.print = 'none';
      return;
    case 'in_variation':
      // Nunca trate como lisa uma camiseta de anúncio estampado que veio sem sigla.
      if (!code) issues.push({ kind: 'missing_print', text: piece.text, piece: index });
      else resolve();
      return;
    case 'fixed':
      if (code) resolve();
      else if (listing.defaultPrintId) {
        piece.printId = listing.defaultPrintId;
        piece.print = 'defined';
      } else issues.push({ kind: 'missing_print', text: piece.text, piece: index });
      return;
    case 'custom':
      if (!code || code === CUSTOM_WORD) piece.print = 'awaiting_customer';
      else resolve();
      return;
    case 'sequence': {
      // Sigla na variação tem prioridade; sem sigla, vale a estampa da posição.
      if (code) return resolve();
      const seq = listing.printSequence ?? [];
      if (index > seq.length) issues.push({ kind: 'missing_print', text: piece.text, piece: index });
      else if (seq[index - 1]) {
        piece.printId = seq[index - 1];
        piece.print = 'defined';
      } else piece.print = 'none';
      return;
    }
  }
}

export const ISSUE_LABELS: Record<IssueKind, string> = {
  no_comma: 'Sem vírgula antes do tamanho',
  unknown_size: 'Tamanho não cadastrado',
  piece_count: 'Número de peças não confere: composição manual',
  unknown_color: 'Cor não cadastrada',
  unknown_print: 'Sigla de estampa não cadastrada',
  unexpected_print: 'Sigla inesperada em anúncio sem estampa',
  missing_print: 'Falta a estampa',
};
