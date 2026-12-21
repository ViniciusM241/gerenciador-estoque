import { Column, DataType, Default, Model, PrimaryKey, Table } from 'sequelize-typescript';

export type PrintMode = 'none' | 'in_variation' | 'fixed' | 'custom' | 'sequence';

@Table({ tableName: 'listings', underscored: true, updatedAt: false })
export class Listing extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare externalProductId: string;
  @Column(DataType.TEXT) declare title: string;
  @Column(DataType.UUID) declare garmentTypeId: string | null;
  @Column(DataType.INTEGER) declare piecesPerUnit: number | null;
  @Column(DataType.TEXT) declare printMode: PrintMode | null;
  @Column(DataType.UUID) declare defaultPrintId: string | null;
  @Column(DataType.ARRAY(DataType.UUID)) declare printSequence: (string | null)[] | null;
  @Default(false) @Column(DataType.BOOLEAN) declare configured: boolean;
  declare createdAt: Date;
}

@Table({ tableName: 'listing_print_codes', underscored: true, updatedAt: false })
export class ListingPrintCode extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare listingId: string;
  @Column(DataType.TEXT) declare codeNorm: string;
  @Column(DataType.UUID) declare printId: string;
  declare createdAt: Date;
}

@Table({ tableName: 'skus', underscored: true, updatedAt: false })
export class Sku extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare listingId: string;
  @Column(DataType.TEXT) declare skuRaw: string;
  @Column(DataType.TEXT) declare skuNorm: string;
  @Column(DataType.TEXT) declare variationName: string;
  @Column(DataType.TEXT) declare sizeCode: string | null;
  @Default('pending') @Column(DataType.TEXT) declare compositionStatus: 'pending' | 'confirmed';
  @Column(DataType.INTEGER) declare lastPublishedQty: number | null;
  declare createdAt: Date;
}

@Table({ tableName: 'sku_components', underscored: true, updatedAt: false })
export class SkuComponent extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.UUID) declare skuId: string;
  @Column(DataType.INTEGER) declare position: number;
  @Column(DataType.UUID) declare garmentItemId: string;
  @Column(DataType.UUID) declare printItemId: string | null;
  @Default(false) @Column(DataType.BOOLEAN) declare requiresCustomPrint: boolean;
  declare createdAt: Date;
}
