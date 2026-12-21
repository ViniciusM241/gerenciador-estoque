import { describe, expect, it } from 'vitest';
import { parseVariation, type PrintMode, type VariationCatalog } from './variation';
import { normText } from './text';

const colorNames = [
  'Preto', 'Branco', 'Cinza', 'Azul', 'Azul royal', 'Vermelho', 'Roxo', 'Bege', 'Verde', 'Verde escuro',
  'Bordô', 'Bordo', 'Marrom', 'Caqui',
];
const catalog: VariationCatalog = {
  colors: colorNames.map((name, i) => ({ id: `c${i}`, name, nameNorm: normText(name) })),
  sizes: ['P', 'M', 'G', 'GG', 'G1', 'G2', 'G3'].map((code) => ({ id: `s-${code}`, code })),
  prints: ['DG', 'SM', 'FL', 'CR', 'NY'].map((code) => ({ id: `p-${code}`, code, codeNorm: code })),
};
const color = (name: string) => catalog.colors.find((c) => c.nameNorm === normText(name))!.id;

const listing = (printMode: PrintMode, piecesPerUnit: number, extra: Partial<{ defaultPrintId: string; printCodes: { codeNorm: string; printId: string }[] }> = {}) => ({
  printMode,
  piecesPerUnit,
  defaultPrintId: extra.defaultPrintId ?? null,
  printCodes: extra.printCodes ?? [],
});

describe('parseVariation — casos obrigatórios da seção 7', () => {
  it('Preto/branco/cinza,G (none/3)', () => {
    const r = parseVariation(listing('none', 3), 'Preto/branco/cinza,G', catalog);
    expect(r.ok).toBe(true);
    expect(r.sizeId).toBe('s-G');
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('preto'), color('branco'), color('cinza')]);
    expect(r.pieces.every((p) => p.print === 'none')).toBe(true);
  });

  it('Preto/preto/preto,G (none/3) → 3 pretas G', () => {
    const r = parseVariation(listing('none', 3), 'Preto/preto/preto,G', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('preto'), color('preto'), color('preto')]);
  });

  it('Preto/azul royal/ vermelho ,G (none/3) → espaços tratados; azul royal', () => {
    const r = parseVariation(listing('none', 3), 'Preto/azul royal/ vermelho ,G', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('preto'), color('azul royal'), color('vermelho')]);
  });

  it('Vermelho + preto + branco,GG (in_variation/3) → 3 pendências de estampa', () => {
    const r = parseVariation(listing('in_variation', 3), 'Vermelho + preto + branco,GG', catalog);
    expect(r.ok).toBe(false);
    expect(r.issues.filter((i) => i.kind === 'missing_print')).toHaveLength(3);
    expect(r.sizeId).toBe('s-GG');
  });

  it('Roxo DG /Preto SM /Bege FL,GG (in_variation/3) → DG, SM, FL', () => {
    const r = parseVariation(listing('in_variation', 3), 'Roxo DG /Preto SM /Bege FL,GG', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces.map((p) => p.printId)).toEqual(['p-DG', 'p-SM', 'p-FL']);
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('roxo'), color('preto'), color('bege')]);
  });

  it('Verde Escuro,M (fixed/1) → cor verde escuro', () => {
    const r = parseVariation(listing('fixed', 1, { defaultPrintId: 'p-NY' }), 'Verde Escuro,M', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces[0].colorId).toBe(color('verde escuro'));
    expect(r.pieces[0].printId).toBe('p-NY');
  });

  it('Vermelho - Personalizado,G (custom/1) → vermelha G, aguarda cliente', () => {
    const r = parseVariation(listing('custom', 1), 'Vermelho - Personalizado,G', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces[0].colorId).toBe(color('vermelho'));
    expect(r.pieces[0].print).toBe('awaiting_customer');
  });

  it('Branca/vermelho/bordo,M (none/3) → pendente se só branco existir', () => {
    const r = parseVariation(listing('none', 3), 'Branca/vermelho/bordo,M', catalog);
    expect(r.ok).toBe(false);
    expect(r.issues).toContainEqual({ kind: 'unknown_color', text: 'branca', piece: 1 });
  });

  it('PRETO/BEGE/BRANCO,G (none/3) → maiúsculas ignoradas', () => {
    const r = parseVariation(listing('none', 3), 'PRETO/BEGE/BRANCO,G', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('preto'), color('bege'), color('branco')]);
  });

  it('Verde- Personalizado,M (custom/1) → verde M, aguarda cliente', () => {
    const r = parseVariation(listing('custom', 1), 'Verde- Personalizado,M', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces[0].colorId).toBe(color('verde'));
    expect(r.pieces[0].print).toBe('awaiting_customer');
  });

  it('Vermelho estampa 1,G1 (fixed/1) → vermelha G1, código "estampa 1" do anúncio', () => {
    const r = parseVariation(
      listing('fixed', 1, { defaultPrintId: 'p-NY', printCodes: [{ codeNorm: 'ESTAMPA 1', printId: 'p-CR' }] }),
      'Vermelho estampa 1,G1',
      catalog,
    );
    expect(r.ok).toBe(true);
    expect(r.sizeId).toBe('s-G1');
    expect(r.pieces[0].colorId).toBe(color('vermelho'));
    expect(r.pieces[0].code).toBe('ESTAMPA 1');
    expect(r.pieces[0].printId).toBe('p-CR'); // a sigla prevalece sobre a estampa padrão
  });

  it('Bordô Preto Azul,G (in_variation/3) → separa 3 cores; 3 pendências de estampa', () => {
    const r = parseVariation(listing('in_variation', 3), 'Bordô Preto Azul,G', catalog);
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('bordô'), color('preto'), color('azul')]);
    expect(r.issues.filter((i) => i.kind === 'missing_print')).toHaveLength(3);
    expect(r.issues).toHaveLength(3);
  });

  it('marrom/caqui/pretp,G (none/3) → pendente: pretp não cadastrada', () => {
    const r = parseVariation(listing('none', 3), 'marrom/caqui/pretp,G', catalog);
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual([{ kind: 'unknown_color', text: 'pretp', piece: 3 }]);
  });

  it('FIZOQUEDEU1,ADULTO GG (fixed/1) → pendente: cor ausente', () => {
    const r = parseVariation(listing('fixed', 1, { defaultPrintId: 'p-NY' }), 'FIZOQUEDEU1,ADULTO GG', catalog);
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.kind === 'unknown_color' && i.text === 'fizoquedeu1')).toBe(true);
  });

  it('Preto/Preto-G (qualquer) → pendente: sem vírgula', () => {
    for (const mode of ['none', 'in_variation', 'fixed', 'custom'] as const) {
      const r = parseVariation(listing(mode, 2), 'Preto/Preto-G', catalog);
      expect(r.ok).toBe(false);
      expect(r.issues[0].kind).toBe('no_comma');
    }
  });

  it('(1) Short - (1) Camisa Preta,G (qualquer/2) → pendente: composição manual', () => {
    for (const mode of ['none', 'in_variation', 'fixed', 'custom'] as const) {
      const r = parseVariation(listing(mode, 2), '(1) Short - (1) Camisa Preta,G', catalog);
      expect(r.ok).toBe(false);
      expect(r.issues[0].kind).toBe('piece_count');
    }
  });
});

