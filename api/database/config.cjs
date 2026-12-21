// Configuração usada pelo sequelize-cli (migrations).
// Mesmas regras de SSL de src/database/connection.ts (mantenha em sincronia).
// Em produção (Supabase), rode as migrations pelo "session pooler" (porta 5432 do pooler)
// ou pela conexão direta; o "transaction pooler" (6543) é só para a API.
const fs = require('fs');
const path = require('path');

const envFile = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const url = process.env.DATABASE_URL;
const local = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url ?? '');
const mode = (process.env.DATABASE_SSL ?? (local ? 'disable' : 'verify')).toLowerCase();
const ca = process.env.DATABASE_CA_CERT ? process.env.DATABASE_CA_CERT.replace(/\\n/g, '\n') : undefined;

let ssl = false;
if (mode === 'verify') {
  if (!ca) throw new Error('DATABASE_SSL=verify exige DATABASE_CA_CERT (certificado da CA do banco)');
  ssl = { rejectUnauthorized: true, ca };
} else if (mode === 'require') {
  ssl = { rejectUnauthorized: false };
} else if (mode !== 'disable') {
  throw new Error(`DATABASE_SSL inválido: ${mode} (use disable, require ou verify)`);
}

const base = {
  url,
  dialect: 'postgres',
  dialectOptions: ssl ? { ssl } : {},
  migrationStorageTableName: 'sequelize_meta',
  logging: false,
};

module.exports = { development: base, test: base, production: base };
