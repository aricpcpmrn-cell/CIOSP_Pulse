import { createClient, SupabaseClient } from '@supabase/supabase-js';

export interface VerifiedAuthIdentity {
  uid: string;
  email: string;
  displayName: string | null;
  issuedAtMs: number | null;
  provider: 'supabase';
}

export interface SupabasePasswordSession {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
  userId: string;
}

let cachedVerifierKey = '';
let cachedVerifierClient: SupabaseClient | null = null;
let cachedAdminKey = '';
let cachedAdminClient: SupabaseClient | null = null;

type TestSignInHook = (
  email: string,
  password: string
) => Promise<SupabasePasswordSession | null>;
let testSignInHook: TestSignInHook | null = null;

export function setTestSignInHook(fn: TestSignInHook | null) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('setTestSignInHook só pode ser utilizado em NODE_ENV=test.');
  }
  testSignInHook = fn;
}

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function getSupabaseUrl(): string {
  return (
    cleanEnvValue(process.env.SUPABASE_URL) ||
    cleanEnvValue(process.env.VITE_SUPABASE_URL) ||
    cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL)
  );
}

function getSupabaseAnonKey(): string {
  return (
    cleanEnvValue(process.env.SUPABASE_ANON_KEY) ||
    cleanEnvValue(process.env.VITE_SUPABASE_ANON_KEY) ||
    cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ||
    cleanEnvValue(process.env.SUPABASE_PUBLISHABLE_KEY) ||
    cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
  );
}

function getSupabaseServiceRoleKey(): string {
  return (
    cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanEnvValue(process.env.SUPABASE_SECRET_KEY)
  );
}

export function isSupabaseServerConfigured(): boolean {
  const url = getSupabaseUrl();
  const key = getSupabaseAnonKey() || getSupabaseServiceRoleKey();
  return Boolean(url && key);
}

export function isSupabaseAdminConfigured(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseServiceRoleKey());
}

export function getSupabaseConfigDiagnostics(): {
  configured: boolean;
  adminProvisioningConfigured: boolean;
  status: 'ok' | 'missing_url' | 'missing_anon_key' | 'missing_service_role_key';
  missingEnvVars: string[];
} {
  const hasUrl = Boolean(getSupabaseUrl());
  const hasAnon = Boolean(getSupabaseAnonKey());
  const hasServiceRole = Boolean(getSupabaseServiceRoleKey());
  const missingEnvVars: string[] = [];

  if (!hasUrl) missingEnvVars.push('SUPABASE_URL');
  if (!hasAnon) missingEnvVars.push('VITE_SUPABASE_ANON_KEY');
  if (!hasServiceRole) missingEnvVars.push('SUPABASE_SERVICE_ROLE_KEY');

  const status = !hasUrl
    ? 'missing_url'
    : !hasAnon && !hasServiceRole
      ? 'missing_anon_key'
      : !hasServiceRole
        ? 'missing_service_role_key'
        : 'ok';

  return {
    configured: Boolean(hasUrl && (hasAnon || hasServiceRole)),
    adminProvisioningConfigured: Boolean(hasUrl && hasServiceRole),
    status,
    missingEnvVars,
  };
}

/**
 * Uses the public anon key when available for regular user authentication and JWT verification,
 * avoiding unnecessary usage of service_role.
 */
function getSupabaseVerifierClient(): SupabaseClient | null {
  const url = getSupabaseUrl();
  const key = getSupabaseAnonKey() || getSupabaseServiceRoleKey();
  if (!url || !key) {
    return null;
  }
  const cacheId = `${url}|${key.length}`;
  if (cachedVerifierClient && cachedVerifierKey === cacheId) {
    return cachedVerifierClient;
  }
  cachedVerifierKey = cacheId;
  cachedVerifierClient = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedVerifierClient;
}

/**
 * Exclusively uses SUPABASE_SERVICE_ROLE_KEY on the server for verified
 * ADMINISTRADOR actions (createUser, updateUserById, signOut).
 * NEVER exposed to the browser and NEVER used without explicit RBAC checks.
 */
export function getSupabaseAdminClient(): SupabaseClient | null {
  const url = getSupabaseUrl();
  const serviceKey = getSupabaseServiceRoleKey();
  if (!url || !serviceKey) {
    return null;
  }
  const cacheId = `${url}|${serviceKey.length}`;
  if (cachedAdminClient && cachedAdminKey === cacheId) {
    return cachedAdminClient;
  }
  cachedAdminKey = cacheId;
  cachedAdminClient = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedAdminClient;
}

export function decodeJwtIssuedAtMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson) as { iat?: unknown };
    if (typeof payload.iat === 'number' && Number.isFinite(payload.iat)) {
      return payload.iat * 1000;
    }
    return null;
  } catch {
    return null;
  }
}

export async function verifySupabaseAccessToken(
  token: string
): Promise<VerifiedAuthIdentity | null> {
  const client = getSupabaseVerifierClient();
  if (!client) return null;

  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) {
    return null;
  }

  const user = data.user;
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const displayName =
    (typeof meta.nome_completo === 'string' && meta.nome_completo) ||
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    null;

  return {
    uid: user.id,
    email: (user.email || `${user.id}@supabase.local`).toLowerCase(),
    displayName,
    issuedAtMs: decodeJwtIssuedAtMs(token),
    provider: 'supabase',
  };
}

