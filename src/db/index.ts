import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
  var _postgresFallbackPool: Pool | undefined;
  var _postgresResolvedPool: Promise<Pool> | undefined;
  var _postgresActiveProvider: 'supabase' | 'postgres_url' | 'cloud_sql' | undefined;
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
    return (
      host.includes('supabase.co') ||
      host.includes('supabase.com') ||
      host.includes('pooler.')
    );
  }

  return false;
}

function isTemplatePlaceholder(value: string): boolean {
  return /\[(?:YOUR[^\]]*|SUA[-_ ]?SENHA|SENHA|PROJECT[-_ ]?REF)\]/i.test(value);
}

function getConnectionString(): string {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.SUPABASE_DB_URL,
    process.env.DIRECT_URL,
    process.env.POSTGRES_URL_NON_POOLING,
  ];
  for (const candidate of candidates) {
    const raw = candidate?.trim() || '';
    if (raw && !isTemplatePlaceholder(raw)) {
      return raw;
    }
  }
  return '';
}

function sanitizeConnectionStringForPg(connectionString: string, useSsl: boolean): string {
  if (!useSsl) return connectionString;
  try {
    const parsed = new URL(connectionString);
    // Avoid pg v8+ sslmode=require/verify-full overriding our explicit TLS config on Supabase poolers
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('supa');
    return parsed.toString();
  } catch {
    return connectionString;
  }
}

function hasFallbackSqlEnv(): boolean {
  return Boolean(!process.env.VERCEL && process.env.SQL_HOST && process.env.SQL_DB_NAME);
}

export function isDatabaseConfigured(): boolean {
  return Boolean(
    getConnectionString() ||
      (process.env.SQL_HOST?.trim() && process.env.SQL_DB_NAME?.trim())
  );
}

export function getDatabaseRuntimeInfo() {
  const connectionString = getConnectionString();
  const configured = isDatabaseConfigured();
  const inferredProvider: 'supabase' | 'postgres_url' | 'cloud_sql' | 'unconfigured' =
    !configured
      ? 'unconfigured'
      : global._postgresActiveProvider ??
        (connectionString.includes('supabase.co') || connectionString.includes('supabase.com')
          ? 'supabase'
          : connectionString
            ? 'postgres_url'
            : 'cloud_sql');

  return {
    configured,
    provider: inferredProvider,
    runtime: process.env.VERCEL ? 'vercel_serverless' : 'node_server',
    sslEnabled:
      inferredProvider === 'cloud_sql'
        ? shouldUseSsl(undefined, process.env.SQL_HOST)
        : inferredProvider === 'unconfigured'
          ? false
          : shouldUseSsl(connectionString || undefined, process.env.SQL_HOST),
  };
}

function buildSqlHostPool(isServerless: boolean): Pool {
  const config: PoolConfig = {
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
  const p = new Pool(config);
  p.on('error', (err) => {
    console.error('Unexpected error on idle fallback SQL pool client:', err);
  });
  return p;
}

async function resolveActivePool(): Promise<Pool> {
  const primary = global._postgresPool!;
  const fallback = global._postgresFallbackPool;
  if (!fallback) return primary;

  if (!global._postgresResolvedPool) {
    global._postgresResolvedPool = (async () => {
      try {
        await primary.query('SELECT 1');
        return primary;
      } catch {
        global._postgresActiveProvider = 'cloud_sql';
        void primary.end().catch(() => {});
        return fallback;
      }
    })();
  }
  return global._postgresResolvedPool;
}

export const createPool = (): Pool => {
  if (!global._postgresPool) {
    const connectionString = getConnectionString();
    const isServerless = Boolean(process.env.VERCEL);
    const canFallback = Boolean(connectionString && hasFallbackSqlEnv());
    const useSsl = shouldUseSsl(connectionString || undefined, process.env.SQL_HOST);

    const primaryConfig: PoolConfig = connectionString
      ? {
          connectionString: sanitizeConnectionStringForPg(connectionString, useSsl),
          ssl: useSsl ? { rejectUnauthorized: false } : undefined,
          max: isServerless ? 3 : 10,
          idleTimeoutMillis: isServerless ? 10000 : 30000,
          connectionTimeoutMillis: canFallback ? 4000 : 15000,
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

    global._postgresPool = new Pool(primaryConfig);
    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });

    if (canFallback) {
      global._postgresFallbackPool = buildSqlHostPool(isServerless);
    }
  }

  const primary = global._postgresPool;
  if (!global._postgresFallbackPool) {
    return primary;
  }

  return new Proxy(primary, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return (...args: unknown[]) => {
          const last = args[args.length - 1];
          if (typeof last === 'function') {
            resolveActivePool()
              .then((p) => (p.query as (...a: unknown[]) => unknown)(...args))
              .catch((err) => (last as (e: unknown) => void)(err));
            return undefined;
          }
          return resolveActivePool().then((p) =>
            (p.query as (...a: unknown[]) => Promise<unknown>)(...args)
          );
        };
      }
      if (prop === 'connect') {
        return (...args: unknown[]) => {
          const last = args[args.length - 1];
          if (typeof last === 'function') {
            resolveActivePool()
              .then((p) => (p.connect as (...a: unknown[]) => unknown)(...args))
              .catch((err) => (last as (e: unknown) => void)(err));
            return undefined;
          }
          return resolveActivePool().then((p) => p.connect());
        };
      }
      if (prop === 'end') {
        return async () => {
          await Promise.allSettled([
            target.end(),
            global._postgresFallbackPool?.end(),
          ]);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

export const pool = createPool();

export const db = drizzle(pool, { schema });
