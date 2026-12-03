import crypto from 'node:crypto';
import { VerifiedAuthIdentity } from './supabase-server.ts';

const SERVER_JWT_AUD = 'ciosp-server';
const SERVER_JWT_TTL_SECONDS = 60 * 60 * 12; // 12 hours

// Non-production dev/preview fallback seed (strictly disabled in Vercel/production runtimes)
let devOnlyEphemeralSeed: string | null = null;

function isProductionRuntime(): boolean {
  return Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production');
}

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

/**
 * Resolves the HMAC signing key for optional server-issued fallback sessions.
 *
 * Production / Vercel policy:
 * - Native Supabase Auth JWTs are always the primary session mechanism.
 * - Random in-memory secrets are NEVER used in production (they break across Serverless instances).
 * - Server fallback signing in production requires an explicit AUTH_JWT_SECRET (>= 32 chars).
 */
function getServerSigningKey(): Buffer | null {
  const explicitSecret = cleanEnvValue(process.env.AUTH_JWT_SECRET);
  if (explicitSecret.length >= 32) {
    return crypto.createHash('sha256').update(`ciosp-jwt-v1:${explicitSecret}`).digest();
  }

  if (isProductionRuntime()) {
    return null;
  }

  // Local development / preview convenience fallback only (non-production)
  const devSeed =
    explicitSecret ||
    cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanEnvValue(process.env.SUPABASE_SECRET_KEY) ||
    cleanEnvValue(process.env.SQL_PASSWORD) ||
    cleanEnvValue(process.env.DATABASE_URL) ||
    cleanEnvValue(process.env.POSTGRES_URL) ||
    cleanEnvValue(process.env.DIRECT_URL);

  if (devSeed) {
    return crypto.createHash('sha256').update(`ciosp-jwt-v1:${devSeed}`).digest();
  }

  if (!devOnlyEphemeralSeed) {
    devOnlyEphemeralSeed = crypto.randomBytes(32).toString('hex');
  }
  return crypto.createHash('sha256').update(`ciosp-jwt-v1:${devOnlyEphemeralSeed}`).digest();
}

export function isLocalSessionSigningAvailable(): boolean {
  return getServerSigningKey() !== null;
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const actualBuf = crypto.scryptSync(password, salt, expectedBuf.length);
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function signServerSessionToken(params: {
  uid: string;
  email: string;
  displayName: string | null;
}): { access_token: string; refresh_token: string; expires_at: number } {
  const signingKey = getServerSigningKey();
  if (!signingKey) {
    throw new Error(
      'Assinatura de sessão local desabilitada em produção. Utilize Supabase Auth nativo ou configure AUTH_JWT_SECRET (>= 32 caracteres).'
    );
  }

  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + SERVER_JWT_TTL_SECONDS;
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: SERVER_JWT_AUD,
      sub: params.uid,
      email: params.email,
      name: params.displayName,
      iat,
      exp,
    })
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', signingKey)
    .update(signingInput)
    .digest('base64url');

  const accessToken = `${signingInput}.${signature}`;
  return {
    access_token: accessToken,
    refresh_token: accessToken,
    expires_at: exp,
  };
}

export function verifyServerSessionToken(token: string): VerifiedAuthIdentity | null {
  const signingKey = getServerSigningKey();
  if (!signingKey) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
    };
    if (header.alg !== 'HS256') return null;

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      sub?: string;
      email?: string;
      name?: string | null;
      iat?: number;
      exp?: number;
    };
    if (payload.aud !== SERVER_JWT_AUD || !payload.sub || !payload.email) {
      return null;
    }

    const expectedSig = crypto
      .createHmac('sha256', signingKey)
      .update(`${headerB64}.${payloadB64}`)
      .digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig)
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp === 'number' && payload.exp <= nowSec) {
      return null;
    }

    return {
      uid: payload.sub,
      email: payload.email.toLowerCase(),
      displayName: typeof payload.name === 'string' ? payload.name : null,
      issuedAtMs: typeof payload.iat === 'number' ? payload.iat * 1000 : null,
      provider: 'supabase',
    };
  } catch {
    return null;
  }
}
