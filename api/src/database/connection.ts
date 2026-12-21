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
 * - DB_POOL_MAX        conexões por instância (padrão 10; na Vercel, 3).
 *                      Na Vercel com o session pooler do Supabase (porta 5432), que
 *                      prende uma vaga por conexão, o limite cai para 1 e há aviso no log.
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

  const serverless = !!env.VERCEL;
  let poolMax = Number(env.DB_POOL_MAX ?? (serverless ? 3 : 10));
  if (serverless && isSupabaseSessionPooler(uri)) {
    console.warn(
      'DATABASE_URL usa o session pooler do Supabase (porta 5432): cada instância prende conexões e o limite do projeto ' +
        'se esgota (EMAXCONNSESSION). Use a string do Transaction pooler (porta 6543). Limitando a 1 conexão por instância.',
    );
    poolMax = 1;
  }

  return {
    uri,
    dialect: 'postgres',
    // Import estático: o Sequelize carrega o driver com require dinâmico, que o
    // empacotador da Vercel não enxerga ("Please install pg package manually").
    dialectModule: pg,
    logging: false,
    dialectOptions: ssl ? { ssl } : {},
    pool: { max: poolMax, min: 0, idle: 10_000, acquire: 30_000, evict: 10_000 },
  };
}

/** Pooler do Supabase em modo sessão: host *.pooler.supabase.com na porta 5432. */
export function isSupabaseSessionPooler(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.hostname.endsWith('.pooler.supabase.com') && (u.port || '5432') === '5432';
  } catch {
    return false;
  }
}
