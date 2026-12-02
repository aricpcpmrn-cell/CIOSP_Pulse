import { createClient, SupabaseClient } from '@supabase/supabase-js';

export interface VerifiedAuthIdentity {
  uid: string;
  email: string;
  displayName: string | null;
  photoUrl: string | null;
  provider: 'supabase' | 'firebase';
}

let cachedAdminClient: SupabaseClient | null | undefined;

function getSupabaseServerCredentials() {
  const url =
    process.env.SUPABASE_URL?.trim() || process.env.VITE_SUPABASE_URL?.trim() || '';
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim() ||
    process.env.VITE_SUPABASE_ANON_KEY?.trim() ||
    '';
  return { url, key };
}

export function isSupabaseServerConfigured(): boolean {
  const { url, key } = getSupabaseServerCredentials();
  return Boolean(url && key);
}

function getSupabaseServerClient(): SupabaseClient | null {
  if (cachedAdminClient !== undefined) return cachedAdminClient;
  const { url, key } = getSupabaseServerCredentials();
  if (!url || !key) {
    cachedAdminClient = null;
    return null;
  }
  cachedAdminClient = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedAdminClient;
}

export async function verifySupabaseAccessToken(
  token: string
): Promise<VerifiedAuthIdentity | null> {
  const client = getSupabaseServerClient();
  if (!client) return null;

  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) {
    return null;
  }

  const user = data.user;
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const displayName =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    null;
  const photoUrl =
    (typeof meta.avatar_url === 'string' && meta.avatar_url) ||
    (typeof meta.picture === 'string' && meta.picture) ||
    null;

  return {
    uid: user.id,
    email: user.email || `${user.id}@supabase.local`,
    displayName,
    photoUrl,
    provider: 'supabase',
  };
}
