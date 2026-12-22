export interface Color { id: string; name: string; nameNorm: string; hex: string | null; active: boolean }
export interface GarmentType { id: string; name: string; isDefault: boolean }
export interface Size { id: string; code: string; sortOrder: number }
export interface Print { id: string; name: string; code: string; codeNorm: string; imagePath: string | null; active: boolean }
export interface CatalogItem {
  id: string;
  kind: 'garment' | 'print';
  garment_type_id: string | null;
  color_id: string | null;
  size_id: string | null;
  print_id: string | null;
  min_qty: number | null;
  unit_cost: string | null;
  active: boolean;
  on_hand: number;
  reserved: number;
  incoming: number;
}
/** Outra grafia (vínculo) ou cadastro migrado; removable = vínculo puro, sem histórico. */
export interface CatalogAlias { id: string; alias: string; targetId: string; removable: boolean }
export interface Catalog {
  colors: Color[];
  garmentTypes: GarmentType[];
  sizes: Size[];
  prints: Print[];
  items: CatalogItem[];
  /** Cadastros migrados: o nome antigo é lido como o destino. */
  aliases: { colors: CatalogAlias[]; sizes: CatalogAlias[]; prints: CatalogAlias[]; garmentTypes: CatalogAlias[] };
}
export type CatalogKind = 'colors' | 'sizes' | 'garment-types' | 'prints';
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
  blockers: string[];
}
export interface MergeResult { source: string; target: string; items: number; onHand: number; reserved: number; incoming: number; movements: number }

export interface StockRow {
  id: string;
  kind: 'garment' | 'print';
  label: string;
  garment_type_name: string | null;
  color_name: string | null;
  color_hex: string | null;
  size_code: string | null;
  size_sort: number | null;
  print_code: string | null;
  print_name: string | null;
  min_qty: number | null;
  unit_cost: string | null;
  active: boolean;
  on_hand: number;
  reserved: number;
  incoming: number;
  free: number;
  to_buy: number;
}

export type PrintMode = 'none' | 'in_variation' | 'fixed' | 'custom' | 'sequence';
export interface Listing {
  id: string;
  external_product_id: string;
  title: string;
  garment_type_id: string | null;
  pieces_per_unit: number | null;
  print_mode: PrintMode | null;
  default_print_id: string | null;
  print_sequence: (string | null)[] | null;
  configured: boolean;
  sku_count: number;
  pending_skus: number;
  needs_attention: boolean;
  print_codes: { id: string; code_norm: string; print_id: string }[];
}
export interface SkuRow {
  id: string;
  listing_id: string;
  sku_raw: string;
  sku_norm: string;
  variation_name: string;
  size_code: string | null;
  composition_status: 'pending' | 'confirmed';
  last_published_qty: number | null;
  effect_lines: number;
  effect_units: number;
  pending_lines: number;
  /** Peças reservadas em pedidos a enviar (ainda não embalados). */
  open_pieces: number;
  components: { position: number; garment_item_id: string; print_item_id: string | null; requires_custom_print: boolean }[];
}

export interface PieceView {
  id: string;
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
  state: 'reserved' | 'consumed' | 'released' | 'returned';
  /** Peça pronta (devolução) usada no lugar de camiseta + estampa. */
  finished_piece_id: string | null;
  /** Peças prontas iguais disponíveis para esta peça. */
  finished_available: number;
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
  lines: { id: string; sku_raw: string; variation_name: string; listing_title: string; qty: number; reported_qty: number; returned_qty: number; status: string }[];
  pieces: PieceView[];
  tracking_codes: { code_norm: string; valid_format: boolean; source: string; first_seen_at: string }[];
  batches: { batch_id: string; name: string; sequence: number; total: number }[];
  blockers: string[];
}

export interface ImportSummary {
  dryRun: boolean;
  importId: string | null;
  totals: { orders: number; lines: number; skus: number; units: number };
  orders: { new: number; updated: number; unchanged: number; cancelled: number; historical: number; ignored: number };
  listings: { new: number; unconfigured: number };
  skus: { new: number; pendingInEffect: number };
  pendingLines: number;
  pieces: { reserved: number; consumed: number; released: number };
  returnReviewsOpened: number;
  movements: number;
  alerts: { kind: string; message: string; count: number }[];
  setup: ImportSetup | null;
}

interface Usage {
  skus: number;
  units: number;
  selected: boolean;
}
export interface ImportSetup {
  listings: {
    productRef: string;
    title: string;
    skus: number;
    piecesPerUnit: number;
    printMode: PrintMode | null;
    suggestedMode: PrintMode | null;
    chosen: boolean;
    reason: string;
  }[];
  catalog: {
    colors: (Usage & { key: string; name: string; linkedTo: string | null })[];
    sizes: (Usage & { code: string; linkedTo: string | null })[];
    prints: (Usage & { code: string; numeric: boolean; linkedTo: string | null })[];
    garments: (Usage & { key: string; garmentTypeName: string; colorKey: string; colorName: string; sizeCode: string; needsColor: boolean; needsSize: boolean })[];
    printItems: (Usage & { code: string; needsPrint: boolean })[];
    unread: { skuId: string; variationName: string; reason: string; units: number }[];
  };
  created: { colors: number; sizes: number; prints: number; garments: number; printItems: number };
  linked?: number;
  compositions: { confirmed: number; pending: number };
}

export type SetupSection = 'colors' | 'sizes' | 'prints' | 'garments' | 'printItems';
export type LinkSection = 'colors' | 'sizes' | 'prints';
export type ImportLinks = Record<LinkSection, { key: string; targetId: string }[]>;
export interface ImportOptions {
  exclude?: Record<SetupSection, string[]>;
  links?: ImportLinks;
  listings?: { productRef: string; piecesPerUnit: number; printMode: 'none' | 'in_variation' | 'custom' }[];
}

export const STATUS_LABELS: Record<string, string> = {
  unknown: 'Desconhecido',
  unpaid: 'Não pago',
  to_ship: 'A enviar',
  shipped: 'Enviado',
  delivered: 'Entregue',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

export const PRINT_MODE_LABELS: Record<PrintMode, string> = {
  none: 'Lisa (sem estampa)',
  in_variation: 'Sigla na variação',
  fixed: 'Estampa fixa',
  sequence: 'Mesma sequência em todas as variações',
  custom: 'Personalizada (definida com o cliente)',
};

export const MOVEMENT_LABELS: Record<string, string> = {
  initial_count: 'Contagem',
  purchase_ordered: 'Compra registrada',
  purchase_received: 'Compra recebida',
  purchase_cancelled: 'Compra cancelada',
  adjustment: 'Ajuste',
  reserve: 'Reserva',
  release: 'Liberação',
  consume: 'Baixa',
  undo_consume: 'Baixa desfeita',
  return: 'Devolução',
};
