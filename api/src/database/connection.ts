import pg from 'pg';
import type { Options } from 'sequelize';

/**
 * Opções de conexão do Postgres, por variáveis de ambiente.
 *
 * - DATABASE_URL       string de conexão. No Supabase em produção use o
 *                      "transaction pooler" (porta 6543) para a API serverless.
 * - DATABASE_SSL       disable (padrão em localhost) | require | verify (padrão fora de localhost).
 *                      verify confere o certificado com DATABASE_CA_CERT.
 * - DATABASE_CA_CERT   certificado da CA em PEM (no Supabase: Database → SSL → Download).
 *                      Aceita "\n" literais no lugar das quebras de linha.
 * - DB_POOL_MAX        conexões por instância (padrão 10; em serverless use 2–3).
 *
 * Mantenha em sincronia com database/config.cjs (usado pelas migrations).
 */
export function connectionOptions(env: NodeJS.ProcessEnv = process.env): Options & { uri: string } {
  const uri = env.DATABASE_URL;
  if (!uri) throw new Error('DATABASE_URL não definida');
  const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(uri);
  const mode = (env.DATABASE_SSL ?? (local ? 'disable' : 'verify')).toLowerCase();
  const ca = env.DATABASE_CA_CERT?.replace(/\\n/g, '\n');

  let ssl: false | { rejectUnauthorized: boolean; ca?: string } = false;
  if (mode === 'verify') {
    if (!ca) throw new Error('DATABASE_SSL=verify exige DATABASE_CA_CERT (certificado da CA do banco)');
    ssl = { rejectUnauthorized: true, ca };
  } else if (mode === 'require') {
    // Criptografa, mas não confere quem está do outro lado. Prefira "verify".
    ssl = { rejectUnauthorized: false };
  } else if (mode !== 'disable') {
    throw new Error(`DATABASE_SSL inválido: ${mode} (use disable, require ou verify)`);
  }

  return {
    uri,
    dialect: 'postgres',
    // Import estático: o Sequelize carrega o driver com require dinâmico, que o
    // empacotador da Vercel não enxerga ("Please install pg package manually").
    dialectModule: pg,
    logging: false,
    dialectOptions: ssl ? { ssl } : {},
    pool: { max: Number(env.DB_POOL_MAX ?? 10), min: 0, idle: 10_000, acquire: 30_000, evict: 10_000 },
  };
}
