import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
  var _postgresFallbackPool: Pool | undefined;
  var _postgresResolvedPool: Promise<Pool> | undefined;
  var _postgresActiveProvider: 'supabase' | 'postgres_url' | 'cloud_sql' | undefined;
}

export type DatabaseDiagnosticCode =
  | 'ok'
  | 'missing_env'
  | 'auth_failed'
  | 'pooler_tenant_error'
  | 'ssl_error'
  | 'ipv6_direct_on_serverless'
  | 'host_unreachable'
  | 'timeout'
  | 'connection_error';

export type DatabaseConnectionMode =
  | 'pooler_transaction'
  | 'pooler_session'
  | 'direct'
  | 'cloud_sql'
  | 'unconfigured';

export interface DatabaseDiagnosticResult {
  configured: boolean;
  connected: boolean;
  provider: 'supabase' | 'postgres_url' | 'cloud_sql' | 'unconfigured';
  connectionMode: DatabaseConnectionMode;
  runtime: 'vercel_serverless' | 'node_server';
  sslEnabled: boolean;
  diagnostic: DatabaseDiagnosticCode;
  hint: string | null;
  schemaStatus: 'ready' | 'pending_migrations' | 'unknown';
  missingTables: string[];
  missingColumns: string[];
}

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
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
  const dbSsl = cleanEnvValue(process.env.DB_SSL).toLowerCase();
  if (dbSsl === 'false') return false;
  if (dbSsl === 'true') return true;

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
    const raw = cleanEnvValue(candidate);
    if (raw && !isTemplatePlaceholder(raw)) {
      return raw;
    }
  }
  return '';
}

function inspectConnectionUrl(connectionString: string): {
  mode: DatabaseConnectionMode;
  isDirectSupabaseHost: boolean;
  port: string | null;
} {
  if (!connectionString) {
    if (!process.env.VERCEL && cleanEnvValue(process.env.SQL_HOST) && cleanEnvValue(process.env.SQL_DB_NAME)) {
      return { mode: 'cloud_sql', isDirectSupabaseHost: false, port: cleanEnvValue(process.env.SQL_PORT) || '5432' };
    }
    return { mode: 'unconfigured', isDirectSupabaseHost: false, port: null };
  }

  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port || '5432';
    const isPooler = host.includes('pooler.supabase.com') || host.includes('pooler.');
    const isDirectSupabaseHost = /^db\.[a-z0-9-]+\.supabase\.co$/i.test(host);

    if (isPooler && port === '6543') {
      return { mode: 'pooler_transaction', isDirectSupabaseHost: false, port };
    }
    if (isPooler) {
      return { mode: 'pooler_session', isDirectSupabaseHost: false, port };
    }
    return { mode: 'direct', isDirectSupabaseHost, port };
  } catch {
    return { mode: 'direct', isDirectSupabaseHost: false, port: null };
  }
}

function sanitizeConnectionStringForPg(connectionString: string, useSsl: boolean): string {
  try {
    const parsed = new URL(connectionString);
    // Remove query params that conflict with node-postgres TLS or Supavisor Transaction Pooler (port 6543)
    parsed.searchParams.delete('pgbouncer');
    parsed.searchParams.delete('supa');
    if (useSsl) {
      parsed.searchParams.delete('sslmode');
    }
    return parsed.toString();
  } catch {
    return connectionString;
  }
}

function hasFallbackSqlEnv(): boolean {
  return Boolean(
    !process.env.VERCEL &&
      cleanEnvValue(process.env.SQL_HOST) &&
      cleanEnvValue(process.env.SQL_DB_NAME)
  );
}

export function isDatabaseConfigured(): boolean {
  return Boolean(
    getConnectionString() ||
      (!process.env.VERCEL &&
        cleanEnvValue(process.env.SQL_HOST) &&
        cleanEnvValue(process.env.SQL_DB_NAME))
  );
}

export function getDatabaseRuntimeInfo() {
  const connectionString = getConnectionString();
  const configured = isDatabaseConfigured();
  const inspected = inspectConnectionUrl(connectionString);
  const inferredProvider: 'supabase' | 'postgres_url' | 'cloud_sql' | 'unconfigured' =
    !configured
      ? 'unconfigured'
      : global._postgresActiveProvider ??
        (connectionString.includes('supabase.co') || connectionString.includes('supabase.com')
          ? 'supabase'
          : connectionString
            ? 'postgres_url'
            : 'cloud_sql');

  const connectionMode: DatabaseConnectionMode =
    inferredProvider === 'cloud_sql' ? 'cloud_sql' : inspected.mode;

  return {
    configured,
    provider: inferredProvider,
    connectionMode,
    runtime: (process.env.VERCEL ? 'vercel_serverless' : 'node_server') as
      | 'vercel_serverless'
      | 'node_server',
    sslEnabled:
      inferredProvider === 'cloud_sql'
        ? shouldUseSsl(undefined, cleanEnvValue(process.env.SQL_HOST))
        : inferredProvider === 'unconfigured'
          ? false
          : shouldUseSsl(connectionString || undefined, cleanEnvValue(process.env.SQL_HOST)),
  };
}

