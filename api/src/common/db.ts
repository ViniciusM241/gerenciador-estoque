import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';

/** Consulta SQL parametrizada (bind $1, $2...) retornando linhas. */
export async function sql<T extends object = Record<string, any>>(
  sequelize: Sequelize,
  query: string,
  bind: unknown[] = [],
  transaction?: Transaction,
): Promise<T[]> {
  return sequelize.query<T>(query, { type: QueryTypes.SELECT, bind, transaction });
}

/** Comando SQL sem retorno de linhas. */
export async function exec(
  sequelize: Sequelize,
  query: string,
  bind: unknown[] = [],
  transaction?: Transaction,
): Promise<void> {
  await sequelize.query(query, { bind, transaction });
}

/** Chave do lock consultivo para operações que tocam vários pedidos. */
export const ORDERS_ADVISORY_LOCK = 724_001;

export async function lockOrdersGlobally(sequelize: Sequelize, t: Transaction): Promise<void> {
  await sequelize.query('SELECT pg_advisory_xact_lock($1)', { bind: [ORDERS_ADVISORY_LOCK], transaction: t });
}
