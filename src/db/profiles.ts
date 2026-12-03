import { and, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { db, pool } from './index.ts';
import { auditLogs, authLocalCredentials, profiles, users } from './schema.ts';
import { AccessRole, AuditLogEntry, UserPermissions, UserProfile, UserStatus } from '../types.ts';
import {
  buildInternalCpfAuthEmail,
  MASTER_ADMIN_CPF,
  normalizeCpf,
} from '../lib/cpf.ts';
import {
  adminEnsureSupabaseUser,
  isSupabaseAdminConfigured,
} from '../lib/supabase-server.ts';
import { hashPasswordScrypt, verifyPasswordScrypt } from '../lib/local-auth.ts';

const MASTER_FALLBACK_UUID = '00000000-0000-4000-8000-000000000001';

const VALID_ROLES = new Set<AccessRole>(['ADMINISTRADOR', 'ANALISTA', 'CONSULTA']);
const VALID_STATUSES = new Set<UserStatus>(['PENDENTE', 'ATIVO', 'INATIVO', 'BLOQUEADO']);

let authTablesChecked = false;
let masterBootstrapPromise: Promise<void> | null = null;

export class ProfileDomainError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function normalizeRole(value: string | null | undefined): AccessRole {
  const upper = (value || '').trim().toUpperCase();
  if (VALID_ROLES.has(upper as AccessRole)) {
    return upper as AccessRole;
  }
  return 'CONSULTA';
}

export function normalizeStatus(value: string | null | undefined): UserStatus {
  const upper = (value || '').trim().toUpperCase();
  if (VALID_STATUSES.has(upper as UserStatus)) {
    return upper as UserStatus;
  }
  return 'PENDENTE';
}

export function computePermissions(role: AccessRole): UserPermissions {
  if (role === 'ADMINISTRADOR') {
    return {
      canImport: true,
      canEdit: true,
      canDelete: true,
      canExport: true,
      canManageUsers: true,
      canViewAudit: true,
      canViewDatabase: true,
    };
  }
  if (role === 'ANALISTA') {
    return {
      canImport: true,
      canEdit: true,
      canDelete: true,
      canExport: true,
      canManageUsers: false,
      canViewAudit: false,
      canViewDatabase: false,
    };
  }
  return {
    canImport: false,
    canEdit: false,
    canDelete: false,
    canExport: false,
    canManageUsers: false,
    canViewAudit: false,
    canViewDatabase: false,
  };
}

function serializeProfile(row: typeof profiles.$inferSelect): UserProfile {
  return {
    id: row.id,
    nomeCompleto: row.nomeCompleto,
    cpf: row.cpf ?? null,
    email: row.email,
    matriculaFuncional: row.matriculaFuncional ?? null,
    postoGraduacao: row.postoGraduacao ?? null,
    unidadeLotacao: row.unidadeLotacao ?? null,
    perfilAcesso: normalizeRole(row.perfilAcesso),
    status: normalizeStatus(row.status),
    mustChangePassword: Boolean(row.mustChangePassword),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ultimoAcesso: row.ultimoAcesso ? row.ultimoAcesso.toISOString() : null,
    createdBy: row.createdBy ?? null,
    sessionRevokedAt: row.sessionRevokedAt ? row.sessionRevokedAt.toISOString() : null,
  };
}

function serializeAuditLog(row: typeof auditLogs.$inferSelect): AuditLogEntry {
  return {
    id: row.id,
    actorProfileId: row.actorProfileId ?? null,
    actorEmail: row.actorEmail ?? null,
    actorRole: row.actorRole ?? null,
    action: row.action,
    targetType: row.targetType ?? null,
    targetId: row.targetId ?? null,
    details: row.details ?? null,
    ipAddress: row.ipAddress ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function ensureAuthTablesExist(): Promise<void> {
  if (authTablesChecked) return;
  try {
    const check = await pool.query<{ p: string | null; a: string | null }>(
      `SELECT to_regclass('public.profiles')::text AS p, to_regclass('public.audit_logs')::text AS a`
    );
    if (check.rows[0]?.p && check.rows[0]?.a) {
      // Ensure migration 003 columns (cpf, must_change_password) exist on pre-existing Supabase databases
      const colCheck = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'profiles'
           AND column_name IN ('cpf', 'must_change_password')`
      );
      const present = new Set(colCheck.rows.map((r) => r.column_name));
      if (!present.has('cpf') || !present.has('must_change_password')) {
        try {
          await pool.query(`
            ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS cpf text;
            ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_cpf_unique ON public.profiles (cpf) WHERE cpf IS NOT NULL;
          `);
        } catch (alterErr) {
          console.error('Could not auto-add cpf/must_change_password columns:', alterErr);
        }
      }
      authTablesChecked = true;
      return;
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.profiles (
        id uuid PRIMARY KEY,
        nome_completo text NOT NULL,
        cpf text UNIQUE,
        email text NOT NULL UNIQUE,
        matricula_funcional text,
        posto_graduacao text,
        unidade_lotacao text,
        perfil_acesso text NOT NULL DEFAULT 'CONSULTA' CHECK (perfil_acesso IN ('ADMINISTRADOR', 'ANALISTA', 'CONSULTA')),
        status text NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE', 'ATIVO', 'INATIVO', 'BLOQUEADO')),
        must_change_password boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        ultimo_acesso timestamptz,
        created_by uuid,
        session_revoked_at timestamptz
      );

      CREATE TABLE IF NOT EXISTS public.audit_logs (
        id serial PRIMARY KEY,
        actor_profile_id uuid,
        actor_email text,
        actor_role text,
        action text NOT NULL,
        target_type text,
        target_id text,
        details jsonb,
        ip_address text,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS public.legacy_uid_migrations (
        id serial PRIMARY KEY,
        legacy_uid text NOT NULL UNIQUE,
        supabase_uid uuid NOT NULL,
        migrated_by uuid NOT NULL,
        notes text,
        migrated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS public.auth_local_credentials (
        profile_id uuid PRIMARY KEY,
        password_hash text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    authTablesChecked = true;
  } catch (err) {
    console.error('Error ensuring auth tables exist:', err);
  }
}

export async function setLocalPasswordHash(
  profileId: string,
  plainPassword: string
): Promise<void> {
  const hash = hashPasswordScrypt(plainPassword);
  const now = new Date();
  await db
    .insert(authLocalCredentials)
    .values({
      profileId,
      passwordHash: hash,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: authLocalCredentials.profileId,
      set: {
        passwordHash: hash,
        updatedAt: now,
      },
    });
}

export async function hasLocalPasswordHash(profileId: string): Promise<boolean> {
  try {
    const [row] = await db
      .select({ profileId: authLocalCredentials.profileId })
      .from(authLocalCredentials)
      .where(eq(authLocalCredentials.profileId, profileId))
      .limit(1);
    return Boolean(row);
  } catch {
    return false;
  }
}

export async function verifyLocalPasswordHash(
  profileId: string,
  plainPassword: string
): Promise<boolean> {
  try {
    const [row] = await db
      .select({ passwordHash: authLocalCredentials.passwordHash })
      .from(authLocalCredentials)
      .where(eq(authLocalCredentials.profileId, profileId))
      .limit(1);
    if (!row) return false;
    return verifyPasswordScrypt(plainPassword, row.passwordHash);
  } catch {
    return false;
  }
}

/**
 * Idempotently provisions the initial Master Administrator account
 * (CPF 000.000.000-00, initial password admin01) when no profile with that CPF exists yet.
 * Uses Supabase Auth when SUPABASE_SERVICE_ROLE_KEY is valid, or falls back to
 * server-only scrypt credentials in public.auth_local_credentials (never storing passwords in public.profiles).
 * Never resets the password once the master profile is already registered.
 */
export async function ensureMasterAdminProfile(): Promise<void> {
  if (process.env.NODE_ENV === 'test') return;

  if (masterBootstrapPromise) {
    return masterBootstrapPromise;
  }

  masterBootstrapPromise = (async () => {
    try {
      await ensureAuthTablesExist();
      const masterCpf = normalizeCpf(process.env.MASTER_ADMIN_CPF || MASTER_ADMIN_CPF);
      const masterEmail = buildInternalCpfAuthEmail(masterCpf);
      const initialPassword = process.env.MASTER_ADMIN_INITIAL_PASSWORD || 'admin01';

      const [existingByCpf] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.cpf, masterCpf))
        .limit(1);

      if (existingByCpf) {
        return;
      }

      let targetId = MASTER_FALLBACK_UUID;
      let targetEmail = masterEmail;
      let provisionedInSupabaseAuth = false;

      if (isSupabaseAdminConfigured()) {
        try {
          const authUser = await adminEnsureSupabaseUser({
            email: masterEmail,
            initialPassword,
            nomeCompleto: 'Administrador Master CIOSP',
            cpf: masterCpf,
            matriculaFuncional: '000000',
          });
          if (authUser) {
            targetId = authUser.id;
            targetEmail = authUser.email.toLowerCase();
            provisionedInSupabaseAuth = true;
          }
        } catch {
          // Fall back cleanly to server-side scrypt credentials in preview
        }
      }

      const now = new Date();
      await db
        .insert(profiles)
        .values({
          id: targetId,
          nomeCompleto: 'Administrador Master CIOSP',
          cpf: masterCpf,
          email: targetEmail,
          matriculaFuncional: '000000',
          postoGraduacao: 'Master',
          unidadeLotacao: 'CIOSP Central',
          perfilAcesso: 'ADMINISTRADOR',
          status: 'ATIVO',
          mustChangePassword: false,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: profiles.id,
          set: {
            cpf: masterCpf,
            perfilAcesso: 'ADMINISTRADOR',
            status: 'ATIVO',
            mustChangePassword: false,
            updatedAt: now,
          },
        });

      if (!provisionedInSupabaseAuth) {
        await setLocalPasswordHash(targetId, initialPassword);
      }
    } catch (err) {
      console.error('Error ensuring master admin profile:', err);
      masterBootstrapPromise = null;
    }
  })();

  return masterBootstrapPromise;
}

export async function getProfileById(id: string): Promise<UserProfile | null> {
  await ensureAuthTablesExist();
  const [row] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.id, id))
    .limit(1);
  return row ? serializeProfile(row) : null;
}

export async function getProfileByCpf(cpfInput: string): Promise<UserProfile | null> {
  await ensureAuthTablesExist();
  const cpfDigits = normalizeCpf(cpfInput);
  if (cpfDigits.length !== 11) return null;
  const [row] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.cpf, cpfDigits))
    .limit(1);
  return row ? serializeProfile(row) : null;
}

const lastAccessTouchCache = new Map<string, number>();

export async function touchProfileLastAccess(id: string): Promise<void> {
  const now = Date.now();
  const last = lastAccessTouchCache.get(id) ?? 0;
  if (now - last < 60_000) return;
  lastAccessTouchCache.set(id, now);
  try {
    await db
      .update(profiles)
      .set({ ultimoAcesso: new Date(now) })
      .where(eq(profiles.id, id));
  } catch {
    // non-fatal telemetry update
  }
}

export async function listProfiles(filters: {
  search?: string;
  unidade?: string;
  perfil?: string;
  status?: string;
}): Promise<UserProfile[]> {
  await ensureAuthTablesExist();
  const conditions = [];

  if (filters.search?.trim()) {
    const raw = filters.search.trim();
    const pattern = `%${raw}%`;
    const cpfDigits = normalizeCpf(raw);
    const searchClauses = [
      ilike(profiles.nomeCompleto, pattern),
      ilike(profiles.email, pattern),
      ilike(profiles.matriculaFuncional, pattern),
      ilike(profiles.postoGraduacao, pattern),
      ilike(profiles.unidadeLotacao, pattern),
    ];
    if (cpfDigits.length >= 3) {
      searchClauses.push(ilike(profiles.cpf, `%${cpfDigits}%`));
    }
    conditions.push(or(...searchClauses));
  }

  if (filters.unidade?.trim()) {
    conditions.push(ilike(profiles.unidadeLotacao, `%${filters.unidade.trim()}%`));
  }

  if (filters.perfil && VALID_ROLES.has(filters.perfil as AccessRole)) {
    conditions.push(eq(profiles.perfilAcesso, filters.perfil));
  }

  if (filters.status && VALID_STATUSES.has(filters.status as UserStatus)) {
    conditions.push(eq(profiles.status, filters.status));
  }

  const rows =
    conditions.length > 0
      ? await db
          .select()
          .from(profiles)
          .where(and(...conditions))
          .orderBy(desc(profiles.createdAt))
      : await db.select().from(profiles).orderBy(desc(profiles.createdAt));

  return rows.map(serializeProfile);
}

export async function checkCpfAvailable(
  cpfDigits: string,
  excludeProfileId?: string
): Promise<boolean> {
  await ensureAuthTablesExist();
  const whereClause = excludeProfileId
    ? and(eq(profiles.cpf, cpfDigits), ne(profiles.id, excludeProfileId))
    : eq(profiles.cpf, cpfDigits);
  const existing = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(whereClause)
    .limit(1);
  return existing.length === 0;
}

export async function upsertProfileFromAdmin(input: {
  id: string;
  nomeCompleto: string;
  cpf: string;
  email: string;
  matriculaFuncional: string;
  postoGraduacao?: string | null;
  unidadeLotacao?: string | null;
  perfilAcesso: AccessRole;
  status: UserStatus;
  mustChangePassword?: boolean;
  createdBy: string;
}): Promise<UserProfile> {
  await ensureAuthTablesExist();
  const normalizedEmail = input.email.trim().toLowerCase();
  const cpfDigits = normalizeCpf(input.cpf);

  const [row] = await db
    .insert(profiles)
    .values({
      id: input.id,
      nomeCompleto: input.nomeCompleto.trim(),
      cpf: cpfDigits,
      email: normalizedEmail,
      matriculaFuncional: input.matriculaFuncional.trim(),
      postoGraduacao: input.postoGraduacao?.trim() || null,
      unidadeLotacao: input.unidadeLotacao?.trim() || null,
      perfilAcesso: input.perfilAcesso,
      status: input.status,
      mustChangePassword: input.mustChangePassword ?? true,
      createdBy: input.createdBy,
    })
    .onConflictDoUpdate({
      target: profiles.id,
      set: {
        nomeCompleto: input.nomeCompleto.trim(),
        cpf: cpfDigits,
        email: normalizedEmail,
        matriculaFuncional: input.matriculaFuncional.trim(),
        postoGraduacao: input.postoGraduacao?.trim() || null,
        unidadeLotacao: input.unidadeLotacao?.trim() || null,
        perfilAcesso: input.perfilAcesso,
        status: input.status,
        mustChangePassword: input.mustChangePassword ?? true,
        updatedAt: new Date(),
      },
    })
    .returning();

  await db
    .insert(users)
    .values({
      uid: input.id,
      email: normalizedEmail,
      displayName: input.nomeCompleto.trim(),
      role: input.perfilAcesso,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: {
        email: normalizedEmail,
        displayName: input.nomeCompleto.trim(),
        role: input.perfilAcesso,
        updatedAt: new Date(),
      },
    });

  return serializeProfile(row);
}

export async function updateProfileByAdmin(input: {
  actorId: string;
  targetId: string;
  updates: {
    nomeCompleto?: string;
    cpf?: string;
    matriculaFuncional?: string | null;
    postoGraduacao?: string | null;
    unidadeLotacao?: string | null;
    perfilAcesso?: AccessRole;
    status?: UserStatus;
  };
}): Promise<{ previous: UserProfile; updated: UserProfile; shouldRevokeSessions: boolean }> {
  await ensureAuthTablesExist();

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.id, input.targetId))
      .limit(1);

    if (!existing) {
      throw new ProfileDomainError(404, 'Usuário não encontrado.');
    }

    const currentRole = normalizeRole(existing.perfilAcesso);
    const currentStatus = normalizeStatus(existing.status);
    const nextRole = input.updates.perfilAcesso ?? currentRole;
    const nextStatus = input.updates.status ?? currentStatus;

    if (
      input.actorId === input.targetId &&
      (nextRole !== currentRole || nextStatus !== currentStatus)
    ) {
      throw new ProfileDomainError(
        403,
        'Não é permitido alterar o próprio perfil de acesso ou status da conta.'
      );
    }

    const isLosingActiveAdmin =
      currentRole === 'ADMINISTRADOR' &&
      currentStatus === 'ATIVO' &&
      (nextRole !== 'ADMINISTRADOR' || nextStatus !== 'ATIVO');

    if (isLosingActiveAdmin) {
      const countRes = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(profiles)
        .where(
          and(
            eq(profiles.perfilAcesso, 'ADMINISTRADOR'),
            eq(profiles.status, 'ATIVO')
          )
        );
      const activeAdmins = countRes[0]?.count ?? 0;
      if (activeAdmins <= 1) {
        throw new ProfileDomainError(
          409,
          'Operação bloqueada: não é possível remover, rebaixar ou desativar o último administrador ativo do sistema.'
        );
      }
    }

    const shouldRevokeSessions =
      nextStatus === 'BLOQUEADO' ||
      nextStatus === 'INATIVO' ||
      nextStatus === 'PENDENTE' ||
      nextRole !== currentRole;

    const patch: Partial<typeof profiles.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (input.updates.nomeCompleto !== undefined) {
      patch.nomeCompleto = input.updates.nomeCompleto.trim();
    }
    if (input.updates.cpf !== undefined) {
      const cpfDigits = normalizeCpf(input.updates.cpf);
      if (cpfDigits.length === 11 && cpfDigits !== existing.cpf) {
        const conflict = await tx
          .select({ id: profiles.id })
          .from(profiles)
          .where(and(eq(profiles.cpf, cpfDigits), ne(profiles.id, input.targetId)))
          .limit(1);
        if (conflict.length > 0) {
          throw new ProfileDomainError(409, 'Já existe outro usuário cadastrado com este CPF.');
        }
        patch.cpf = cpfDigits;
      }
    }
    if (input.updates.matriculaFuncional !== undefined) {
      patch.matriculaFuncional = input.updates.matriculaFuncional?.trim() || null;
    }
    if (input.updates.postoGraduacao !== undefined) {
      patch.postoGraduacao = input.updates.postoGraduacao?.trim() || null;
    }
    if (input.updates.unidadeLotacao !== undefined) {
      patch.unidadeLotacao = input.updates.unidadeLotacao?.trim() || null;
    }
    if (input.updates.perfilAcesso !== undefined) {
      patch.perfilAcesso = nextRole;
    }
    if (input.updates.status !== undefined) {
      patch.status = nextStatus;
    }
    if (shouldRevokeSessions) {
      patch.sessionRevokedAt = new Date();
    }

    const [updated] = await tx
      .update(profiles)
      .set(patch)
      .where(eq(profiles.id, input.targetId))
      .returning();

    await tx
      .update(users)
      .set({
        displayName: updated.nomeCompleto,
        role: updated.perfilAcesso,
        updatedAt: new Date(),
      })
      .where(eq(users.uid, input.targetId));

    return {
      previous: serializeProfile(existing),
      updated: serializeProfile(updated),
      shouldRevokeSessions,
    };
  });
}

export async function markFirstPasswordCompleted(id: string): Promise<UserProfile | null> {
  await ensureAuthTablesExist();
  const [updated] = await db
    .update(profiles)
    .set({
      mustChangePassword: false,
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, id))
    .returning();
  return updated ? serializeProfile(updated) : null;
}

export async function markPasswordResetToMatricula(targetId: string): Promise<UserProfile | null> {
  await ensureAuthTablesExist();
  const [updated] = await db
    .update(profiles)
    .set({
      mustChangePassword: true,
      sessionRevokedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, targetId))
    .returning();
  return updated ? serializeProfile(updated) : null;
}

export async function markProfileSessionRevoked(targetId: string): Promise<UserProfile | null> {
  await ensureAuthTablesExist();
  const [updated] = await db
    .update(profiles)
    .set({
      sessionRevokedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, targetId))
    .returning();
  return updated ? serializeProfile(updated) : null;
}

export async function recordAuditLog(input: {
  actorProfileId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
}): Promise<void> {
  await ensureAuthTablesExist();
  try {
    await db.insert(auditLogs).values({
      actorProfileId: input.actorProfileId ?? null,
      actorEmail: input.actorEmail ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      details: input.details ?? null,
      ipAddress: input.ipAddress ?? null,
    });
  } catch (err) {
    console.error('Failed to persist audit log:', err);
  }
}

export async function listAuditLogs(options: {
  action?: string;
  search?: string;
  limit?: number;
}): Promise<AuditLogEntry[]> {
  await ensureAuthTablesExist();
  const conditions = [];
  if (options.action?.trim()) {
    conditions.push(eq(auditLogs.action, options.action.trim()));
  }
  if (options.search?.trim()) {
    const pattern = `%${options.search.trim()}%`;
    conditions.push(
      or(
        ilike(auditLogs.actorEmail, pattern),
        ilike(auditLogs.action, pattern),
        ilike(auditLogs.targetId, pattern)
      )
    );
  }
  const safeLimit = Math.min(Math.max(options.limit ?? 100, 1), 300);

  const rows =
    conditions.length > 0
      ? await db
          .select()
          .from(auditLogs)
          .where(and(...conditions))
          .orderBy(desc(auditLogs.createdAt))
          .limit(safeLimit)
      : await db
          .select()
          .from(auditLogs)
          .orderBy(desc(auditLogs.createdAt))
          .limit(safeLimit);

  return rows.map(serializeAuditLog);
}
