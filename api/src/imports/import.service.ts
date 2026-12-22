import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize, Transaction } from 'sequelize';
import { exec, lockOrdersGlobally, sql } from '../common/db.js';
import { businessError } from '../common/errors.js';
import { normCode, normText, normalizeTracking } from '../common/text.js';
import type { InternalStatus, OrderStatus } from '../database/models/index.js';
import { OrderEngine, canTransition, type EngineOrder } from '../orders/order-engine.service.js';
import type { MovementBatch } from '../stock/ledger.js';
import { syncCatalog, type CatalogSetup } from './catalog-sync.js';
import type { ImportPayload, ImportRow } from './import.schema.js';

export interface ImportAlert {
  kind:
    | 'unknown_status'
    | 'qty_changed'
    | 'tracking_invalid'
    | 'tracking_conflict'
    | 'sku_listing_mismatch'
    | 'return_without_pieces';
  message: string;
  count: number;
}

export interface ImportSummary {
  dryRun: boolean;
  importId: string | null;
  totals: { orders: number; lines: number; skus: number; units: number };
  /** `ignored`: pedidos criados antes da data de corte, descartados sem gravar nada. */
  orders: { new: number; updated: number; unchanged: number; cancelled: number; historical: number; ignored: number };
  listings: { new: number; unconfigured: number };
  skus: { new: number; pendingInEffect: number };
  pendingLines: number;
  pieces: { reserved: number; consumed: number; released: number };
  returnReviewsOpened: number;
  movements: number;
  alerts: ImportAlert[];
  /** Anúncios configurados, cadastros criados e composições confirmadas por esta importação. */
  setup: CatalogSetup | null;
}

interface StatusRule {
  pattern: string;
  match: 'exact' | 'prefix';
  internal_status: InternalStatus;
}

const HISTORICAL_ON_FIRST_SIGHT: OrderStatus[] = ['shipped', 'delivered', 'completed', 'cancelled'];

class DryRunRollback extends Error {
  constructor(readonly summary: ImportSummary) {
    super('dry-run');
  }
}

export function skuNormFor(row: Pick<ImportRow, 'skuRaw' | 'productRef' | 'variationName'>): string {
  // SKU vazio na planilha: identifica pela variação dentro do anúncio.
  return row.skuRaw ? normCode(row.skuRaw) : `${normCode(row.productRef)}#${normText(row.variationName)}`;
}

export function sizeFromVariation(variation: string): string | null {
  const i = variation.lastIndexOf(',');
  if (i < 0) return null;
  const size = normCode(variation.slice(i + 1));
  return size || null;
}

