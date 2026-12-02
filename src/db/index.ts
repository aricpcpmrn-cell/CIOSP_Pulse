import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('/')
  );
}

function shouldUseSsl(connectionString?: string, host?: string): boolean {
  if (process.env.DB_SSL === 'false') return false;
  if (process.env.DB_SSL === 'true') return true;

  if (connectionString) {
    try {
      const parsed = new URL(connectionString);
      if (parsed.searchParams.get('sslmode') === 'disable') return false;
      return !isLocalHostname(parsed.hostname);
    } catch {
      return true;
    }
  }

  if (host) {
    return host.includes('supabase.co') || host.includes('supabase.com') || host.includes('pooler.');
  }

  return false;
}

export function getDatabaseRuntimeInfo() {
  const connectionString =
    process.env.DATABASE_URL?.trim() || process.env.SUPABASE_DB_URL?.trim() || '';
  const isSupabase =
    connectionString.includes('supabase.co') ||
    connectionString.includes('supabase.com') ||
    Boolean(process.env.SUPABASE_URL?.trim() || process.env.VITE_SUPABASE_URL?.trim());

  return {
    provider: isSupabase ? 'supabase' : connectionString ? 'postgres_url' : 'cloud_sql',
    runtime: process.env.VERCEL ? 'vercel_serverless' : 'node_server',
    sslEnabled: shouldUseSsl(connectionString || undefined, process.env.SQL_HOST),
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    const connectionString =
      process.env.DATABASE_URL?.trim() || process.env.SUPABASE_DB_URL?.trim() || '';
    const isServerless = Boolean(process.env.VERCEL);

    const poolConfig: PoolConfig = connectionString
      ? {
          connectionString,
          ssl: shouldUseSsl(connectionString)
            ? { rejectUnauthorized: false }
            : undefined,
          max: isServerless ? 3 : 10,
          idleTimeoutMillis: isServerless ? 10000 : 30000,
          connectionTimeoutMillis: 15000,
        }
      : {
          host: process.env.SQL_HOST,
          port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : 5432,
          user: process.env.SQL_USER,
          password: process.env.SQL_PASSWORD,
          database: process.env.SQL_DB_NAME,
          ssl: shouldUseSsl(undefined, process.env.SQL_HOST)
            ? { rejectUnauthorized: false }
            : undefined,
          max: isServerless ? 3 : 10,
          idleTimeoutMillis: isServerless ? 10000 : 30000,
          connectionTimeoutMillis: 15000,
        };

    global._postgresPool = new Pool(poolConfig);

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });
