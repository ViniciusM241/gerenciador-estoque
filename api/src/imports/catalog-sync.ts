import type { Sequelize, Transaction } from 'sequelize';
import { exec, sql } from '../common/db.js';
import { normCode, normText } from '../common/text.js';
import { discoverCatalog, inferListing, type Discovery } from '../domain/discover.js';
import { parseVariation, type PrintMode } from '../domain/variation.js';
import type { ImportOptions, ImportRow } from './import.schema.js';
import { addAliases } from '../catalog/catalog-admin.js';

/**
 * Etapa da importação diária que monta o catálogo a partir da própria
 * planilha, antes de processar os pedidos:
 *  1. configura os anúncios novos (escolha feita na prévia ou dedução segura);
 *  2. cria cores, tamanhos, estampas e combinações que faltam (menos as
 *     desmarcadas na prévia); itens novos nascem com saldo zero;
 *  3. confirma a composição dos SKUs lidos sem ambiguidade.
 * Os pedidos processados em seguida já reservam as peças.
 */

type Section = 'colors' | 'sizes' | 'prints' | 'garments' | 'printItems';
type Selectable<T> = T & { selected: boolean };
/** linkedTo: cadastro existente ao qual esta grafia foi vinculada (não é criada). */
type Linkable<T> = Selectable<T> & { linkedTo: string | null };

export interface ListingSetup {
  productRef: string;
  title: string;
  skus: number;
  piecesPerUnit: number;
  /** Modo aplicado; null = ficou sem configuração (pendente na Composição). */
  printMode: PrintMode | null;
  suggestedMode: PrintMode | null;
  chosen: boolean;
  reason: string;
}

export interface CatalogSetup {
  listings: ListingSetup[];
  catalog: {
    colors: Linkable<Discovery['colors'][number]>[];
    sizes: Linkable<Discovery['sizes'][number]>[];
    prints: Linkable<Discovery['prints'][number]>[];
    garments: Selectable<Discovery['garments'][number]>[];
    printItems: Selectable<Discovery['printItems'][number]>[];
    unread: Discovery['unread'];
  };
  created: Record<Section, number>;
  /** Grafias vinculadas a cadastros existentes nesta importação. */
  linked: number;
  compositions: { confirmed: number; pending: number };
}

interface ListingRow {
  id: string;
  external_product_id: string;
  title: string;
  configured: boolean;
  garment_type_id: string | null;
  pieces_per_unit: number | null;
  print_mode: PrintMode | null;
  default_print_id: string | null;
  print_sequence: (string | null)[] | null;
}

interface CatalogRows {
  types: { id: string; name: string; is_default: boolean }[];
  colors: { id: string; name: string; name_norm: string }[];
  sizes: { id: string; code: string }[];
  prints: { id: string; code: string; code_norm: string; active: boolean }[];
  items: { id: string; kind: 'garment' | 'print'; garment_type_id: string | null; color_id: string | null; size_id: string | null; print_id: string | null }[];
  codes: { listing_id: string; code_norm: string; print_id: string }[];
}

async function loadCatalog(db: Sequelize, t: Transaction): Promise<CatalogRows> {
  return {
    types: await sql(db, 'SELECT id, name, is_default FROM garment_types WHERE merged_into_id IS NULL', [], t),
    // Cadastros migrados continuam sendo lidos, como apelidos do destino.
    colors: await sql(
      db,
      `SELECT COALESCE(tg.id, c.id) AS id, COALESCE(tg.name, c.name) AS name, c.name_norm
         FROM colors c LEFT JOIN colors tg ON tg.id = c.merged_into_id
        WHERE COALESCE(tg.active, c.active)`,
      [],
      t,
    ),
    sizes: await sql(db, 'SELECT COALESCE(merged_into_id, id) AS id, code FROM sizes', [], t),
    prints: await sql(
      db,
      `SELECT COALESCE(tg.id, p.id) AS id, p.code, p.code_norm, COALESCE(tg.active, p.active) AS active
         FROM prints p LEFT JOIN prints tg ON tg.id = p.merged_into_id`,
      [],
      t,
    ),
    items: await sql(db, 'SELECT id, kind, garment_type_id, color_id, size_id, print_id FROM stock_items WHERE active', [], t),
    codes: await sql(db, 'SELECT listing_id, code_norm, print_id FROM listing_print_codes', [], t),
  };
}

