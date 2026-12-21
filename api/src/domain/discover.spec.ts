import { describe, expect, it } from 'vitest';
import { discoverCatalog, inferListing, splitPiece, type DiscoverCatalog, type DiscoverListing, type DiscoverSku } from './discover.js';

const TYPE = 'type-adulto';

function catalog(over: Partial<DiscoverCatalog> = {}): DiscoverCatalog {
  return {
    defaultGarmentTypeId: TYPE,
    garmentTypes: [{ id: TYPE, name: 'Camiseta adulto' }],
    colors: [],
    sizes: ['P', 'M', 'G', 'GG'].map((code) => ({ id: `size-${code}`, code })),
    prints: [],
    items: [],
    ...over,
  };
}

function listing(over: Partial<DiscoverListing> = {}): DiscoverListing {
  return { id: 'l1', title: 'Camiseta', configured: false, garmentTypeId: null, piecesPerUnit: null, printMode: null, printCodes: [], ...over };
}

let n = 0;
function sku(variationName: string, units = 1, listingId = 'l1'): DiscoverSku {
  return { id: `sku-${++n}`, listingId, variationName, units };
}

describe('splitPiece', () => {
  const none = new Set<string>();
  it('sigla em maiúsculas com até 4 caracteres', () => {
    expect(splitPiece('Azul NY', null, none)).toEqual({ colorText: 'Azul', code: 'NY' });
    expect(splitPiece('Branco CR', 'in_variation', none)).toEqual({ colorText: 'Branco', code: 'CR' });
    expect(splitPiece('Preto 1', null, none)).toEqual({ colorText: 'Preto', code: '1' });
    expect(splitPiece('Preto-CR', null, none)).toEqual({ colorText: 'Preto', code: 'CR' });
  });
  it('nome de cor composto não vira sigla', () => {
    expect(splitPiece('Azul royal', null, none)).toEqual({ colorText: 'Azul royal', code: null });
    expect(splitPiece('Verde Escuro', null, none)).toEqual({ colorText: 'Verde Escuro', code: null });
    expect(splitPiece('Bordô', null, none)).toEqual({ colorText: 'Bordô', code: null });
    expect(splitPiece('Off-white', null, none)).toEqual({ colorText: 'Off-white', code: null });
    expect(splitPiece('Off-white', 'none', none)).toEqual({ colorText: 'Off-white', code: null });
    expect(splitPiece('Preto-PERSONALIZADO', 'custom', none)).toEqual({ colorText: 'Preto', code: null });
    expect(splitPiece('Off-white NY', 'in_variation', none)).toEqual({ colorText: 'Off-white', code: 'NY' });
  });
  it('sigla conhecida é reconhecida mesmo fora do formato', () => {
    expect(splitPiece('Preto flor', null, new Set(['FLOR']))).toEqual({ colorText: 'Preto', code: 'FLOR' });
  });
  it('anúncio sem estampa: tudo é cor', () => {
    expect(splitPiece('Azul NY', 'none', none)).toEqual({ colorText: 'Azul NY', code: null });
  });
  it('Personalizado não é sigla nem cor', () => {
    expect(splitPiece('Preto Personalizado', 'custom', none)).toEqual({ colorText: 'Preto', code: null });
  });
});

