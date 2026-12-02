import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Session } from '@supabase/supabase-js';
import { isSupabaseAuthConfigured, supabase } from '../lib/supabase.ts';
import { api, ApiHttpError } from '../lib/api.ts';
import { isValidCpf, normalizeCpf } from '../lib/cpf.ts';
import { AiConfigInfo, UserPermissions, UserProfile } from '../types.ts';

export interface AuthUser {
  uid: string;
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

const GENERIC_LOGIN_ERROR =
  'CPF ou senha inválidos. Verifique os dados informados.';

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
    if (!supabase) {
      throw new Error('Supabase Auth não configurado.');
    }
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session?.access_token) {
      throw new Error('Usuário não autenticado.');
    }
    return data.session.access_token;
  }, []);

  const verifySessionWithBackend = useCallback(
    async (session: Session | null) => {
      if (!session?.access_token || !supabase) {
        setUser(null);
        setProfile(null);
        setPermissions(null);
        setAiConfig(null);
        setLoading(false);
        return;
      }

      try {
        const me = await api.getMe(async () => session.access_token);
        setUser({
          uid: me.profile.id,
          email: me.profile.email,
          cpf: me.profile.cpf,
          displayName: me.profile.nomeCompleto,
        });
        setProfile(me.profile);
        setPermissions(me.permissions);
        setAiConfig(me.aiConfig);
        setAuthError(null);
      } catch (err: unknown) {
        // Blocked, inactive, pending, or revoked session -> sign out immediately
        await supabase.auth.signOut();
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
    },
    []
  );

  useEffect(() => {
    if (!isSupabaseAuthConfigured || !supabase) {
      setLoading(false);
      return;
    }

    let active = true;

    // Detect recovery hash before session resolution
    if (
      typeof window !== 'undefined' &&
      (window.location.hash.includes('type=recovery') ||
        window.location.hash.includes('type=invite'))
    ) {
      setIsPasswordRecovery(true);
    }

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        void verifySessionWithBackend(data.session ?? null);
      })
      .catch(() => {
        if (active) setLoading(false);
      });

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
        setUser(null);
        setProfile(null);
        setPermissions(null);
        setAiConfig(null);
        setIsPasswordRecovery(false);
        setLoading(false);
        return;
      }
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        // Defer backend verification slightly out of Supabase's internal auth lock
        setTimeout(() => {
          if (active) void verifySessionWithBackend(session);
        }, 0);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [verifySessionWithBackend]);

  const signInWithCpf = async (cpfInput: string, password: string) => {
    setAuthError(null);
    setAuthNotice(null);

    if (!isSupabaseAuthConfigured || !supabase) {
      setAuthError(
        'Autenticação indisponível: configure VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY.'
      );
      return;
    }

    const cpfDigits = normalizeCpf(cpfInput);
    if (!isValidCpf(cpfDigits)) {
      setAuthError('Informe um CPF válido com 11 dígitos.');
      return;
    }

    try {
      const res = await fetch('/api/auth/login-cpf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cpf: cpfDigits, password }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        session?: {
          access_token: string;
          refresh_token: string;
        };
        profile?: UserProfile;
        permissions?: UserPermissions;
      };

      if (!res.ok || !body.session?.access_token || !body.session?.refresh_token) {
        setAuthError(body.error || GENERIC_LOGIN_ERROR);
        return;
      }

      const { data: sessionData, error: sessionErr } = await supabase.auth.setSession({
        access_token: body.session.access_token,
        refresh_token: body.session.refresh_token,
      });

      if (sessionErr || !sessionData.session) {
        setAuthError('Não foi possível inicializar sua sessão. Tente novamente.');
        return;
      }

      await verifySessionWithBackend(sessionData.session);
    } catch {
      setAuthError('Erro de comunicação com o servidor de autenticação. Tente novamente.');
    }
  };

  const requestPasswordRecovery = async (cpfInput: string): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);

    const cpfDigits = normalizeCpf(cpfInput);
    if (!isValidCpf(cpfDigits)) {
      setAuthError('Informe um CPF válido com 11 dígitos.');
      return false;
    }

    try {
      const res = await fetch('/api/auth/recover-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
    if (!supabase) {
      setAuthError('Supabase Auth não configurado.');
      return false;
    }

    try {
      await api.completeFirstPassword(newPassword, getToken);

      // Refresh Supabase session token cleanly after server-side password update
      const refreshed = await supabase.auth.refreshSession().catch(() => null);
      const nextSession =
        refreshed?.data?.session ?? (await supabase.auth.getSession()).data.session;

      if (nextSession) {
        await verifySessionWithBackend(nextSession);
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
    if (!supabase) {
      setAuthError('Supabase Auth não configurado.');
      return false;
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      setAuthError(error.message || 'Não foi possível atualizar a senha.');
      return false;
    }
    setIsPasswordRecovery(false);
    setAuthNotice('Senha atualizada com sucesso.');
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    const { data } = await supabase.auth.getSession();
    if (data.session) {
      await verifySessionWithBackend(data.session);
    }
    return true;
  };

  const signOut = async () => {
    setAuthError(null);
    setAuthNotice(null);
    if (supabase) {
      await supabase.auth.signOut();
    }
    setUser(null);
    setProfile(null);
    setPermissions(null);
    setAiConfig(null);
    setIsPasswordRecovery(false);
  };

  const refreshProfile = useCallback(async () => {
    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    await verifySessionWithBackend(data.session ?? null);
  }, [verifySessionWithBackend]);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        permissions,
        aiConfig,
        loading,
        isConfigured: isSupabaseAuthConfigured,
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