/**
 * Authenticates via supabase.auth.signInWithPassword() using a fresh stateless client
 * initialized with the public anon key (never sharing session state across requests).
 */
export async function signInWithSupabasePassword(
  email: string,
  password: string
): Promise<SupabasePasswordSession | null> {
  if (process.env.NODE_ENV === 'test' && testSignInHook) {
    return testSignInHook(email, password);
  }

  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey() || getSupabaseServiceRoleKey();
  if (!url || !anonKey) {
    throw new Error('Supabase Auth não configurado no servidor.');
  }

  const statelessClient = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data, error } = await statelessClient.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });

  if (error || !data.session || !data.user) {
    return null;
  }

  return {
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    expires_at: data.session.expires_at,
    userId: data.user.id,
  };
}

export async function adminCreateSupabaseUserWithInitialPassword(params: {
  email: string;
  initialPassword: string;
  nomeCompleto: string;
  cpf: string;
  matriculaFuncional: string;
}): Promise<{ id: string; email: string }> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY não configurada no servidor para criação administrativa de usuários.'
    );
  }

  if (params.initialPassword.length < 6) {
    throw new Error(
      'A matrícula funcional deve ter pelo menos 6 caracteres para ser utilizada como senha inicial no Supabase Auth.'
    );
  }

  const normalizedEmail = params.email.trim().toLowerCase();
  const { data, error } = await admin.auth.admin.createUser({
    email: normalizedEmail,
    password: params.initialPassword,
    email_confirm: true,
    user_metadata: {
      nome_completo: params.nomeCompleto.trim(),
      full_name: params.nomeCompleto.trim(),
      cpf: params.cpf,
      matricula_funcional: params.matriculaFuncional.trim(),
    },
  });

  if (error || !data?.user) {
    throw new Error(error?.message || 'Não foi possível criar a conta no Supabase Auth.');
  }

  return {
    id: data.user.id,
    email: data.user.email || normalizedEmail,
  };
}

export async function adminEnsureSupabaseUser(params: {
  email: string;
  initialPassword: string;
  nomeCompleto: string;
  cpf: string;
  matriculaFuncional: string;
}): Promise<{ id: string; email: string } | null> {
  const admin = getSupabaseAdminClient();
  if (!admin) return null;

  const normalizedEmail = params.email.trim().toLowerCase();
  const created = await admin.auth.admin.createUser({
    email: normalizedEmail,
    password: params.initialPassword,
    email_confirm: true,
    user_metadata: {
      nome_completo: params.nomeCompleto.trim(),
      full_name: params.nomeCompleto.trim(),
      cpf: params.cpf,
      matricula_funcional: params.matriculaFuncional.trim(),
    },
  });

  if (!created.error && created.data?.user) {
    return {
      id: created.data.user.id,
      email: created.data.user.email || normalizedEmail,
    };
  }

  // If the auth account already exists in auth.users, find it and ensure it is confirmed + password set for initial bootstrap
  const listed = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const existing = listed.data?.users?.find(
    (u) => (u.email || '').trim().toLowerCase() === normalizedEmail
  );
  if (!existing) {
    return null;
  }

  await admin.auth.admin.updateUserById(existing.id, {
    password: params.initialPassword,
    email_confirm: true,
    ban_duration: 'none',
    user_metadata: {
      ...(existing.user_metadata || {}),
      nome_completo: params.nomeCompleto.trim(),
      full_name: params.nomeCompleto.trim(),
      cpf: params.cpf,
      matricula_funcional: params.matriculaFuncional.trim(),
    },
  });

  return {
    id: existing.id,
    email: existing.email || normalizedEmail,
  };
}

export async function adminUpdateSupabaseUserPassword(
  userId: string,
  newPassword: string
): Promise<boolean> {
  if (process.env.NODE_ENV === 'test') {
    return true;
  }
  const admin = getSupabaseAdminClient();
  if (!admin) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY não configurada no servidor para atualização de senha.'
    );
  }
  const { error } = await admin.auth.admin.updateUserById(userId, {
    password: newPassword,
  });
  if (error) {
    throw new Error(error.message || 'Falha ao atualizar a senha no Supabase Auth.');
  }
  return true;
}

export async function adminSetSupabaseUserBan(
  userId: string,
  blocked: boolean
): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  try {
    await admin.auth.admin.updateUserById(userId, {
      ban_duration: blocked ? '876000h' : 'none',
    });
  } catch (err) {
    console.error('Failed to update Supabase user ban state:', err);
  }
}

export async function adminRevokeSupabaseSessions(userId: string): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  try {
    const authAdmin = admin.auth.admin as unknown as {
      signOut?: (jwtOrUserId: string, scope?: 'global' | 'local' | 'others') => Promise<unknown>;
    };
    if (typeof authAdmin.signOut === 'function') {
      await authAdmin.signOut(userId, 'global');
    }
  } catch (err) {
    console.error('Failed to revoke Supabase sessions via admin API:', err);
  }
}

export async function sendSupabasePasswordResetEmail(
  email: string,
  redirectTo?: string
): Promise<boolean> {
  const client = getSupabaseVerifierClient();
  if (!client) return false;

  const { error } = await client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo,
  });
  if (error) {
    console.error('Error sending Supabase password reset email:', error.message);
    return false;
  }
  return true;
}
