import { Column, DataType, Default, Model, PrimaryKey, Table } from 'sequelize-typescript';

export const INTERNAL_STATUSES = ['unpaid', 'to_ship', 'shipped', 'delivered', 'completed', 'cancelled'] as const;
export type InternalStatus = (typeof INTERNAL_STATUSES)[number];
export type OrderStatus = InternalStatus | 'unknown';

@Table({ tableName: 'orders', underscored: true })
export class Order extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare externalId: string;
  @Column(DataType.TEXT) declare status: OrderStatus;
  @Column(DataType.TEXT) declare externalStatus: string;
  @Column(DataType.TEXT) declare returnStatus: string | null;
  @Column(DataType.DATE) declare orderedAt: Date;
  @Column(DataType.DATE) declare paidAt: Date | null;
  @Column(DataType.DATE) declare shipBy: Date | null;
  @Column(DataType.DATE) declare packedAt: Date | null;
  @Column(DataType.UUID) declare packedBy: string | null;
  @Default(false) @Column(DataType.BOOLEAN) declare isHistorical: boolean;
  @Column(DataType.UUID) declare lastImportId: string | null;
  declare createdAt: Date;
  declare updatedAt: Date;
}

@Table({ tableName: 'order_tracking_codes', underscored: true, updatedAt: false })
export class OrderTrackingCode extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare orderId: string;
  @Column(DataType.TEXT) declare codeNorm: string;
  @Column(DataType.TEXT) declare rawValue: string;
  @Default(true) @Column(DataType.BOOLEAN) declare validFormat: boolean;
  @Default('import') @Column(DataType.TEXT) declare source: 'import' | 'scan';
  @Column(DataType.DATE) declare firstSeenAt: Date;
  declare createdAt: Date;
}

@Table({ tableName: 'order_lines', underscored: true, updatedAt: false })
export class OrderLine extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare orderId: string;
  @Column(DataType.UUID) declare skuId: string;
  @Column(DataType.INTEGER) declare qty: number;
  @Column(DataType.INTEGER) declare reportedQty: number;
  @Default(0) @Column(DataType.INTEGER) declare returnedQty: number;
  @Default('pending') @Column(DataType.TEXT) declare status: 'pending' | 'expanded';
  declare createdAt: Date;
}

export type PieceState = 'reserved' | 'consumed' | 'released' | 'returned';
export type PrintStatus = 'none' | 'defined' | 'awaiting_customer';

@Table({ tableName: 'order_pieces', underscored: true })
export class OrderPiece extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare orderLineId: string;
  @Column(DataType.INTEGER) declare unitIndex: number;
  @Column(DataType.INTEGER) declare position: number;
  @Column(DataType.UUID) declare garmentItemId: string;
  @Column(DataType.UUID) declare printItemId: string | null;
  @Column(DataType.TEXT) declare printStatus: PrintStatus;
  @Column(DataType.TEXT) declare customPrintNote: string | null;
  @Default(false) @Column(DataType.BOOLEAN) declare customPrintReady: boolean;
  @Default('reserved') @Column(DataType.TEXT) declare state: PieceState;
  declare createdAt: Date;
  declare updatedAt: Date;
}

@Table({ tableName: 'status_map', underscored: true, updatedAt: false })
export class StatusMap extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare pattern: string;
  @Column(DataType.TEXT) declare match: 'exact' | 'prefix';
  @Column(DataType.TEXT) declare internalStatus: InternalStatus;
  declare createdAt: Date;
}

@Table({ tableName: 'imports', underscored: true, updatedAt: false })
export class Import extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare fileName: string;
  @Column(DataType.TEXT) declare fileHash: string;
  @Column(DataType.JSONB) declare summary: unknown;
  @Column(DataType.UUID) declare userId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'batches', underscored: true, updatedAt: false })
export class Batch extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare name: string;
  @Column(DataType.UUID) declare createdBy: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'batch_orders', underscored: true, updatedAt: false })
export class BatchOrder extends Model {
  @PrimaryKey @Column(DataType.UUID) declare batchId: string;
  @PrimaryKey @Column(DataType.UUID) declare orderId: string;
  @Column(DataType.INTEGER) declare sequence: number;
  declare createdAt: Date;
}

export type ReturnResolution = 'restock_plain' | 'finished_piece' | 'discard' | 'not_returned';

@Table({ tableName: 'return_reviews', underscored: true, updatedAt: false })
export class ReturnReview extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare orderPieceId: string;
  @Column(DataType.TEXT) declare reason: 'return_request' | 'cancelled_after_pack';
  @Column(DataType.TEXT) declare resolution: ReturnResolution | null;
  @Column(DataType.DATE) declare resolvedAt: Date | null;
  @Column(DataType.UUID) declare resolvedBy: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'finished_pieces', underscored: true, updatedAt: false })
export class FinishedPiece extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare garmentItemId: string;
  @Column(DataType.UUID) declare printItemId: string | null;
  @Column(DataType.TEXT) declare customPrintNote: string | null;
  @Column(DataType.INTEGER) declare qty: number;
  @Column(DataType.UUID) declare returnReviewId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'settings', underscored: true, createdAt: false, updatedAt: 'updated_at' })
export class Setting extends Model {
  @PrimaryKey @Column(DataType.INTEGER) declare id: number;
  @Column(DataType.DATE) declare stockCutoffAt: Date | null;
  @Column(DataType.TEXT) declare customerMessage: string;
}

@Table({ tableName: 'heartbeats', underscored: true, timestamps: false })
export class Heartbeat extends Model {
  @PrimaryKey @Column(DataType.INTEGER) declare id: number;
  @Column(DataType.DATE) declare lastSeenAt: Date;
}
