// server/db/runner.ts
import fs from 'fs';
import path from 'path';
import { getPool } from '../config/db';
import { env, isConfiguredDatabaseUrl } from '../config/env';

async function runSqlFile(filePath: string) {
  const pool = getPool();
  if (!pool) {
    throw new Error(
      'DATABASE_URL is missing or still set to a placeholder in Frontend/.env. ' +
      'Please paste your Supabase Session Pooler connection string before running migrate/seed.'
    );
  }
  const sql = fs.readFileSync(filePath, 'utf-8');
  console.log(`📄 Executing ${path.basename(filePath)}...`);
  await pool.query(sql);
  console.log(`✅ Completed ${path.basename(filePath)}`);
}

async function main() {
  const cmd = process.argv[2] || 'migrate';
  if (!isConfiguredDatabaseUrl(env.DATABASE_URL)) {
    console.error(
      '❌ DATABASE_URL is not configured in Frontend/.env.\n' +
      '   Paste your Supabase Session Pooler URI (IPv4, port 5432) into Frontend/.env and re-run.'
    );
    process.exit(1);
  }

  const dbDir = path.resolve(process.cwd(), 'server', 'db');

  try {
    if (cmd === 'migrate') {
      await runSqlFile(path.join(dbDir, 'migrations', '002_production_schema.sql'));
    } else if (cmd === 'seed') {
      await runSqlFile(path.join(dbDir, 'seeds', '002_seed_demo_data.sql'));
    } else if (cmd === 'setup') {
      await runSqlFile(path.join(dbDir, 'migrations', '002_production_schema.sql'));
      await runSqlFile(path.join(dbDir, 'seeds', '002_seed_demo_data.sql'));
    } else {
      console.error(`Unknown command '${cmd}'. Use 'migrate', 'seed', or 'setup'.`);
      process.exit(1);
    }
  } finally {
    const pool = getPool();
    if (pool) {
      await pool.end();
    }
  }
}

main().catch((err) => {
  console.error('❌ Database runner failed:', err);
  process.exit(1);
});
