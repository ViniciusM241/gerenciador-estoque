import { Column, DataType, Default, Model, PrimaryKey, Table } from 'sequelize-typescript';

export const MOVEMENT_TYPES = [
  'initial_count',
  'purchase_ordered',
  'purchase_received',
  'purchase_cancelled',
  'adjustment',
  'reserve',
  'release',
  'consume',
  'undo_consume',
  'return',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

@Table({ tableName: 'stock_balances', underscored: true, createdAt: false, updatedAt: 'updated_at' })
export class StockBalance extends Model {
  @PrimaryKey @Column(DataType.UUID) declare itemId: string;
  @Column(DataType.INTEGER) declare onHand: number;
  @Column(DataType.INTEGER) declare reserved: number;
  @Column(DataType.INTEGER) declare incoming: number;
}

/** Somente inserção: UPDATE/DELETE são bloqueados por trigger no banco. */
@Table({ tableName: 'stock_movements', underscored: true, updatedAt: false })
export class StockMovement extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare itemId: string;
  @Column(DataType.TEXT) declare type: MovementType;
  @Column(DataType.INTEGER) declare deltaOnHand: number;
  @Column(DataType.INTEGER) declare deltaReserved: number;
  @Column(DataType.INTEGER) declare deltaIncoming: number;
  @Column(DataType.UUID) declare orderPieceId: string | null;
  @Column(DataType.UUID) declare purchaseItemId: string | null;
  @Column(DataType.TEXT) declare reason: string | null;
  @Column(DataType.UUID) declare userId: string | null;
  @Column(DataType.TEXT) declare idempotencyKey: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'purchases', underscored: true, updatedAt: false })
export class Purchase extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare supplier: string | null;
  @Column(DataType.TEXT) declare status: 'open' | 'partial' | 'received' | 'cancelled';
  @Column(DataType.DATE) declare orderedAt: Date;
  @Column(DataType.TEXT) declare notes: string | null;
  @Column(DataType.UUID) declare userId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'purchase_items', underscored: true, updatedAt: false })
export class PurchaseItem extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare purchaseId: string;
  @Column(DataType.UUID) declare itemId: string;
  @Column(DataType.INTEGER) declare qtyOrdered: number;
  @Column(DataType.INTEGER) declare qtyReceived: number;
  @Column(DataType.INTEGER) declare qtyCancelled: number;
  declare createdAt: Date;
}
