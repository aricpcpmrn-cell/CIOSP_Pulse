import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Edit3,
  Info,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Unlock,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import { formatCpf, isInternalCpfEmail, isValidCpf } from '../lib/cpf.ts';
import { AccessRole, AuditLogEntry, UserProfile, UserStatus } from '../types.ts';

interface UserManagementViewProps {
  currentProfile: UserProfile;
  getToken: () => Promise<string>;
  onToast: (kind: 'success' | 'error', text: string) => void;
}

const ROLE_LABELS: Record<AccessRole, string> = {
  ADMINISTRADOR: 'Administrador',
  ANALISTA: 'Analista',
  CONSULTA: 'Consulta',
};

const STATUS_META: Record<
  UserStatus,
  { label: string; badgeClass: string }
> = {
  ATIVO: {
    label: 'Ativo',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  PENDENTE: {
    label: 'Pendente',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  INATIVO: {
    label: 'Inativo',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
  },
  BLOQUEADO: {
    label: 'Bloqueado',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
  },
};

const ACTION_LABELS: Record<string, string> = {
  USER_CREATE: 'Cadastro de Usuário (CPF)',
  USER_UPDATE: 'Edição Funcional',
  USER_ROLE_CHANGE: 'Alteração de Perfil',
  USER_STATUS_CHANGE: 'Alteração de Status',
  USER_FIRST_PASSWORD_SET: '1º Acesso — Senha Pessoal',
  USER_RESET_TO_MATRICULA: 'Reset de Senha p/ Matrícula',
  USER_PASSWORD_RESET: 'Link de Senha Enviado',
  USER_REVOKE_SESSIONS: 'Sessões Revogadas',
  REPORT_IMPORT: 'Importação de Relatório',
  REPORT_IMPORT_SAMPLE: 'Importação Modelo',
  REPORT_REANALYZE: 'Reanálise de Relatório',
  REPORT_EXPORT: 'Exportação PDF/Impressão',
  REPORT_DELETE: 'Exclusão de Relatório',
  SCHEMA_SQL_VIEW: 'Consulta de Schema SQL',
  LEGACY_UID_MIGRATION: 'Migração de UID Legado',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Nunca';
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function UserManagementView({
  currentProfile,
  getToken,
  onToast,
}: UserManagementViewProps) {
  const [subTab, setSubTab] = useState<'users' | 'audit'>('users');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [adminProvisioningConfigured, setAdminProvisioningConfigured] = useState(true);
  const [loadingUsers, setLoadingUsers] = useState(true);

  // Filters
  const [search, setSearch] = useState('');
  const [unidadeFilter, setUnidadeFilter] = useState('');
  const [perfilFilter, setPerfilFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');

  // Audit logs
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logActionFilter, setLogActionFilter] = useState('');
  const [logSearch, setLogSearch] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    nomeCompleto: '',
    cpf: '',
    matriculaFuncional: '',
    email: '',
    postoGraduacao: '',
    unidadeLotacao: '',
    perfilAcesso: 'ANALISTA' as AccessRole,
    status: 'ATIVO' as UserStatus,
  });
  const [savingCreate, setSavingCreate] = useState(false);

  // Edit modal
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [editForm, setEditForm] = useState({
    nomeCompleto: '',
    cpf: '',
    matriculaFuncional: '',
    postoGraduacao: '',
    unidadeLotacao: '',
    perfilAcesso: 'CONSULTA' as AccessRole,
    status: 'ATIVO' as UserStatus,
  });
  const [savingEdit, setSavingEdit] = useState(false);

  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const fetchUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const res = await api.listAdminUsers(
        {
          search: search || undefined,
          unidade: unidadeFilter || undefined,
          perfil: perfilFilter || undefined,
          status: statusFilter || undefined,
        },
        getToken
      );
      setUsers(res.users);
      setAdminProvisioningConfigured(res.adminProvisioningConfigured);
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao carregar usuários.'
      );
    } finally {
      setLoadingUsers(false);
    }
  }, [getToken, onToast, perfilFilter, search, statusFilter, unidadeFilter]);

  const fetchLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await api.listAuditLogs(
        {
          action: logActionFilter || undefined,
          search: logSearch || undefined,
          limit: 150,
        },
        getToken
      );
      setLogs(res.logs);
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao carregar logs de auditoria.'
      );
    } finally {
      setLoadingLogs(false);
    }
  }, [getToken, logActionFilter, logSearch, onToast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchUsers();
    }, 180);
    return () => clearTimeout(timer);
  }, [fetchUsers]);

  useEffect(() => {
    if (subTab === 'audit') {
      const timer = setTimeout(() => {
        void fetchLogs();
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [subTab, fetchLogs]);

  const metrics = useMemo(() => {
    let ativos = 0;
    let primeiroAcessoPendente = 0;
    let bloqueadosOuInativos = 0;
    let adminsAtivos = 0;
    const unidades = new Set<string>();

    for (const u of users) {
      if (u.status === 'ATIVO') ativos += 1;
      else if (u.status === 'BLOQUEADO' || u.status === 'INATIVO') {
        bloqueadosOuInativos += 1;
      }

      if (u.mustChangePassword) primeiroAcessoPendente += 1;

      if (u.status === 'ATIVO' && u.perfilAcesso === 'ADMINISTRADOR') {
        adminsAtivos += 1;
      }
      if (u.unidadeLotacao) unidades.add(u.unidadeLotacao);
    }

    return {
      total: users.length,
      ativos,
      primeiroAcessoPendente,
      bloqueadosOuInativos,
      adminsAtivos,
      unidades: Array.from(unidades).sort(),
    };
  }, [users]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidCpf(createForm.cpf)) {
      onToast('error', 'Informe um CPF válido (11 dígitos).');
      return;
    }
    if (createForm.matriculaFuncional.trim().length < 6) {
      onToast(
        'error',
        'A matrícula funcional deve conter pelo menos 6 caracteres (usada como senha no 1º acesso).'
      );
      return;
    }

    setSavingCreate(true);
    try {
      const res = await api.createAdminUser(
        {
          nomeCompleto: createForm.nomeCompleto.trim(),
          cpf: createForm.cpf,
          matriculaFuncional: createForm.matriculaFuncional.trim(),
          email: createForm.email.trim() || undefined,
          postoGraduacao: createForm.postoGraduacao.trim() || null,
          unidadeLotacao: createForm.unidadeLotacao.trim() || null,
          perfilAcesso: createForm.perfilAcesso,
          status: createForm.status,
        },
        getToken
      );
      onToast(
        'success',
        `Usuário ${res.user.nomeCompleto} cadastrado. 1º acesso: CPF ${formatCpf(res.user.cpf || '')} e senha inicial igual à matrícula.`
      );
      setCreateOpen(false);
      setCreateForm({
        nomeCompleto: '',
        cpf: '',
        matriculaFuncional: '',
        email: '',
        postoGraduacao: '',
        unidadeLotacao: '',
        perfilAcesso: 'ANALISTA',
        status: 'ATIVO',
      });
      await fetchUsers();
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao cadastrar usuário.'
      );
    } finally {
      setSavingCreate(false);
    }
  };

  const openEditModal = (u: UserProfile) => {
    setEditingUser(u);
    setEditForm({
      nomeCompleto: u.nomeCompleto,
      cpf: u.cpf ? formatCpf(u.cpf) : '',
      matriculaFuncional: u.matriculaFuncional || '',
      postoGraduacao: u.postoGraduacao || '',
      unidadeLotacao: u.unidadeLotacao || '',
      perfilAcesso: u.perfilAcesso,
      status: u.status,
    });
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    if (!editingUser) return;
    e.preventDefault();
    if (editForm.cpf && !isValidCpf(editForm.cpf)) {
      onToast('error', 'Informe um CPF válido (11 dígitos).');
      return;
    }
    setSavingEdit(true);
    try {
      const isSelf = editingUser.id === currentProfile.id;
      await api.updateAdminUser(
        editingUser.id,
        {
          nomeCompleto: editForm.nomeCompleto.trim(),
          ...(editForm.cpf ? { cpf: editForm.cpf } : {}),
          matriculaFuncional: editForm.matriculaFuncional.trim() || null,
          postoGraduacao: editForm.postoGraduacao.trim() || null,
          unidadeLotacao: editForm.unidadeLotacao.trim() || null,
          ...(isSelf
            ? {}
            : {
                perfilAcesso: editForm.perfilAcesso,
                status: editForm.status,
              }),
        },
        getToken
      );
      onToast('success', 'Dados do usuário atualizados com sucesso.');
      setEditingUser(null);
      await fetchUsers();
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao atualizar usuário.'
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleQuickStatus = async (u: UserProfile, nextStatus: UserStatus) => {
    setBusyUserId(u.id);
    try {
      await api.updateAdminUser(u.id, { status: nextStatus }, getToken);
      onToast(
        'success',
        `Status de ${u.nomeCompleto} alterado para ${STATUS_META[nextStatus].label}.`
      );
      await fetchUsers();
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao alterar status da conta.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetToMatricula = async (u: UserProfile) => {
    setBusyUserId(u.id);
    try {
      const res = await api.resetAdminUserToMatricula(u.id, getToken);
      onToast('success', res.message);
      await fetchUsers();
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao redefinir senha para matrícula.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSendReset = async (u: UserProfile) => {
    setBusyUserId(u.id);
    try {
      const res = await api.sendAdminPasswordReset(u.id, getToken);
      onToast('success', res.message);
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao enviar link de senha.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRevokeSessions = async (u: UserProfile) => {
    setBusyUserId(u.id);
    try {
      const res = await api.revokeAdminUserSessions(u.id, getToken);
      onToast('success', res.message);
      await fetchUsers();
    } catch (err: unknown) {
      onToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao revogar sessões.'
      );
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#E2E8F0]">
        <div>
          <h2 className="font-display text-xl font-semibold text-[#0F172A]">
            Gerenciamento de Usuários e Auditoria
          </h2>
          <p className="text-sm text-[#64748B] mt-1">
            Cadastro institucional por Nome Completo, CPF e Matrícula (senha inicial do 1º acesso), perfis RBAC e histórico de auditoria.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-white p-0.5">
            <button
              type="button"
              onClick={() => setSubTab('users')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                subTab === 'users'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Usuários
            </button>
            <button
              type="button"
              onClick={() => setSubTab('audit')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                subTab === 'audit'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              Auditoria
            </button>
          </div>

          {subTab === 'users' && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-medium px-3.5 py-2 transition-colors cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Cadastrar Usuário
            </button>
          )}
        </div>
      </div>

      {!adminProvisioningConfigured && subTab === 'users' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <div>
            <p className="font-semibold">
              SUPABASE_SERVICE_ROLE_KEY ausente no servidor
            </p>
            <p className="mt-0.5 leading-relaxed">
              Configure <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span> nas variáveis
              de servidor (Vercel / .env) para habilitar o cadastro direto de novas contas via{' '}
              <span className="font-mono">supabase.auth.admin</span>, redefinição para matrícula e revogação global de tokens.
            </p>
          </div>
        </div>
      )}

      {subTab === 'users' ? (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
                Total de Contas
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#0F172A] tabular-nums">
                {metrics.total}
              </p>
            </div>
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
                Ativos
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                {metrics.ativos}
              </p>
            </div>
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
                1º Acesso Pendente
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
                {metrics.primeiroAcessoPendente}
              </p>
            </div>
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
                Bloqueados / Inativos
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-red-700 tabular-nums">
                {metrics.bloqueadosOuInativos}
              </p>
            </div>
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-[#64748B]">
                Admins Ativos
              </p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#1D4ED8] tabular-nums">
                {metrics.adminsAtivos}
              </p>
            </div>
          </div>

          {/* Search & Filters */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar nome, CPF, matrícula..."
                className="w-full rounded-lg border border-[#CBD5E1] pl-9 pr-3 py-2 text-xs text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <input
              type="text"
              value={unidadeFilter}
              onChange={(e) => setUnidadeFilter(e.target.value)}
              placeholder="Filtrar por unidade / BPM..."
              list="unidades-list"
              className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
            />
            <datalist id="unidades-list">
              {metrics.unidades.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>

            <select
              value={perfilFilter}
              onChange={(e) => setPerfilFilter(e.target.value)}
              aria-label="Filtrar por perfil de acesso"
              className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs text-[#0F172A] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="">Todos os perfis</option>
              <option value="ADMINISTRADOR">Administrador</option>
              <option value="ANALISTA">Analista</option>
              <option value="CONSULTA">Consulta</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filtrar por status"
              className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs text-[#0F172A] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="">Todos os status</option>
              <option value="ATIVO">Ativo</option>
              <option value="PENDENTE">Pendente</option>
              <option value="INATIVO">Inativo</option>
              <option value="BLOQUEADO">Bloqueado</option>
            </select>
          </div>

          {/* Users Table */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B] uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4 font-semibold">Usuário / CPF</th>
                    <th className="py-3 px-4 font-semibold">Matrícula / Lotação</th>
                    <th className="py-3 px-4 font-semibold">Perfil</th>
                    <th className="py-3 px-4 font-semibold">Status / Acesso</th>
                    <th className="py-3 px-4 font-semibold">Cadastro / Último Acesso</th>
                    <th className="py-3 px-4 font-semibold text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {loadingUsers ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-[#64748B]">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                          Carregando usuários...
                        </span>
                      </td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-[#64748B]">
                        Nenhum usuário encontrado com os filtros selecionados.
                      </td>
                    </tr>
                  ) : (
                    users.map((u) => {
                      const isSelf = u.id === currentProfile.id;
                      const isBusy = busyUserId === u.id;
                      const statusMeta = STATUS_META[u.status];
                      const hasRealEmail = !isInternalCpfEmail(u.email);
                      return (
                        <tr key={u.id} className="hover:bg-[#F8FAFC]">
                          <td className="py-3 px-4">
                            <div className="font-medium text-[#0F172A] flex items-center gap-1.5">
                              <span>{u.nomeCompleto}</span>
                              {isSelf && (
                                <span className="text-[10px] font-mono uppercase text-[#1D4ED8] bg-[#EFF6FF] px-1.5 py-0.5 rounded">
                                  Você
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-[#334155] font-mono mt-0.5">
                              {u.cpf ? `CPF ${formatCpf(u.cpf)}` : 'CPF não cadastrado'}
                            </p>
                            {hasRealEmail && (
                              <p className="text-[11px] text-[#64748B] truncate mt-0.5">
                                {u.email}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-[#334155]">
                            <p className="font-mono font-medium text-[#0F172A]">
                              {u.matriculaFuncional
                                ? `Mat. ${u.matriculaFuncional}`
                                : 'Sem matrícula'}
                            </p>
                            <p className="text-[11px] text-[#64748B] mt-0.5">
                              {[u.postoGraduacao, u.unidadeLotacao]
                                .filter(Boolean)
                                .join(' · ') || 'Unidade não informada'}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium ${
                                u.perfilAcesso === 'ADMINISTRADOR'
                                  ? 'bg-[#EFF6FF] text-[#1D4ED8] border-blue-200'
                                  : u.perfilAcesso === 'ANALISTA'
                                    ? 'bg-slate-50 text-[#0F172A] border-slate-200'
                                    : 'bg-white text-[#64748B] border-slate-200'
                              }`}
                            >
                              <Shield className="w-3 h-3" />
                              {ROLE_LABELS[u.perfilAcesso]}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-medium ${statusMeta.badgeClass}`}
                              >
                                {statusMeta.label}
                              </span>
                              {u.mustChangePassword && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[10px] font-medium">
                                  1º acesso pendente
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-[#475569] tabular-nums">
                            <div>Cad.: {formatDateTime(u.createdAt)}</div>
                            <div className="text-[#64748B] mt-0.5">
                              Últ.: {formatDateTime(u.ultimoAcesso)}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => openEditModal(u)}
                                disabled={isBusy}
                                title="Editar dados funcionais, CPF e perfil"
                                className="p-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#334155] cursor-pointer disabled:opacity-40"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>

                              {!isSelf && u.status !== 'ATIVO' && (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickStatus(u, 'ATIVO')}
                                  disabled={isBusy}
                                  title="Ativar / Desbloquear conta"
                                  className="p-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 cursor-pointer disabled:opacity-40"
                                >
                                  {u.status === 'BLOQUEADO' ? (
                                    <Unlock className="w-3.5 h-3.5" />
                                  ) : (
                                    <UserCheck className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}

                              {!isSelf && u.status === 'ATIVO' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleQuickStatus(u, 'INATIVO')}
                                    disabled={isBusy}
                                    title="Inativar conta"
                                    className="p-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-100 text-[#475569] cursor-pointer disabled:opacity-40"
                                  >
                                    <UserX className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleQuickStatus(u, 'BLOQUEADO')}
                                    disabled={isBusy}
                                    title="Bloquear conta imediatamente"
                                    className="p-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer disabled:opacity-40"
                                  >
                                    <Lock className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}

                              <button
                                type="button"
                                onClick={() => void handleResetToMatricula(u)}
                                disabled={isBusy || !u.matriculaFuncional}
                                title="Redefinir senha para a matrícula (exige nova senha no próximo login)"
                                className="p-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#EFF6FF] hover:text-[#1D4ED8] text-[#475569] cursor-pointer disabled:opacity-40"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>

                              {hasRealEmail && (
                                <button
                                  type="button"
                                  onClick={() => void handleSendReset(u)}
                                  disabled={isBusy}
                                  title="Enviar link de recuperação para o e-mail institucional"
                                  className="p-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#EFF6FF] hover:text-[#1D4ED8] text-[#475569] cursor-pointer disabled:opacity-40"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => void handleRevokeSessions(u)}
                                disabled={isBusy}
                                title="Encerrar / Revogar sessões ativas"
                                className="p-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-amber-50 hover:text-amber-700 text-[#475569] cursor-pointer disabled:opacity-40"
                              >
                                <LogOut className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        /* Audit Logs Tab */
        <div className="space-y-4">
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Buscar por responsável, ação ou ID alvo..."
                className="w-full rounded-lg border border-[#CBD5E1] pl-9 pr-3 py-2 text-xs text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <select
              value={logActionFilter}
              onChange={(e) => setLogActionFilter(e.target.value)}
              aria-label="Filtrar por tipo de ação"
              className="sm:w-64 rounded-lg border border-[#CBD5E1] px-3 py-2 text-xs text-[#0F172A] bg-white focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="">Todas as ações</option>
              {Object.entries(ACTION_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void fetchLogs()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] px-3 py-2 text-xs font-medium text-[#0F172A] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Atualizar
            </button>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[#64748B] uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4 font-semibold">Data/Hora</th>
                    <th className="py-3 px-4 font-semibold">Ação</th>
                    <th className="py-3 px-4 font-semibold">Responsável</th>
                    <th className="py-3 px-4 font-semibold">Alvo / Detalhes</th>
                    <th className="py-3 px-4 font-semibold">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {loadingLogs ? (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-[#64748B]">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                          Carregando logs de auditoria...
                        </span>
                      </td>
                    </tr>
                  ) : logs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-12 text-center text-[#64748B]">
                        Nenhum evento de auditoria registrado.
                      </td>
                    </tr>
                  ) : (
                    logs.map((entry) => (
                      <tr key={entry.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-[#475569] whitespace-nowrap">
                          {formatDateTime(entry.createdAt)}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span className="font-medium text-[#0F172A]">
                            {ACTION_LABELS[entry.action] || entry.action}
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="text-[#0F172A] font-mono text-[11px]">
                            {entry.actorEmail || 'Sistema'}
                          </div>
                          {entry.actorRole && (
                            <div className="text-[10px] text-[#64748B]">
                              {entry.actorRole}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-[#475569] max-w-md">
                          {entry.targetId && (
                            <div className="font-mono text-[11px] text-[#334155] truncate">
                              {entry.targetType}: {entry.targetId}
                            </div>
                          )}
                          {entry.details && (
                            <div className="text-[11px] text-[#64748B] truncate mt-0.5">
                              {Object.entries(entry.details)
                                .map(([k, v]) => `${k}: ${String(v)}`)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-[#64748B] whitespace-nowrap">
                          {entry.ipAddress || '-'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Create User Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E2E8F0]">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#1D4ED8]" />
                <h3 className="font-display text-base font-semibold text-[#0F172A]">
                  Cadastrar Novo Usuário
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-6 space-y-4">
              <div className="rounded-lg border border-blue-200 bg-[#EFF6FF] px-3.5 py-2.5 text-xs text-[#1E3A8A] flex items-start gap-2">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#1D4ED8]" />
                <p className="leading-relaxed">
                  O novo usuário fará o <strong>1º acesso com o CPF</strong> e a{' '}
                  <strong>matrícula como senha inicial</strong>. Logo após entrar, o sistema exigirá o cadastro de uma senha pessoal.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Nome completo *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={createForm.nomeCompleto}
                    onChange={(e) =>
                      setCreateForm((p) => ({ ...p, nomeCompleto: e.target.value }))
                    }
                    placeholder="Ex.: Cap. PM João da Silva"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    CPF *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={14}
                    value={createForm.cpf}
                    onChange={(e) =>
                      setCreateForm((p) => ({ ...p, cpf: formatCpf(e.target.value) }))
                    }
                    placeholder="000.000.000-00"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Matrícula (senha do 1º acesso) *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={6}
                    value={createForm.matriculaFuncional}
                    onChange={(e) =>
                      setCreateForm((p) => ({
                        ...p,
                        matriculaFuncional: e.target.value,
                      }))
                    }
                    placeholder="Mínimo 6 caracteres (ex.: 1984521)"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Posto / Graduação
                  </label>
                  <input
                    type="text"
                    value={createForm.postoGraduacao}
                    onChange={(e) =>
                      setCreateForm((p) => ({ ...p, postoGraduacao: e.target.value }))
                    }
                    placeholder="Ex.: 1º Sgt PM / Analista"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Unidade de lotação
                  </label>
                  <input
                    type="text"
                    value={createForm.unidadeLotacao}
                    onChange={(e) =>
                      setCreateForm((p) => ({ ...p, unidadeLotacao: e.target.value }))
                    }
                    placeholder="Ex.: CIOSP Natal / 4º BPM"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    E-mail institucional (opcional — para recuperação de senha)
                  </label>
                  <input
                    type="email"
                    value={createForm.email}
                    onChange={(e) =>
                      setCreateForm((p) => ({ ...p, email: e.target.value }))
                    }
                    placeholder="usuario@instituicao.gov.br"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Perfil de acesso *
                  </label>
                  <select
                    value={createForm.perfilAcesso}
                    onChange={(e) =>
                      setCreateForm((p) => ({
                        ...p,
                        perfilAcesso: e.target.value as AccessRole,
                      }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] bg-white focus:outline-none focus:border-[#1D4ED8]"
                  >
                    <option value="CONSULTA">Consulta (somente leitura)</option>
                    <option value="ANALISTA">Analista (importa e exporta)</option>
                    <option value="ADMINISTRADOR">Administrador (acesso total)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Status inicial *
                  </label>
                  <select
                    value={createForm.status}
                    onChange={(e) =>
                      setCreateForm((p) => ({
                        ...p,
                        status: e.target.value as UserStatus,
                      }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] bg-white focus:outline-none focus:border-[#1D4ED8]"
                  >
                    <option value="ATIVO">Ativo</option>
                    <option value="PENDENTE">Pendente</option>
                    <option value="INATIVO">Inativo</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-xs font-medium text-[#334155] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingCreate}
                  className="rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white px-4 py-2 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {savingCreate && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Confirmar Cadastro
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E2E8F0]">
              <div>
                <h3 className="font-display text-base font-semibold text-[#0F172A]">
                  Editar Usuário
                </h3>
                <p className="text-xs font-mono text-[#64748B]">
                  {editingUser.cpf
                    ? `CPF ${formatCpf(editingUser.cpf)}`
                    : editingUser.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Nome completo *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={editForm.nomeCompleto}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, nomeCompleto: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    CPF
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={14}
                    value={editForm.cpf}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, cpf: formatCpf(e.target.value) }))
                    }
                    placeholder="000.000.000-00"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Matrícula funcional
                  </label>
                  <input
                    type="text"
                    minLength={6}
                    value={editForm.matriculaFuncional}
                    onChange={(e) =>
                      setEditForm((p) => ({
                        ...p,
                        matriculaFuncional: e.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Posto / Graduação
                  </label>
                  <input
                    type="text"
                    value={editForm.postoGraduacao}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, postoGraduacao: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Unidade de lotação
                  </label>
                  <input
                    type="text"
                    value={editForm.unidadeLotacao}
                    onChange={(e) =>
                      setEditForm((p) => ({ ...p, unidadeLotacao: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Perfil de acesso
                  </label>
                  <select
                    value={editForm.perfilAcesso}
                    disabled={editingUser.id === currentProfile.id}
                    onChange={(e) =>
                      setEditForm((p) => ({
                        ...p,
                        perfilAcesso: e.target.value as AccessRole,
                      }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] bg-white disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    <option value="CONSULTA">Consulta</option>
                    <option value="ANALISTA">Analista</option>
                    <option value="ADMINISTRADOR">Administrador</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Status da conta
                  </label>
                  <select
                    value={editForm.status}
                    disabled={editingUser.id === currentProfile.id}
                    onChange={(e) =>
                      setEditForm((p) => ({
                        ...p,
                        status: e.target.value as UserStatus,
                      }))
                    }
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] bg-white disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    <option value="ATIVO">Ativo</option>
                    <option value="PENDENTE">Pendente</option>
                    <option value="INATIVO">Inativo</option>
                    <option value="BLOQUEADO">Bloqueado</option>
                  </select>
                </div>
              </div>

              {editingUser.id === currentProfile.id && (
                <div className="rounded-lg border border-blue-200 bg-[#EFF6FF] px-3.5 py-2.5 text-xs text-[#1E3A8A] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-[#1D4ED8]" />
                  Por segurança, não é permitido alterar o próprio perfil de acesso ou status da conta.
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-xs font-medium text-[#334155] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white px-4 py-2 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {savingEdit && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Salvar Alterações
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