export async function syncCatalog(
  db: Sequelize,
  t: Transaction,
  rows: ImportRow[],
  listingIds: Map<string, string>,
  skuIds: Map<string, string>,
  skuNormFor: (r: ImportRow) => string,
  options: ImportOptions | undefined,
): Promise<CatalogSetup> {
  let cat = await loadCatalog(db, t);
  const defaultType = cat.types.find((x) => x.is_default)?.id ?? null;
  const ids = [...new Set(listingIds.values())];
  let listings = await sql<ListingRow>(db, 'SELECT * FROM listings WHERE id = ANY($1::uuid[])', [ids], t);

  // ---- 1. Anúncios novos ----
  const skusByListing = await sql<{ listing_id: string; variation_name: string }>(
    db,
    'SELECT listing_id, variation_name FROM skus WHERE listing_id = ANY($1::uuid[])',
    [ids],
    t,
  );
  const knownCodes = new Set([...cat.prints.map((p) => p.code_norm), ...cat.codes.map((c) => c.code_norm)]);
  const choices = new Map((options?.listings ?? []).map((c) => [c.productRef, c]));
  const setups: ListingSetup[] = [];
  const configure: { id: string; pieces: number; mode: string }[] = [];
  for (const l of listings.filter((x) => !x.configured)) {
    const variations = skusByListing.filter((s) => s.listing_id === l.id).map((s) => s.variation_name);
    const inferred = inferListing(l.title, variations, knownCodes);
    const choice = choices.get(l.external_product_id);
    const piecesPerUnit = choice?.piecesPerUnit ?? inferred.piecesPerUnit;
    const printMode = choice?.printMode ?? inferred.printMode;
    setups.push({
      productRef: l.external_product_id,
      title: l.title,
      skus: variations.length,
      piecesPerUnit,
      printMode: defaultType ? printMode : null,
      suggestedMode: inferred.printMode,
      chosen: !!choice,
      reason: defaultType ? inferred.reason : 'Cadastre um tipo de peça padrão',
    });
    if (printMode && defaultType) configure.push({ id: l.id, pieces: piecesPerUnit, mode: printMode });
  }
  if (configure.length) {
    await exec(
      db,
      `UPDATE listings l SET garment_type_id = $1, pieces_per_unit = u.pieces, print_mode = u.mode, configured = true
         FROM unnest($2::uuid[], $3::int[], $4::text[]) AS u(id, pieces, mode) WHERE l.id = u.id`,
      [defaultType, configure.map((c) => c.id), configure.map((c) => c.pieces), configure.map((c) => c.mode)],
      t,
    );
  }
  listings = await sql<ListingRow>(db, 'SELECT * FROM listings WHERE id = ANY($1::uuid[])', [ids], t);
  const listingById = new Map(listings.map((l) => [l.id, l]));

  // ---- 2. Cadastros ----
  const units = new Map<string, number>();
  for (const r of rows) {
    const id = skuIds.get(skuNormFor(r))!;
    units.set(id, (units.get(id) ?? 0) + r.qty);
  }
  const importSkus = await sql<{ id: string; listing_id: string; variation_name: string; composition_status: string }>(
    db,
    'SELECT id, listing_id, variation_name, composition_status FROM skus WHERE id = ANY($1::uuid[])',
    [[...units.keys()]],
    t,
  );
  const discovery = discoverCatalog(
    listings.map((l) => ({
      id: l.id,
      title: l.title,
      configured: l.configured,
      garmentTypeId: l.garment_type_id,
      piecesPerUnit: l.pieces_per_unit,
      printMode: l.print_mode,
      printCodes: cat.codes.filter((c) => c.listing_id === l.id).map((c) => ({ codeNorm: c.code_norm, printId: c.print_id })),
    })),
    importSkus.map((s) => ({ id: s.id, listingId: s.listing_id, variationName: s.variation_name, units: units.get(s.id) ?? 0 })),
    {
      defaultGarmentTypeId: defaultType,
      garmentTypes: cat.types,
      colors: cat.colors.map((c) => ({ id: c.id, name: c.name, nameNorm: c.name_norm })),
      sizes: cat.sizes,
      prints: cat.prints.map((p) => ({ id: p.id, code: p.code, codeNorm: p.code_norm })),
      items: cat.items.map((i) => ({ kind: i.kind, garmentTypeId: i.garment_type_id, colorId: i.color_id, sizeId: i.size_id, printId: i.print_id })),
    },
  );

  // Sem escolha na prévia: siglas só com dígitos ficam de fora (próprias do anúncio).
  const ex = options?.exclude;
  const off = {
    colors: new Set(ex?.colors ?? []),
    sizes: new Set((ex?.sizes ?? []).map(normCode)),
    prints: new Set(ex ? ex.prints.map(normCode) : discovery.prints.filter((p) => p.numeric).map((p) => p.code)),
    garments: new Set(ex?.garments ?? []),
    printItems: new Set((ex?.printItems ?? []).map(normCode)),
  };
  // Vínculos: a grafia nova é um cadastro existente; vira apelido dele em vez de cadastro novo.
  const link = {
    colors: new Map((options?.links?.colors ?? []).map((l) => [normText(l.key), l.targetId])),
    sizes: new Map((options?.links?.sizes ?? []).map((l) => [normCode(l.key), l.targetId])),
    prints: new Map((options?.links?.prints ?? []).map((l) => [normCode(l.key), l.targetId])),
  };
  const linkable = <T,>(x: T, key: string, map: Map<string, string>, excluded: Set<string>) => {
    const linkedTo = map.get(key) ?? null;
    return { ...x, linkedTo, selected: !linkedTo && !excluded.has(key) };
  };
  const colors = discovery.colors.map((c) => linkable(c, c.key, link.colors, off.colors));
  const sizes = discovery.sizes.map((s) => linkable(s, s.code, link.sizes, off.sizes));
  const prints = discovery.prints.map((p) => linkable(p, p.code, link.prints, off.prints));
  // Disponível = criado agora ou vinculado a um existente.
  const usable = <T extends { selected: boolean; linkedTo: string | null }>(list: T[], key: (x: T) => string) =>
    new Set(list.filter((x) => x.selected || x.linkedTo).map(key));
  const colorOk = usable(colors, (c) => c.key);
  const sizeOk = usable(sizes, (s) => s.code);
  const printOk = usable(prints, (p) => p.code);
  let linked = 0;
  linked += await addAliases(db, t, 'colors', colors.filter((c) => c.linkedTo).map((c) => ({ text: c.name, targetId: c.linkedTo! })));
  linked += await addAliases(db, t, 'sizes', sizes.filter((s) => s.linkedTo).map((s) => ({ text: s.code, targetId: s.linkedTo! })));
  linked += await addAliases(db, t, 'prints', prints.filter((p) => p.linkedTo).map((p) => ({ text: p.code, targetId: p.linkedTo! })));
  const garments = discovery.garments.map((g) => ({
    ...g,
    selected: !off.garments.has(g.key) && (!g.needsColor || colorOk.has(g.colorKey)) && (!g.needsSize || sizeOk.has(g.sizeCode)),
  }));
  const printItems = discovery.printItems.map((p) => ({
    ...p,
    selected: !off.printItems.has(p.code) && (!p.needsPrint || printOk.has(p.code)),
  }));

  const pick = <T extends { selected: boolean }>(list: T[]) => list.filter((x) => x.selected);
  const created: Record<Section, number> = { colors: 0, sizes: 0, prints: 0, garments: 0, printItems: 0 };
  const newColors = pick(colors);
  created.colors = (
    await sql(
      db,
      `INSERT INTO colors (name, name_norm) SELECT * FROM unnest($1::text[], $2::text[])
       ON CONFLICT (name_norm) DO NOTHING RETURNING id`,
      [newColors.map((c) => c.name), newColors.map((c) => normText(c.name))],
      t,
    )
  ).length;
  created.sizes = (
    await sql(
      db,
      `INSERT INTO sizes (code, sort_order)
       SELECT code, (SELECT COALESCE(max(sort_order), 0) FROM sizes) + 10 * ord::int
         FROM unnest($1::text[]) WITH ORDINALITY AS u(code, ord)
       ON CONFLICT (code) DO NOTHING RETURNING id`,
      [pick(sizes).map((s) => s.code)],
      t,
    )
  ).length;
  const newPrints = pick(prints);
  created.prints = (
    await sql(
      db,
      `INSERT INTO prints (name, code, code_norm) SELECT u.c, u.c, u.c FROM unnest($1::text[]) AS u(c)
       ON CONFLICT (code_norm) DO NOTHING RETURNING id`,
      [newPrints.map((p) => p.code)],
      t,
    )
  ).length;
  const newGarments = pick(garments);
  created.garments = (
    await sql(
      db,
      `INSERT INTO stock_items (kind, garment_type_id, color_id, size_id)
       SELECT 'garment', u.type_id, COALESCE(c.merged_into_id, c.id), COALESCE(s.merged_into_id, s.id)
         FROM unnest($1::uuid[], $2::text[], $3::text[]) AS u(type_id, color, size)
         JOIN colors c ON c.name_norm = u.color
         JOIN sizes s ON s.code = u.size
       ON CONFLICT (garment_type_id, color_id, size_id) WHERE kind = 'garment' DO NOTHING
       RETURNING id`,
      [newGarments.map((g) => g.garmentTypeId), newGarments.map((g) => g.colorKey), newGarments.map((g) => g.sizeCode)],
      t,
    )
  ).length;
  created.printItems = (
    await sql(
      db,
      `INSERT INTO stock_items (kind, print_id)
       SELECT DISTINCT 'print', COALESCE(p.merged_into_id, p.id) FROM prints p WHERE p.code_norm = ANY($1::text[])
       ON CONFLICT (print_id) WHERE kind = 'print' DO NOTHING RETURNING id`,
      [pick(printItems).map((p) => p.code)],
      t,
    )
  ).length;

  // ---- 3. Composições sem ambiguidade ----
  cat = await loadCatalog(db, t);
  let confirmed = 0;
  let pending = 0;
  const comp = { sku: [] as string[], pos: [] as number[], garment: [] as string[], print: [] as (string | null)[], custom: [] as boolean[] };
  const confirmedIds: string[] = [];
  for (const s of importSkus.filter((x) => x.composition_status === 'pending')) {
    const l = listingById.get(s.listing_id)!;
    const components = l.configured ? compose(l, s.variation_name, cat) : null;
    if (!components) {
      pending++;
      continue;
    }
    components.forEach((c, i) => {
      comp.sku.push(s.id);
      comp.pos.push(i + 1);
      comp.garment.push(c.garment);
      comp.print.push(c.print);
      comp.custom.push(c.custom);
    });
    confirmedIds.push(s.id);
    confirmed++;
  }
  if (confirmedIds.length) {
    await exec(
      db,
      `INSERT INTO sku_components (sku_id, position, garment_item_id, print_item_id, requires_custom_print)
       SELECT * FROM unnest($1::uuid[], $2::int[], $3::uuid[], $4::uuid[], $5::boolean[])`,
      [comp.sku, comp.pos, comp.garment, comp.print, comp.custom],
      t,
    );
    await exec(db, `UPDATE skus SET composition_status = 'confirmed' WHERE id = ANY($1::uuid[])`, [confirmedIds], t);
  }

  return {
    listings: setups,
    catalog: { colors, sizes, prints, garments, printItems, unread: discovery.unread },
    created,
    linked,
    compositions: { confirmed, pending },
  };
}