export function classifyDatabaseError(error: unknown): {
  diagnostic: DatabaseDiagnosticCode;
  hint: string;
  pgCode: string | null;
  errno: string | null;
  syscall: string | null;
} {
  const errObj = (error ?? {}) as {
    code?: string;
    errno?: string | number;
    syscall?: string;
    message?: string;
    cause?: { code?: string; errno?: string | number; syscall?: string; message?: string };
  };
  const pgCode = String(errObj.code || errObj.cause?.code || '');
  const errno = errObj.errno != null ? String(errObj.errno) : errObj.cause?.errno != null ? String(errObj.cause.errno) : null;
  const syscall = errObj.syscall || errObj.cause?.syscall || null;
  const rawMsg = [
    error instanceof Error ? error.message : '',
    errObj.cause?.message || '',
  ]
    .filter(Boolean)
    .join(' ');

  const connectionString = getConnectionString();
  const inspected = inspectConnectionUrl(connectionString);

  if (pgCode === '28P01' || pgCode === '28000' || /password authentication failed/i.test(rawMsg)) {
    return {
      diagnostic: 'auth_failed',
      hint: 'Falha de autenticação PostgreSQL. Verifique usuário e senha em DATABASE_URL (caracteres especiais na senha devem ser codificados em URL).',
      pgCode: pgCode || null,
      errno,
      syscall,
    };
  }

  if (pgCode === 'XX000' || /Tenant or user not found/i.test(rawMsg)) {
    return {
      diagnostic: 'pooler_tenant_error',
      hint: 'Pooler do Supabase recusou o tenant/usuário. Em Transaction Mode (porta 6543), o usuário deve ter o formato postgres.<project-ref>.',
      pgCode: pgCode || null,
      errno,
      syscall,
    };
  }

  if (
    /SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED|ERR_TLS|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF/i.test(
      `${pgCode} ${rawMsg}`
    ) ||
    /ssl|tls|certificate/i.test(rawMsg)
  ) {
    return {
      diagnostic: 'ssl_error',
      hint: 'Falha na negociação SSL/TLS com o banco PostgreSQL. Remova parâmetros sslmode conflitantes da DATABASE_URL.',
      pgCode: pgCode || null,
      errno,
      syscall,
    };
  }

  if (
    process.env.VERCEL &&
    inspected.isDirectSupabaseHost &&
    (['ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN'].includes(pgCode) ||
      /ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN/i.test(rawMsg))
  ) {
    return {
      diagnostic: 'ipv6_direct_on_serverless',
      hint: 'DATABASE_URL aponta para a conexão direta IPv6 do Supabase (db.<ref>.supabase.co:5432), incompatível com funções Serverless IPv4 da Vercel. Use o Connection Pooler (pooler.supabase.com:6543).',
      pgCode: pgCode || null,
      errno,
      syscall,
    };
  }

  if (
    ['ETIMEDOUT', 'ECONNRESET'].includes(pgCode) ||
    /timeout|ETIMEDOUT|Connection terminated unexpectedly/i.test(rawMsg)
  ) {
    return {
      diagnostic: 'timeout',
      hint: 'Tempo limite excedido ao conectar ao banco PostgreSQL. Verifique se o projeto Supabase está ativo (não pausado) e usando o Pooler na porta 6543.',
      pgCode: pgCode || null,
      errno,
      syscall,
    };
  }

  if (
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'].includes(pgCode) ||
    /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH/i.test(rawMsg)
  ) {
    return {
      diagnostic: 'host_unreachable',
      hint: 'Host do banco PostgreSQL inacessível. Verifique o endereço em DATABASE_URL e se o projeto Supabase está online.',
      pgCode: pgCode || null,
      errno,
      syscall,
    };
  }

  return {
    diagnostic: 'connection_error',
    hint: 'Não foi possível estabelecer conexão com o banco PostgreSQL. Consulte os logs da Vercel para o código técnico.',
    pgCode: pgCode || null,
    errno,
    syscall,
  };
}

