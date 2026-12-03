import express from 'express';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { z } from 'zod';
import { fileURLToPath } from 'url';
import {
  AuthRequest,
  requireAuth,
  requireAuthAllowFirstPassword,
  requireRole,
} from '../middleware/auth.ts';
import {
  checkAndConsumeRecoveryRateLimit,
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from '../middleware/rateLimit.ts';
import {
  classifyDatabaseError,
  diagnoseDatabaseConnection,
  getDatabaseRuntimeInfo,
  isDatabaseConfigured,
} from '../db/index.ts';
import { isPostgisAvailable, queryIncidentsWithinRadius } from '../db/spatial.ts';
import {
  checkCpfAvailable,
  computePermissions,
  ensureMasterAdminProfile,
  getProfileByCpf,
  getProfileById,
  hasLocalPasswordHash,
  listAuditLogs,
  listProfiles,
  markFirstPasswordCompleted,
  markPasswordResetToMatricula,
  markProfileSessionRevoked,
  ProfileDomainError,
  recordAuditLog,
  setLocalPasswordHash,
  touchProfileLastAccess,
  updateProfileByAdmin,
  upsertProfileFromAdmin,
  verifyLocalPasswordHash,
} from '../db/profiles.ts';
import {
  createBatchTasksForUser,
  createFullReport,
  createTaskForUser,
  deleteReportByScope,
  deleteTaskForUser,
  getConsolidatedReportDetail,
  getReportDetailById,
  listAllReports,
  listTasksByUser,
  updateReportAiAnalysisById,
  updateTaskForUser,
} from '../db/queries.ts';
import { parseCiospPdf } from '../lib/ciospParser.ts';
import { parseCiospSpreadsheet } from '../lib/spreadsheetParser.ts';
import {
  AnalysisInput,
  analyzePoliceReportWithNemotron,
  isExternalAiAuthorized,
  resolveOpenRouterModel,
} from '../lib/openrouter.ts';
import {
  adminCreateSupabaseUserWithInitialPassword,
  adminRevokeSupabaseSessions,
  adminSetSupabaseUserBan,
  adminUpdateSupabaseUserPassword,
  getSupabaseConfigDiagnostics,
  isSupabaseAdminConfigured,
  isSupabaseServerConfigured,
  sendSupabasePasswordResetEmail,
  signInWithSupabasePassword,
} from '../lib/supabase-server.ts';
import {
  buildInternalCpfAuthEmail,
  isInternalCpfEmail,
  isMasterCpf,
  isValidCpf,
  isValidLoginCpf,
  normalizeCpf,
} from '../lib/cpf.ts';
import {
  isLocalSessionSigningAvailable,
  signServerSessionToken,
} from '../lib/local-auth.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const SAMPLE_PDF_FILENAME = 'RelatorioServico_2026-12-01_15-01-28_52fda812.pdf';
const GENERIC_CPF_LOGIN_ERROR =
  'CPF ou senha inválidos. Verifique os dados informados.';

function resolveProjectFile(relativeSegments: string[]): string | null {
  const roots = [process.cwd(), PROJECT_ROOT];
  for (const root of roots) {
    const baseDir = path.resolve(root);
    const candidate = path.resolve(baseDir, ...relativeSegments);
    if (candidate.startsWith(baseDir + path.sep) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getAppOrigin(req: express.Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (host) return `${proto}://${host}`;
  return 'http://localhost:3000';
}

const ALLOWED_EXTENSIONS = ['.pdf', '.csv', '.xlsx', '.xls'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const lowerName = file.originalname.toLowerCase();
    const isSupported =
      ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext)) ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'text/csv' ||
      file.mimetype === 'application/vnd.ms-excel' ||
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (!isSupported) {
      cb(new Error('Formatos suportados: PDF (.pdf), CSV (.csv) e Excel (.xlsx, .xls).'));
      return;
    }
    cb(null, true);
  },
});

const loginCpfSchema = z.object({
  cpf: z.string().trim().min(11).max(18),
  password: z.string().min(1).max(128),
});

const loginGuardSchema = z.object({
  action: z.enum(['check', 'fail', 'success']),
  email: z.string().trim().max(255).optional(),
});

const recoverPasswordSchema = z.object({
  cpf: z.string().trim().min(11).max(18),
});

const completeFirstPasswordSchema = z.object({
  newPassword: z
    .string()
    .min(8, 'A senha pessoal deve conter pelo menos 8 caracteres.')
    .max(128),
});

const accessRoleSchema = z.enum(['ADMINISTRADOR', 'ANALISTA', 'CONSULTA']);
const userStatusSchema = z.enum(['PENDENTE', 'ATIVO', 'INATIVO', 'BLOQUEADO']);

const adminCreateUserSchema = z.object({
  nomeCompleto: z.string().trim().min(3, 'Informe o nome completo.').max(180),
  cpf: z
    .string()
    .trim()
    .refine((val) => isValidCpf(val), 'Informe um CPF válido (11 dígitos).'),
  matriculaFuncional: z
    .string()
    .trim()
    .min(6, 'A matrícula deve conter pelo menos 6 caracteres (usada como senha inicial).')
    .max(80),
  email: z
    .string()
    .trim()
    .email('E-mail institucional inválido.')
    .max(255)
    .optional()
    .or(z.literal('')),
  postoGraduacao: z.string().trim().max(80).nullable().optional(),
  unidadeLotacao: z.string().trim().max(120).nullable().optional(),
  perfilAcesso: accessRoleSchema.default('CONSULTA'),
  status: userStatusSchema.default('ATIVO'),
});

const adminUpdateUserSchema = z.object({
  nomeCompleto: z.string().trim().min(3).max(180).optional(),
  cpf: z
    .string()
    .trim()
    .refine((val) => isValidCpf(val), 'CPF inválido.')
    .optional(),
  matriculaFuncional: z.string().trim().min(6).max(80).nullable().optional(),
  postoGraduacao: z.string().trim().max(80).nullable().optional(),
  unidadeLotacao: z.string().trim().max(120).nullable().optional(),
  perfilAcesso: accessRoleSchema.optional(),
  status: userStatusSchema.optional(),
});

