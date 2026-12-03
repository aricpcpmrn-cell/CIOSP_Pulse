import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { isSupabaseAuthConfigured, supabase } from '../lib/supabase.ts';
import { api, ApiHttpError } from '../lib/api.ts';
import { isValidLoginCpf, normalizeCpf } from '../lib/cpf.ts';
import { AiConfigInfo, UserPermissions, UserProfile } from '../types.ts';

export interface AuthUser {
  uid: string;
  dbUserId: number;
  email: string;
  cpf: string | null;
  displayName: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  profile: UserProfile | null;
  permissions: UserPermissions | null;
  aiConfig: AiConfigInfo | null;
  loading: boolean;
  isConfigured: boolean;
  isPasswordRecovery: boolean;
  mustChangePassword: boolean;
  authError: string | null;
  authNotice: string | null;
  clearMessages: () => void;
  signInWithCpf: (cpf: string, password: string) => Promise<void>;
  requestPasswordRecovery: (cpf: string) => Promise<boolean>;
  completeFirstPassword: (newPassword: string) => Promise<boolean>;
  updatePassword: (newPassword: string) => Promise<boolean>;
  signOut: () => Promise<void>;
  getToken: () => Promise<string>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const SERVER_TOKEN_STORAGE_KEY = 'ciosp_pulse_session_token';
const GENERIC_LOGIN_ERROR =
  'CPF ou senha inválidos. Verifique os dados informados.';

function readStoredServerToken(): string | null {
  try {
    return typeof window !== 'undefined'
      ? window.sessionStorage.getItem(SERVER_TOKEN_STORAGE_KEY)
      : null;
  } catch {
    return null;
  }
}

function writeStoredServerToken(token: string | null) {
  try {
    if (typeof window === 'undefined') return;
    if (token) {
      window.sessionStorage.setItem(SERVER_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(SERVER_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [permissions, setPermissions] = useState<UserPermissions | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfigInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const clearMessages = useCallback(() => {
    setAuthError(null);
    setAuthNotice(null);
  }, []);

  const getToken = useCallback(async (): Promise<string> => {
    if (supabase) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) {
        return data.session.access_token;
      }
    }
    const serverToken = readStoredServerToken();
    if (serverToken) {
      return serverToken;
    }
    throw new Error('Usuário não autenticado.');
  }, []);

  const verifyAccessTokenWithBackend = useCallback(async (accessToken: string | null) => {
    if (!accessToken) {
      setUser(null);
      setProfile(null);
      setPermissions(null);
      setAiConfig(null);
      setLoading(false);
      return;
    }

    try {
      const me = await api.getMe(async () => accessToken);
      setUser({
        uid: me.profile.id,
        dbUserId: me.user.id,
        email: me.profile.email,
        cpf: me.profile.cpf,
        displayName: me.profile.nomeCompleto,
      });
      setProfile(me.profile);
      setPermissions(me.permissions);
      setAiConfig(me.aiConfig);
      setAuthError(null);
    } catch (err: unknown) {
      writeStoredServerToken(null);
      if (supabase) {
        await supabase.auth.signOut().catch(() => {});
      }
      setUser(null);
      setProfile(null);
      setPermissions(null);
      setAiConfig(null);
      if (err instanceof ApiHttpError && (err.status === 403 || err.status === 401)) {
        setAuthError(err.message);
      } else {
        setAuthError(
          'Não foi possível validar sua sessão no servidor. Tente novamente.'
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    if (
      typeof window !== 'undefined' &&
      (window.location.hash.includes('type=recovery') ||
        window.location.hash.includes('type=invite'))
    ) {
      setIsPasswordRecovery(true);
    }

    const bootstrapSession = async () => {
      try {
        if (isSupabaseAuthConfigured && supabase) {
          const { data } = await supabase.auth.getSession();
          if (!active) return;
          if (data.session?.access_token) {
            await verifyAccessTokenWithBackend(data.session.access_token);
            return;
          }
        }
        const serverToken = readStoredServerToken();
        if (!active) return;
        await verifyAccessTokenWithBackend(serverToken);
      } catch {
        if (active) setLoading(false);
      }
    };

    void bootstrapSession();

    if (!isSupabaseAuthConfigured || !supabase) {
      return () => {
        active = false;
      };
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
        setLoading(false);
        return;
      }
      if (event === 'SIGNED_OUT') {
        if (!readStoredServerToken()) {
          setUser(null);
          setProfile(null);
          setPermissions(null);
          setAiConfig(null);
          setIsPasswordRecovery(false);
          setLoading(false);
        }
        return;
      }
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        setTimeout(() => {
          if (active) {
            void verifyAccessTokenWithBackend(session?.access_token ?? readStoredServerToken());
          }
        }, 0);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [verifyAccessTokenWithBackend]);

  const signInWithCpf = async (cpfInput: string, password: string) => {
    setAuthError(null);
    setAuthNotice(null);

    const cpfDigits = normalizeCpf(cpfInput);
    if (!isValidLoginCpf(cpfDigits)) {
      setAuthError('Informe um CPF válido com 11 dígitos.');
      return;
    }

    try {
      const res = await fetch('/api/auth/login-cpf', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ cpf: cpfDigits, password }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        session?: {
          access_token: string;
          refresh_token: string;
          authMode?: 'supabase' | 'server';
        };
        profile?: UserProfile;
        permissions?: UserPermissions;
      };

      if (!res.ok || !body.session?.access_token) {
        setAuthError(body.error || GENERIC_LOGIN_ERROR);
        return;
      }

      if (body.session.authMode === 'supabase' && supabase && body.session.refresh_token) {
        writeStoredServerToken(null);
        const { data: sessionData, error: sessionErr } = await supabase.auth.setSession({
          access_token: body.session.access_token,
          refresh_token: body.session.refresh_token,
        });
        if (sessionErr || !sessionData.session) {
          setAuthError('Não foi possível inicializar sua sessão. Tente novamente.');
          return;
        }
        await verifyAccessTokenWithBackend(sessionData.session.access_token);
        return;
      }

      // Server-signed JWT session (preview resilience when Supabase service_role key is unavailable)
      writeStoredServerToken(body.session.access_token);
      if (supabase) {
        await supabase.auth.signOut().catch(() => {});
      }
      await verifyAccessTokenWithBackend(body.session.access_token);
    } catch {
      setAuthError('Erro de comunicação com o servidor de autenticação. Tente novamente.');
    }
  };

  const requestPasswordRecovery = async (cpfInput: string): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);

    const cpfDigits = normalizeCpf(cpfInput);
    if (!isValidLoginCpf(cpfDigits)) {
      setAuthError('Informe um CPF válido com 11 dígitos.');
      return false;
    }

    try {
      const res = await fetch('/api/auth/recover-password', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ cpf: cpfDigits }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        setAuthError(body.error || 'Não foi possível processar a solicitação.');
        return false;
      }
      setAuthNotice(
        body.message ||
          'Se o CPF informado possuir um e-mail institucional vinculado e ativo, um link seguro de redefinição será enviado. Caso contrário, solicite ao Administrador a redefinição da senha para sua matrícula.'
      );
      return true;
    } catch {
      setAuthError('Erro de comunicação ao solicitar recuperação de senha.');
      return false;
    }
  };

  const completeFirstPassword = async (newPassword: string): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);

    try {
      await api.completeFirstPassword(newPassword, getToken);

      if (supabase && !readStoredServerToken()) {
        const refreshed = await supabase.auth.refreshSession().catch(() => null);
        const nextToken =
          refreshed?.data?.session?.access_token ??
          (await supabase.auth.getSession()).data.session?.access_token ??
          null;
        if (nextToken) {
          await verifyAccessTokenWithBackend(nextToken);
          return true;
        }
      }

      const token = await getToken().catch(() => null);
      if (token) {
        await verifyAccessTokenWithBackend(token);
      } else {
        setProfile((prev) => (prev ? { ...prev, mustChangePassword: false } : prev));
      }
      return true;
    } catch (err: unknown) {
      setAuthError(
        err instanceof Error ? err.message : 'Não foi possível cadastrar a senha pessoal.'
      );
      return false;
    }
  };

  const updatePassword = async (newPassword: string): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);