function buildSqlHostPool(isServerless: boolean): Pool {
  const host = cleanEnvValue(process.env.SQL_HOST);
  const config: PoolConfig = {
    host,
    port: process.env.SQL_PORT ? Number(cleanEnvValue(process.env.SQL_PORT)) : 5432,
    user: cleanEnvValue(process.env.SQL_USER),
    password: cleanEnvValue(process.env.SQL_PASSWORD),
    database: cleanEnvValue(process.env.SQL_DB_NAME),
    ssl: shouldUseSsl(undefined, host) ? { rejectUnauthorized: false } : undefined,
    max: isServerless ? 2 : 10,
    idleTimeoutMillis: isServerless ? 5000 : 30000,
    allowExitOnIdle: isServerless,
    connectionTimeoutMillis: 12000,
  };
  const p = new Pool(config);
  p.on('error', (err) => {
    const info = classifyDatabaseError(err);
    console.error('Idle fallback SQL pool error:', {
      diagnostic: info.diagnostic,
      pgCode: info.pgCode,
      syscall: info.syscall,
    });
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
    const sqlHost = cleanEnvValue(process.env.SQL_HOST);
    const useSsl = shouldUseSsl(connectionString || undefined, sqlHost || undefined);

    // Note: node-postgres (pg) with drizzle-orm/node-postgres uses unnamed prepared statements
    // by default (no QueryConfig.name), making it natively compatible with Supabase Transaction Pooler (port 6543).
    const primaryConfig: PoolConfig = connectionString
      ? {
          connectionString: sanitizeConnectionStringForPg(connectionString, useSsl),
          ssl: useSsl ? { rejectUnauthorized: false } : undefined,
          max: isServerless ? 2 : 10,
          idleTimeoutMillis: isServerless ? 5000 : 30000,
          allowExitOnIdle: isServerless,
          connectionTimeoutMillis: canFallback ? 4000 : 12000,
        }
      : {
          host: sqlHost || undefined,
          port: process.env.SQL_PORT ? Number(cleanEnvValue(process.env.SQL_PORT)) : 5432,
          user: cleanEnvValue(process.env.SQL_USER) || undefined,
          password: cleanEnvValue(process.env.SQL_PASSWORD) || undefined,
          database: cleanEnvValue(process.env.SQL_DB_NAME) || undefined,
          ssl: shouldUseSsl(undefined, sqlHost || undefined)
            ? { rejectUnauthorized: false }
            : undefined,
          max: isServerless ? 2 : 10,
          idleTimeoutMillis: isServerless ? 5000 : 30000,
          allowExitOnIdle: isServerless,
          connectionTimeoutMillis: 12000,
        };

    global._postgresPool = new Pool(primaryConfig);
    global._postgresPool.on('error', (err) => {
      const info = classifyDatabaseError(err);
      console.error('Idle SQL pool error:', {
        diagnostic: info.diagnostic,
        pgCode: info.pgCode,
        syscall: info.syscall,
      });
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

const REQUIRED_TABLES = [
  'users',
  'profiles',
  'audit_logs',
  'police_reports',
  'report_incidents',
  'productivity_tasks',
] as const;

const REQUIRED_PROFILE_COLUMNS = ['cpf', 'must_change_password'] as const;

export async function diagnoseDatabaseConnection(): Promise<DatabaseDiagnosticResult> {
  const runtimeInfo = getDatabaseRuntimeInfo();

  if (!runtimeInfo.configured) {
    return {
      ...runtimeInfo,
      connected: false,
      diagnostic: 'missing_env',
      hint: 'Configure DATABASE_URL (Connection Pooler porta 6543 do Supabase) nas variáveis de ambiente de Production na Vercel e refaça o deploy.',
      schemaStatus: 'unknown',
      missingTables: [],
      missingColumns: [],
    };
  }

  try {
    await pool.query('SELECT 1');
  } catch (err) {
    const classified = classifyDatabaseError(err);
    // Log sanitized diagnostic info to private server logs (zero passwords, tokens, or URLs)
    console.error('Database health check failed:', {
      diagnostic: classified.diagnostic,
      pgCode: classified.pgCode,
      errno: classified.errno,
      syscall: classified.syscall,
      provider: runtimeInfo.provider,
      connectionMode: runtimeInfo.connectionMode,
      runtime: runtimeInfo.runtime,
    });
    return {
      ...runtimeInfo,
      connected: false,
      diagnostic: classified.diagnostic,
      hint: classified.hint,
      schemaStatus: 'unknown',
      missingTables: [],
      missingColumns: [],
    };
  }

  // Verify core tables and migration 003 columns (CPF + first-login password change)
  let missingTables: string[] = [];
  let missingColumns: string[] = [];
  let schemaStatus: 'ready' | 'pending_migrations' | 'unknown' = 'unknown';

  try {
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [Array.from(REQUIRED_TABLES)]
    );
    const presentTables = new Set(tablesRes.rows.map((r) => r.table_name));
    missingTables = REQUIRED_TABLES.filter((t) => !presentTables.has(t));

    if (presentTables.has('profiles')) {
      const colsRes = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'profiles'
           AND column_name = ANY($1::text[])`,
        [Array.from(REQUIRED_PROFILE_COLUMNS)]
      );
      const presentCols = new Set(colsRes.rows.map((r) => r.column_name));
      missingColumns = REQUIRED_PROFILE_COLUMNS.filter((c) => !presentCols.has(c)).map(
        (c) => `profiles.${c}`
      );
    }

    schemaStatus =
      missingTables.length === 0 && missingColumns.length === 0
        ? 'ready'
        : 'pending_migrations';
  } catch {
    schemaStatus = 'unknown';
  }

  return {
    ...runtimeInfo,
    connected: true,
    diagnostic: 'ok',
    hint:
      schemaStatus === 'pending_migrations'
        ? 'Banco conectado, mas há migrações SQL pendentes. Execute supabase/schema.sql e supabase/migrations/003_cpf_auth_first_login_password.sql no SQL Editor do Supabase.'
        : null,
    schemaStatus,
    missingTables,
    missingColumns,
  };
}
