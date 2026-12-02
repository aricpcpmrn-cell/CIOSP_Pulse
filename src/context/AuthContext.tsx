import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User as FirebaseUser,
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import { User as SupabaseUser } from '@supabase/supabase-js';
import { auth as firebaseAuth, googleAuthProvider } from '../lib/firebase.ts';
import { isSupabaseAuthConfigured, supabase } from '../lib/supabase.ts';

export interface AuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  authError: string | null;
  authNotice: string | null;
  authProvider: 'supabase' | 'firebase';
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (email: string, password: string, fullName: string) => Promise<void>;
  signOut: () => Promise<void>;
  getToken: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseUser(u: FirebaseUser | null): AuthUser | null {
  if (!u) return null;
  return {
    uid: u.uid,
    email: u.email,
    displayName: u.displayName,
    photoURL: u.photoURL,
  };
}

function mapSupabaseUser(u: SupabaseUser | null): AuthUser | null {
  if (!u) return null;
  const meta = (u.user_metadata || {}) as Record<string, unknown>;
  const displayName =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    null;
  const photoURL =
    (typeof meta.avatar_url === 'string' && meta.avatar_url) ||
    (typeof meta.picture === 'string' && meta.picture) ||
    null;

  return {
    uid: u.id,
    email: u.email ?? null,
    displayName,
    photoURL,
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const authProvider: 'supabase' | 'firebase' =
    isSupabaseAuthConfigured && supabase ? 'supabase' : 'firebase';

  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  useEffect(() => {
    if (authProvider === 'supabase' && supabase) {
      let active = true;
      supabase.auth
        .getSession()
        .then(({ data }) => {
          if (!active) return;
          setUser(mapSupabaseUser(data.session?.user ?? null));
          setLoading(false);
        })
        .catch(() => {
          if (active) setLoading(false);
        });

      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((_event, session) => {
        setUser(mapSupabaseUser(session?.user ?? null));
        setLoading(false);
      });

      return () => {
        active = false;
        subscription.unsubscribe();
      };
    }

    const unsubscribe = onAuthStateChanged(firebaseAuth, (currentUser) => {
      setUser(mapFirebaseUser(currentUser));
      setLoading(false);
    });
    return () => unsubscribe();
  }, [authProvider]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    setAuthNotice(null);
    try {
      if (authProvider === 'supabase' && supabase) {
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.origin,
          },
        });
        if (error) throw error;
        return;
      }

      await signInWithPopup(firebaseAuth, googleAuthProvider);
    } catch (error: unknown) {
      const errMsg =
        error instanceof Error ? error.message : 'Falha ao autenticar com o Google.';
      setAuthError(errMsg);
    }
  };

  const signInWithEmail = async (email: string, password: string) => {
    setAuthError(null);
    setAuthNotice(null);
    if (authProvider !== 'supabase' || !supabase) {
      setAuthError('Login por e-mail requer Supabase Auth configurado.');
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setAuthError(error.message);
    }
  };

  const signUpWithEmail = async (email: string, password: string, fullName: string) => {
    setAuthError(null);
    setAuthNotice(null);
    if (authProvider !== 'supabase' || !supabase) {
      setAuthError('Cadastro por e-mail requer Supabase Auth configurado.');
      return;
    }
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName.trim() || undefined },
        emailRedirectTo: window.location.origin,
      },
    });
    if (error) {
      setAuthError(error.message);
      return;
    }
    if (!data.session) {
      setAuthNotice(
        'Conta criada! Verifique sua caixa de entrada para confirmar o e-mail antes de entrar.'
      );
    }
  };

  const signOut = async () => {
    setAuthError(null);
    setAuthNotice(null);
    if (authProvider === 'supabase' && supabase) {
      await supabase.auth.signOut();
      return;
    }
    await firebaseSignOut(firebaseAuth);
  };

  const getToken = async (): Promise<string> => {
    if (authProvider === 'supabase' && supabase) {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session?.access_token) {
        throw new Error('Usuário não autenticado.');
      }
      return data.session.access_token;
    }

    if (!firebaseAuth.currentUser) {
      throw new Error('Usuário não autenticado.');
    }
    return firebaseAuth.currentUser.getIdToken();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        authError,
        authNotice,
        authProvider,
        signInWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        signOut,
        getToken,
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
