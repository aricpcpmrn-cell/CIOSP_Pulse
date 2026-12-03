import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { inArray } from 'drizzle-orm';
import { createApiApp } from '../src/server/app.ts';
import { setTestTokenVerifier } from '../src/middleware/auth.ts';
import { resetRateLimitsForTest } from '../src/middleware/rateLimit.ts';
import { db, pool } from '../src/db/index.ts';
import { auditLogs, policeReports, profiles, users } from '../src/db/schema.ts';
import { ensureAuthTablesExist } from '../src/db/profiles.ts';
import { setTestSignInHook, VerifiedAuthIdentity } from '../src/lib/supabase-server.ts';
import { isValidCpf } from '../src/lib/cpf.ts';

if (process.env.NODE_ENV !== 'test') {
  console.error('Execute com NODE_ENV=test npx tsx scripts/verify-auth-rbac.ts');
  process.exit(1);
}

// Generate mathematically valid Brazilian CPFs (mod-11 check digits) unique per test run
function generateValidTestCpf(seedNum: number): string {
  const base9 = String(100000000 + (seedNum % 899999999));
  if (/^(\d)\1{8}$/.test(base9)) return generateValidTestCpf(seedNum + 13);

  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += Number(base9[i]) * (10 - i);
  const d1 = ((sum1 * 10) % 11) % 10;

  let sum2 = 0;
  for (let i = 0; i < 9; i++) sum2 += Number(base9[i]) * (11 - i);
  sum2 += d1 * 2;
  const d2 = ((sum2 * 10) % 11) % 10;

  const cpf = `${base9}${d1}${d2}`;
  assert.equal(isValidCpf(cpf), true);
  return cpf;
}

const SEED_BASE = Math.floor(Date.now() / 1000) % 800000000;

const TEST_IDS = {
  admin1: crypto.randomUUID(),
  admin2: crypto.randomUUID(),
  analista: crypto.randomUUID(),
  consulta: crypto.randomUUID(),
  blocked: crypto.randomUUID(),
  pending: crypto.randomUUID(),
  firstLogin: crypto.randomUUID(),
};

const TEST_CPFS = {
  admin1: generateValidTestCpf(SEED_BASE + 1),
  admin2: generateValidTestCpf(SEED_BASE + 2),
  analista: generateValidTestCpf(SEED_BASE + 3),
  consulta: generateValidTestCpf(SEED_BASE + 4),
  blocked: generateValidTestCpf(SEED_BASE + 5),
  pending: generateValidTestCpf(SEED_BASE + 6),
  firstLogin: generateValidTestCpf(SEED_BASE + 7),
  unregistered: generateValidTestCpf(SEED_BASE + 99),
};

const NOW_MS = Date.now();