/** Mesma regra da tela de Composição: só resolve quando a leitura não tem nenhum problema. */
function compose(l: ListingRow, variation: string, cat: CatalogRows): { garment: string; print: string | null; custom: boolean }[] | null {
  const parse = parseVariation(
    {
      piecesPerUnit: l.pieces_per_unit ?? 1,
      printMode: l.print_mode ?? 'none',
      defaultPrintId: l.default_print_id,
      printSequence: l.print_sequence,
      printCodes: cat.codes.filter((c) => c.listing_id === l.id).map((c) => ({ codeNorm: c.code_norm, printId: c.print_id })),
    },
    variation,
    {
      colors: cat.colors.map((c) => ({ id: c.id, name: c.name, nameNorm: c.name_norm })),
      sizes: cat.sizes,
      prints: cat.prints.filter((p) => p.active).map((p) => ({ id: p.id, code: p.code, codeNorm: p.code_norm })),
    },
  );
  if (!parse.ok || !parse.sizeId) return null;
  const out: { garment: string; print: string | null; custom: boolean }[] = [];
  for (const p of parse.pieces) {
    const garment = cat.items.find(
      (i) => i.kind === 'garment' && i.garment_type_id === l.garment_type_id && i.color_id === p.colorId && i.size_id === parse.sizeId,
    );
    if (!garment) return null;
    let print: string | null = null;
    if (p.print === 'defined') {
      const item = cat.items.find((i) => i.kind === 'print' && i.print_id === p.printId);
      if (!item) return null;
      print = item.id;
    }
    out.push({ garment: garment.id, print, custom: p.print === 'awaiting_customer' });
  }
  return out;
}