@Injectable()
export class ImportService {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly engine: OrderEngine,
  ) {}

  async run(payload: ImportPayload, userId: string, dryRun: boolean): Promise<ImportSummary> {
    try {
      return await this.sequelize.transaction(async (t) => {
        const summary = await this.apply(t, payload, userId, dryRun);
        if (dryRun) throw new DryRunRollback(summary);
        return summary;
      });
    } catch (err) {
      if (err instanceof DryRunRollback) return err.summary;
      throw err;
    }
  }

  private async apply(t: Transaction, payload: ImportPayload, userId: string, dryRun: boolean): Promise<ImportSummary> {
    // Importações simultâneas são serializadas: nenhuma reserva duplicada.
    await lockOrdersGlobally(this.sequelize, t);

    const [settings] = await sql<{ stock_cutoff_at: Date | null }>(
      this.sequelize,
      'SELECT stock_cutoff_at FROM settings WHERE id = 1',
      [],
      t,
    );
    if (!settings?.stock_cutoff_at) {
      businessError('Defina a data de corte do estoque em Configurações antes da primeira importação.');
    }
    const cutoff = new Date(settings.stock_cutoff_at);
    const rules = await sql<StatusRule>(this.sequelize, 'SELECT pattern, match, internal_status FROM status_map', [], t);

    // Pedido criado antes do corte e ainda não importado: ignorado por inteiro
    // (sem pedido, anúncio, cadastro ou reserva). Os já importados seguem
    // atualizando, para não deixar reservas presas.
    const allIds = [...new Set(payload.rows.map((r) => r.externalId))];
    const known = new Set(
      (await sql<{ external_id: string }>(this.sequelize, 'SELECT external_id FROM orders WHERE external_id = ANY($1::text[])', [allIds], t)).map(
        (o) => o.external_id,
      ),
    );
    const ignoredIds = new Set<string>();
    const kept = payload.rows.filter((r) => {
      if (known.has(r.externalId) || new Date(r.orderedAt).getTime() >= cutoff.getTime()) return true;
      ignoredIds.add(r.externalId);
      return false;
    });

    const rows = mergeDuplicateLines(kept);
    const byOrder = new Map<string, ImportRow[]>();
    for (const r of rows) {
      const list = byOrder.get(r.externalId) ?? [];
      list.push(r);
      byOrder.set(r.externalId, list);
    }

    const alerts = new Map<string, ImportAlert>();
    const alert = (kind: ImportAlert['kind'], message: string, n = 1) => {
      const key = `${kind}|${message}`;
      const a = alerts.get(key);
      if (a) a.count += n;
      else alerts.set(key, { kind, message, count: n });
    };

    const summary: ImportSummary = {
      dryRun,
      importId: null,
      totals: {
        orders: byOrder.size,
        lines: rows.length,
        skus: new Set(rows.map(skuNormFor)).size,
        units: rows.reduce((s, r) => s + r.qty, 0),
      },
      orders: { new: 0, updated: 0, unchanged: 0, cancelled: 0, historical: 0, ignored: ignoredIds.size },
      listings: { new: 0, unconfigured: 0 },
      skus: { new: 0, pendingInEffect: 0 },
      pendingLines: 0,
      pieces: { reserved: 0, consumed: 0, released: 0 },
      returnReviewsOpened: 0,
      movements: 0,
      alerts: [],
      setup: null,
    };

    let importId: string | null = null;
    if (!dryRun) {
      const [imp] = await sql<{ id: string }>(
        this.sequelize,
        `INSERT INTO imports (file_name, file_hash, user_id) VALUES ($1, $2, $3) RETURNING id`,
        [payload.fileName, payload.fileHash, userId],
        t,
      );
      importId = imp.id;
    }

    if (rows.length) {
      const listingIds = await this.upsertListings(t, rows, summary);
      const skuIds = await this.upsertSkus(t, rows, listingIds, summary, alert);
      // Cadastros e composições vêm da própria planilha, antes dos pedidos: assim
      // os pedidos desta importação já reservam as peças.
      summary.setup = await syncCatalog(this.sequelize, t, rows, listingIds, skuIds, skuNormFor, payload.options);
      summary.listings.unconfigured = summary.setup.listings.filter((l) => !l.printMode).length;

      const batch = this.engine.newBatch(t, userId);
      await this.applyOrders(t, byOrder, skuIds, rules, cutoff, importId, summary, alert, batch);

      summary.movements = await batch.flush();
    }

    const [pending] = await sql<{ lines: string; skus: string }>(
      this.sequelize,
      `SELECT count(*) AS lines, count(DISTINCT ol.sku_id) AS skus
         FROM order_lines ol JOIN orders o ON o.id = ol.order_id
        WHERE ol.status = 'pending' AND NOT o.is_historical
          AND o.status NOT IN ('unknown', 'cancelled')
          AND o.external_id = ANY($1::text[])`,
      [[...byOrder.keys()]],
      t,
    );
    summary.pendingLines = Number(pending.lines);
    summary.skus.pendingInEffect = Number(pending.skus);
    summary.alerts = [...alerts.values()];
    summary.importId = importId;

    if (importId) {
      await exec(this.sequelize, 'UPDATE imports SET summary = $2 WHERE id = $1', [importId, JSON.stringify(summary)], t);
    }
    return summary;
  }

  /**
   * Pedidos, linhas, rastreios e efeitos no estoque, em lote: algumas consultas
   * por tabela em vez de várias por pedido (cada ida ao banco custa latência).
   */
  private async applyOrders(
    t: Transaction,
    byOrder: Map<string, ImportRow[]>,
    skuIds: Map<string, string>,
    rules: StatusRule[],
    cutoff: Date,
    importId: string | null,
    summary: ImportSummary,
    alert: (kind: ImportAlert['kind'], message: string, n?: number) => void,
    batch: MovementBatch,
  ): Promise<void> {
    const db = this.sequelize;
    const externalIds = [...byOrder.keys()];

    // ---- Pedidos ----
    type Existing = EngineOrder & { external_id: string; ship_by: Date | null; paid_at: Date | null; external_status: string; return_status: string | null };
    const existingRows = await sql<Existing>(
      db,
      `SELECT id, external_id, status, is_historical, external_status, return_status, ship_by, paid_at
         FROM orders WHERE external_id = ANY($1::text[]) ORDER BY id FOR UPDATE`,
      [externalIds],
      t,
    );
    const existing = new Map(existingRows.map((o) => [o.external_id, o]));

    const orders = new Map<string, EngineOrder>(); // por external_id
    const isNew = new Set<string>();
    const changed = new Set<string>();
    const fresh: { externalId: string; status: OrderStatus; head: ImportRow; historical: boolean }[] = [];
    const updates: { id: string; status: OrderStatus; historical: boolean; head: ImportRow }[] = [];

    for (const [externalId, orderRows] of byOrder) {
      const head = orderRows[0];
      const mapped = mapStatus(head.externalStatus, rules);
      if (!mapped) alert('unknown_status', head.externalStatus);
      const incoming: OrderStatus = mapped ?? 'unknown';
      const prev = existing.get(externalId);

      if (!prev) {
        const historical = isHistoricalOnFirstSight(incoming, new Date(head.orderedAt), cutoff);
        fresh.push({ externalId, status: incoming, head, historical });
        isNew.add(externalId);
        summary.orders.new++;
        if (historical) summary.orders.historical++;
        continue;
      }

      let nextStatus = prev.status;
      let historical = prev.is_historical;
      if (incoming !== 'unknown' && canTransition(prev.status, incoming)) {
        if (prev.status === 'unknown') historical = isHistoricalOnFirstSight(incoming, new Date(head.orderedAt), cutoff);
        nextStatus = incoming;
        if (incoming === 'cancelled') summary.orders.cancelled++;
      }
      const shipBy = head.shipBy ? new Date(head.shipBy) : null;
      const paidAt = head.paidAt ? new Date(head.paidAt) : null;
      if (
        nextStatus !== prev.status ||
        historical !== prev.is_historical ||
        head.externalStatus !== prev.external_status ||
        (head.returnStatus || null) !== prev.return_status ||
        (shipBy !== null && shipBy.getTime() !== prev.ship_by?.getTime?.()) ||
        (paidAt !== null && paidAt.getTime() !== prev.paid_at?.getTime?.())
      ) {
        changed.add(externalId);
      }
      updates.push({ id: prev.id, status: nextStatus, historical, head });
      orders.set(externalId, { id: prev.id, status: nextStatus, is_historical: historical });
    }

    if (fresh.length) {
      const created = await sql<EngineOrder & { external_id: string }>(
        db,
        `INSERT INTO orders (external_id, status, external_status, return_status, ordered_at, paid_at, ship_by, is_historical, last_import_id)
         SELECT u.ext, u.status, u.ext_status, u.ret, u.ordered, u.paid, u.ship, u.hist, $9::uuid
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::timestamptz[], $7::timestamptz[], $8::boolean[])
                AS u(ext, status, ext_status, ret, ordered, paid, ship, hist)
         RETURNING id, external_id, status, is_historical`,
        [
          fresh.map((f) => f.externalId),
          fresh.map((f) => f.status),
          fresh.map((f) => f.head.externalStatus),
          fresh.map((f) => f.head.returnStatus || null),
          fresh.map((f) => f.head.orderedAt),
          fresh.map((f) => f.head.paidAt),
          fresh.map((f) => f.head.shipBy),
          fresh.map((f) => f.historical),
          importId,
        ],
        t,
      );
      for (const o of created) orders.set(o.external_id, { id: o.id, status: o.status, is_historical: o.is_historical });
    }

    if (updates.length) {
      await exec(
        db,
        `UPDATE orders o SET status = u.status, is_historical = u.hist, external_status = u.ext_status,
                return_status = COALESCE(u.ret, o.return_status),
                ship_by = COALESCE(u.ship, o.ship_by), paid_at = COALESCE(u.paid, o.paid_at),
                last_import_id = COALESCE($8::uuid, o.last_import_id), updated_at = now()
           FROM unnest($1::uuid[], $2::text[], $3::boolean[], $4::text[], $5::text[], $6::timestamptz[], $7::timestamptz[])
                AS u(id, status, hist, ext_status, ret, ship, paid)
          WHERE o.id = u.id`,
        [
          updates.map((u) => u.id),
          updates.map((u) => u.status),
          updates.map((u) => u.historical),
          updates.map((u) => u.head.externalStatus),
          updates.map((u) => u.head.returnStatus || null),
          updates.map((u) => u.head.shipBy),
          updates.map((u) => u.head.paidAt),
          importId,
        ],
        t,
      );
    }
    const externalOf = new Map([...orders].map(([ext, o]) => [o.id, ext]));
    const markChanged = (orderId: string) => {
      const ext = externalOf.get(orderId)!;
      if (!isNew.has(ext)) changed.add(ext);
    };

    // ---- Linhas ----
    const lineRows = await sql<{ id: string; order_id: string; sku_id: string; qty: number; reported_qty: number; returned_qty: number; status: string }>(
      db,
      'SELECT id, order_id, sku_id, qty, reported_qty, returned_qty, status FROM order_lines WHERE order_id = ANY($1::uuid[])',
      [[...orders.values()].map((o) => o.id)],
      t,
    );
    const lines = new Map(lineRows.map((l) => [`${l.order_id}|${l.sku_id}`, l]));
    const newLines: { orderId: string; skuId: string; qty: number; returned: number }[] = [];
    const lineUpdates: { id: string; qty: number; reported: number; returned: number }[] = [];

    for (const [externalId, orderRows] of byOrder) {
      const order = orders.get(externalId)!;
      for (const r of orderRows) {
        const skuId = skuIds.get(skuNormFor(r))!;
        const line = lines.get(`${order.id}|${skuId}`);
        if (!line) {
          newLines.push({ orderId: order.id, skuId, qty: r.qty, returned: r.returnedQty });
          markChanged(order.id);
          continue;
        }
        let qty = line.qty;
        let reported = line.reported_qty;
        if (line.status === 'pending' && line.qty !== r.qty) {
          qty = reported = r.qty;
        } else if (line.status === 'expanded' && line.reported_qty !== r.qty) {
          // Pedido já expandido: não altera as peças, apenas registra para revisão manual.
          reported = r.qty;
        }
        if (line.status === 'expanded' && r.qty !== line.qty) {
          alert('qty_changed', `Pedido ${externalId}: quantidade mudou de ${line.qty} para ${r.qty}`);
        }
        if (qty !== line.qty || reported !== line.reported_qty || r.returnedQty !== line.returned_qty) {
          lineUpdates.push({ id: line.id, qty, reported, returned: r.returnedQty });
          markChanged(order.id);
        }
      }
    }
    if (newLines.length) {
      await exec(
        db,
        `INSERT INTO order_lines (order_id, sku_id, qty, reported_qty, returned_qty)
         SELECT u.o, u.s, u.q, u.q, u.r FROM unnest($1::uuid[], $2::uuid[], $3::int[], $4::int[]) AS u(o, s, q, r)`,
        [newLines.map((l) => l.orderId), newLines.map((l) => l.skuId), newLines.map((l) => l.qty), newLines.map((l) => l.returned)],
        t,
      );
    }
    if (lineUpdates.length) {
      await exec(
        db,
        `UPDATE order_lines ol SET qty = u.q, reported_qty = u.rep, returned_qty = u.ret
           FROM unnest($1::uuid[], $2::int[], $3::int[], $4::int[]) AS u(id, q, rep, ret)
          WHERE ol.id = u.id`,
        [lineUpdates.map((l) => l.id), lineUpdates.map((l) => l.qty), lineUpdates.map((l) => l.reported), lineUpdates.map((l) => l.returned)],
        t,
      );
    }

    // ---- Rastreios: acumula todos os valores vistos, nunca apaga ----
    const tracks: { orderId: string; externalId: string; code: string; raw: string; valid: boolean }[] = [];
    for (const [externalId, orderRows] of byOrder) {
      const seen = new Set<string>();
      for (const raw of new Set(orderRows.map((r) => r.tracking).filter((v): v is string => !!v))) {
        const { code, valid } = normalizeTracking(raw);
        if (!code || seen.has(code)) continue;
        seen.add(code);
        if (!valid) alert('tracking_invalid', `Pedido ${externalId}: rastreio fora do formato (${code})`);
        tracks.push({ orderId: orders.get(externalId)!.id, externalId, code, raw, valid });
      }
    }
    if (tracks.length) {
      const inserted = await sql<{ order_id: string; code_norm: string }>(
        db,
        `INSERT INTO order_tracking_codes (order_id, code_norm, raw_value, valid_format, source)
         SELECT u.o, u.c, u.r, u.v, 'import'
           FROM unnest($1::uuid[], $2::text[], $3::text[], $4::boolean[]) WITH ORDINALITY AS u(o, c, r, v, ord)
          ORDER BY u.ord
         ON CONFLICT (code_norm) DO NOTHING
         RETURNING order_id, code_norm`,
        [tracks.map((x) => x.orderId), tracks.map((x) => x.code), tracks.map((x) => x.raw), tracks.map((x) => x.valid)],
        t,
      );
      const insertedKeys = new Set(inserted.map((i) => `${i.order_id}|${i.code_norm}`));
      for (const i of inserted) markChanged(i.order_id);
      const others = tracks.filter((x) => !insertedKeys.has(`${x.orderId}|${x.code}`));
      if (others.length) {
        const owners = new Map(
          (
            await sql<{ order_id: string; code_norm: string }>(
              db,
              'SELECT order_id, code_norm FROM order_tracking_codes WHERE code_norm = ANY($1::text[])',
              [[...new Set(others.map((x) => x.code))]],
              t,
            )
          ).map((o) => [o.code_norm, o.order_id]),
        );
        for (const x of others) {
          const owner = owners.get(x.code);
          if (owner && owner !== x.orderId) alert('tracking_conflict', `Rastreio ${x.code} já pertence a outro pedido (visto em ${x.externalId})`);
        }
      }
    }

    // ---- Efeitos no estoque ----
    const effects = await this.engine.applyEffectsMany(t, [...orders.values()], batch);
    for (const [orderId, e] of effects) {
      summary.pieces.reserved += e.reserved;
      summary.pieces.consumed += e.consumed;
      summary.pieces.released += e.released;
      summary.returnReviewsOpened += e.reviewsOpened;
      if (e.reserved || e.consumed || e.released || e.reviewsOpened) markChanged(orderId);
    }

    // Devolução: abre revisão; o estoque só volta quando o usuário confirmar o recebimento.
    const returning = [...byOrder]
      .filter(([ext, rows]) => rows[0].returnStatus && !orders.get(ext)!.is_historical)
      .map(([ext]) => orders.get(ext)!.id);
    if (returning.length) {
      for (const [orderId, n] of await this.engine.openReviewsMany(t, returning, 'return_request')) {
        summary.returnReviewsOpened += n;
        if (n) markChanged(orderId);
      }
    }

    for (const ext of byOrder.keys()) {
      if (isNew.has(ext)) continue;
      if (changed.has(ext)) summary.orders.updated++;
      else summary.orders.unchanged++;
    }
  }

  private async upsertListings(t: Transaction, rows: ImportRow[], summary: ImportSummary): Promise<Map<string, string>> {
    const products = new Map<string, string>();
    for (const r of rows) if (!products.has(r.productRef)) products.set(r.productRef, r.productTitle);

    const inserted = await sql<{ id: string }>(
      this.sequelize,
      `INSERT INTO listings (external_product_id, title)
       SELECT * FROM unnest($1::text[], $2::text[])
       ON CONFLICT (external_product_id) DO NOTHING RETURNING id`,
      [[...products.keys()], [...products.values()]],
      t,
    );
    summary.listings.new = inserted.length;
    // Atualiza o título quando mudou na Shopee.
    await exec(
      this.sequelize,
      `UPDATE listings l SET title = u.title
         FROM unnest($1::text[], $2::text[]) AS u(ref, title)
        WHERE l.external_product_id = u.ref AND l.title <> u.title`,
      [[...products.keys()], [...products.values()]],
      t,
    );
    const all = await sql<{ id: string; external_product_id: string; configured: boolean }>(
      this.sequelize,
      'SELECT id, external_product_id, configured FROM listings WHERE external_product_id = ANY($1::text[])',
      [[...products.keys()]],
      t,
    );
    summary.listings.unconfigured = all.filter((l) => !l.configured).length;
    return new Map(all.map((l) => [l.external_product_id, l.id]));
  }

  private async upsertSkus(
    t: Transaction,
    rows: ImportRow[],
    listingIds: Map<string, string>,
    summary: ImportSummary,
    alert: (kind: ImportAlert['kind'], message: string, n?: number) => void,
  ): Promise<Map<string, string>> {
    const skus = new Map<string, { listingId: string; raw: string; variation: string; size: string | null }>();
    for (const r of rows) {
      const norm = skuNormFor(r);
      if (!skus.has(norm)) {
        skus.set(norm, {
          listingId: listingIds.get(r.productRef)!,
          raw: r.skuRaw || norm,
          variation: r.variationName,
          size: sizeFromVariation(r.variationName),
        });
      }
    }
    const norms = [...skus.keys()];
    const values = [...skus.values()];
    const inserted = await sql<{ id: string }>(
      this.sequelize,
      `INSERT INTO skus (listing_id, sku_raw, sku_norm, variation_name, size_code)
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[])
       ON CONFLICT (sku_norm) DO NOTHING RETURNING id`,
      [values.map((v) => v.listingId), values.map((v) => v.raw), norms, values.map((v) => v.variation), values.map((v) => v.size)],
      t,
    );
    summary.skus.new = inserted.length;
    const all = await sql<{ id: string; sku_norm: string; listing_id: string }>(
      this.sequelize,
      'SELECT id, sku_norm, listing_id FROM skus WHERE sku_norm = ANY($1::text[])',
      [norms],
      t,
    );
    for (const s of all) {
      if (skus.get(s.sku_norm)!.listingId !== s.listing_id) {
        alert('sku_listing_mismatch', `SKU ${s.sku_norm} aparece em outro anúncio; mantido no anúncio original`);
      }
    }
    return new Map(all.map((s) => [s.sku_norm, s.id]));
  }

  /**
   * Após cadastrar um novo mapeamento de status, aplica-o aos pedidos que
   * estavam com status desconhecido (tratados como vistos pela primeira vez).
   */
  async reevaluateUnknown(t: Transaction, userId: string): Promise<number> {
    await lockOrdersGlobally(this.sequelize, t);
    const [settings] = await sql<{ stock_cutoff_at: Date | null }>(this.sequelize, 'SELECT stock_cutoff_at FROM settings WHERE id = 1', [], t);
    if (!settings?.stock_cutoff_at) return 0;
    const cutoff = new Date(settings.stock_cutoff_at);
    const rules = await sql<StatusRule>(this.sequelize, 'SELECT pattern, match, internal_status FROM status_map', [], t);
    const orders = await sql<{ id: string; external_status: string; ordered_at: Date }>(
      this.sequelize,
      `SELECT id, external_status, ordered_at FROM orders WHERE status = 'unknown' ORDER BY id FOR UPDATE`,
      [],
      t,
    );
    const batch: MovementBatch = this.engine.newBatch(t, userId);
    const remapped: EngineOrder[] = [];
    for (const o of orders) {
      const mapped = mapStatus(o.external_status, rules);
      if (!mapped) continue;
      remapped.push({ id: o.id, status: mapped, is_historical: isHistoricalOnFirstSight(mapped, new Date(o.ordered_at), cutoff) });
    }
    if (remapped.length) {
      await exec(
        this.sequelize,
        `UPDATE orders o SET status = u.status, is_historical = u.hist, updated_at = now()
           FROM unnest($1::uuid[], $2::text[], $3::boolean[]) AS u(id, status, hist) WHERE o.id = u.id`,
        [remapped.map((o) => o.id), remapped.map((o) => o.status), remapped.map((o) => o.is_historical)],
        t,
      );
      await this.engine.applyEffectsMany(t, remapped, batch);
    }
    const count = remapped.length;
    await batch.flush();
    return count;
  }
}

export function mapStatus(external: string, rules: StatusRule[]): InternalStatus | null {
  const value = external.trim();
  const exact = rules.find((r) => r.match === 'exact' && r.pattern === value);
  if (exact) return exact.internal_status;
  const prefix = rules
    .filter((r) => r.match === 'prefix' && value.startsWith(r.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0];
  return prefix?.internal_status ?? null;
}

/** Seção 6.4. */
export function isHistoricalOnFirstSight(status: OrderStatus, orderedAt: Date, cutoff: Date): boolean {
  return orderedAt.getTime() < cutoff.getTime() && HISTORICAL_ON_FIRST_SIGHT.includes(status);
}

/** Soma as quantidades de linhas repetidas (mesmo pedido + SKU). */
export function mergeDuplicateLines(rows: ImportRow[]): ImportRow[] {
  const map = new Map<string, ImportRow>();
  for (const r of rows) {
    const key = `${r.externalId}|${skuNormFor(r)}`;
    const prev = map.get(key);
    if (prev) {
      prev.qty += r.qty;
      prev.returnedQty += r.returnedQty;
      prev.tracking = prev.tracking || r.tracking;
    } else {
      map.set(key, { ...r });
    }
  }
  return [...map.values()];
}

