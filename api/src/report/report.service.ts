import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize } from 'sequelize';
import { sql } from '../common/db.js';
import { OrdersService, packBlockers, type PieceView } from '../orders/orders.service.js';

interface Candidate {
  id: string;
  external_id: string;
  ship_by: string | null;
  ordered_at: string;
  status: string;
  external_status: string;
  is_historical: boolean;
  packed_at: string | null;
  has_tracking: boolean;
  batch_name: string | null;
}

export interface AllocationOrder {
  id: string;
  shipBy: number | null;
  orderedAt: number;
  needs: Map<string, number>;
}

/**
 * Alocação virtual (seção 9): percorre os pedidos por ship_by e ordered_at e
 * consome o on_hand. Um pedido só entra se TODAS as camisetas estiverem cobertas.
 * Estampas não entram: o estoque delas é só controle interno e não segura pedidos.
 */
export function allocate(orders: AllocationOrder[], onHand: Map<string, number>) {
  const remaining = new Map([...onHand].map(([k, v]) => [k, Math.max(0, v)]));
  const sorted = [...orders].sort(
    (a, b) => (a.shipBy ?? Infinity) - (b.shipBy ?? Infinity) || a.orderedAt - b.orderedAt || (a.id < b.id ? -1 : 1),
  );
  const ready: string[] = [];
  const waiting: { id: string; missing: { itemId: string; need: number; available: number }[] }[] = [];
  for (const o of sorted) {
    const missing = [...o.needs]
      .filter(([item, n]) => (remaining.get(item) ?? 0) < n)
      .map(([itemId, need]) => ({ itemId, need, available: remaining.get(itemId) ?? 0 }));
    if (missing.length === 0) {
      for (const [item, n] of o.needs) remaining.set(item, (remaining.get(item) ?? 0) - n);
      ready.push(o.id);
    } else {
      waiting.push({ id: o.id, missing });
    }
  }
  return { ready, waiting };
}

