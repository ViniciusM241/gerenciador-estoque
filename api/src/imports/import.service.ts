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
  orders: { new: number; updated: number; unchanged: number; cancelled: number; historical: number };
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

    const rows = mergeDuplicateLines(payload.rows);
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
      orders: { new: 0, updated: 0, unchanged: 0, cancelled: 0, historical: 0 },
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

    const listingIds = await this.upsertListings(t, rows, summary);
    const skuIds = await this.upsertSkus(t, rows, listingIds, summary, alert);
    // Cadastros e composições vêm da própria planilha, antes dos pedidos: assim
    // os pedidos desta importação já reservam as peças.
    summary.setup = await syncCatalog(this.sequelize, t, rows, listingIds, skuIds, skuNormFor, payload.options);
    summary.listings.unconfigured = summary.setup.listings.filter((l) => !l.printMode).length;

    const batch = this.engine.newBatch(t, userId);

    for (const [externalId, orderRows] of byOrder) {
      const head = orderRows[0];
      const mapped = mapStatus(head.externalStatus, rules);
      if (!mapped) alert('unknown_status', head.externalStatus);
      const incoming: OrderStatus = mapped ?? 'unknown';

      const [existing] = await sql<EngineOrder & { ship_by: Date | null; paid_at: Date | null; external_status: string; return_status: string | null }>(
        this.sequelize,
        'SELECT * FROM orders WHERE external_id = $1 FOR UPDATE',
        [externalId],
        t,
      );

      let order: EngineOrder;
      let changed = false;
      let isNew = false;

      if (!existing) {
        isNew = true;
        const isHistorical = isHistoricalOnFirstSight(incoming, new Date(head.orderedAt), cutoff);
        const [created] = await sql<EngineOrder>(
          this.sequelize,
          `INSERT INTO orders (external_id, status, external_status, return_status, ordered_at, paid_at, ship_by, is_historical, last_import_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, status, is_historical`,
          [externalId, incoming, head.externalStatus, head.returnStatus || null, head.orderedAt, head.paidAt, head.shipBy, isHistorical, importId],
          t,
        );
        order = created;
        summary.orders.new++;
        if (isHistorical) summary.orders.historical++;
      } else {
        order = { id: existing.id, status: existing.status, is_historical: existing.is_historical };
        let nextStatus = existing.status;
        let isHistorical = existing.is_historical;
        if (incoming !== 'unknown' && canTransition(existing.status, incoming)) {
          if (existing.status === 'unknown') {
            isHistorical = isHistoricalOnFirstSight(incoming, new Date(head.orderedAt), cutoff);
          }
          nextStatus = incoming;
          if (incoming === 'cancelled') summary.orders.cancelled++;
        }
        const shipBy = head.shipBy ? new Date(head.shipBy) : null;
        const paidAt = head.paidAt ? new Date(head.paidAt) : null;
        changed =
          nextStatus !== existing.status ||
          isHistorical !== existing.is_historical ||
          head.externalStatus !== existing.external_status ||
          (head.returnStatus || null) !== existing.return_status ||
          (shipBy !== null && shipBy.getTime() !== existing.ship_by?.getTime?.()) ||
          (paidAt !== null && paidAt.getTime() !== existing.paid_at?.getTime?.());
        await exec(
          this.sequelize,
          `UPDATE orders SET status = $2, is_historical = $3, external_status = $4,
                  return_status = COALESCE($5, return_status),
                  ship_by = COALESCE($6, ship_by), paid_at = COALESCE($7, paid_at),
                  last_import_id = COALESCE($8, last_import_id), updated_at = now()
            WHERE id = $1`,
          [existing.id, nextStatus, isHistorical, head.externalStatus, head.returnStatus || null, head.shipBy, head.paidAt, importId],
          t,
        );
        order = { id: existing.id, status: nextStatus, is_historical: isHistorical };
      }

      // Linhas
      for (const r of orderRows) {
        const skuId = skuIds.get(skuNormFor(r))!;
        const [line] = await sql<{ id: string; qty: number; reported_qty: number; returned_qty: number; status: string }>(
          this.sequelize,
          'SELECT id, qty, reported_qty, returned_qty, status FROM order_lines WHERE order_id = $1 AND sku_id = $2',
          [order.id, skuId],
          t,
        );
        if (!line) {
          await exec(
            this.sequelize,
            `INSERT INTO order_lines (order_id, sku_id, qty, reported_qty, returned_qty) VALUES ($1, $2, $3, $3, $4)`,
            [order.id, skuId, r.qty, r.returnedQty],
            t,
          );
          if (!isNew) changed = true;
          continue;
        }
        if (line.status === 'pending' && line.qty !== r.qty) {
          await exec(this.sequelize, 'UPDATE order_lines SET qty = $2, reported_qty = $2 WHERE id = $1', [line.id, r.qty], t);
          changed = true;
        } else if (line.status === 'expanded' && line.reported_qty !== r.qty) {
          // Pedido já expandido: não altera as peças, apenas registra para revisão manual.
          await exec(this.sequelize, 'UPDATE order_lines SET reported_qty = $2 WHERE id = $1', [line.id, r.qty], t);
          changed = true;
        }
        if (line.status === 'expanded' && r.qty !== line.qty) {
          alert('qty_changed', `Pedido ${externalId}: quantidade mudou de ${line.qty} para ${r.qty}`);
        }
        if (line.returned_qty !== r.returnedQty) {
          await exec(this.sequelize, 'UPDATE order_lines SET returned_qty = $2 WHERE id = $1', [line.id, r.returnedQty], t);
          changed = true;
        }
      }

      // Rastreios: acumula todos os valores vistos, nunca apaga.
      const trackings = new Set(orderRows.map((r) => r.tracking).filter((v): v is string => !!v));
      for (const raw of trackings) {
        const { code, valid } = normalizeTracking(raw);
        if (!code) continue;
        if (!valid) alert('tracking_invalid', `Pedido ${externalId}: rastreio fora do formato (${code})`);
        const inserted = await sql(
          this.sequelize,
          `INSERT INTO order_tracking_codes (order_id, code_norm, raw_value, valid_format, source)
           VALUES ($1, $2, $3, $4, 'import')
           ON CONFLICT (code_norm) DO NOTHING RETURNING id`,
          [order.id, code, raw, valid],
          t,
        );
        if (inserted.length > 0) {
          if (!isNew) changed = true;
        } else {
          const [owner] = await sql<{ order_id: string }>(
            this.sequelize,
            'SELECT order_id FROM order_tracking_codes WHERE code_norm = $1',
            [code],
            t,
          );
          if (owner && owner.order_id !== order.id) {
            alert('tracking_conflict', `Rastreio ${code} já pertence a outro pedido (visto em ${externalId})`);
          }
        }
      }

      // Efeitos no estoque
      const effects = await this.engine.applyEffects(t, order, batch);
      summary.pieces.reserved += effects.reserved;
      summary.pieces.consumed += effects.consumed;
      summary.pieces.released += effects.released;
      summary.returnReviewsOpened += effects.reviewsOpened;
      if (effects.reserved || effects.consumed || effects.released || effects.reviewsOpened) changed = true;

      // Devolução: abre revisão; o estoque só volta quando o usuário confirmar o recebimento.
      if (head.returnStatus && !order.is_historical) {
        const opened = await this.engine.openReviewsForConsumed(t, order.id, 'return_request');
        summary.returnReviewsOpened += opened;
        if (opened) changed = true;
      }

      if (!isNew) {
        if (changed) summary.orders.updated++;
        else summary.orders.unchanged++;
      }
    }

    summary.movements = await batch.flush();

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
    let count = 0;
    for (const o of orders) {
      const mapped = mapStatus(o.external_status, rules);
      if (!mapped) continue;
      const isHistorical = isHistoricalOnFirstSight(mapped, new Date(o.ordered_at), cutoff);
      await exec(this.sequelize, 'UPDATE orders SET status = $2, is_historical = $3, updated_at = now() WHERE id = $1', [o.id, mapped, isHistorical], t);
      await this.engine.applyEffects(t, { id: o.id, status: mapped, is_historical: isHistorical }, batch);
      count++;
    }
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

