// server/config/db.ts
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env, isConfiguredDatabaseUrl } from './env';

let pool: Pool | null = null;
let dbConnected = false;
let lastDbError: string | null = null;

function isLocalDatabaseHost(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const host = (parsed.hostname || '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

export function getPool(): Pool | null {
  if (pool) return pool;
  const connStr = env.DATABASE_URL;
  if (!isConfiguredDatabaseUrl(connStr)) {
    return null;
  }

  const isLocal = isLocalDatabaseHost(connStr);
  pool = new Pool({
    connectionString: connStr,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });

  pool.on('error', (err) => {
    console.error('[PG Pool] Unexpected idle client error:', err.message);
    lastDbError = err.message;
  });

  return pool;
}

export async function checkDbConnection(): Promise<boolean> {
  const activePool = getPool();
  if (!activePool) {
    dbConnected = false;
    lastDbError = 'DATABASE_URL is not configured (using in-memory fallback)';
    return false;
  }

  try {
    await activePool.query('SELECT 1');
    dbConnected = true;
    lastDbError = null;
    console.log('✅ PostgreSQL connected successfully.');
    return true;
  } catch (err: any) {
    dbConnected = false;
    lastDbError = err?.message || 'PostgreSQL connection failed';
    console.warn(`⚠️ PostgreSQL unavailable (${lastDbError}). Falling back to in-memory store.`);
    return false;
  }
}

export function isDbConnected(): boolean {
  return dbConnected && pool !== null;
}

export function getLastDbError(): string | null {
  return lastDbError;
}

export async function query<T extends QueryResultRow = any>(
  text: string,
  params?: any[]
): Promise<QueryResult<T>> {
  const activePool = getPool();
  if (!activePool) {
    throw new Error('PostgreSQL pool is not configured.');
  }
  return activePool.query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const activePool = getPool();
  if (!activePool) {
    throw new Error('PostgreSQL pool is not configured.');
  }
  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
