import { Column, DataType, Model, PrimaryKey, Table, Default } from 'sequelize-typescript';

@Table({ tableName: 'users', underscored: true, updatedAt: false })
export class User extends Model {
  @PrimaryKey @Default(DataType.UUIDV4) @Column(DataType.UUID) declare id: string;
  @Column(DataType.TEXT) declare email: string;
  @Column(DataType.TEXT) declare name: string | null;
  @Column(DataType.TEXT) declare passwordHash: string;
  declare createdAt: Date;
}

@Table({ tableName: 'app_members', underscored: true, updatedAt: false })
export class AppMember extends Model {
  @PrimaryKey @Column(DataType.UUID) declare userId: string;
  declare createdAt: Date;
}
