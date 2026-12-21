import type { Sequelize, Transaction } from 'sequelize';
import { exec, lockOrdersGlobally, sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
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
      const clash = await sql<{ purchase_id: string }>(
        db,
        `SELECT a.purchase_id FROM purchase_items a JOIN purchase_items b ON b.purchase_id = a.purchase_id
          WHERE a.item_id = $1 AND b.item_id = $2 LIMIT 1`,
        [src, tgt],
        t,
      );
      if (clash.length) {
        businessError('Uma mesma compra tem o item de origem e o de destino: receba ou cancele essa compra antes de migrar');
      }
      const moved = await sql<{ id: string; open: number }>(
        db,
        `UPDATE purchase_items SET item_id = $2 WHERE item_id = $1
         RETURNING id, (qty_ordered - qty_received - qty_cancelled)::int AS open`,
        [src, tgt],
        t,
      );
      let incomingLeft = b.incoming;
      for (const pi of moved) {
        const q = Math.min(pi.open, incomingLeft);
        if (q > 0) move('deltaIncoming', q, { purchaseItemId: pi.id });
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

    // Itens antigos: os sem nenhuma movimentação somem; os demais ficam inativos (histórico).
    const srcIds = pairs.map((p) => p.src);
    await exec(db, `UPDATE stock_items SET active = false WHERE id = ANY($1::uuid[])`, [srcIds], t);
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
