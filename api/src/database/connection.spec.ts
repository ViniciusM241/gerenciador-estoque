import { describe, expect, it } from 'vitest';
import { connectionOptions } from './connection.js';

const CA = '-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----';

describe('connectionOptions', () => {
  it('localhost: sem SSL por padrão', () => {
    const o = connectionOptions({ DATABASE_URL: 'postgres://u:p@localhost:5433/db' });
    expect(o.dialectOptions).toEqual({});
    expect(o.pool?.max).toBe(10);
  });

  it('banco remoto exige o certificado da CA por padrão', () => {
    expect(() => connectionOptions({ DATABASE_URL: 'postgres://u:p@db.exemplo.com:6543/postgres' })).toThrow(/DATABASE_CA_CERT/);
    const o = connectionOptions({ DATABASE_URL: 'postgres://u:p@db.exemplo.com:6543/postgres', DATABASE_CA_CERT: CA, DB_POOL_MAX: '2' });
    expect(o.dialectOptions).toEqual({ ssl: { rejectUnauthorized: true, ca: '-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----' } });
    expect(o.pool?.max).toBe(2);
  });

  it('require criptografa sem conferir certificado; valor inválido é recusado', () => {
    const o = connectionOptions({ DATABASE_URL: 'postgres://u:p@db.exemplo.com/postgres', DATABASE_SSL: 'require' });
    expect(o.dialectOptions).toEqual({ ssl: { rejectUnauthorized: false } });
    expect(() => connectionOptions({ DATABASE_URL: 'postgres://u:p@db.exemplo.com/postgres', DATABASE_SSL: 'sim' })).toThrow(/inválido/);
  });
});
