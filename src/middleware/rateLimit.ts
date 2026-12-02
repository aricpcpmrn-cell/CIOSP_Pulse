interface BucketState {
  attempts: number[];
  blockedUntil: number;
}

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_EMAIL_IP_FAILURES = 5;
const MAX_IP_FAILURES = 15;
const LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

const RECOVERY_WINDOW_MS = 15 * 60 * 1000;
const MAX_RECOVERY_PER_WINDOW = 4;

const loginBuckets = new Map<string, BucketState>();
const ipBuckets = new Map<string, BucketState>();
const recoveryBuckets = new Map<string, BucketState>();

function pruneBucket(bucket: BucketState, now: number, windowMs: number) {
  bucket.attempts = bucket.attempts.filter((ts) => now - ts <= windowMs);
}

function getOrCreate(store: Map<string, BucketState>, key: string): BucketState {
  let bucket = store.get(key);
  if (!bucket) {
    bucket = { attempts: [], blockedUntil: 0 };
    store.set(key, bucket);
  }
  return bucket;
}

function normalizeKey(ip: string, email?: string): string {
  const cleanIp = (ip || 'unknown').trim().toLowerCase();
  const cleanEmail = (email || '').trim().toLowerCase();
  return `${cleanIp}::${cleanEmail}`;
}

export function checkLoginRateLimit(
  ip: string,
  email?: string
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const ipBucket = getOrCreate(ipBuckets, (ip || 'unknown').trim().toLowerCase());
  const pairBucket = getOrCreate(loginBuckets, normalizeKey(ip, email));

  pruneBucket(ipBucket, now, WINDOW_MS);
  pruneBucket(pairBucket, now, WINDOW_MS);

  const blockedUntil = Math.max(ipBucket.blockedUntil, pairBucket.blockedUntil);
  if (blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((blockedUntil - now) / 1000)),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordLoginFailure(
  ip: string,
  email?: string
): { blocked: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const ipKey = (ip || 'unknown').trim().toLowerCase();
  const ipBucket = getOrCreate(ipBuckets, ipKey);
  const pairBucket = getOrCreate(loginBuckets, normalizeKey(ip, email));

  pruneBucket(ipBucket, now, WINDOW_MS);
  pruneBucket(pairBucket, now, WINDOW_MS);

  ipBucket.attempts.push(now);
  pairBucket.attempts.push(now);

  if (pairBucket.attempts.length >= MAX_EMAIL_IP_FAILURES) {
    pairBucket.blockedUntil = now + LOCKOUT_MS;
  }
  if (ipBucket.attempts.length >= MAX_IP_FAILURES) {
    ipBucket.blockedUntil = now + LOCKOUT_MS;
  }

  const blockedUntil = Math.max(ipBucket.blockedUntil, pairBucket.blockedUntil);
  if (blockedUntil > now) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((blockedUntil - now) / 1000)),
    };
  }
  return { blocked: false, retryAfterSeconds: 0 };
}

export function clearLoginFailures(ip: string, email?: string): void {
  loginBuckets.delete(normalizeKey(ip, email));
}

export function checkAndConsumeRecoveryRateLimit(
  ip: string,
  email?: string
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const key = normalizeKey(ip, email);
  const bucket = getOrCreate(recoveryBuckets, key);
  pruneBucket(bucket, now, RECOVERY_WINDOW_MS);

  if (bucket.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000)),
    };
  }

  bucket.attempts.push(now);
  if (bucket.attempts.length > MAX_RECOVERY_PER_WINDOW) {
    bucket.blockedUntil = now + RECOVERY_WINDOW_MS;
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil(RECOVERY_WINDOW_MS / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetRateLimitsForTest(): void {
  loginBuckets.clear();
  ipBuckets.clear();
  recoveryBuckets.clear();
}
