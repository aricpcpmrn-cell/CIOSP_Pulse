import crypto from 'node:crypto';
import { VerifiedAuthIdentity } from './supabase-server.ts';

const SERVER_JWT_AUD = 'ciosp-server';
const SERVER_JWT_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const EPHEMERAL_FALLBACK_SEED = crypto.randomBytes(32).toString('hex');

function getServerSigningKey(): Buffer {
  const seed =
    process.env.AUTH_JWT_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SQL_PASSWORD?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.DIRECT_URL?.trim() ||
    EPHEMERAL_FALLBACK_SEED;
  return crypto.createHash('sha256').update(`ciosp-jwt-v1:${seed}`).digest();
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
    .createHmac('sha256', getServerSigningKey())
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
      .createHmac('sha256', getServerSigningKey())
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
