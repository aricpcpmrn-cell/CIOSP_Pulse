import { Request, Response, NextFunction } from 'express';
import {
  isSupabaseServerConfigured,
  VerifiedAuthIdentity,
  verifySupabaseAccessToken,
} from '../lib/supabase-server.ts';
import { verifyServerSessionToken } from '../lib/local-auth.ts';
import { getOrCreateUser } from '../db/users.ts';
import {
  computePermissions,
  getProfileById,
  touchProfileLastAccess,
} from '../db/profiles.ts';
import { AccessRole, UserPermissions, UserProfile } from '../types.ts';

export interface AuthRequest extends Request {
  authIdentity?: VerifiedAuthIdentity;
  profile?: UserProfile;
  permissions?: UserPermissions;
  dbUser?: {
    id: number;
    uid: string;
    email: string;
    displayName: string | null;
    photoUrl: string | null;
    role: string;
  };
}

type TokenVerifierFn = (token: string) => Promise<VerifiedAuthIdentity | null>;

let testTokenVerifier: TokenVerifierFn | null = null;

/**
 * Strictly for automated integration tests (NODE_ENV === 'test').
 * Ignored in all non-test runtimes.
 */
export function setTestTokenVerifier(fn: TokenVerifierFn | null) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('setTestTokenVerifier só pode ser utilizado em NODE_ENV=test.');
  }
  testTokenVerifier = fn;
}

async function resolveSupabaseIdentity(
  token: string
): Promise<VerifiedAuthIdentity | null> {
  if (process.env.NODE_ENV === 'test' && testTokenVerifier) {
    return testTokenVerifier(token);
  }

  // Verify server-issued HS256 JWT (used when Supabase service_role provisioning is unavailable)
  const localIdentity = verifyServerSessionToken(token);
  if (localIdentity) {
    return localIdentity;
  }

  if (!isSupabaseServerConfigured()) {
    return null;
  }

  try {
    return await verifySupabaseAccessToken(token);
  } catch (error) {
    console.error('Supabase JWT verification failed:', error);
    return null;
  }
}

function createAuthMiddleware(options: { allowPendingPasswordChange: boolean }) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Não autorizado: token ausente.' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({ error: 'Não autorizado: token vazio.' });
    }

    try {
      const identity = await resolveSupabaseIdentity(token);
      if (!identity) {
        return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
      }

      const profile = await getProfileById(identity.uid);
      if (!profile) {
        return res.status(403).json({
          error:
            'Acesso não autorizado. Sua conta ainda não foi habilitada por um administrador.',
          code: 'PROFILE_NOT_AUTHORIZED',
        });
      }

      if (profile.status !== 'ATIVO') {
        return res.status(403).json({
          error:
            'Acesso bloqueado ou inativo. Entre em contato com o administrador do sistema.',
          code: `ACCOUNT_${profile.status}`,
        });
      }

      if (profile.sessionRevokedAt) {
        const revokedMs = new Date(profile.sessionRevokedAt).getTime();
        if (
          Number.isFinite(revokedMs) &&
          (identity.issuedAtMs === null || identity.issuedAtMs < revokedMs)
        ) {
          return res.status(401).json({
            error: 'Sua sessão foi encerrada por um administrador. Faça login novamente.',
            code: 'SESSION_REVOKED',
          });
        }
      }

      // Enforce mandatory first-login personal password change on every protected data/admin route
      if (profile.mustChangePassword && !options.allowPendingPasswordChange) {
        return res.status(403).json({
          error:
            'Primeiro acesso: cadastre sua senha pessoal antes de utilizar o sistema.',
          code: 'PASSWORD_CHANGE_REQUIRED',
        });
      }

      req.authIdentity = identity;
      req.profile = profile;
      req.permissions = computePermissions(profile.perfilAcesso);

      const dbUser = await getOrCreateUser(
        profile.id,
        profile.email,
        profile.nomeCompleto,
        profile.perfilAcesso
      );
      req.dbUser = dbUser;

      void touchProfileLastAccess(profile.id);

      next();
    } catch (error) {
      console.error('Authentication error:', error);
      return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    }
  };
}

export const requireAuth = createAuthMiddleware({ allowPendingPasswordChange: false });
export const requireAuthAllowFirstPassword = createAuthMiddleware({
  allowPendingPasswordChange: true,
});

export function requireRole(...allowedRoles: AccessRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.profile) {
      return res.status(401).json({ error: 'Não autorizado.' });
    }
    if (!allowedRoles.includes(req.profile.perfilAcesso)) {
      return res.status(403).json({
        error: 'Permissão insuficiente para executar esta operação.',
        code: 'FORBIDDEN_ROLE',
      });
    }
    next();
  };
}
