import { Request, Response, NextFunction } from 'express';
import { getFirebaseAdminAuth } from '../lib/firebase-admin.ts';
import {
  isSupabaseServerConfigured,
  VerifiedAuthIdentity,
  verifySupabaseAccessToken,
} from '../lib/supabase-server.ts';
import { getOrCreateUser } from '../db/users.ts';

export interface AuthRequest extends Request {
  authIdentity?: VerifiedAuthIdentity;
  dbUser?: {
    id: number;
    uid: string;
    email: string;
    displayName: string | null;
    photoUrl: string | null;
    role: string;
  };
}

async function resolveIdentityFromBearer(
  token: string
): Promise<VerifiedAuthIdentity | null> {
  // 1. Prefer Supabase Auth verification when Supabase env vars are configured (Vercel + Supabase)
  if (isSupabaseServerConfigured()) {
    try {
      const supabaseIdentity = await verifySupabaseAccessToken(token);
      if (supabaseIdentity) {
        return supabaseIdentity;
      }
    } catch (error) {
      console.error('Supabase token verification failed:', error);
    }
  }

  // 2. Fallback to Firebase Auth verification (AI Studio preview / Firebase mode)
  const firebaseAuth = getFirebaseAdminAuth();
  if (firebaseAuth) {
    try {
      const decoded = await firebaseAuth.verifyIdToken(token);
      return {
        uid: decoded.uid,
        email: decoded.email || `${decoded.uid}@user.local`,
        displayName: decoded.name || null,
        photoUrl: decoded.picture || null,
        provider: 'firebase',
      };
    } catch (error) {
      if (!isSupabaseServerConfigured()) {
        console.error('Error verifying Firebase ID token:', error);
      }
    }
  }

  return null;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Não autorizado: token ausente.' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Não autorizado: token vazio.' });
  }

  try {
    const identity = await resolveIdentityFromBearer(token);
    if (!identity) {
      return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    }

    req.authIdentity = identity;
    const dbUser = await getOrCreateUser(
      identity.uid,
      identity.email,
      identity.displayName,
      identity.photoUrl
    );
    req.dbUser = dbUser;
    next();
  } catch (error) {
    console.error('Authentication error:', error);
    return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
  }
};
