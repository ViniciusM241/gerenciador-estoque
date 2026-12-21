import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from 'sequelize-typescript';

@Table({ tableName: 'colors', underscored: true, updatedAt: false })
export class Color extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare name: string;
  @Column(DataType.TEXT) declare nameNorm: string;
  @Column(DataType.TEXT) declare hex: string | null;
  @Default(true) @Column(DataType.BOOLEAN) declare active: boolean;
  @Column(DataType.UUID) declare mergedIntoId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'garment_types', underscored: true, updatedAt: false })
export class GarmentType extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare name: string;
  @Default(false) @Column(DataType.BOOLEAN) declare isDefault: boolean;
  @Column(DataType.UUID) declare mergedIntoId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'sizes', underscored: true, updatedAt: false })
export class Size extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare code: string;
  @Default(0) @Column(DataType.INTEGER) declare sortOrder: number;
  @Column(DataType.UUID) declare mergedIntoId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'prints', underscored: true, updatedAt: false })
export class Print extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare name: string;
  @Column(DataType.TEXT) declare code: string;
  @Column(DataType.TEXT) declare codeNorm: string;
  @Column(DataType.TEXT) declare imagePath: string | null;
  @Default(true) @Column(DataType.BOOLEAN) declare active: boolean;
  @Column(DataType.UUID) declare mergedIntoId: string | null;
  declare createdAt: Date;
}

@Table({ tableName: 'stock_items', underscored: true, updatedAt: false })
export class StockItem extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare kind: 'garment' | 'print';
  @ForeignKey(() => GarmentType) @Column(DataType.UUID) declare garmentTypeId: string | null;
  @ForeignKey(() => Color) @Column(DataType.UUID) declare colorId: string | null;
  @ForeignKey(() => Size) @Column(DataType.UUID) declare sizeId: string | null;
  @ForeignKey(() => Print) @Column(DataType.UUID) declare printId: string | null;
  @Column(DataType.INTEGER) declare minQty: number | null;
  @Column(DataType.DECIMAL(12, 2)) declare unitCost: string | null;
  @Default(true) @Column(DataType.BOOLEAN) declare active: boolean;
  declare createdAt: Date;

  @BelongsTo(() => GarmentType) declare garmentType?: GarmentType;
  @BelongsTo(() => Color) declare color?: Color;
  @BelongsTo(() => Size) declare size?: Size;
  @BelongsTo(() => Print) declare print?: Print;
}
