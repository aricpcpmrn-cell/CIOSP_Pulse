import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig, QueryResult, QueryResultRow } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
  var _postgresActiveLabel: string | undefined;
  var _postgresVerified: boolean | undefined;
  var _postgresLastErrorCode: string | null | undefined;
  var _postgresLastDiagnostic: string | null | undefined;
}

interface ParsedUrlInfo {
  config: PoolConfig;
  label: string;
  hasBracketedPassword: boolean;
  isPlaceholderPassword: boolean;
  hasSpecialCharsInPassword: boolean;
  isPoolerMissingProjectRef: boolean;
  isSupabaseHost: boolean;
}

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('/')
  );
}

function shouldUseSslForHost(hostname: string, sslMode?: string | null): boolean {
  if (process.env.DB_SSL === 'false') return false;
  if (process.env.DB_SSL === 'true') return true;
  if (sslMode === 'disable') return false;
  return !isLocalHostname(hostname);
}

function extractSupabaseProjectRef(): string | null {
  const url =
    process.env.SUPABASE_URL?.trim() || process.env.VITE_SUPABASE_URL?.trim() || '';
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    const match = host.match(/^([a-z0-9-]+)\.supabase\.co$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function safeDecodeComponent(value: string): string {
  // Only decode if it actually contains valid %XX sequences
  if (!/%[0-9A-Fa-f]{2}/.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Safely parses a PostgreSQL URI even when the password contains unencoded
 * special characters such as #, @, ?, /, :, !, or %.
 * Splits credentials from host at the LAST '@' before the host/path section.
 */
function parsePostgresUrlSafely(rawUrl: string, label: string): ParsedUrlInfo | null {
  const cleaned = stripOuterQuotes(rawUrl);
  const schemeMatch = cleaned.match(/^postgres(?:ql)?:\/\/(.+)$/i);
  if (!schemeMatch) return null;

  const rest = schemeMatch[1];
  const lastAt = rest.lastIndexOf('@');
  if (lastAt <= 0) return null;

  const authPart = rest.slice(0, lastAt);
  const hostAndPath = rest.slice(lastAt + 1);

  const firstColon = authPart.indexOf(':');
  const rawUser = firstColon >= 0 ? authPart.slice(0, firstColon) : authPart;
  const rawPassword = firstColon >= 0 ? authPart.slice(firstColon + 1) : '';

  const user = safeDecodeComponent(rawUser);
  const password = safeDecodeComponent(rawPassword);

  // Separate query string from host/database
  const queryIdx = hostAndPath.indexOf('?');
  const hostDbPart = queryIdx >= 0 ? hostAndPath.slice(0, queryIdx) : hostAndPath;
  const queryPart = queryIdx >= 0 ? hostAndPath.slice(queryIdx + 1) : '';
  const searchParams = new URLSearchParams(queryPart);

  const slashIdx = hostDbPart.indexOf('/');
  const hostPortPart = slashIdx >= 0 ? hostDbPart.slice(0, slashIdx) : hostDbPart;
  const rawDatabase = slashIdx >= 0 ? hostDbPart.slice(slashIdx + 1) : 'postgres';
  const database = safeDecodeComponent(rawDatabase) || 'postgres';

  let host = hostPortPart;
  let port = 5432;
  if (hostPortPart.startsWith('[')) {
    // IPv6 literal [::1]:5432
    const closeBracket = hostPortPart.indexOf(']');
    if (closeBracket > 0) {
      host = hostPortPart.slice(1, closeBracket);
      const after = hostPortPart.slice(closeBracket + 1);
      if (after.startsWith(':')) {
        const p = Number(after.slice(1));
        if (Number.isFinite(p) && p > 0) port = p;
      }
    }
  } else {
    const portColon = hostPortPart.lastIndexOf(':');
    if (portColon > 0) {
      const candidatePort = Number(hostPortPart.slice(portColon + 1));
      if (Number.isFinite(candidatePort) && candidatePort > 0) {
        host = hostPortPart.slice(0, portColon);
        port = candidatePort;
      }
    }
  }

  if (!host) return null;

  const isServerless = Boolean(process.env.VERCEL);
  const sslEnabled = shouldUseSslForHost(host, searchParams.get('sslmode'));
  const isSupabaseHost =
    host.includes('supabase.co') ||
    host.includes('supabase.com') ||
    host.includes('pooler.');

  const hasBracketedPassword = password.startsWith('[') && password.endsWith(']') && password.length > 2;
  const lowerPw = password.toLowerCase();
  const isPlaceholderPassword =
    lowerPw.includes('your-password') ||
    lowerPw.includes('sua-senha') ||
    lowerPw.includes('your_password') ||
    lowerPw === '[password]' ||
    lowerPw === 'password';
  const hasSpecialCharsInPassword = /[@#?/%:!$&+=]/.test(rawPassword);
  const isPoolerMissingProjectRef =
    host.includes('pooler.supabase.com') && user === 'postgres';

  return {
    label,
    hasBracketedPassword,
    isPlaceholderPassword,
    hasSpecialCharsInPassword,
    isPoolerMissingProjectRef,
    isSupabaseHost,
    config: {
      host,
      port,
      user,
      password,
      database,
      ssl: sslEnabled ? { rejectUnauthorized: false } : undefined,
      max: isServerless ? 3 : 10,
      idleTimeoutMillis: isServerless ? 10000 : 30000,
      connectionTimeoutMillis: 15000,
    },
  };
}

function buildCandidatePoolConfigs(): ParsedUrlInfo[] {
  const candidates: ParsedUrlInfo[] = [];
  const projectRef = extractSupabaseProjectRef();

  const rawUrls: Array<{ label: string; value: string | undefined }> = [
    { label: 'DATABASE_URL', value: process.env.DATABASE_URL },
    { label: 'DIRECT_URL', value: process.env.DIRECT_URL },
    { label: 'SUPABASE_DB_URL', value: process.env.SUPABASE_DB_URL },
  ];

  for (const item of rawUrls) {
    if (!item.value?.trim()) continue;
    const parsed = parsePostgresUrlSafely(item.value, item.label);
    if (!parsed) continue;

    // If user copied Supabase template with brackets around real password, e.g. [MyPass],
    // try the unwrapped password FIRST (avoiding failed cold-start auth), keeping literal as fallback.
    if (parsed.hasBracketedPassword && !parsed.isPlaceholderPassword) {
      const unwrappedPw = String(parsed.config.password || '').slice(1, -1);
      candidates.push({
        ...parsed,
        label: `${item.label}(unbracketed)`,
        hasBracketedPassword: false,
        config: {
          ...parsed.config,
          password: unwrappedPw,
        },
      });
    }

    candidates.push(parsed);

    // If connecting to Supabase Supavisor pooler with plain user "postgres", also add postgres.<projectRef>
    if (parsed.isPoolerMissingProjectRef && projectRef) {
      if (parsed.hasBracketedPassword && !parsed.isPlaceholderPassword) {
        const unwrappedPw = String(parsed.config.password || '').slice(1, -1);
        candidates.push({
          ...parsed,
          label: `${item.label}(pooler-ref+unbracketed)`,
          hasBracketedPassword: false,
          isPoolerMissingProjectRef: false,
          config: {
            ...parsed.config,
            user: `postgres.${projectRef}`,
            password: unwrappedPw,
          },
        });
      }
      candidates.push({
        ...parsed,
        label: `${item.label}(pooler-ref)`,
        isPoolerMissingProjectRef: false,
        config: {
          ...parsed.config,
          user: `postgres.${projectRef}`,
        },
      });
    }
  }

  return candidates;
}

function createInitialPool(): Pool {
  const candidates = buildCandidatePoolConfigs();
  if (candidates.length > 0) {
    // Prefer first non-placeholder candidate if available
    const preferred =
      candidates.find((c) => !c.isPlaceholderPassword) || candidates[0];
    global._postgresActiveLabel = preferred.label;
    const p = new Pool(preferred.config);
    p.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
    return p;
  }

  // Fallback to individual SQL_* env vars (AI Studio preview Cloud SQL)
  const isServerless = Boolean(process.env.VERCEL);
  const host = process.env.SQL_HOST || 'localhost';
  global._postgresActiveLabel = 'SQL_HOST';
  const p = new Pool({
    host,
    port: process.env.SQL_PORT ? Number(process.env.SQL_PORT) : 5432,
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    database: process.env.SQL_DB_NAME,
    ssl: shouldUseSslForHost(host) ? { rejectUnauthorized: false } : undefined,
    max: isServerless ? 3 : 10,
    idleTimeoutMillis: isServerless ? 10000 : 30000,
    connectionTimeoutMillis: 15000,
  });
  p.on('error', (err) => {
    console.error('Unexpected error on idle SQL pool client:', err);
  });
  return p;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = createInitialPool();
  }
  return global._postgresPool;
};

let activePool: Pool = createPool();
let activeDb: NodePgDatabase<typeof schema> = drizzle(activePool, { schema });

/**
 * Attempts to self-heal if the primary DATABASE_URL failed authentication (e.g.
 * brackets left around password, missing pooler project ref, or DIRECT_URL is valid).
 * Returns true if a working PostgreSQL connection is active.
 */
let healPromise: Promise<boolean> | null = null;

export async function verifyAndHealDatabaseConnection(forceProbe = false): Promise<{
  connected: boolean;
  activeSource: string;
  errorCode: string | null;
  diagnostic: string | null;
}> {
  if (global._postgresVerified && !forceProbe) {
    return {
      connected: true,
      activeSource: global._postgresActiveLabel || 'unknown',
      errorCode: null,
      diagnostic: null,
    };
  }

  // Fast probe on active pool
  try {
    await activePool.query('SELECT 1');
    global._postgresVerified = true;
    global._postgresLastErrorCode = null;
    global._postgresLastDiagnostic = null;
    return {
      connected: true,
      activeSource: global._postgresActiveLabel || 'unknown',
      errorCode: null,
      diagnostic: null,
    };
  } catch (primaryErr: unknown) {
    global._postgresVerified = false;
    const pgErr = primaryErr as { code?: string; message?: string };
    global._postgresLastErrorCode = pgErr?.code || 'CONNECTION_ERROR';

    // Try alternate URL candidates (e.g. unbracketed password, pooler project ref, DIRECT_URL)
    if (!healPromise) {
      healPromise = (async () => {
        const candidates = buildCandidatePoolConfigs();
        for (const candidate of candidates) {
          if (candidate.label === global._postgresActiveLabel) continue;
          const testPool = new Pool({
            ...candidate.config,
            max: 2,
            connectionTimeoutMillis: 8000,
          });
          try {
            await testPool.query('SELECT 1');
            await testPool.end().catch(() => {});

            // Promote this working candidate to the active global pool
            const promoted = new Pool(candidate.config);
            promoted.on('error', (err) => {
              console.error('Unexpected error on idle SQL pool client:', err);
            });
            const oldPool = activePool;
            activePool = promoted;
            global._postgresPool = promoted;
            global._postgresActiveLabel = candidate.label;
            global._postgresVerified = true;
            activeDb = drizzle(promoted, { schema });
            global._postgresLastErrorCode = null;
            global._postgresLastDiagnostic = null;
            void oldPool.end().catch(() => {});
            console.log(`Database connection healed using ${candidate.label}.`);
            return true;
          } catch {
            await testPool.end().catch(() => {});
          }
        }
        return false;
      })().finally(() => {
        healPromise = null;
      });
    }

    const healed = await healPromise;
    if (healed) {
      return {
        connected: true,
        activeSource: global._postgresActiveLabel || 'healed',
        errorCode: null,
        diagnostic: null,
      };
    }

    // Build safe, zero-secret diagnostic hint
    const candidates = buildCandidatePoolConfigs();
    const first = candidates[0];
    let diagnostic = 'Falha na conexão com o PostgreSQL.';
    if (first?.isPlaceholderPassword) {
      diagnostic =
        'DATABASE_URL contém uma senha de exemplo (ex.: [YOUR-PASSWORD]). Substitua pela senha real do banco PostgreSQL no Supabase.';
    } else if (pgErr?.code === '28P01') {
      diagnostic = first?.isPoolerMissingProjectRef
        ? 'Autenticação PostgreSQL falhou (28P01): no Connection Pooler do Supabase use o usuário "postgres.<project-ref>" e verifique a senha do banco.'
        : 'Autenticação PostgreSQL falhou (28P01): a senha em DATABASE_URL não corresponde à senha atual do banco PostgreSQL no Supabase.';
    } else if (pgErr?.code === 'ENOTFOUND' || pgErr?.code === 'ECONNREFUSED') {
      diagnostic = `Host PostgreSQL inacessível (${pgErr.code}). Verifique DATABASE_URL.`;
    }
    global._postgresLastDiagnostic = diagnostic;

    return {
      connected: false,
      activeSource: global._postgresActiveLabel || 'unknown',
      errorCode: global._postgresLastErrorCode,
      diagnostic,
    };
  }
}

export function getDatabaseRuntimeInfo() {
  const candidates = buildCandidatePoolConfigs();
  const primary = candidates[0];
  const isSupabase =
    Boolean(primary?.isSupabaseHost) ||
    Boolean(process.env.SUPABASE_URL?.trim() || process.env.VITE_SUPABASE_URL?.trim());

  return {
    provider: isSupabase ? 'supabase' : primary ? 'postgres_url' : 'cloud_sql',
    runtime: process.env.VERCEL ? 'vercel_serverless' : 'node_server',
    sslEnabled: Boolean(primary?.config.ssl),
  };
}

// Dynamic proxies so healing/promoting a new Pool seamlessly updates all consumers
export const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const value = (activePool as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof value === 'function' ? value.bind(activePool) : value;
  },
}) as Pool & {
  query: <R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ) => Promise<QueryResult<R>>;
};

export const db = new Proxy({} as NodePgDatabase<typeof schema>, {
  get(_target, prop) {
    const value = (activeDb as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof value === 'function' ? value.bind(activeDb) : value;
  },
});