describe('discoverCatalog', () => {
  it('cores, tamanhos, estampas e combinações a partir dos SKUs', () => {
    const d = discoverCatalog(
      [listing({ title: 'Kit 3 camisetas' })],
      [sku('Branco CR/Verde DG/Vermelho SM,G', 2), sku('Azul NY/Preto/Branco,M', 1), sku('Preto/branco/cinza,G3', 4)],
      catalog(),
    );
    expect(d.unread).toEqual([]);
    expect(d.colors.map((c) => c.name).sort()).toEqual(['Azul', 'Branco', 'Cinza', 'Preto', 'Verde', 'Vermelho']);
    // "branco" e "Branco" são a mesma cor (maiúsculas ignoradas)
    expect(d.colors.find((c) => c.key === 'branco')).toMatchObject({ skus: 3, units: 7 });
    expect(d.sizes).toEqual([{ code: 'G3', skus: 1, units: 4 }]);
    expect(d.prints.map((p) => p.code).sort()).toEqual(['CR', 'DG', 'NY', 'SM']);
    expect(d.printItems.every((p) => p.needsPrint)).toBe(true);
    expect(d.garments.map((g) => `${g.colorKey} ${g.sizeCode}`).sort()).toEqual([
      'azul M',
      'branco G',
      'branco G3',
      'branco M',
      'cinza G3',
      'preto G3',
      'preto M',
      'verde G',
      'vermelho G',
    ]);
    expect(d.garments.find((g) => g.sizeCode === 'G3')).toMatchObject({ needsSize: true, garmentTypeName: 'Camiseta adulto' });
  });

  it('ignora o que já existe', () => {
    const d = discoverCatalog(
      [listing()],
      [sku('Preto,G'), sku('Preto NY,M')],
      catalog({
        colors: [{ id: 'c-preto', name: 'Preto', nameNorm: 'preto' }],
        prints: [{ id: 'p-ny', code: 'NY', codeNorm: 'NY' }],
        items: [
          { kind: 'garment', garmentTypeId: TYPE, colorId: 'c-preto', sizeId: 'size-G', printId: null },
          { kind: 'print', garmentTypeId: null, colorId: null, sizeId: null, printId: 'p-ny' },
        ],
      }),
    );
    expect(d.colors).toEqual([]);
    expect(d.prints).toEqual([]);
    expect(d.printItems).toEqual([]);
    expect(d.garments).toEqual([expect.objectContaining({ colorName: 'Preto', sizeCode: 'M', needsColor: false, needsSize: false })]);
  });

  it('estampa existente sem item: cria só o item', () => {
    const d = discoverCatalog([listing()], [sku('Preto NY,G')], catalog({ prints: [{ id: 'p-ny', code: 'NY', codeNorm: 'NY' }] }));
    expect(d.prints).toEqual([]);
    expect(d.printItems).toEqual([expect.objectContaining({ code: 'NY', needsPrint: false })]);
  });

  it('sigla própria do anúncio aponta para a estampa cadastrada', () => {
    const d = discoverCatalog(
      [listing({ printCodes: [{ codeNorm: '1', printId: 'p-flor' }] })],
      [sku('Preto 1,G')],
      catalog({ prints: [{ id: 'p-flor', code: 'FLOR', codeNorm: 'FLOR' }] }),
    );
    expect(d.prints).toEqual([]);
    expect(d.printItems).toEqual([expect.objectContaining({ code: 'FLOR', needsPrint: false })]);
  });

  it('sigla numérica é marcada como provável sigla do anúncio', () => {
    const d = discoverCatalog([listing()], [sku('Preto 1,G')], catalog());
    expect(d.prints).toEqual([expect.objectContaining({ code: '1', numeric: true })]);
  });

  it('usa o tipo de peça do anúncio configurado', () => {
    const d = discoverCatalog(
      [listing({ configured: true, garmentTypeId: 'type-infantil', piecesPerUnit: 1, printMode: 'none' })],
      [sku('Azul NY,P')],
      catalog({ garmentTypes: [{ id: TYPE, name: 'Camiseta adulto' }, { id: 'type-infantil', name: 'Camiseta infantil' }] }),
    );
    expect(d.garments).toEqual([expect.objectContaining({ garmentTypeId: 'type-infantil', colorName: 'Azul NY' })]);
    expect(d.prints).toEqual([]);
  });

  it('kit sem separadores: um termo por peça quando a conta fecha', () => {
    const d = discoverCatalog([listing({ title: 'Kit 3 Camisetas' })], [sku('Bordô Preto Azul,G')], catalog());
    expect(d.colors.map((c) => c.name).sort()).toEqual(['Azul', 'Bordô', 'Preto']);
  });

  it('não lê o que é ambíguo', () => {
    const d = discoverCatalog(
      [listing({ configured: true, garmentTypeId: TYPE, piecesPerUnit: 3, printMode: 'none' })],
      [sku('Preto/Branco,G'), sku('Sem tamanho'), sku('Verde escuro Preto Azul,G')],
      catalog(),
    );
    expect(d.unread.map((u) => u.reason)).toEqual([
      'Esperava 3 peça(s), encontrou 2: monte manualmente',
      'Sem vírgula antes do tamanho',
      'Esperava 3 peça(s), encontrou 1: monte manualmente',
    ]);
    expect(d.colors).toEqual([]);
  });
});

describe('inferListing', () => {
  const none = new Set<string>();
  it('siglas nas variações: sigla na variação', () => {
    expect(inferListing('Camiseta estampada', ['Azul NY,P', 'Preto,M'], none)).toMatchObject({ piecesPerUnit: 1, printMode: 'in_variation' });
  });
  it('kit: peças pela variação', () => {
    expect(inferListing('Kit 3 camisetas', ['Branco CR/Verde DG/Vermelho SM,G'], none)).toMatchObject({ piecesPerUnit: 3, printMode: 'in_variation' });
    expect(inferListing('Kit 3 camisetas', ['Bordô Preto Azul,G'], none)).toMatchObject({ piecesPerUnit: 3 });
  });
  it('personalizada', () => {
    expect(inferListing('Camiseta personalizada', ['Preto,G'], none).printMode).toBe('custom');
    expect(inferListing('Camiseta', ['Preto Personalizado,G'], none).printMode).toBe('custom');
  });
  it('lisa só quando o título diz', () => {
    expect(inferListing('Camiseta lisa algodão', ['Preto,G'], none).printMode).toBe('none');
    expect(inferListing('Camiseta Básica', ['Preto,G'], none).printMode).toBe('none');
    // Sem sigla e sem "lisa": pode ser estampa fixa. Nunca deduz lisa.
    expect(inferListing('Camiseta Rock', ['Preto,G'], none).printMode).toBeNull();
  });
});
