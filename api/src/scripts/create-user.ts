/**
 * Cria (ou atualiza a senha de) um usuário e o inclui em app_members.
 * Não há cadastro público: este é o único caminho para criar usuários.
 *
 *   npm run user:create -- email@exemplo.com "senha forte" "Nome"
 */
import 'reflect-metadata';
import bcrypt from 'bcryptjs';
import { Sequelize } from 'sequelize';
import { readFileSync, existsSync } from 'node:fs';
import { connectionOptions } from '../database/connection.js';

if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const [email, password, name] = process.argv.slice(2);
if (!email || !password || password.length < 8) {
  console.error('Uso: npm run user:create -- <email> <senha com 8+ caracteres> [nome]');
  process.exit(1);
}

const { uri, ...options } = connectionOptions();
const sequelize = new Sequelize(uri, options);
const hash = await bcrypt.hash(password, 12);
await sequelize.transaction(async (t) => {
  const [rows] = await sequelize.query(
    `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, name = COALESCE(EXCLUDED.name, users.name)
     RETURNING id`,
    { bind: [email.trim().toLowerCase(), name ?? null, hash], transaction: t },
  );
  const id = (rows as { id: string }[])[0].id;
  await sequelize.query('INSERT INTO app_members (user_id) VALUES ($1) ON CONFLICT DO NOTHING', { bind: [id], transaction: t });
});
console.log(`Usuário ${email} pronto e incluído em app_members.`);
await sequelize.close();
