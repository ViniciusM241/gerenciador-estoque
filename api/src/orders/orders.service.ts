import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import type { Sequelize, Transaction } from 'sequelize';
import { exec, sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { normCode, normalizeTracking } from '../common/text.js';
import { OrderEngine } from './order-engine.service.js';

export interface PieceView {
  id: string;
  line_id: string;
  unit_index: number;
  position: number;
  garment_item_id: string;
  garment_label: string;
  garment_type_name: string;
  color_name: string;
  color_hex: string | null;
  size_code: string;
  print_item_id: string | null;
  print_id: string | null;
  print_code: string | null;
  print_name: string | null;
  print_has_image: boolean;
  print_status: 'none' | 'defined' | 'awaiting_customer';
  custom_print_note: string | null;
  custom_print_ready: boolean;
  state: string;
}

export interface OrderDetail {
  id: string;
  external_id: string;
  status: string;
  external_status: string;
  return_status: string | null;
  ordered_at: string;
  paid_at: string | null;
  ship_by: string | null;
  packed_at: string | null;
  packed_by_email: string | null;
  is_historical: boolean;
  lines: {
    id: string;
    sku_id: string;
    sku_raw: string;
    variation_name: string;
    listing_title: string;
    qty: number;
    reported_qty: number;
    returned_qty: number;
    status: string;
  }[];
  pieces: PieceView[];
  tracking_codes: { code_norm: string; valid_format: boolean; source: string; first_seen_at: string }[];
  batches: { batch_id: string; name: string; sequence: number; total: number }[];
  blockers: string[];
}

/** Motivos para NÃO EMBALAR (seção 10.4). Lista vazia = pode embalar. */
export function packBlockers(o: {
  status: string;
  external_status: string;
  is_historical: boolean;
  packed_at: string | null;
  lines: { status: string; qty: number; reported_qty: number }[];
  pieces: Pick<PieceView, 'state' | 'print_status' | 'custom_print_note' | 'custom_print_ready'>[];
}): string[] {
  const reasons: string[] = [];
  if (o.is_historical) reasons.push('Pedido histórico (anterior à data de corte)');
  if (o.status === 'cancelled') reasons.push('Pedido CANCELADO');
  else if (o.status === 'unknown') reasons.push(`Status desconhecido na Shopee: "${o.external_status}"`);
  else if (o.status === 'unpaid') reasons.push('Pedido ainda não pago');
  else if (o.status !== 'to_ship' && !o.packed_at) reasons.push('Pedido já consta como enviado na Shopee');
  if (o.lines.some((l) => l.status === 'pending')) reasons.push('SKU sem composição confirmada');
  if (o.lines.some((l) => l.status === 'expanded' && l.reported_qty !== l.qty)) {
    reasons.push('Quantidade alterada na Shopee: revisar o pedido');
  }
  const active = o.pieces.filter((p) => p.state === 'reserved' || p.state === 'consumed');
  if (active.some((p) => p.print_status === 'awaiting_customer')) reasons.push('Estampa aguardando definição com o cliente');
  if (active.some((p) => p.custom_print_note && !p.custom_print_ready)) reasons.push('Estampa sob medida ainda não está pronta');
  return reasons;
}

@Injectable()
export class OrdersService {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly engine: OrderEngine,
  ) {}

  async detail(id: string, t?: Transaction): Promise<OrderDetail> {
    const [order] = await sql<Omit<OrderDetail, 'lines' | 'pieces' | 'tracking_codes' | 'batches' | 'blockers'>>(
      this.sequelize,
      `SELECT o.id, o.external_id, o.status, o.external_status, o.return_status, o.ordered_at, o.paid_at,
              o.ship_by, o.packed_at, u.email AS packed_by_email, o.is_historical
         FROM orders o LEFT JOIN users u ON u.id = o.packed_by
        WHERE o.id = $1`,
      [id],
      t,
    );
    if (!order) notFound('Pedido');
    // Sequencial: consultas paralelas na mesma conexão/transação não são suportadas pelo pg.
    const lines = await sql<OrderDetail['lines'][number]>(
        this.sequelize,
        `SELECT ol.id, ol.sku_id, s.sku_raw, s.variation_name, l.title AS listing_title, ol.qty,
                ol.reported_qty, ol.returned_qty, ol.status
           FROM order_lines ol JOIN skus s ON s.id = ol.sku_id JOIN listings l ON l.id = s.listing_id
          WHERE ol.order_id = $1 ORDER BY ol.created_at, ol.id`,
        [id],
        t,
      );
    const pieces = await this.pieces([id], t);
    const tracking_codes = await sql<OrderDetail['tracking_codes'][number]>(
        this.sequelize,
        'SELECT code_norm, valid_format, source, first_seen_at FROM order_tracking_codes WHERE order_id = $1 ORDER BY first_seen_at',
        [id],
        t,
      );
    const batches = await sql<OrderDetail['batches'][number]>(
        this.sequelize,
        `SELECT b.id AS batch_id, b.name, bo.sequence,
                (SELECT count(*)::int FROM batch_orders x WHERE x.batch_id = b.id) AS total
           FROM batch_orders bo JOIN batches b ON b.id = bo.batch_id
          WHERE bo.order_id = $1 ORDER BY b.created_at DESC`,
        [id],
        t,
      );
    const full = { ...order, lines, pieces, tracking_codes, batches, blockers: [] as string[] };
    full.blockers = packBlockers(full);
    return full;
  }

  pieces(orderIds: string[], t?: Transaction): Promise<(PieceView & { order_id: string })[]> {
    return sql(
      this.sequelize,
      `SELECT p.id, ol.order_id, p.order_line_id AS line_id, p.unit_index, p.position,
              p.garment_item_id, g.label AS garment_label, g.garment_type_name, g.color_name, g.color_hex, g.size_code,
              p.print_item_id, pr.print_id, pr.print_code, pr.print_name,
              (pr.print_image_path IS NOT NULL) AS print_has_image,
              p.print_status, p.custom_print_note, p.custom_print_ready, p.state
         FROM order_pieces p
         JOIN order_lines ol ON ol.id = p.order_line_id
         JOIN v_stock_items g ON g.id = p.garment_item_id
         LEFT JOIN v_stock_items pr ON pr.id = p.print_item_id
        WHERE ol.order_id = ANY($1::uuid[])
        ORDER BY ol.created_at, ol.id, p.unit_index, p.position`,
      [orderIds],
      t,
    );
  }

  /** Leitura/digitação: rastreio, ID completo ou últimos 4 caracteres. Nunca escolhe sozinho. */
  async lookup(q: string) {
    const raw = q.trim();
    if (!raw) return { matches: [], unknownTracking: null };
    const { code, valid } = normalizeTracking(raw);
    const upper = normCode(raw).replace(/\s+/g, '');
    const matches = await sql<{ id: string; external_id: string; status: string; packed_at: string | null; ship_by: string | null; matched_by: string }>(
      this.sequelize,
      `SELECT DISTINCT ON (o.id) o.id, o.external_id, o.status, o.packed_at, o.ship_by, m.matched_by
         FROM (
           SELECT order_id, 'tracking' AS matched_by FROM order_tracking_codes WHERE $2 AND code_norm = $1
           UNION ALL SELECT id, 'external_id' FROM orders WHERE upper(external_id) = $3
           UNION ALL SELECT id, 'last4' FROM orders WHERE length($3) = 4 AND upper(right(external_id, 4)) = $3
             AND NOT is_historical
         ) m JOIN orders o ON o.id = m.order_id
        ORDER BY o.id
        LIMIT 50`,
      [code, valid, upper],
    );
    return { matches, unknownTracking: valid && matches.length === 0 ? code : null };
  }

  /** Grava um rastreio lido na etiqueta, depois que o usuário escolheu o pedido. */
  async learnTracking(orderId: string, value: string) {
    const { code, valid } = normalizeTracking(value);
    if (!valid) businessError('Código de rastreio fora do formato aceito');
    const [owner] = await sql<{ order_id: string }>(this.sequelize, 'SELECT order_id FROM order_tracking_codes WHERE code_norm = $1', [code]);
    if (owner && owner.order_id !== orderId) businessError('Este rastreio já pertence a outro pedido');
    if (!owner) {
      await exec(
        this.sequelize,
        `INSERT INTO order_tracking_codes (order_id, code_norm, raw_value, valid_format, source)
         VALUES ($1, $2, $3, true, 'scan') ON CONFLICT (code_norm) DO NOTHING`,
        [orderId, code, value],
      );
    }
    return { code };
  }

  /** pack_order: dá baixa nas peças reservadas. O segundo aparelho recebe "já embalado". */
  async pack(orderId: string, userId: string) {
    return this.sequelize.transaction(async (t) => {
      const locked = await this.engine.lockOrder(t, orderId);
      if (!locked) notFound('Pedido');
      if (locked.packed_at) {
        const d = await this.detail(orderId, t);
        return { result: 'already_packed' as const, order: d };
      }
      const d = await this.detail(orderId, t);
      if (d.blockers.length > 0) {
        businessError('NÃO EMBALAR', { blockers: d.blockers });
      }
      const batch = this.engine.newBatch(t, userId);
      await this.engine.consumeReserved(t, orderId, batch, 'Conferido e embalado');
      await batch.flush();
      await exec(this.sequelize, 'UPDATE orders SET packed_at = now(), packed_by = $2, updated_at = now() WHERE id = $1', [orderId, userId], t);
      return { result: 'packed' as const, order: await this.detail(orderId, t) };
    });
  }

  /** undo_pack_order: só enquanto a Shopee ainda não informou o envio. */
  async undoPack(orderId: string, userId: string) {
    return this.sequelize.transaction(async (t) => {
      const locked = await this.engine.lockOrder(t, orderId);
      if (!locked) notFound('Pedido');
      if (!locked.packed_at) businessError('O pedido não está embalado');
      if (locked.status !== 'to_ship') {
        businessError('A Shopee já informou outro status para este pedido; use a revisão de devolução');
      }
      const batch = this.engine.newBatch(t, userId);
      await this.engine.undoConsume(t, orderId, batch, 'Embalagem desfeita');
      await batch.flush();
      await exec(this.sequelize, 'UPDATE orders SET packed_at = NULL, packed_by = NULL, updated_at = now() WHERE id = $1', [orderId], t);
      return this.detail(orderId, t);
    });
  }

  /**
   * define_piece_print: define a estampa de uma peça (do cadastro, reservando o
   * item, ou sob medida com a imagem do cliente, sem item de estoque).
   */
  async definePiecePrint(pieceId: string, userId: string, input: { printItemId: string } | { customNote: string }) {
    return this.sequelize.transaction(async (t) => {
      const [ref] = await sql<{ order_id: string }>(
        this.sequelize,
        'SELECT ol.order_id FROM order_pieces p JOIN order_lines ol ON ol.id = p.order_line_id WHERE p.id = $1',
        [pieceId],
        t,
      );
      if (!ref) notFound('Peça');
      const order = await this.engine.lockOrder(t, ref.order_id);
      if (order.status === 'cancelled') businessError('Pedido cancelado');
      const [piece] = await sql<{ id: string; print_item_id: string | null; state: string }>(
        this.sequelize,
        'SELECT id, print_item_id, state FROM order_pieces WHERE id = $1 FOR UPDATE',
        [pieceId],
        t,
      );
      if (piece.state !== 'reserved') businessError('Só é possível definir a estampa de peças reservadas');

      const batch = this.engine.newBatch(t, userId);
      if (piece.print_item_id) {
        batch.add({ itemId: piece.print_item_id, type: 'release', deltaReserved: -1, orderPieceId: piece.id, reason: 'Estampa trocada' });
      }
      if ('printItemId' in input) {
        const [item] = await sql<{ kind: string }>(this.sequelize, 'SELECT kind FROM stock_items WHERE id = $1', [input.printItemId], t);
        if (item?.kind !== 'print') businessError('Estampa inválida');
        await exec(
          this.sequelize,
          `UPDATE order_pieces SET print_item_id = $2, custom_print_note = NULL, custom_print_ready = false,
                  print_status = 'defined', updated_at = now() WHERE id = $1`,
          [pieceId, input.printItemId],
          t,
        );
        batch.add({ itemId: input.printItemId, type: 'reserve', deltaReserved: 1, orderPieceId: piece.id, reason: 'Estampa definida com o cliente' });
      } else {
        await exec(
          this.sequelize,
          `UPDATE order_pieces SET print_item_id = NULL, custom_print_note = $2, custom_print_ready = false,
                  print_status = 'defined', updated_at = now() WHERE id = $1`,
          [pieceId, input.customNote],
          t,
        );
      }
      await batch.flush();
      return this.detail(ref.order_id, t);
    });
  }

  async setCustomReady(pieceId: string, ready: boolean) {
    const rows = await sql<{ order_id: string }>(
      this.sequelize,
      `UPDATE order_pieces p SET custom_print_ready = $2, updated_at = now()
         FROM order_lines ol
        WHERE ol.id = p.order_line_id AND p.id = $1 AND p.custom_print_note IS NOT NULL
        RETURNING ol.order_id`,
      [pieceId, ready],
    );
    if (rows.length === 0) businessError('A peça não tem estampa sob medida');
    return this.detail(rows[0].order_id);
  }
}