const uuidParamSchema = z.string().uuid('Identificador de usuário inválido.');

const createTaskSchema = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(['pendente', 'em_andamento', 'revisao', 'concluida']).default('pendente'),
  priority: z.enum(['critica', 'alta', 'media', 'baixa']).default('media'),
  category: z.string().trim().min(1).max(60).default('operacional'),
  battalion: z.string().trim().max(80).nullable().optional(),
  assignee: z.string().trim().max(120).nullable().optional(),
  dueDate: z.string().trim().max(40).nullable().optional(),
  reportId: z.number().int().positive().nullable().optional(),
  incidentProtocol: z.string().trim().max(80).nullable().optional(),
});

const updateTaskSchema = createTaskSchema.partial();

const batchTasksSchema = z.object({
  tasks: z.array(createTaskSchema).min(1).max(20),
});

const optionalIsoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (use AAAA-MM-DD).')
  .optional()
  .or(z.literal(''));

const spatialQuerySchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusMeters: z.number().min(100).max(25000).default(1000),
  startDate: optionalIsoDateSchema,
  endDate: optionalIsoDateSchema,
});

const auditExportSchema = z.object({
  format: z.enum(['pdf', 'print']).default('pdf'),
  fileName: z.string().trim().max(200).optional(),
  crimeTypes: z.array(z.string().trim().max(40)).max(10).optional(),
  startDate: optionalIsoDateSchema,
  endDate: optionalIsoDateSchema,
});