    const serverToken = readStoredServerToken();
    if (serverToken || !supabase) {
      try {
        await api.changePassword(newPassword, getToken);
        setIsPasswordRecovery(false);
        setAuthNotice('Senha atualizada com sucesso.');
        return true;
      } catch (err: unknown) {
        setAuthError(
          err instanceof Error ? err.message : 'Não foi possível atualizar a senha.'
        );
        return false;
      }
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      try {
        await api.changePassword(newPassword, getToken);
        setIsPasswordRecovery(false);
        setAuthNotice('Senha atualizada com sucesso.');
        return true;
      } catch (fallbackErr: unknown) {
        setAuthError(
          fallbackErr instanceof Error
            ? fallbackErr.message
            : error.message || 'Não foi possível atualizar a senha.'
        );
        return false;
      }
    }

    setIsPasswordRecovery(false);
    setAuthNotice('Senha atualizada com sucesso.');
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      await verifyAccessTokenWithBackend(data.session.access_token);
    }
    return true;
  };

  const signOut = async () => {
    setAuthError(null);
    setAuthNotice(null);
    writeStoredServerToken(null);
    if (supabase) {
      await supabase.auth.signOut().catch(() => {});
    }
    setUser(null);
    setProfile(null);
    setPermissions(null);
    setAiConfig(null);
    setIsPasswordRecovery(false);
  };

  const refreshProfile = useCallback(async () => {
    const token = await getToken().catch(() => null);
    await verifyAccessTokenWithBackend(token);
  }, [getToken, verifyAccessTokenWithBackend]);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        permissions,
        aiConfig,
        loading,
        isConfigured: true,
        isPasswordRecovery,
        mustChangePassword: Boolean(profile?.mustChangePassword),
        authError,
        authNotice,
        clearMessages,
        signInWithCpf,
        requestPasswordRecovery,
        completeFirstPassword,
        updatePassword,
        signOut,
        getToken,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