@Injectable()
export class ReportService {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly orders: OrdersService,
  ) {}

  async build() {
    const seq = this.sequelize;
    const effect = `NOT o.is_historical AND o.status NOT IN ('unknown', 'cancelled')`;

    const [
      pendingSkus,
      unconfiguredListings,
      unknownStatuses,
      openReturns,
      qtyDivergences,
      negativeStock,
      balanceMismatches,
      invalidTracking,
      customer,
      buyItems,
      customPrints,
      lastImport,
      settings,
      finishedSuggestions,
    ] = await Promise.all([
      sql<{ count: number; lines: number }>(
        seq,
        `SELECT count(DISTINCT ol.sku_id)::int AS count, count(*)::int AS lines
           FROM order_lines ol JOIN orders o ON o.id = ol.order_id WHERE ol.status = 'pending' AND ${effect}`,
      ),
      sql<{ count: number }>(
        seq,
        `SELECT count(DISTINCT l.id)::int AS count
           FROM listings l JOIN skus s ON s.listing_id = l.id JOIN order_lines ol ON ol.sku_id = s.id
           JOIN orders o ON o.id = ol.order_id
          WHERE NOT l.configured AND ol.status = 'pending' AND ${effect}`,
      ),
      sql<{ external_status: string; orders: number }>(
        seq,
        `SELECT external_status, count(*)::int AS orders FROM orders WHERE status = 'unknown'
          GROUP BY external_status ORDER BY orders DESC`,
      ),
      sql<{ count: number }>(seq, `SELECT count(*)::int AS count FROM return_reviews WHERE resolution IS NULL`),
      sql(
        seq,
        `SELECT o.id AS order_id, o.external_id, ol.qty, ol.reported_qty, s.variation_name
           FROM order_lines ol JOIN orders o ON o.id = ol.order_id JOIN skus s ON s.id = ol.sku_id
          WHERE ol.status = 'expanded' AND ol.qty <> ol.reported_qty AND o.status <> 'cancelled'`,
      ),
      sql(seq, `SELECT id, label, on_hand FROM v_stock_items WHERE on_hand < 0 AND kind = 'garment' ORDER BY label`),
      sql(seq, `SELECT item_id FROM check_balances()`),
      sql(
        seq,
        `SELECT o.id AS order_id, o.external_id, t.code_norm
           FROM order_tracking_codes t JOIN orders o ON o.id = t.order_id
          WHERE NOT t.valid_format AND ${effect}`,
      ),
      sql(
        seq,
        `SELECT p.id AS piece_id, o.id AS order_id, o.external_id, o.ship_by, g.color_name, g.size_code,
                g.garment_type_name, s.variation_name
           FROM order_pieces p
           JOIN order_lines ol ON ol.id = p.order_line_id
           JOIN orders o ON o.id = ol.order_id
           JOIN skus s ON s.id = ol.sku_id
           JOIN v_stock_items g ON g.id = p.garment_item_id
          WHERE p.print_status = 'awaiting_customer' AND p.state = 'reserved' AND ${effect}
          ORDER BY o.ship_by NULLS LAST, o.ordered_at, o.external_id, p.unit_index, p.position`,
      ),
      sql(
        seq,
        `SELECT id, kind, label, color_name, color_hex, size_code, size_sort, garment_type_name, print_code, print_name,
                on_hand, reserved, free, min_qty, incoming, to_buy
           FROM v_stock_items WHERE active AND to_buy > 0
          ORDER BY kind, garment_type_name, color_name, size_sort, print_code`,
      ),
      sql(
        seq,
        `SELECT p.id AS piece_id, o.id AS order_id, o.external_id, o.ship_by, p.custom_print_note,
                g.color_name, g.size_code
           FROM order_pieces p
           JOIN order_lines ol ON ol.id = p.order_line_id
           JOIN orders o ON o.id = ol.order_id
           JOIN v_stock_items g ON g.id = p.garment_item_id
          WHERE p.custom_print_note IS NOT NULL AND NOT p.custom_print_ready AND p.state = 'reserved'
            AND ${effect}
          ORDER BY o.ship_by NULLS LAST, o.external_id`,
      ),
      sql(seq, `SELECT created_at, file_name FROM imports ORDER BY created_at DESC LIMIT 1`),
      sql<{ customer_message: string; stock_cutoff_at: string | null }>(
        seq,
        `SELECT customer_message, stock_cutoff_at FROM settings WHERE id = 1`,
      ),
      // Peças prontas (devoluções estampadas) que servem em pedidos a enviar: só sugestão.
      sql(
        seq,
        `SELECT p.id AS piece_id, o.id AS order_id, o.external_id, o.ship_by, g.label AS garment_label, pr.print_code,
                f.available
           FROM order_pieces p
           JOIN order_lines ol ON ol.id = p.order_line_id
           JOIN orders o ON o.id = ol.order_id
           JOIN v_stock_items g ON g.id = p.garment_item_id
           JOIN v_stock_items pr ON pr.id = p.print_item_id
           JOIN LATERAL (
             SELECT sum(v.available)::int AS available FROM v_finished_pieces v
              WHERE v.garment_item_id = p.garment_item_id AND v.print_item_id = p.print_item_id
                AND v.custom_print_note IS NULL AND v.available > 0
           ) f ON f.available > 0
          WHERE p.state = 'reserved' AND p.finished_piece_id IS NULL AND p.custom_print_note IS NULL
            AND o.packed_at IS NULL AND o.status IN ('unpaid', 'to_ship') AND NOT o.is_historical
          ORDER BY o.ship_by NULLS LAST, o.ordered_at, o.external_id, p.unit_index, p.position
          LIMIT 200`,
      ),
    ]);

    const { ready, waiting } = await this.readiness();

    return {
      lastImport: lastImport[0] ?? null,
      settings: settings[0],
      resolve: {
        pendingSkus: pendingSkus[0].count,
        pendingLines: pendingSkus[0].lines,
        unconfiguredListings: unconfiguredListings[0].count,
        unknownStatuses,
        openReturnReviews: openReturns[0].count,
        qtyDivergences,
        negativeStock,
        balanceMismatches: balanceMismatches.length,
        invalidTracking,
      },
      customer,
      finishedSuggestions,
      buy: {
        incomplete: pendingSkus[0].lines > 0,
        garments: buyItems.filter((i) => i.kind === 'garment'),
        prints: buyItems.filter((i) => i.kind === 'print'),
        customPrints,
      },
      waiting,
      ready: {
        withTracking: ready.filter((o) => o.has_tracking),
        withoutTracking: ready.filter((o) => !o.has_tracking),
      },
    };
  }

  /** Pedidos a enviar sem pendências: prontos (cobertos pelo físico) ou aguardando reposição. */
  async readiness() {
    const candidates = await sql<Candidate>(
      this.sequelize,
      `SELECT o.id, o.external_id, o.ship_by, o.ordered_at, o.status, o.external_status, o.is_historical, o.packed_at,
              EXISTS (SELECT 1 FROM order_tracking_codes t WHERE t.order_id = o.id AND t.valid_format) AS has_tracking,
              (SELECT b.name FROM batch_orders bo JOIN batches b ON b.id = bo.batch_id
                WHERE bo.order_id = o.id ORDER BY b.created_at DESC LIMIT 1) AS batch_name
         FROM orders o
        WHERE o.status = 'to_ship' AND NOT o.is_historical AND o.packed_at IS NULL`,
    );
    if (candidates.length === 0) return { ready: [], waiting: [] };
    const ids = candidates.map((c) => c.id);
    const [pieces, lines, balances] = await Promise.all([
      this.orders.pieces(ids),
      sql<{ order_id: string; status: string; qty: number; reported_qty: number }>(
        this.sequelize,
        'SELECT order_id, status, qty, reported_qty FROM order_lines WHERE order_id = ANY($1::uuid[])',
        [ids],
      ),
      sql<{ id: string; on_hand: number; label: string }>(this.sequelize, 'SELECT id, on_hand, label FROM v_stock_items'),
    ]);
    const piecesBy = groupBy(pieces, (p) => p.order_id);
    const linesBy = groupBy(lines, (l) => l.order_id);
    const labels = new Map(balances.map((b) => [b.id, b.label]));

    const eligible: AllocationOrder[] = [];
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const summaries = new Map<string, ReturnType<typeof summarizePieces>>();
    for (const c of candidates) {
      const ps = (piecesBy.get(c.id) ?? []).filter((p) => p.state === 'reserved');
      const ls = linesBy.get(c.id) ?? [];
      const blockers = packBlockers({ ...c, lines: ls, pieces: ps });
      if (blockers.length > 0 || ps.length === 0) continue;
      const needs = new Map<string, number>();
      // Só camisetas: estampa zerada ou negativa não manda o pedido para "aguardando reposição".
      // Peça pronta (devolução) já existe: não precisa de camiseta lisa.
      for (const p of ps) if (!p.finished_piece_id) needs.set(p.garment_item_id, (needs.get(p.garment_item_id) ?? 0) + 1);
      summaries.set(c.id, summarizePieces(ps));
      eligible.push({
        id: c.id,
        shipBy: c.ship_by ? new Date(c.ship_by).getTime() : null,
        orderedAt: new Date(c.ordered_at).getTime(),
        needs,
      });
    }
    const result = allocate(eligible, new Map(balances.map((b) => [b.id, b.on_hand])));
    const view = (id: string) => {
      const c = byId.get(id)!;
      return {
        id,
        external_id: c.external_id,
        ship_by: c.ship_by,
        ordered_at: c.ordered_at,
        has_tracking: c.has_tracking,
        batch_name: c.batch_name,
        pieces: summaries.get(id)!,
      };
    };
    return {
      ready: result.ready.map(view),
      waiting: result.waiting.map((w) => ({
        ...view(w.id),
        missing: w.missing.map((m) => ({ ...m, label: labels.get(m.itemId) ?? m.itemId })),
      })),
    };
  }
}

function summarizePieces(pieces: PieceView[]) {
  return pieces.map((p) => ({
    color: p.color_name,
    size: p.size_code,
    type: p.garment_type_name,
    print: p.print_code ?? (p.custom_print_note ? 'sob medida' : null),
    finished: !!p.finished_piece_id,
  }));
}

function groupBy<T>(list: T[], key: (v: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const v of list) {
    const k = key(v);
    const arr = m.get(k);
    if (arr) arr.push(v);
    else m.set(k, [v]);
  }
  return m;
}