describe('parseVariation — regras complementares', () => {
  it('não ignora acentos: bordo e bordô são cores distintas', () => {
    const a = parseVariation(listing('none', 1), 'Bordo,G', catalog);
    const b = parseVariation(listing('none', 1), 'Bordô,G', catalog);
    expect(a.pieces[0].colorId).not.toBe(b.pieces[0].colorId);
  });

  it('sigla em anúncio sem estampa fica pendente', () => {
    const r = parseVariation(listing('none', 1), 'Preto CR,G', catalog);
    expect(r.issues).toEqual([{ kind: 'unexpected_print', text: 'CR', piece: 1 }]);
  });

  it('Azul NY/Preto/Branco em in_variation: só a primeira estampada; as outras pendentes', () => {
    const r = parseVariation(listing('in_variation', 3), 'Azul NY/Preto/Branco,M', catalog);
    expect(r.pieces[0].printId).toBe('p-NY');
    expect(r.issues.filter((i) => i.kind === 'missing_print').map((i) => i.piece)).toEqual([2, 3]);
  });

  it('tamanho é o texto após a última vírgula', () => {
    const r = parseVariation(listing('none', 1), 'Preto, com vírgula,G', catalog);
    expect(r.sizeText).toBe('G');
  });
});

describe('parseVariation — sequência de estampas por peça', () => {
  const seq = (printSequence: (string | null)[]) => ({ ...listing('sequence', 3), printSequence });

  it('aplica a estampa de cada posição, qualquer que seja a cor', () => {
    const r = parseVariation(seq(['p-NY', null, 'p-CR']), 'Cinza/Preto/Branco,G', catalog);
    expect(r.ok).toBe(true);
    expect(r.pieces.map((p) => p.colorId)).toEqual([color('cinza'), color('preto'), color('branco')]);
    expect(r.pieces.map((p) => [p.print, p.printId])).toEqual([
      ['defined', 'p-NY'],
      ['none', null],
      ['defined', 'p-CR'],
    ]);
  });

  it('sigla na variação tem prioridade sobre a sequência', () => {
    const r = parseVariation(seq(['p-NY', 'p-NY', 'p-NY']), 'Preto DG/Branco/Cinza,G', catalog);
    expect(r.pieces.map((p) => p.printId)).toEqual(['p-DG', 'p-NY', 'p-NY']);
  });

  it('sequência incompleta não vira peça lisa', () => {
    const r = parseVariation(seq(['p-NY']), 'Preto/Branco/Cinza,G', catalog);
    expect(r.ok).toBe(false);
    expect(r.issues.filter((i) => i.kind === 'missing_print').map((i) => i.piece)).toEqual([2, 3]);
  });
});
