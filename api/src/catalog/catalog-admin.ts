import type { Sequelize, Transaction } from 'sequelize';
import { exec, lockOrdersGlobally, sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { normCode, normText } from '../common/text.js';
import { MovementBatch } from '../stock/ledger.js';

/**
 * Exclusão e migração de cadastros (cor, tamanho, tipo de peça, estampa).
 *
 * Exclusão: só de cadastro sem nenhum histórico (itens sem movimentação e sem
 * uso em composições, pedidos, compras ou anúncios). Os itens de estoque dele,
 * todos com saldo zero, são apagados junto.
 *
 * Migração: tudo passa para o cadastro de destino, sem reescrever o passado:
 * - saldos viram novas movimentações (saída no item antigo, entrada no novo);
 *   peças reservadas são liberadas no antigo e reservadas no novo, uma a uma;
 * - composições, peças de pedido, compras, peças prontas e anúncios passam a
 *   apontar para o item/cadastro de destino;
 * - o cadastro antigo fica oculto (merged_into_id) e vira apelido: a importação
 *   lê "ADULTO G" como o tamanho de destino e não o cria de novo.
 */

export const CATALOG_KINDS = ['colors', 'sizes', 'garment-types', 'prints'] as const;
export type CatalogKind = (typeof CATALOG_KINDS)[number];

interface KindInfo {
  table: string;
  column: 'color_id' | 'size_id' | 'garment_type_id' | 'print_id';
  itemKind: 'garment' | 'print';
  label: string;
  nameExpr: string;
}

const KINDS: Record<CatalogKind, KindInfo> = {
  colors: { table: 'colors', column: 'color_id', itemKind: 'garment', label: 'Cor', nameExpr: 'name' },
  sizes: { table: 'sizes', column: 'size_id', itemKind: 'garment', label: 'Tamanho', nameExpr: 'code' },
  'garment-types': { table: 'garment_types', column: 'garment_type_id', itemKind: 'garment', label: 'Tipo de peça', nameExpr: 'name' },
  prints: { table: 'prints', column: 'print_id', itemKind: 'print', label: 'Estampa', nameExpr: "code || ' · ' || name" },
};

const GARMENT_COLUMNS = ['garment_type_id', 'color_id', 'size_id'] as const;

export interface CatalogUsage {
  name: string;
  items: number;
  onHand: number;
  reserved: number;
  incoming: number;
  movements: number;
  skus: number;
  orderPieces: number;
  purchaseItems: number;
  finishedPieces: number;
  listings: number;
  aliases: number;
  isDefault: boolean;
  deletable: boolean;
  /** Por que não pode excluir, em português. */
  blockers: string[];
}

async function loadRow(db: Sequelize, k: KindInfo, id: string, t?: Transaction, lock = false) {
  const [row] = await sql<{ id: string; name: string; merged_into_id: string | null; is_default?: boolean }>(
    db,
    `SELECT id, ${k.nameExpr} AS name, merged_into_id${k.table === 'garment_types' ? ', is_default' : ''}
       FROM ${k.table} WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [id],
    t,
  );
  return row ?? notFound(k.label);
}

export async function catalogUsage(db: Sequelize, kind: CatalogKind, id: string, t?: Transaction): Promise<CatalogUsage> {
  const k = KINDS[kind];
  const row = await loadRow(db, k, id, t);
  const [u] = await sql<Record<string, string | number>>(
    db,
    `WITH items AS (SELECT id FROM stock_items WHERE ${k.column} = $1)
     SELECT
       (SELECT count(*) FROM items)::int AS items,
       (SELECT COALESCE(sum(on_hand), 0) FROM stock_balances WHERE item_id IN (SELECT id FROM items))::int AS on_hand,
       (SELECT COALESCE(sum(reserved), 0) FROM stock_balances WHERE item_id IN (SELECT id FROM items))::int AS reserved,
       (SELECT COALESCE(sum(incoming), 0) FROM stock_balances WHERE item_id IN (SELECT id FROM items))::int AS incoming,
       (SELECT count(*) FROM stock_movements WHERE item_id IN (SELECT id FROM items))::int AS movements,
       (SELECT count(DISTINCT sku_id) FROM sku_components
         WHERE garment_item_id IN (SELECT id FROM items) OR print_item_id IN (SELECT id FROM items))::int AS skus,
       (SELECT count(*) FROM order_pieces
         WHERE garment_item_id IN (SELECT id FROM items) OR print_item_id IN (SELECT id FROM items))::int AS order_pieces,
       (SELECT count(*) FROM purchase_items WHERE item_id IN (SELECT id FROM items))::int AS purchase_items,
       (SELECT count(*) FROM finished_pieces
         WHERE garment_item_id IN (SELECT id FROM items) OR print_item_id IN (SELECT id FROM items))::int AS finished_pieces,
       ${
         kind === 'garment-types'
           ? '(SELECT count(*) FROM listings WHERE garment_type_id = $1)::int'
           : kind === 'prints'
             ? `((SELECT count(*) FROM listings WHERE default_print_id = $1 OR $1 = ANY(print_sequence))
                 + (SELECT count(*) FROM listing_print_codes WHERE print_id = $1))::int`
             : '0'
       } AS listings,
       (SELECT count(*) FROM ${k.table} WHERE merged_into_id = $1)::int AS aliases`,
    [id],
    t,
  );
  const n = (key: string) => Number(u[key]);
  const usage: CatalogUsage = {
    name: row.name,
    items: n('items'),
    onHand: n('on_hand'),
    reserved: n('reserved'),
    incoming: n('incoming'),
    movements: n('movements'),
    skus: n('skus'),
    orderPieces: n('order_pieces'),
    purchaseItems: n('purchase_items'),
    finishedPieces: n('finished_pieces'),
    listings: n('listings'),
    aliases: n('aliases'),
    isDefault: !!row.is_default,
    deletable: false,
    blockers: [],
  };
  const b = usage.blockers;
  if (row.merged_into_id) b.push('Já foi migrado para outro cadastro');
  if (usage.isDefault) b.push('É o tipo padrão: defina outro tipo como padrão antes');
  if (usage.movements) b.push(`${usage.movements} movimentação(ões) de estoque`);
  if (usage.skus) b.push(`${usage.skus} SKU(s) com composição`);
  if (usage.orderPieces) b.push(`${usage.orderPieces} peça(s) de pedido`);
  if (usage.purchaseItems) b.push(`${usage.purchaseItems} item(ns) de compra`);
  if (usage.finishedPieces) b.push(`${usage.finishedPieces} peça(s) pronta(s)`);
  if (usage.listings) b.push(`${usage.listings} uso(s) em anúncios`);
  if (usage.aliases) b.push(`${usage.aliases} cadastro(s) migrado(s) para este`);
  usage.deletable = b.length === 0;
  return usage;
}

export async function deleteCatalogEntry(db: Sequelize, kind: CatalogKind, id: string) {
  const k = KINDS[kind];
  return db.transaction(async (t) => {
    await lockOrdersGlobally(db, t);
    await loadRow(db, k, id, t, true);
    const usage = await catalogUsage(db, kind, id, t);
    if (!usage.deletable) {
      businessError(`Não dá para excluir “${usage.name}”: ${usage.blockers.join('; ')}. Use “Migrar” para passar tudo a outro cadastro.`);
    }
    await exec(db, `DELETE FROM stock_balances WHERE item_id IN (SELECT id FROM stock_items WHERE ${k.column} = $1)`, [id], t);
    await exec(db, `DELETE FROM stock_items WHERE ${k.column} = $1`, [id], t);
    await exec(db, `DELETE FROM ${k.table} WHERE id = $1`, [id], t);
    return { deleted: usage.name, items: usage.items };
  });
}

export interface MergeResult {
  source: string;
  target: string;
  items: number;
  onHand: number;
  reserved: number;
  incoming: number;
  movements: number;
}

export async function mergeCatalogEntry(db: Sequelize, kind: CatalogKind, sourceId: string, targetId: string, userId: string | null): Promise<MergeResult> {
  const k = KINDS[kind];
  if (sourceId === targetId) businessError('Escolha um destino diferente da origem');
  return db.transaction(async (t) => {
    await lockOrdersGlobally(db, t);
    const [first, second] = [sourceId, targetId].sort();
    await loadRow(db, k, first, t, true);
    await loadRow(db, k, second, t, true);
    const source = await loadRow(db, k, sourceId, t);
    const target = await loadRow(db, k, targetId, t);
    if (source.merged_into_id) businessError(`“${source.name}” já foi migrado`);
    if (target.merged_into_id) businessError(`“${target.name}” já foi migrado; escolha outro destino`);
    if (source.is_default) businessError('O tipo padrão não pode ser migrado: defina outro tipo como padrão antes');
    const reason = `Migração de ${k.label.toLowerCase()}: ${source.name} → ${target.name}`;

    // 1. Item de destino para cada item de origem (criado com saldo zero se faltar).
    let pairs: { src: string; tgt: string }[];
    if (k.itemKind === 'garment') {
      const cols = GARMENT_COLUMNS.map((c) => (c === k.column ? '$2::uuid' : c)).join(', ');
      await exec(
        db,
        `INSERT INTO stock_items (kind, garment_type_id, color_id, size_id, min_qty, unit_cost)
         SELECT 'garment', ${cols}, min_qty, unit_cost FROM stock_items WHERE kind = 'garment' AND ${k.column} = $1
         ON CONFLICT (garment_type_id, color_id, size_id) WHERE kind = 'garment' DO NOTHING`,
        [sourceId, targetId],
        t,
      );
      const join = GARMENT_COLUMNS.map((c) => (c === k.column ? `tg.${c} = $2` : `tg.${c} = s.${c}`)).join(' AND ');
      pairs = await sql(
        db,
        `SELECT s.id AS src, tg.id AS tgt FROM stock_items s
           JOIN stock_items tg ON tg.kind = 'garment' AND ${join}
          WHERE s.kind = 'garment' AND s.${k.column} = $1 ORDER BY s.id`,
        [sourceId, targetId],
        t,
      );
    } else {
      await exec(
        db,
        `INSERT INTO stock_items (kind, print_id, min_qty, unit_cost)
         SELECT 'print', $2, min_qty, unit_cost FROM stock_items WHERE kind = 'print' AND print_id = $1
         ON CONFLICT (print_id) WHERE kind = 'print' DO NOTHING`,
        [sourceId, targetId],
        t,
      );
      pairs = await sql(
        db,
        `SELECT s.id AS src, tg.id AS tgt FROM stock_items s JOIN stock_items tg ON tg.kind = 'print' AND tg.print_id = $2
          WHERE s.kind = 'print' AND s.print_id = $1`,
        [sourceId, targetId],
        t,
      );
    }

    // 2. Saldos e referências, item a item.
    const totals = { onHand: 0, reserved: 0, incoming: 0 };
    const batch = new MovementBatch(db, t, userId);
    const allIds = [...new Set(pairs.flatMap((p) => [p.src, p.tgt]))].sort();
    const balances = await sql<{ item_id: string; on_hand: number; reserved: number; incoming: number }>(
      db,
      'SELECT item_id, on_hand, reserved, incoming FROM stock_balances WHERE item_id = ANY($1::uuid[]) ORDER BY item_id FOR UPDATE',
      [allIds],
      t,
    );
    const bal = new Map(balances.map((b) => [b.item_id, b]));
    for (const { src, tgt } of pairs) {
      const b = bal.get(src)!;
      const move = (field: 'deltaOnHand' | 'deltaReserved' | 'deltaIncoming', qty: number, extra: { purchaseItemId?: string } = {}) => {
        if (!qty) return;
        batch.add({ itemId: src, type: 'adjustment', [field]: -qty, reason, ...extra });
        batch.add({ itemId: tgt, type: 'adjustment', [field]: qty, reason, ...extra });
      };

      // Reservas: peça a peça, para o histórico de cada pedido continuar legível.
      const pieces = await sql<{ id: string }>(
        db,
        `SELECT id FROM order_pieces WHERE state = 'reserved' AND (garment_item_id = $1 OR print_item_id = $1) ORDER BY id`,
        [src],
        t,
      );
      for (const p of pieces) {
        batch.add({ itemId: src, type: 'release', deltaReserved: -1, orderPieceId: p.id, reason });
        batch.add({ itemId: tgt, type: 'reserve', deltaReserved: 1, orderPieceId: p.id, reason });
      }
      move('deltaReserved', b.reserved - pieces.length);

      move('deltaOnHand', b.on_hand);

      // Compras: o item da compra passa para o destino, com o que ainda está a caminho.
      // Se a mesma compra já tem o destino, as duas linhas são somadas na do destino.
      const lines = await sql<{
        id: string;
        open: number;
        tgt_line: string | null;
        qty_ordered: number;
        qty_received: number;
        qty_cancelled: number;
        has_movements: boolean;
      }>(
        db,
        `SELECT a.id, GREATEST(0, a.qty_ordered - a.qty_received - a.qty_cancelled)::int AS open, b.id AS tgt_line,
                a.qty_ordered, a.qty_received, a.qty_cancelled,
                EXISTS (SELECT 1 FROM stock_movements m WHERE m.purchase_item_id = a.id) AS has_movements
           FROM purchase_items a
           LEFT JOIN purchase_items b ON b.purchase_id = a.purchase_id AND b.item_id = $2 AND b.merged_into_id IS NULL
          WHERE a.item_id = $1 AND a.merged_into_id IS NULL
          ORDER BY a.id`,
        [src, tgt],
        t,
      );
      let incomingLeft = b.incoming;
      for (const pi of lines) {
        let lineId = pi.id;
        if (!pi.tgt_line) {
          await exec(db, 'UPDATE purchase_items SET item_id = $2 WHERE id = $1', [pi.id, tgt], t);
        } else {
          lineId = pi.tgt_line;
          // Soma na linha do destino; o cancelado nunca passa do que faltava receber.
          await exec(
            db,
            `UPDATE purchase_items SET
                qty_ordered = qty_ordered + $2,
                qty_received = qty_received + $3,
                qty_cancelled = LEAST(qty_cancelled + $4, GREATEST(0, qty_ordered + $2 - qty_received - $3))
              WHERE id = $1`,
            [pi.tgt_line, pi.qty_ordered, pi.qty_received, pi.qty_cancelled],
            t,
          );
          if (pi.has_movements) {
            // Fica zerada, só para as movimentações antigas continuarem apontando para algo.
            await exec(
              db,
              'UPDATE purchase_items SET qty_ordered = 0, qty_received = 0, qty_cancelled = 0, merged_into_id = $2 WHERE id = $1',
              [pi.id, pi.tgt_line],
              t,
            );
          } else {
            await exec(db, 'DELETE FROM purchase_items WHERE id = $1', [pi.id], t);
          }
        }
        const q = Math.min(pi.open, incomingLeft);
        if (q > 0) move('deltaIncoming', q, { purchaseItemId: lineId });
        incomingLeft -= Math.max(q, 0);
      }
      move('deltaIncoming', incomingLeft);

      totals.onHand += b.on_hand;
      totals.reserved += b.reserved;
      totals.incoming += b.incoming;
    }
    const movements = await batch.flush();

    for (const { src, tgt } of pairs) {
      for (const [table, col] of [
        ['order_pieces', 'garment_item_id'],
        ['order_pieces', 'print_item_id'],
        ['sku_components', 'garment_item_id'],
        ['sku_components', 'print_item_id'],
        ['finished_pieces', 'garment_item_id'],
        ['finished_pieces', 'print_item_id'],
      ] as const) {
        await exec(db, `UPDATE ${table} SET ${col} = $2 WHERE ${col} = $1`, [src, tgt], t);
      }
    }

    // Itens antigos: os sem nenhuma movimentação somem; os demais ficam inativos e
    // apontam para o destino, que passa a responder pelo histórico deles (e dos já migrados para eles).
    const srcIds = pairs.map((p) => p.src);
    for (const { src, tgt } of pairs) {
      await exec(db, 'UPDATE stock_items SET merged_into_id = $2 WHERE merged_into_id = $1', [src, tgt], t);
      await exec(db, 'UPDATE stock_items SET merged_into_id = $2, active = false WHERE id = $1', [src, tgt], t);
    }
    const unused = `SELECT id FROM stock_items si WHERE si.id = ANY($1::uuid[])
                      AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.item_id = si.id)`;
    await exec(db, `DELETE FROM stock_balances WHERE item_id IN (${unused})`, [srcIds], t);
    await exec(db, `DELETE FROM stock_items WHERE id IN (${unused})`, [srcIds], t);

    // 3. Referências fora dos itens de estoque.
    if (kind === 'sizes') {
      await exec(db, `UPDATE skus SET size_code = (SELECT code FROM sizes WHERE id = $2) WHERE size_code = (SELECT code FROM sizes WHERE id = $1)`, [sourceId, targetId], t);
    }
    if (kind === 'garment-types') {
      await exec(db, 'UPDATE listings SET garment_type_id = $2 WHERE garment_type_id = $1', [sourceId, targetId], t);
    }
    if (kind === 'prints') {
      await exec(db, 'UPDATE listings SET default_print_id = $2 WHERE default_print_id = $1', [sourceId, targetId], t);
      await exec(db, 'UPDATE listings SET print_sequence = array_replace(print_sequence, $1::uuid, $2::uuid) WHERE $1 = ANY(print_sequence)', [sourceId, targetId], t);
      await exec(db, 'UPDATE listing_print_codes SET print_id = $2 WHERE print_id = $1', [sourceId, targetId], t);
    }

    // 4. Origem vira apelido do destino (e os apelidos dela também).
    await exec(db, `UPDATE ${k.table} SET merged_into_id = $2 WHERE merged_into_id = $1`, [sourceId, targetId], t);
    const deactivate = kind === 'colors' || kind === 'prints' ? ', active = false' : '';
    await exec(db, `UPDATE ${k.table} SET merged_into_id = $2${deactivate} WHERE id = $1`, [sourceId, targetId], t);

    const [left] = await sql<{ n: number }>(
      db,
      `SELECT count(*)::int AS n FROM stock_balances b JOIN stock_items si ON si.id = b.item_id
        WHERE si.${k.column} = $1 AND (b.on_hand <> 0 OR b.reserved <> 0 OR b.incoming <> 0)`,
      [sourceId],
      t,
    );
    if (left.n > 0) throw new Error('Migração deixou saldo na origem');

    return { source: source.name, target: target.name, items: pairs.length, ...totals, movements };
  });
}

// ---- Outras grafias (vínculos) ----

/**
 * Cadastros que aceitam outras grafias. Uma grafia é uma linha oculta
 * (merged_into_id = destino, sem itens de estoque): a importação lê
 * "Off-white" como "Off white", do mesmo jeito que lê um cadastro migrado.
 */
export const ALIAS_KINDS = ['colors', 'sizes', 'prints'] as const;
export type AliasKind = (typeof ALIAS_KINDS)[number];

const ALIAS_SQL: Record<AliasKind, { norm: (s: string) => string; column: string; insert: string }> = {
  colors: {
    norm: normText,
    column: 'name_norm',
    insert: `INSERT INTO colors (name, name_norm, active, merged_into_id)
             SELECT u.text, u.norm, false, u.target FROM unnest($1::text[], $2::text[], $3::uuid[]) AS u(text, norm, target)
             ON CONFLICT (name_norm) DO NOTHING RETURNING id`,
  },
  sizes: {
    norm: normCode,
    column: 'code',
    insert: `INSERT INTO sizes (code, sort_order, merged_into_id)
             SELECT u.norm, 0, u.target FROM unnest($1::text[], $2::text[], $3::uuid[]) AS u(text, norm, target)
             ON CONFLICT (code) DO NOTHING RETURNING id`,
  },
  prints: {
    norm: normCode,
    column: 'code_norm',
    insert: `INSERT INTO prints (name, code, code_norm, active, merged_into_id)
             SELECT u.text, u.text, u.norm, false, u.target FROM unnest($1::text[], $2::text[], $3::uuid[]) AS u(text, norm, target)
             ON CONFLICT (code_norm) DO NOTHING RETURNING id`,
  },
};

export function aliasKind(kind: string): AliasKind {
  if (!(ALIAS_KINDS as readonly string[]).includes(kind)) businessError('Este cadastro não aceita outras grafias');
  return kind as AliasKind;
}

/** Cria grafias (já existentes são ignoradas). Os destinos precisam ser cadastros ativos, não migrados. */
export async function addAliases(db: Sequelize, t: Transaction, kind: AliasKind, entries: { text: string; targetId: string }[]): Promise<number> {
  if (entries.length === 0) return 0;
  const k = KINDS[kind];
  const a = ALIAS_SQL[kind];
  const targets = [...new Set(entries.map((e) => e.targetId))];
  const live = await sql<{ id: string }>(db, `SELECT id FROM ${k.table} WHERE id = ANY($1::uuid[]) AND merged_into_id IS NULL`, [targets], t);
  if (live.length !== targets.length) businessError(`${k.label} de destino inexistente ou já migrad${kind === 'sizes' ? 'o' : 'a'}`);
  const rows = await sql(db, a.insert, [entries.map((e) => e.text.trim()), entries.map((e) => a.norm(e.text)), entries.map((e) => e.targetId)], t);
  return rows.length;
}

/** Vincula uma grafia a um cadastro. Recusa texto que já é um cadastro ou grafia de outro. */
export async function addAlias(db: Sequelize, kind: AliasKind, targetId: string, text: string) {
  const k = KINDS[kind];
  const a = ALIAS_SQL[kind];
  return db.transaction(async (t) => {
    const target = await loadRow(db, k, targetId, t, true);
    if (target.merged_into_id) businessError(`“${target.name}” já foi migrado; escolha outro cadastro`);
    const [existing] = await sql<{ id: string; merged_into_id: string | null; name: string }>(
      db,
      `SELECT id, merged_into_id, ${k.nameExpr} AS name FROM ${k.table} WHERE ${a.column} = $1`,
      [a.norm(text)],
      t,
    );
    if (existing?.id === targetId) businessError(`“${text.trim()}” já é a grafia principal deste cadastro`);
    if (existing?.merged_into_id === targetId) businessError(`“${text.trim()}” já está vinculado a “${target.name}”`);
    if (existing?.merged_into_id) businessError(`“${text.trim()}” já está vinculado a outro cadastro`);
    if (existing) businessError(`“${existing.name}” já é um cadastro: use “Migrar” nele para passar tudo para “${target.name}”`);
    await addAliases(db, t, kind, [{ text, targetId }]);
    return { alias: a.norm(text), target: target.name };
  });
}

/** Desfaz um vínculo. Só para grafias puras: cadastro migrado (com histórico) continua. */
export async function removeAlias(db: Sequelize, kind: AliasKind, aliasId: string) {
  const k = KINDS[kind];
  return db.transaction(async (t) => {
    const row = await loadRow(db, k, aliasId, t, true);
    if (!row.merged_into_id) businessError('Não é uma grafia vinculada');
    const [{ n }] = await sql<{ n: number }>(db, `SELECT count(*)::int AS n FROM stock_items WHERE ${k.column} = $1`, [aliasId], t);
    if (n > 0) businessError(`“${row.name}” foi migrado com histórico de estoque e não pode ser desvinculado`);
    await exec(db, `UPDATE ${k.table} SET merged_into_id = $2 WHERE merged_into_id = $1`, [aliasId, row.merged_into_id], t);
    await exec(db, `DELETE FROM ${k.table} WHERE id = $1`, [aliasId], t);
    return { removed: row.name };
  });
}
