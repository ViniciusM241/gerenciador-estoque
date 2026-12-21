import { execSync } from 'node:child_process';

/** Recria o banco de teste do zero usando as migrations. */
export default function setup() {
  const env = {
    ...process.env,
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://estoque:estoque@localhost:5435/estoque_test',
  };
  const run = (cmd: string) => execSync(`npx sequelize-cli ${cmd} --options-path .sequelizerc.cjs`, { env, stdio: 'pipe' });
  run('db:migrate:undo:all');
  run('db:migrate');
}