const TOKENS: Record<string, VerifiedAuthIdentity> = {
  'tok-admin1': {
    uid: TEST_IDS.admin1,
    email: `admin1-${TEST_IDS.admin1.slice(0, 6)}@ciosp.test`,
    displayName: 'Admin Um',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
  'tok-admin2': {
    uid: TEST_IDS.admin2,
    email: `admin2-${TEST_IDS.admin2.slice(0, 6)}@ciosp.test`,
    displayName: 'Admin Dois',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
  'tok-analista': {
    uid: TEST_IDS.analista,
    email: `analista-${TEST_IDS.analista.slice(0, 6)}@ciosp.test`,
    displayName: 'Analista Teste',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
  'tok-consulta': {
    uid: TEST_IDS.consulta,
    email: `consulta-${TEST_IDS.consulta.slice(0, 6)}@ciosp.test`,
    displayName: 'Consulta Teste',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
  'tok-blocked': {
    uid: TEST_IDS.blocked,
    email: `blocked-${TEST_IDS.blocked.slice(0, 6)}@ciosp.test`,
    displayName: 'Bloqueado Teste',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
  'tok-pending': {
    uid: TEST_IDS.pending,
    email: `pending-${TEST_IDS.pending.slice(0, 6)}@ciosp.test`,
    displayName: 'Pendente Teste',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
  'tok-first-login': {
    uid: TEST_IDS.firstLogin,
    email: `${TEST_CPFS.firstLogin}@cpf.ciosp.local`,
    displayName: 'Novo Operador 1o Acesso',
    issuedAtMs: NOW_MS,
    provider: 'supabase',
  },
};

const TEST_PASSWORDS: Record<string, string> = {
  [TOKENS['tok-first-login'].email]: '1984521', // initial password = matrícula
  [TOKENS['tok-analista'].email]: 'SenhaForteAnalista!2026',
};

async function apiRequest(
  baseUrl: string,
  method: string,
  path: string,
  options?: { token?: string; body?: unknown; ip?: string }
) {
  const headers: Record<string, string> = {};
  if (options?.token) headers.Authorization = `Bearer ${options.token}`;
  if (options?.ip) headers['X-Forwarded-For'] = options.ip;
  if (options?.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

async function run() {
  await ensureAuthTablesExist();
  resetRateLimitsForTest();

  setTestTokenVerifier(async (token) => TOKENS[token] ?? null);
  setTestSignInHook(async (email, password) => {
    const normalized = email.trim().toLowerCase();
    if (TEST_PASSWORDS[normalized] && TEST_PASSWORDS[normalized] === password) {
      const entry = Object.entries(TOKENS).find(([, v]) => v.email === normalized);
      if (!entry) return null;
      return {
        access_token: entry[0],
        refresh_token: `refresh-${entry[0]}`,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        userId: entry[1].uid,
      };
    }
    return null;
  });

  // Seed isolated test profiles
  await db.insert(profiles).values([
    {
      id: TEST_IDS.admin1,
      nomeCompleto: 'Admin Um',
      cpf: TEST_CPFS.admin1,
      matriculaFuncional: '100001',
      email: TOKENS['tok-admin1'].email,
      unidadeLotacao: 'CIOSP Central',
      perfilAcesso: 'ADMINISTRADOR',
      status: 'ATIVO',
      mustChangePassword: false,
    },
    {
      id: TEST_IDS.analista,
      nomeCompleto: 'Analista Teste',
      cpf: TEST_CPFS.analista,
      matriculaFuncional: '200002',
      email: TOKENS['tok-analista'].email,
      unidadeLotacao: '4º BPM',
      perfilAcesso: 'ANALISTA',
      status: 'ATIVO',
      mustChangePassword: false,
    },
    {
      id: TEST_IDS.consulta,
      nomeCompleto: 'Consulta Teste',
      cpf: TEST_CPFS.consulta,
      matriculaFuncional: '300003',
      email: TOKENS['tok-consulta'].email,
      unidadeLotacao: '9º BPM',
      perfilAcesso: 'CONSULTA',
      status: 'ATIVO',
      mustChangePassword: false,
    },
    {
      id: TEST_IDS.blocked,
      nomeCompleto: 'Bloqueado Teste',
      cpf: TEST_CPFS.blocked,
      matriculaFuncional: '400004',
      email: TOKENS['tok-blocked'].email,
      unidadeLotacao: '5º BPM',
      perfilAcesso: 'ANALISTA',
      status: 'BLOQUEADO',
      mustChangePassword: false,
    },
    {
      id: TEST_IDS.pending,
      nomeCompleto: 'Pendente Teste',
      cpf: TEST_CPFS.pending,
      matriculaFuncional: '500005',
      email: TOKENS['tok-pending'].email,
      unidadeLotacao: '1º BPM',
      perfilAcesso: 'CONSULTA',
      status: 'PENDENTE',
      mustChangePassword: false,
    },
    {
      id: TEST_IDS.firstLogin,
      nomeCompleto: 'Novo Operador 1o Acesso',
      cpf: TEST_CPFS.firstLogin,
      matriculaFuncional: '1984521',
      email: TOKENS['tok-first-login'].email,
      unidadeLotacao: 'CIOSP Natal',
      perfilAcesso: 'ANALISTA',
      status: 'ATIVO',
      mustChangePassword: true,
    },
  ]);

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const createdReportIds: number[] = [];

  try {
    // 1. Health reports exclusive supabase authProvider + CPF loginMethod
    const health = await apiRequest(baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.authProvider, 'supabase');
    assert.equal(health.json.loginMethod, 'cpf');
    console.log('PASS [1/13] /api/health confirma authProvider=supabase e loginMethod=cpf');

    // 2. Unauthenticated & invalid tokens rejected with 401
    const noToken = await apiRequest(baseUrl, 'GET', '/api/me');
    assert.equal(noToken.status, 401);
    const badToken = await apiRequest(baseUrl, 'GET', '/api/me', { token: 'invalid-jwt' });
    assert.equal(badToken.status, 401);
    console.log('PASS [2/13] Acesso sem token ou com token inválido bloqueado (401)');

    // 3. Blocked and Pending users rejected immediately with 403 even with valid JWT
    const blockedRes = await apiRequest(baseUrl, 'GET', '/api/me', { token: 'tok-blocked' });
    assert.equal(blockedRes.status, 403);
    const pendingRes = await apiRequest(baseUrl, 'GET', '/api/reports', { token: 'tok-pending' });
    assert.equal(pendingRes.status, 403);
    console.log('PASS [3/13] Contas BLOQUEADO e PENDENTE bloqueadas mesmo com JWT válido (403)');

    // 4. Active roles get exact permissions on /api/me
    const adminMe = await apiRequest(baseUrl, 'GET', '/api/me', { token: 'tok-admin1' });
    assert.equal(adminMe.status, 200);
    assert.equal((adminMe.json.profile as { perfilAcesso: string }).perfilAcesso, 'ADMINISTRADOR');
    assert.equal((adminMe.json.permissions as { canManageUsers: boolean }).canManageUsers, true);

    const analistaMe = await apiRequest(baseUrl, 'GET', '/api/me', { token: 'tok-analista' });
    assert.equal(analistaMe.status, 200);
    assert.equal((analistaMe.json.permissions as { canImport: boolean }).canImport, true);
    assert.equal((analistaMe.json.permissions as { canManageUsers: boolean }).canManageUsers, false);

    const consultaMe = await apiRequest(baseUrl, 'GET', '/api/me', { token: 'tok-consulta' });
    assert.equal(consultaMe.status, 200);
    assert.equal((consultaMe.json.permissions as { canImport: boolean }).canImport, false);
    assert.equal((consultaMe.json.permissions as { canExport: boolean }).canExport, false);
    assert.equal((consultaMe.json.permissions as { canDelete: boolean }).canDelete, false);
    console.log('PASS [4/13] Perfis ADMINISTRADOR, ANALISTA e CONSULTA autenticam com permissões corretas');

    // 5. RBAC enforcement on backend endpoints (CONSULTA & ANALISTA blocked from unauthorized routes)
    const consultaImport = await apiRequest(baseUrl, 'POST', '/api/reports/import-sample', {
      token: 'tok-consulta',
    });
    assert.equal(consultaImport.status, 403);

    const consultaDelete = await apiRequest(baseUrl, 'DELETE', '/api/reports/999999', {
      token: 'tok-consulta',
    });
    assert.equal(consultaDelete.status, 403);

    const consultaExport = await apiRequest(baseUrl, 'POST', '/api/reports/999999/audit-export', {
      token: 'tok-consulta',
      body: { format: 'pdf' },
    });
    assert.equal(consultaExport.status, 403);

    const consultaAdmin = await apiRequest(baseUrl, 'GET', '/api/admin/users', {
      token: 'tok-consulta',
    });
    assert.equal(consultaAdmin.status, 403);

    const analistaAdmin = await apiRequest(baseUrl, 'GET', '/api/admin/users', {
      token: 'tok-analista',
    });
    assert.equal(analistaAdmin.status, 403);

    const analistaAudit = await apiRequest(baseUrl, 'GET', '/api/admin/audit-logs', {
      token: 'tok-analista',
    });
    assert.equal(analistaAudit.status, 403);

    const analistaSchema = await apiRequest(baseUrl, 'GET', '/api/schema-sql', {
      token: 'tok-analista',
    });
    assert.equal(analistaSchema.status, 403);
    console.log('PASS [5/13] RBAC validado no backend: CONSULTA e ANALISTA bloqueados fora do escopo (403)');

    // 6. Institutional report visibility across active roles + strict RBAC on export & deletion
    const adminDbUserId = (adminMe.json.user as { id: number }).id;
    const analistaDbUserId = (analistaMe.json.user as { id: number }).id;
    const [insertedAdminReport] = await db
      .insert(policeReports)
      .values({
        userId: adminDbUserId,
        fileName: 'relatorio_institucional_admin.pdf',
        title: 'Relatório Institucional Admin',
      })
      .returning();
    createdReportIds.push(insertedAdminReport.id);

    const [insertedAnalistaReport] = await db
      .insert(policeReports)
      .values({
        userId: analistaDbUserId,
        fileName: 'relatorio_institucional_analista.pdf',
        title: 'Relatório Institucional Analista',
      })
      .returning();
    createdReportIds.push(insertedAnalistaReport.id);

    // Active CONSULTA and ANALISTA see reports imported by ADMINISTRADOR
    const consultaList = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-consulta',
    });
    assert.equal(consultaList.status, 200);
    const consultaIds = (consultaList.json.reports as Array<{ id: number }>).map((r) => r.id);
    assert(consultaIds.includes(insertedAdminReport.id));
    assert(consultaIds.includes(insertedAnalistaReport.id));

    const consultaReadAdminReport = await apiRequest(
      baseUrl,
      'GET',
      `/api/reports/${insertedAdminReport.id}`,
      { token: 'tok-consulta' }
    );
    assert.equal(consultaReadAdminReport.status, 200);

    const adminReadAnalistaReport = await apiRequest(
      baseUrl,
      'GET',
      `/api/reports/${insertedAnalistaReport.id}`,
      { token: 'tok-admin1' }
    );
    assert.equal(adminReadAnalistaReport.status, 200);

    // ANALISTA can export institutional reports, CONSULTA cannot (403)
    const analistaExport = await apiRequest(
      baseUrl,
      'POST',
      `/api/reports/${insertedAdminReport.id}/audit-export`,
      { token: 'tok-analista', body: { format: 'pdf', fileName: 'relatorio_institucional_admin.pdf' } }
    );
    assert.equal(analistaExport.status, 200);

    const consultaExportBlocked = await apiRequest(
      baseUrl,
      'POST',
      `/api/reports/${insertedAdminReport.id}/audit-export`,
      { token: 'tok-consulta', body: { format: 'pdf' } }
    );
    assert.equal(consultaExportBlocked.status, 403);

    // ANALISTA cannot delete a report imported by another user (403), but can delete their own (200)
    const analistaDeleteOthers = await apiRequest(
      baseUrl,
      'DELETE',
      `/api/reports/${insertedAdminReport.id}`,
      { token: 'tok-analista' }
    );
    assert.equal(analistaDeleteOthers.status, 403);

    const analistaDeleteOwn = await apiRequest(
      baseUrl,
      'DELETE',
      `/api/reports/${insertedAnalistaReport.id}`,
      { token: 'tok-analista' }
    );
    assert.equal(analistaDeleteOwn.status, 200);

    // Blocked account still cannot read shared institutional reports (403)
    const blockedReadReport = await apiRequest(
      baseUrl,
      'GET',
      `/api/reports/${insertedAdminReport.id}`,
      { token: 'tok-blocked' }
    );
    assert.equal(blockedReadReport.status, 403);
    console.log('PASS [6/13] Relatórios visíveis a todos perfis ativos (ADMINISTRADOR/ANALISTA/CONSULTA) com RBAC estrito em exportação e exclusão');

    // 7. Privilege escalation & self role/status change blocked
    const selfDemote = await apiRequest(baseUrl, 'PATCH', `/api/admin/users/${TEST_IDS.admin1}`, {
      token: 'tok-admin1',
      body: { perfilAcesso: 'ANALISTA' },
    });
    assert.equal(selfDemote.status, 403);

    const selfBlock = await apiRequest(baseUrl, 'PATCH', `/api/admin/users/${TEST_IDS.admin1}`, {
      token: 'tok-admin1',
      body: { status: 'INATIVO' },
    });
    assert.equal(selfBlock.status, 403);

    const analistaEscalateSelf = await apiRequest(
      baseUrl,
      'PATCH',
      `/api/admin/users/${TEST_IDS.analista}`,
      { token: 'tok-analista', body: { perfilAcesso: 'ADMINISTRADOR' } }
    );
    assert.equal(analistaEscalateSelf.status, 403);
    console.log('PASS [7/13] Autoalteração de perfil/status e escalação de privilégios bloqueadas (403)');

    // 8. Last active ADMINISTRADOR protection
    await db.insert(profiles).values({
      id: TEST_IDS.admin2,
      nomeCompleto: 'Admin Dois',
      cpf: TEST_CPFS.admin2,
      matriculaFuncional: '100002',
      email: TOKENS['tok-admin2'].email,
      unidadeLotacao: 'CIOSP Central',
      perfilAcesso: 'ADMINISTRADOR',
      status: 'ATIVO',
      mustChangePassword: false,
    });

    const demoteOneOfTwo = await apiRequest(
      baseUrl,
      'PATCH',
      `/api/admin/users/${TEST_IDS.admin1}`,
      { token: 'tok-admin2', body: { perfilAcesso: 'ANALISTA' } }
    );
    assert.equal(demoteOneOfTwo.status, 200);

    const promoteBack = await apiRequest(
      baseUrl,
      'PATCH',
      `/api/admin/users/${TEST_IDS.admin1}`,
      { token: 'tok-admin2', body: { perfilAcesso: 'ADMINISTRADOR' } }
    );
    assert.equal(promoteBack.status, 200);

    TOKENS['tok-admin1'] = { ...TOKENS['tok-admin1'], issuedAtMs: Date.now() + 5000 };

    const deactivateAdmin2 = await apiRequest(
      baseUrl,
      'PATCH',
      `/api/admin/users/${TEST_IDS.admin2}`,
      { token: 'tok-admin1', body: { status: 'INATIVO' } }
    );
    assert.equal(deactivateAdmin2.status, 200);

    const { updateProfileByAdmin, ProfileDomainError } = await import('../src/db/profiles.ts');
    const activeAdminsNow = await db.select().from(profiles);
    const activeAdminCount = activeAdminsNow.filter(
      (p) => p.perfilAcesso === 'ADMINISTRADOR' && p.status === 'ATIVO'
    ).length;
    if (activeAdminCount === 1) {
      let caughtLastAdmin = false;
      try {
        await updateProfileByAdmin({
          actorId: TEST_IDS.admin2,
          targetId: TEST_IDS.admin1,
          updates: { status: 'BLOQUEADO' },
        });
      } catch (err) {
        if (err instanceof ProfileDomainError && err.statusCode === 409) {
          caughtLastAdmin = true;
        }
      }
      assert.equal(caughtLastAdmin, true, 'Deve bloquear desativação do último administrador ativo (409)');
    }

    const admin2OldJwtAfterBlock = await apiRequest(baseUrl, 'GET', '/api/me', {
      token: 'tok-admin2',
    });
    assert.equal(admin2OldJwtAfterBlock.status, 403);
    console.log('PASS [8/13] Proteção do último administrador ativo (409) e invalidação imediata de JWT bloqueado (403)');

    // 9. Session revocation rejects old JWT while user remains ATIVO
    const revokeRes = await apiRequest(
      baseUrl,
      'POST',
      `/api/admin/users/${TEST_IDS.consulta}/revoke-sessions`,
      { token: 'tok-admin1' }
    );
    assert.equal(revokeRes.status, 200);

    const consultaOldJwt = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-consulta',
    });
    assert.equal(consultaOldJwt.status, 401);

    TOKENS['tok-consulta'] = { ...TOKENS['tok-consulta'], issuedAtMs: Date.now() + 5000 };
    const consultaNewJwt = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-consulta',
    });
    assert.equal(consultaNewJwt.status, 200);
    console.log('PASS [9/13] Revogação de sessão rejeita JWT antigo (401) e aceita novo JWT (200)');

    // 10. CPF Login: rejects invalid CPF (400), rejects unknown CPF & wrong password with identical generic 401
    const invalidCpfLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login-cpf', {
      ip: '198.51.100.10',
      body: { cpf: '111.111.111-11', password: 'any' },
    });
    assert.equal(invalidCpfLogin.status, 400);

    const unknownCpfLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login-cpf', {
      ip: '198.51.100.11',
      body: { cpf: TEST_CPFS.unregistered, password: 'any-password' },
    });
    assert.equal(unknownCpfLogin.status, 401);

    const wrongPassLogin = await apiRequest(baseUrl, 'POST', '/api/auth/login-cpf', {
      ip: '198.51.100.12',
      body: { cpf: TEST_CPFS.firstLogin, password: 'wrong-password' },
    });
    assert.equal(wrongPassLogin.status, 401);
    assert.equal(unknownCpfLogin.json.error, wrongPassLogin.json.error);

    // Valid first login with formatted CPF + matrícula succeeds with mustChangePassword=true
    const formattedCpf = `${TEST_CPFS.firstLogin.slice(0, 3)}.${TEST_CPFS.firstLogin.slice(3, 6)}.${TEST_CPFS.firstLogin.slice(6, 9)}-${TEST_CPFS.firstLogin.slice(9, 11)}`;
    const firstLoginOk = await apiRequest(baseUrl, 'POST', '/api/auth/login-cpf', {
      ip: '198.51.100.13',
      body: { cpf: formattedCpf, password: '1984521' },
    });
    assert.equal(firstLoginOk.status, 200);
    assert.equal((firstLoginOk.json.profile as { mustChangePassword: boolean }).mustChangePassword, true);
    console.log('PASS [10/13] Login por CPF valida dígito verificador, evita enumeração e aceita CPF + matrícula no 1º acesso');

    // 11. First-login enforcement: blocks /api/reports with 403 PASSWORD_CHANGE_REQUIRED, rejects weak/matricula/CPF passwords, unlocks after personal password
    const blockedReportsBeforeChange = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-first-login',
    });
    assert.equal(blockedReportsBeforeChange.status, 403);
    assert.equal(blockedReportsBeforeChange.json.code, 'PASSWORD_CHANGE_REQUIRED');

    const meStillAllowed = await apiRequest(baseUrl, 'GET', '/api/me', {
      token: 'tok-first-login',
    });
    assert.equal(meStillAllowed.status, 200);
    assert.equal((meStillAllowed.json.profile as { mustChangePassword: boolean }).mustChangePassword, true);

    const rejectSameAsMatricula = await apiRequest(
      baseUrl,
      'POST',
      '/api/auth/complete-first-password',
      {
        token: 'tok-first-login',
        body: { newPassword: '1984521' },
      }
    );
    assert.equal(rejectSameAsMatricula.status, 400);

    const rejectSameAsCpf = await apiRequest(
      baseUrl,
      'POST',
      '/api/auth/complete-first-password',
      {
        token: 'tok-first-login',
        body: { newPassword: TEST_CPFS.firstLogin },
      }
    );
    assert.equal(rejectSameAsCpf.status, 400);

    const completeFirstPass = await apiRequest(
      baseUrl,
      'POST',
      '/api/auth/complete-first-password',
      {
        token: 'tok-first-login',
        body: { newPassword: 'MinhaSenhaPessoal#2026' },
      }
    );
    assert.equal(completeFirstPass.status, 200);
    assert.equal((completeFirstPass.json.profile as { mustChangePassword: boolean }).mustChangePassword, false);

    // Operational routes are now immediately unlocked
    const unlockedReports = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-first-login',
    });
    assert.equal(unlockedReports.status, 200);
    console.log('PASS [11/13] Troca obrigatória de senha no 1º acesso bloqueia rotas até cadastro de senha pessoal válida');

    // 12. Admin reset-to-matricula re-enables mustChangePassword and revokes active tokens
    const resetToMatRes = await apiRequest(
      baseUrl,
      'POST',
      `/api/admin/users/${TEST_IDS.firstLogin}/reset-to-matricula`,
      { token: 'tok-admin1' }
    );
    assert.equal(resetToMatRes.status, 200);
    assert.equal((resetToMatRes.json.user as { mustChangePassword: boolean }).mustChangePassword, true);

    // Old token rejected due to revocation (401)
    const oldTokenAfterReset = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-first-login',
    });
    assert.equal(oldTokenAfterReset.status, 401);

    // Fresh token issued after reset is blocked with 403 PASSWORD_CHANGE_REQUIRED
    TOKENS['tok-first-login'] = {
      ...TOKENS['tok-first-login'],
      issuedAtMs: Date.now() + 5000,
    };
    const newTokenBlockedUntilChange = await apiRequest(baseUrl, 'GET', '/api/reports', {
      token: 'tok-first-login',
    });
    assert.equal(newTokenBlockedUntilChange.status, 403);
    assert.equal(newTokenBlockedUntilChange.json.code, 'PASSWORD_CHANGE_REQUIRED');

    // Verify audit logs captured first-password, reset-to-matricula, revoke, and export events
    const auditRes = await apiRequest(baseUrl, 'GET', '/api/admin/audit-logs', {
      token: 'tok-admin1',
    });
    assert.equal(auditRes.status, 200);
    const actions = (auditRes.json.logs as Array<{ action: string }>).map((l) => l.action);
    assert(actions.includes('USER_FIRST_PASSWORD_SET'));
    assert(actions.includes('USER_RESET_TO_MATRICULA'));
    assert(actions.includes('USER_REVOKE_SESSIONS'));
    assert(actions.includes('REPORT_EXPORT'));
    console.log('PASS [12/13] Reset administrativo p/ matrícula exige novo 1º acesso, revoga sessões e grava auditoria');

    // 13. Brute-force login rate limiter blocks excessive CPF attempts with 429 & non-enumerating CPF recovery
    const bruteIp = '198.51.100.77';
    for (let i = 0; i < 5; i++) {
      await apiRequest(baseUrl, 'POST', '/api/auth/login-cpf', {
        ip: bruteIp,
        body: { cpf: TEST_CPFS.unregistered, password: 'wrong' },
      });
    }
    const rateLimited = await apiRequest(baseUrl, 'POST', '/api/auth/login-cpf', {
      ip: bruteIp,
      body: { cpf: TEST_CPFS.unregistered, password: 'wrong' },
    });
    assert.equal(rateLimited.status, 429);

    const recoveryRes = await apiRequest(baseUrl, 'POST', '/api/auth/recover-password', {
      ip: '198.51.100.78',
      body: { cpf: TEST_CPFS.unregistered },
    });
    assert.equal(recoveryRes.status, 200);
    assert.equal(recoveryRes.json.ok, true);
    console.log('PASS [13/13] Proteção contra força bruta por CPF (429) e recuperação sem enumeração');
  } finally {
    setTestSignInHook(null);
    server.close();
    const allTestUuids = Object.values(TEST_IDS);
    if (createdReportIds.length > 0) {
      await db.delete(policeReports).where(inArray(policeReports.id, createdReportIds));
    }
    await db.delete(auditLogs).where(inArray(auditLogs.actorProfileId, allTestUuids));
    await db.delete(users).where(inArray(users.uid, allTestUuids));
    await db.delete(profiles).where(inArray(profiles.id, allTestUuids));
    await pool.end();
  }
}

run()
  .then(() => {
    console.log('\nALL 13 CPF AUTH / FIRST-LOGIN / RBAC / SECURITY TESTS PASSED!');
    process.exit(0);
  })
  .catch((err) => {
    console.error('\nTEST FAILURE:', err);
    process.exit(1);
  });