function buildAnalysisInputFromParsed(
  parsed: Awaited<ReturnType<typeof parseCiospPdf>>
): AnalysisInput {
  const topNatures = parsed.statistics
    .filter((s) => s.dimension === 'natureza_final')
    .sort((a, b) => b.count - a.count)
    .map((s) => ({ label: s.label, count: s.count }));

  const topNeighborhoods = parsed.statistics
    .filter((s) => s.dimension === 'bairro')
    .sort((a, b) => b.count - a.count)
    .map((s) => ({ label: s.label, count: s.count }));

  const battalionDispatch = parsed.statistics
    .filter((s) => s.dimension === 'empenhos_batalhao')
    .map((s) => ({
      label: s.label,
      withDispatch: s.count,
      withoutDispatch: s.secondaryCount,
    }));

  const severityRank: Record<string, number> = {
    critica: 0,
    alta: 1,
    media: 2,
    baixa: 3,
  };

  const criticalIncidents = [...parsed.incidents]
    .sort((a, b) => {
      const diff = (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3);
      if (diff !== 0) return diff;
      return (b.isFlagrante ? 1 : 0) - (a.isFlagrante ? 1 : 0);
    })
    .slice(0, 20)
    .map((inc) => ({
      protocol: inc.protocol,
      initialNature: inc.initialNature,
      finalNature: inc.finalNature,
      battalion: inc.battalion,
      triggeredAt: inc.triggeredAt,
      address: inc.address,
      wasDispatched: inc.wasDispatched,
      isFlagrante: inc.isFlagrante,
      finalizationReason: inc.finalizationReason,
      narrative: inc.narrative,
      fieldReport: inc.fieldReport,
    }));

  return {
    title: parsed.title,
    periodStart: parsed.periodStart,
    periodEnd: parsed.periodEnd,
    ccoName: parsed.ccoName,
    totalCalls: parsed.totalCalls,
    totalOccurrences: parsed.totalOccurrences,
    totalWithDispatch: parsed.totalWithDispatch,
    totalWithoutDispatch: parsed.totalWithoutDispatch,
    totalUnitsDispatched: parsed.totalUnitsDispatched,
    totalFlagrantes: parsed.totalFlagrantes,
    avgResponseMinutes: parsed.avgResponseMinutes,
    topNatures,
    topNeighborhoods,
    battalionDispatch,
    criticalIncidents,
    vehiclesCount: parsed.vehicles.length,
  };
}

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  // =========================================================================
  // Health & Public CPF Auth Endpoints (rate-limited, zero enumeration)
  // =========================================================================
  app.get('/api/health', async (_req, res) => {
    const database = await diagnoseDatabaseConnection();
    const supabaseAuth = getSupabaseConfigDiagnostics();
    const postgisAvailable = database.connected ? await isPostgisAvailable() : false;

    const missingEnvVars: string[] = [];
    if (!database.configured) {
      missingEnvVars.push('DATABASE_URL');
    }
    for (const key of supabaseAuth.missingEnvVars) {
      if (!missingEnvVars.includes(key)) {
        missingEnvVars.push(key);
      }
    }

    res.json({
      ok: true,
      database,
      supabaseAuth,
      missingEnvVars,
      spatialEngine: postgisAvailable ? 'postgis' : 'haversine',
      postgisAvailable,
      mapStack: 'leaflet+openstreetmap',
      authProvider: 'supabase',
      loginMethod: 'cpf',
      supabaseConfigured: supabaseAuth.configured,
      adminProvisioningConfigured: supabaseAuth.adminProvisioningConfigured,
    });
  });

  // Ensure initial master administrator account exists in non-test environments
  if (process.env.NODE_ENV !== 'test' && isDatabaseConfigured()) {
    void ensureMasterAdminProfile();
  }

  app.post('/api/auth/login-cpf', async (req, res) => {
    const parsed = loginCpfSchema.safeParse(req.body);
    if (!parsed.success || !isValidLoginCpf(parsed.data.cpf)) {
      return res.status(400).json({ error: 'Informe um CPF válido e sua senha.' });
    }

    const ip = getClientIp(req);
    const cpfDigits = normalizeCpf(parsed.data.cpf);

    const rateStatus = checkLoginRateLimit(ip, cpfDigits);
    if (!rateStatus.allowed) {
      return res.status(429).json({
        error:
          'Muitas tentativas de autenticação. Aguarde alguns minutos antes de tentar novamente.',
        retryAfterSeconds: rateStatus.retryAfterSeconds,
      });
    }

    if (!isDatabaseConfigured()) {
      return res.status(503).json({
        error:
          'Banco de dados não configurado no servidor. Configure DATABASE_URL (Supabase) nas variáveis de ambiente da Vercel e realize um novo deploy.',
        code: 'DATABASE_NOT_CONFIGURED',
      });
    }

    try {
      if (isMasterCpf(cpfDigits)) {
        await ensureMasterAdminProfile();
      }
      const profile = await getProfileByCpf(cpfDigits);
      if (!profile) {
        const failRes = recordLoginFailure(ip, cpfDigits);
        if (failRes.blocked) {
          return res.status(429).json({
            error:
              'Muitas tentativas de autenticação. Aguarde alguns minutos antes de tentar novamente.',
            retryAfterSeconds: failRes.retryAfterSeconds,
          });
        }
        return res.status(401).json({ error: GENERIC_CPF_LOGIN_ERROR });
      }

      let sessionPayload: {
        access_token: string;
        refresh_token: string;
        expires_at?: number;
        authMode: 'supabase' | 'server';
      } | null = null;

      // 1. Primary path: authenticate via Supabase Auth
      try {
        const supaSession = await signInWithSupabasePassword(
          profile.email,
          parsed.data.password
        );
        if (supaSession) {
          sessionPayload = {
            access_token: supaSession.access_token,
            refresh_token: supaSession.refresh_token,
            expires_at: supaSession.expires_at,
            authMode: 'supabase',
          };
        }
      } catch {
        // Fall through cleanly to server-side credential verification
      }

      // 2. Optional fallback path (dev/preview or explicit AUTH_JWT_SECRET; never random in-memory secret in production)
      if (
        !sessionPayload &&
        process.env.NODE_ENV !== 'test' &&
        isLocalSessionSigningAvailable()
      ) {
        const localValid = await verifyLocalPasswordHash(profile.id, parsed.data.password);
        if (localValid) {
          const serverSession = signServerSessionToken({
            uid: profile.id,
            email: profile.email,
            displayName: profile.nomeCompleto,
          });
          sessionPayload = {
            ...serverSession,
            authMode: 'server',
          };
        }
      }

      if (!sessionPayload) {
        const failRes = recordLoginFailure(ip, cpfDigits);
        if (failRes.blocked) {
          return res.status(429).json({
            error:
              'Muitas tentativas de autenticação. Aguarde alguns minutos antes de tentar novamente.',
            retryAfterSeconds: failRes.retryAfterSeconds,
          });
        }
        return res.status(401).json({ error: GENERIC_CPF_LOGIN_ERROR });
      }

      if (profile.status !== 'ATIVO') {
        return res.status(403).json({
          error:
            'Acesso bloqueado ou inativo. Entre em contato com o administrador do sistema.',
          code: `ACCOUNT_${profile.status}`,
        });
      }

      clearLoginFailures(ip, cpfDigits);
      void touchProfileLastAccess(profile.id);

      return res.json({
        session: sessionPayload,
        profile,
        permissions: computePermissions(profile.perfilAcesso),
      });
    } catch (error: unknown) {
      const classified = classifyDatabaseError(error);
      const errObj = error as { code?: string; cause?: { code?: string } };
      const pgCode = errObj?.code || errObj?.cause?.code || classified.pgCode || '';
      const rawMsg = error instanceof Error ? error.message : '';

      // Sanitized private server log (never logs credentials, passwords, or full DATABASE_URL)
      console.error('CPF login failed:', {
        diagnostic: classified.diagnostic,
        pgCode: pgCode || null,
        errno: classified.errno,
        syscall: classified.syscall,
      });

      let message = 'Erro ao autenticar. Tente novamente.';
      if (rawMsg.includes('não configurado')) {
        message = rawMsg;
      } else if (pgCode === '42P01' || pgCode === '42703') {
        message =
          'Estrutura de autenticação ausente no banco de dados. Execute supabase/schema.sql e supabase/migrations/003_cpf_auth_first_login_password.sql no SQL Editor do Supabase.';
      } else if (classified.diagnostic !== 'connection_error') {
        message = classified.hint;
      }
      return res.status(503).json({ error: message, code: classified.diagnostic });
    }
  });

  app.post(
    '/api/auth/complete-first-password',
    requireAuthAllowFirstPassword,
    async (req: AuthRequest, res) => {
      const parsed = completeFirstPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'A senha pessoal deve conter pelo menos 8 caracteres.',
        });
      }

      const profile = req.profile!;
      const newPassword = parsed.data.newPassword;
      const normalizedNew = newPassword.trim().toLowerCase();
      const normalizedMatricula = (profile.matriculaFuncional || '').trim().toLowerCase();
      const normalizedCpf = normalizeCpf(profile.cpf);

      if (normalizedMatricula && normalizedNew === normalizedMatricula) {
        return res.status(400).json({
          error:
            'Sua senha pessoal não pode ser igual ao número da matrícula. Escolha uma nova senha.',
        });
      }

      if (
        normalizedCpf &&
        normalizeCpf(newPassword) === normalizedCpf &&
        newPassword.replace(/\D/g, '').length === 11
      ) {
        return res.status(400).json({
          error: 'Sua senha pessoal não pode ser igual ao seu CPF.',
        });
      }

      try {
        const usesLocal = await hasLocalPasswordHash(profile.id);
        if (usesLocal) {
          await setLocalPasswordHash(profile.id, newPassword);
        } else {
          try {
            await adminUpdateSupabaseUserPassword(profile.id, newPassword);
          } catch (supaErr) {
            if (process.env.NODE_ENV === 'test') throw supaErr;
            await setLocalPasswordHash(profile.id, newPassword);
          }
        }
        const updated = await markFirstPasswordCompleted(profile.id);

        await recordAuditLog({
          actorProfileId: profile.id,
          actorEmail: profile.email,
          actorRole: profile.perfilAcesso,
          action: 'USER_FIRST_PASSWORD_SET',
          targetType: 'profile',
          targetId: profile.id,
          details: { cpf: profile.cpf },
          ipAddress: getClientIp(req),
        });

        res.json({
          ok: true,
          profile: updated,
          message: 'Senha pessoal cadastrada com sucesso.',
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao atualizar a senha pessoal.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/auth/change-password',
    requireAuth,
    async (req: AuthRequest, res) => {
      const parsed = completeFirstPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'A nova senha deve conter pelo menos 8 caracteres.',
        });
      }

      const profile = req.profile!;
      const newPassword = parsed.data.newPassword;

      try {
        const usesLocal = await hasLocalPasswordHash(profile.id);
        if (usesLocal) {
          await setLocalPasswordHash(profile.id, newPassword);
        } else {
          try {
            await adminUpdateSupabaseUserPassword(profile.id, newPassword);
          } catch (supaErr) {
            if (process.env.NODE_ENV === 'test') throw supaErr;
            await setLocalPasswordHash(profile.id, newPassword);
          }
        }

        res.json({
          ok: true,
          message: 'Senha atualizada com sucesso.',
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao atualizar a senha.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post('/api/auth/login-guard', (req, res) => {
    const parsed = loginGuardSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Requisição inválida.' });
    }
    const ip = getClientIp(req);
    const { action, email } = parsed.data;

    if (action === 'check') {
      const status = checkLoginRateLimit(ip, email);
      if (!status.allowed) {
        return res.status(429).json({
          error:
            'Muitas tentativas de autenticação. Aguarde alguns minutos antes de tentar novamente.',
          retryAfterSeconds: status.retryAfterSeconds,
        });
      }
      return res.json({ allowed: true });
    }

    if (action === 'fail') {
      const result = recordLoginFailure(ip, email);
      if (result.blocked) {
        return res.status(429).json({
          error:
            'Muitas tentativas de autenticação. Aguarde alguns minutos antes de tentar novamente.',
          retryAfterSeconds: result.retryAfterSeconds,
        });
      }
      return res.json({ recorded: true });
    }

    clearLoginFailures(ip, email);
    return res.json({ cleared: true });
  });

  app.post('/api/auth/recover-password', async (req, res) => {
    const parsed = recoverPasswordSchema.safeParse(req.body);
    if (!parsed.success || !isValidLoginCpf(parsed.data.cpf)) {
      return res.status(400).json({ error: 'Informe um CPF válido.' });
    }
    const ip = getClientIp(req);
    const cpfDigits = normalizeCpf(parsed.data.cpf);
    const limit = checkAndConsumeRecoveryRateLimit(ip, cpfDigits);
    if (!limit.allowed) {
      return res.status(429).json({
        error:
          'Muitas solicitações de recuperação de senha. Aguarde alguns minutos e tente novamente.',
        retryAfterSeconds: limit.retryAfterSeconds,
      });
    }

    // Only send email if the profile exists, is active, and has a real institutional email;
    // NEVER reveal whether the CPF is registered.
    if (isSupabaseServerConfigured()) {
      try {
        const profile = await getProfileByCpf(cpfDigits);
        if (profile && profile.status === 'ATIVO' && !isInternalCpfEmail(profile.email)) {
          await sendSupabasePasswordResetEmail(profile.email, `${getAppOrigin(req)}/`);
        }
      } catch {
        // swallow lookup errors to avoid enumeration
      }
    }

    return res.json({
      ok: true,
      message:
        'Se o CPF informado possuir um e-mail institucional vinculado e ativo, um link seguro de redefinição será enviado. Caso contrário, solicite ao Administrador a redefinição da senha para sua matrícula.',
    });
  });

  // =========================================================================
  // Current Authenticated Profile & Runtime Info (allows first-password state)
  // =========================================================================
  app.get('/api/me', requireAuthAllowFirstPassword, async (req: AuthRequest, res) => {
    const postgis = await isPostgisAvailable();
    res.json({
      user: req.dbUser,
      profile: req.profile,
      permissions: req.permissions,
      runtime: {
        ...getDatabaseRuntimeInfo(),
        spatialEngine: postgis ? 'postgis' : 'haversine',
      },
      aiConfig: {
        provider: 'OpenRouter.ai',
        model: resolveOpenRouterModel(process.env.OPENROUTER_MODEL),
        configured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
        authorized: isExternalAiAuthorized(),
      },
    });
  });

  // =========================================================================
  // Database Schema & Migration SQL (ADMINISTRADOR only)
  // =========================================================================
  app.get(
    '/api/schema-sql',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      try {
        const schemaPath = resolveProjectFile(['supabase', 'schema.sql']);
        const migration002Path = resolveProjectFile([
          'supabase',
          'migrations',
          '002_supabase_auth_rbac_profiles.sql',
        ]);
        const migration003Path = resolveProjectFile([
          'supabase',
          'migrations',
          '003_cpf_auth_first_login_password.sql',
        ]);
        const sqlContent = schemaPath ? fs.readFileSync(schemaPath, 'utf-8') : '';
        const migration002 = migration002Path ? fs.readFileSync(migration002Path, 'utf-8') : '';
        const migration003 = migration003Path ? fs.readFileSync(migration003Path, 'utf-8') : '';

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'SCHEMA_SQL_VIEW',
          targetType: 'database',
          targetId: 'supabase/schema.sql',
          ipAddress: getClientIp(req),
        });

        res.json({
          sql: sqlContent,
          migrationSql: migration002,
          migration003Sql: migration003,
        });
      } catch (error) {
        console.error('Failed to read schema SQL:', error);
        res.status(500).json({ error: 'Não foi possível ler o script SQL.' });
      }
    }
  );

  // =========================================================================
  // Admin User Management & Audit Logs (ADMINISTRADOR only)
  // =========================================================================
  app.get(
    '/api/admin/users',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      try {
        const users = await listProfiles({
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          unidade: typeof req.query.unidade === 'string' ? req.query.unidade : undefined,
          perfil: typeof req.query.perfil === 'string' ? req.query.perfil : undefined,
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
        });
        res.json({
          users,
          adminProvisioningConfigured: isSupabaseAdminConfigured(),
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao listar usuários.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/admin/users',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      const parsed = adminCreateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Dados inválidos para cadastro de usuário.',
          details: parsed.error.flatten(),
        });
      }

      const cpfDigits = normalizeCpf(parsed.data.cpf);
      const matricula = parsed.data.matriculaFuncional.trim();
      const authEmail = parsed.data.email?.trim()
        ? parsed.data.email.trim().toLowerCase()
        : buildInternalCpfAuthEmail(cpfDigits);

      try {
        const cpfFree = await checkCpfAvailable(cpfDigits);
        if (!cpfFree) {
          return res.status(409).json({
            error: 'Já existe um usuário cadastrado com este CPF.',
          });
        }

        let createdAuth: { id: string; email: string };
        let useLocalCredential = false;

        try {
          createdAuth = await adminCreateSupabaseUserWithInitialPassword({
            email: authEmail,
            initialPassword: matricula,
            nomeCompleto: parsed.data.nomeCompleto,
            cpf: cpfDigits,
            matriculaFuncional: matricula,
          });
        } catch (supaErr) {
          const msg = supaErr instanceof Error ? supaErr.message : '';
          const isAlreadyRegistered = /already been registered|already exists/i.test(msg);
          if (isAlreadyRegistered) {
            throw supaErr;
          }
          // Fallback when SUPABASE_SERVICE_ROLE_KEY is missing/invalid in preview
          createdAuth = {
            id: crypto.randomUUID(),
            email: authEmail,
          };
          useLocalCredential = true;
        }

        const profile = await upsertProfileFromAdmin({
          id: createdAuth.id,
          nomeCompleto: parsed.data.nomeCompleto,
          cpf: cpfDigits,
          email: createdAuth.email,
          matriculaFuncional: matricula,
          postoGraduacao: parsed.data.postoGraduacao ?? null,
          unidadeLotacao: parsed.data.unidadeLotacao ?? null,
          perfilAcesso: parsed.data.perfilAcesso,
          status: parsed.data.status,
          mustChangePassword: true,
          createdBy: req.profile!.id,
        });

        if (useLocalCredential) {
          await setLocalPasswordHash(profile.id, matricula);
        }

        if (profile.status === 'BLOQUEADO' || profile.status === 'INATIVO') {
          await adminSetSupabaseUserBan(profile.id, true);
        }

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'USER_CREATE',
          targetType: 'profile',
          targetId: profile.id,
          details: {
            cpf: cpfDigits,
            matriculaFuncional: matricula,
            perfilAcesso: profile.perfilAcesso,
            status: profile.status,
            unidadeLotacao: profile.unidadeLotacao,
            mustChangePassword: true,
          },
          ipAddress: getClientIp(req),
        });

        res.status(201).json({
          user: profile,
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao criar usuário.';
        res.status(400).json({ error: message });
      }
    }
  );

  app.patch(
    '/api/admin/users/:id',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      const idCheck = uuidParamSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        return res.status(400).json({ error: 'ID de usuário inválido.' });
      }
      const parsed = adminUpdateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Dados inválidos para atualização do usuário.',
          details: parsed.error.flatten(),
        });
      }

      try {
        const { previous, updated, shouldRevokeSessions } = await updateProfileByAdmin({
          actorId: req.profile!.id,
          targetId: idCheck.data,
          updates: parsed.data,
        });

        if (updated.status !== previous.status) {
          const shouldBan = updated.status === 'BLOQUEADO' || updated.status === 'INATIVO';
          await adminSetSupabaseUserBan(updated.id, shouldBan);
        }
        if (shouldRevokeSessions) {
          await adminRevokeSupabaseSessions(updated.id);
        }

        const action =
          updated.status !== previous.status
            ? 'USER_STATUS_CHANGE'
            : updated.perfilAcesso !== previous.perfilAcesso
              ? 'USER_ROLE_CHANGE'
              : 'USER_UPDATE';

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action,
          targetType: 'profile',
          targetId: updated.id,
          details: {
            targetCpf: updated.cpf,
            targetEmail: updated.email,
            previousRole: previous.perfilAcesso,
            newRole: updated.perfilAcesso,
            previousStatus: previous.status,
            newStatus: updated.status,
            unidadeLotacao: updated.unidadeLotacao,
            sessionsRevoked: shouldRevokeSessions,
          },
          ipAddress: getClientIp(req),
        });

        res.json({ user: updated });
      } catch (error: unknown) {
        if (error instanceof ProfileDomainError) {
          return res.status(error.statusCode).json({ error: error.message });
        }
        const message =
          error instanceof Error ? error.message : 'Erro ao atualizar usuário.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/admin/users/:id/reset-to-matricula',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      const idCheck = uuidParamSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        return res.status(400).json({ error: 'ID de usuário inválido.' });
      }
      try {
        const target = await getProfileById(idCheck.data);
        if (!target) {
          return res.status(404).json({ error: 'Usuário não encontrado.' });
        }
        const matricula = target.matriculaFuncional?.trim();
        if (!matricula || matricula.length < 6) {
          return res.status(400).json({
            error:
              'O usuário não possui matrícula funcional válida (mínimo 6 caracteres) cadastrada.',
          });
        }

        const usesLocal = await hasLocalPasswordHash(target.id);
        if (usesLocal) {
          await setLocalPasswordHash(target.id, matricula);
        } else {
          try {
            await adminUpdateSupabaseUserPassword(target.id, matricula);
          } catch (supaErr) {
            if (process.env.NODE_ENV === 'test') throw supaErr;
            await setLocalPasswordHash(target.id, matricula);
          }
        }
        const updated = await markPasswordResetToMatricula(target.id);
        await adminRevokeSupabaseSessions(target.id);

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'USER_RESET_TO_MATRICULA',
          targetType: 'profile',
          targetId: target.id,
          details: { targetCpf: target.cpf },
          ipAddress: getClientIp(req),
        });

        res.json({
          ok: true,
          user: updated,
          message:
            'Senha redefinida para o número da matrícula. O usuário deverá cadastrar uma nova senha pessoal no próximo acesso.',
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao redefinir senha para matrícula.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/admin/users/:id/send-reset',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      const idCheck = uuidParamSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        return res.status(400).json({ error: 'ID de usuário inválido.' });
      }
      try {
        const target = await getProfileById(idCheck.data);
        if (!target) {
          return res.status(404).json({ error: 'Usuário não encontrado.' });
        }

        if (isInternalCpfEmail(target.email)) {
          return res.status(400).json({
            error:
              'Este usuário não possui e-mail institucional vinculado. Utilize a opção "Redefinir senha p/ matrícula".',
          });
        }

        const sent = await sendSupabasePasswordResetEmail(
          target.email,
          `${getAppOrigin(req)}/`
        );

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'USER_PASSWORD_RESET',
          targetType: 'profile',
          targetId: target.id,
          details: { targetEmail: target.email, sent },
          ipAddress: getClientIp(req),
        });

        if (!sent) {
          return res.status(503).json({
            error:
              'Não foi possível enviar o link de senha. Verifique a configuração de SMTP e URL do Supabase Auth.',
          });
        }

        res.json({
          ok: true,
          message: `Link seguro para redefinição de senha enviado para ${target.email}.`,
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao enviar link de senha.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/admin/users/:id/revoke-sessions',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      const idCheck = uuidParamSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        return res.status(400).json({ error: 'ID de usuário inválido.' });
      }
      try {
        const updated = await markProfileSessionRevoked(idCheck.data);
        if (!updated) {
          return res.status(404).json({ error: 'Usuário não encontrado.' });
        }

        await adminRevokeSupabaseSessions(updated.id);

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'USER_REVOKE_SESSIONS',
          targetType: 'profile',
          targetId: updated.id,
          details: { targetCpf: updated.cpf, targetEmail: updated.email },
          ipAddress: getClientIp(req),
        });

        res.json({
          ok: true,
          user: updated,
          message: 'Sessões ativas do usuário revogadas com sucesso.',
        });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao revogar sessões.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.get(
    '/api/admin/audit-logs',
    requireAuth,
    requireRole('ADMINISTRADOR'),
    async (req: AuthRequest, res) => {
      try {
        const limitRaw = Number(req.query.limit);
        const logs = await listAuditLogs({
          action: typeof req.query.action === 'string' ? req.query.action : undefined,
          search: typeof req.query.search === 'string' ? req.query.search : undefined,
          limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 100,
        });
        res.json({ logs });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao consultar logs de auditoria.';
        res.status(500).json({ error: message });
      }
    }
  );

  // =========================================================================
  // Reports Endpoints (institutional read for active authorized accounts;
  // import/export/reanalyze for ADMINISTRADOR & ANALISTA; delete scoped by role)
  // =========================================================================
  app.get('/api/reports', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const reports = await listAllReports();
      res.json({ reports });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao listar relatórios.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/reports/consolidated', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const detail = await getConsolidatedReportDetail();
      if (!detail) {
        return res.status(404).json({ error: 'Nenhum relatório encontrado na base.' });
      }
      res.json(detail);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Erro ao consolidar relatórios.';
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/reports/consolidated/spatial-query',
    requireAuth,
    async (req: AuthRequest, res) => {
      const parsed = spatialQuerySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Parâmetros espaciais inválidos.' });
      }
      try {
        const result = await queryIncidentsWithinRadius({
          reportId: null,
          lat: parsed.data.lat,
          lng: parsed.data.lng,
          radiusMeters: parsed.data.radiusMeters,
          startDate: parsed.data.startDate || null,
          endDate: parsed.data.endDate || null,
        });
        if (!result) {
          return res.status(404).json({ error: 'Nenhum relatório encontrado na base.' });
        }
        res.json(result);
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro na consulta espacial.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/reports/consolidated/audit-export',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const parsed = auditExportSchema.safeParse(req.body || {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Parâmetros de exportação inválidos.' });
      }
      try {
        const detail = await getConsolidatedReportDetail();
        if (!detail) {
          return res.status(404).json({ error: 'Nenhum relatório encontrado na base.' });
        }

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'REPORT_EXPORT',
          targetType: 'report',
          targetId: 'consolidated',
          details: {
            format: parsed.data.format,
            fileName: parsed.data.fileName ?? detail.report.fileName,
            crimeTypes: parsed.data.crimeTypes ?? [],
            startDate: parsed.data.startDate || null,
            endDate: parsed.data.endDate || null,
          },
          ipAddress: getClientIp(req),
        });

        res.json({ authorized: true });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao autorizar exportação.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.get('/api/reports/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de relatório inválido.' });
    }
    try {
      const detail = await getReportDetailById(id);
      if (!detail) {
        return res.status(404).json({ error: 'Relatório não encontrado.' });
      }
      res.json(detail);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao buscar relatório.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/reports/:id/spatial-query', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de relatório inválido.' });
    }
    const parsed = spatialQuerySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Parâmetros espaciais inválidos.' });
    }
    try {
      const result = await queryIncidentsWithinRadius({
        reportId: id,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        radiusMeters: parsed.data.radiusMeters,
        startDate: parsed.data.startDate || null,
        endDate: parsed.data.endDate || null,
      });
      if (!result) {
        return res.status(404).json({ error: 'Relatório não encontrado.' });
      }
      res.json(result);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro na consulta espacial.';
      res.status(500).json({ error: message });
    }
  });

  async function processUploadedReportBuffer(
    req: AuthRequest,
    res: express.Response,
    fileBuffer: Buffer,
    originalName: string,
    allowExternalAi: boolean
  ) {
    const safeFileName = path.basename(originalName || 'relatorio.pdf');
    const lowerName = safeFileName.toLowerCase();
    const isSupported = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    if (!isSupported) {
      return res.status(400).json({
        error: 'Formatos suportados: PDF (.pdf), CSV (.csv) e Excel (.xlsx, .xls).',
      });
    }

    const isSpreadsheet =
      lowerName.endsWith('.csv') ||
      lowerName.endsWith('.xlsx') ||
      lowerName.endsWith('.xls');

    const parsed = isSpreadsheet
      ? await parseCiospSpreadsheet(fileBuffer, safeFileName)
      : await parseCiospPdf(fileBuffer, safeFileName);

    const analysis = await analyzePoliceReportWithNemotron(
      buildAnalysisInputFromParsed(parsed),
      { allowExternalAi }
    );

    const created = await createFullReport({
      userId: req.dbUser!.id,
      fileName: safeFileName,
      ...parsed,
      ...analysis,
    });

    await recordAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: req.profile!.perfilAcesso,
      action: 'REPORT_IMPORT',
      targetType: 'report',
      targetId: String(created.id),
      details: {
        fileName: safeFileName,
        incidentsCount: parsed.incidents.length,
        aiModelUsed: analysis.aiModelUsed,
      },
      ipAddress: getClientIp(req),
    });

    const detail = await getReportDetailById(created.id);
    return res.status(201).json(detail);
  }

  app.post(
    '/api/reports/upload',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    (req, res, next) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({
              error: 'O arquivo excede o limite de 25 MB.',
            });
          }
          return res.status(400).json({
            error: err instanceof Error ? err.message : 'Falha no upload do arquivo.',
          });
        }
        next();
      });
    },
    async (req: AuthRequest, res) => {
      try {
        if (!req.file || !req.file.buffer) {
          return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
        }

        const allowExternalAi =
          req.body?.allowExternalAi === 'true' || req.body?.allowExternalAi === true;

        return await processUploadedReportBuffer(
          req,
          res,
          req.file.buffer,
          req.file.originalname || 'relatorio.pdf',
          allowExternalAi
        );
      } catch (error: unknown) {
        console.error('Error processing uploaded report:', error);
        const message =
          error instanceof Error ? error.message : 'Erro ao processar arquivo.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/reports/upload-raw',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    express.raw({ type: 'application/octet-stream', limit: '25mb' }),
    async (req: AuthRequest, res) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
        }

        const rawNameHeader = req.headers['x-file-name'];
        let originalName = 'relatorio.pdf';
        if (typeof rawNameHeader === 'string' && rawNameHeader.trim()) {
          try {
            originalName = decodeURIComponent(rawNameHeader.trim());
          } catch {
            originalName = rawNameHeader.trim();
          }
        }

        const encodingHeader = String(req.headers['x-file-encoding'] || 'identity').toLowerCase();
        let fileBuffer: Buffer = req.body;
        if (encodingHeader === 'gzip') {
          try {
            fileBuffer = zlib.gunzipSync(req.body, { maxOutputLength: 30 * 1024 * 1024 });
          } catch {
            return res.status(400).json({
              error: 'Falha ao descompactar o arquivo enviado (gzip inválido ou excede 30 MB).',
            });
          }
        }

        const allowExternalAi =
          String(req.headers['x-allow-external-ai'] || '').toLowerCase() === 'true';

        return await processUploadedReportBuffer(
          req,
          res,
          fileBuffer,
          originalName,
          allowExternalAi
        );
      } catch (error: unknown) {
        console.error('Error processing raw uploaded report:', error);
        const message =
          error instanceof Error ? error.message : 'Erro ao processar arquivo.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/reports/import-sample',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      try {
        const resolvedPath = resolveProjectFile([
          'public',
          'assets',
          'aistudio',
          SAMPLE_PDF_FILENAME,
        ]);
        if (!resolvedPath) {
          return res
            .status(404)
            .json({ error: 'Arquivo PDF de referência não encontrado.' });
        }

        const allowExternalAi = req.body?.allowExternalAi === true;
        const buffer = fs.readFileSync(resolvedPath);
        const parsed = await parseCiospPdf(buffer, SAMPLE_PDF_FILENAME);
        const analysis = await analyzePoliceReportWithNemotron(
          buildAnalysisInputFromParsed(parsed),
          { allowExternalAi }
        );

        const created = await createFullReport({
          userId: req.dbUser!.id,
          fileName: SAMPLE_PDF_FILENAME,
          ...parsed,
          ...analysis,
        });

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'REPORT_IMPORT_SAMPLE',
          targetType: 'report',
          targetId: String(created.id),
          details: {
            fileName: SAMPLE_PDF_FILENAME,
            incidentsCount: parsed.incidents.length,
          },
          ipAddress: getClientIp(req),
        });

        const detail = await getReportDetailById(created.id);
        res.status(201).json(detail);
      } catch (error: unknown) {
        console.error('Error importing sample PDF:', error);
        const message =
          error instanceof Error ? error.message : 'Erro ao importar relatório modelo.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/reports/:id/reanalyze',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID inválido.' });
      }
      try {
        const detail = await getReportDetailById(id);
        if (!detail) {
          return res.status(404).json({ error: 'Relatório não encontrado.' });
        }

        const { report, incidents, vehicles, statistics } = detail;
        const severityRank: Record<string, number> = {
          critica: 0,
          alta: 1,
          media: 2,
          baixa: 3,
        };

        const input: AnalysisInput = {
          title: report.title,
          periodStart: report.periodStart,
          periodEnd: report.periodEnd,
          ccoName: report.ccoName,
          totalCalls: report.totalCalls,
          totalOccurrences: report.totalOccurrences,
          totalWithDispatch: report.totalWithDispatch,
          totalWithoutDispatch: report.totalWithoutDispatch,
          totalUnitsDispatched: report.totalUnitsDispatched,
          totalFlagrantes: report.totalFlagrantes,
          avgResponseMinutes: report.avgResponseMinutes,
          topNatures: statistics
            .filter((s) => s.dimension === 'natureza_final')
            .sort((a, b) => b.count - a.count)
            .map((s) => ({ label: s.label, count: s.count })),
          topNeighborhoods: statistics
            .filter((s) => s.dimension === 'bairro')
            .sort((a, b) => b.count - a.count)
            .map((s) => ({ label: s.label, count: s.count })),
          battalionDispatch: statistics
            .filter((s) => s.dimension === 'empenhos_batalhao')
            .map((s) => ({
              label: s.label,
              withDispatch: s.count,
              withoutDispatch: s.secondaryCount,
            })),
          criticalIncidents: [...incidents]
            .sort(
              (a, b) =>
                (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3)
            )
            .slice(0, 20)
            .map((inc) => ({
              protocol: inc.protocol,
              initialNature: inc.initialNature,
              finalNature: inc.finalNature,
              battalion: inc.battalion,
              triggeredAt: inc.triggeredAt,
              address: inc.address,
              wasDispatched: inc.wasDispatched,
              isFlagrante: inc.isFlagrante,
              finalizationReason: inc.finalizationReason,
              narrative: inc.narrative,
              fieldReport: inc.fieldReport,
            })),
          vehiclesCount: vehicles.length,
        };

        const allowExternalAi = req.body?.allowExternalAi === true;
        const analysis = await analyzePoliceReportWithNemotron(input, { allowExternalAi });
        const updated = await updateReportAiAnalysisById(id, analysis);

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'REPORT_REANALYZE',
          targetType: 'report',
          targetId: String(id),
          details: { aiModelUsed: analysis.aiModelUsed },
          ipAddress: getClientIp(req),
        });

        res.json({ report: updated });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Erro ao reanalisar.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/reports/:id/audit-export',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID inválido.' });
      }
      const parsed = auditExportSchema.safeParse(req.body || {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Parâmetros de exportação inválidos.' });
      }
      try {
        const detail = await getReportDetailById(id);
        if (!detail) {
          return res.status(404).json({ error: 'Relatório não encontrado.' });
        }

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'REPORT_EXPORT',
          targetType: 'report',
          targetId: String(id),
          details: {
            format: parsed.data.format,
            fileName: parsed.data.fileName ?? detail.report.fileName,
            crimeTypes: parsed.data.crimeTypes ?? [],
            startDate: parsed.data.startDate || null,
            endDate: parsed.data.endDate || null,
          },
          ipAddress: getClientIp(req),
        });

        res.json({ authorized: true });
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erro ao autorizar exportação.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.delete(
    '/api/reports/:id',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID inválido.' });
      }
      try {
        const deleteStatus = await deleteReportByScope(id, {
          userId: req.dbUser!.id,
          role: req.profile!.perfilAcesso,
        });
        if (deleteStatus === 'not_found') {
          return res.status(404).json({ error: 'Relatório não encontrado.' });
        }
        if (deleteStatus === 'forbidden') {
          return res.status(403).json({
            error: 'Apenas o administrador ou o analista responsável pela importação pode excluir este relatório.',
          });
        }

        await recordAuditLog({
          actorProfileId: req.profile!.id,
          actorEmail: req.profile!.email,
          actorRole: req.profile!.perfilAcesso,
          action: 'REPORT_DELETE',
          targetType: 'report',
          targetId: String(id),
          ipAddress: getClientIp(req),
        });

        res.json({ deleted: true });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Erro ao excluir.';
        res.status(500).json({ error: message });
      }
    }
  );

  // =========================================================================
  // Tasks Endpoints (mutations restricted to ADMINISTRADOR / ANALISTA)
  // =========================================================================
  app.get('/api/tasks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const tasks = await listTasksByUser(req.dbUser!.id);
      res.json({ tasks });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao listar tarefas.';
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/tasks',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const parsed = createTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Dados inválidos para criação de tarefa.',
          details: parsed.error.flatten(),
        });
      }
      try {
        const task = await createTaskForUser({
          userId: req.dbUser!.id,
          title: parsed.data.title,
          description: parsed.data.description ?? null,
          status: parsed.data.status,
          priority: parsed.data.priority,
          category: parsed.data.category,
          battalion: parsed.data.battalion ?? null,
          assignee: parsed.data.assignee ?? null,
          dueDate: parsed.data.dueDate ?? null,
          reportId: parsed.data.reportId ?? null,
          incidentProtocol: parsed.data.incidentProtocol ?? null,
        });
        res.status(201).json({ task });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Erro ao criar tarefa.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/tasks/batch',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const parsed = batchTasksSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Lista de tarefas inválida.',
        });
      }
      try {
        const tasks = await createBatchTasksForUser(
          parsed.data.tasks.map((t) => ({
            userId: req.dbUser!.id,
            title: t.title,
            description: t.description ?? null,
            status: t.status,
            priority: t.priority,
            category: t.category,
            battalion: t.battalion ?? null,
            assignee: t.assignee ?? null,
            dueDate: t.dueDate ?? null,
            reportId: t.reportId ?? null,
            incidentProtocol: t.incidentProtocol ?? null,
          }))
        );
        res.status(201).json({ tasks });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Erro ao criar tarefas.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.patch(
    '/api/tasks/:id',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID inválido.' });
      }
      const parsed = updateTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Campos de atualização inválidos.' });
      }
      try {
        const updated = await updateTaskForUser(id, req.dbUser!.id, parsed.data);
        if (!updated) {
          return res.status(404).json({ error: 'Tarefa não encontrada.' });
        }
        res.json({ task: updated });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Erro ao atualizar tarefa.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.delete(
    '/api/tasks/:id',
    requireAuth,
    requireRole('ADMINISTRADOR', 'ANALISTA'),
    async (req: AuthRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID inválido.' });
      }
      try {
        const ok = await deleteTaskForUser(id, req.dbUser!.id);
        if (!ok) {
          return res.status(404).json({ error: 'Tarefa não encontrada.' });
        }
        res.json({ deleted: true });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Erro ao excluir tarefa.';
        res.status(500).json({ error: message });
      }
    }
  );

  // Prevent any unmatched /api/* request from falling through to Vite/SPA index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Rota da API não encontrada.' });
  });

  // Always return JSON for Express/body-parser/multer errors on /api/* routes (never HTML)
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!req.path.startsWith('/api')) {
        return next(err);
      }
      if (res.headersSent) {
        return next(err);
      }
      const errObj = err as { type?: string; status?: number; code?: string; message?: string };
      if (
        errObj?.type === 'entity.too.large' ||
        errObj?.status === 413 ||
        errObj?.code === 'LIMIT_FILE_SIZE'
      ) {
        return res.status(413).json({
          error: 'O arquivo ou payload enviado excede o limite de tamanho permitido.',
        });
      }
      if (errObj?.type === 'entity.parse.failed' || errObj?.status === 400) {
        return res.status(400).json({
          error: 'Requisição malformada. Verifique os dados enviados.',
        });
      }
      console.error('Unhandled API error:', err);
      return res.status(500).json({
        error:
          err instanceof Error && err.message
            ? err.message
            : 'Erro interno ao processar requisição da API.',
      });
    }
  );

  return app;
}
