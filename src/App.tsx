import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  Database,
  FileSearch,
  FileUp,
  Flame,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Menu,
  Printer,
  RotateCcw,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from './context/AuthContext.tsx';
import { api } from './lib/api.ts';
import {
  PoliceReportSummary,
  ReportDetail,
  ReportIncident,
} from './types.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import { FirstLoginPasswordScreen } from './components/FirstLoginPasswordScreen.tsx';
import { formatCpf, isInternalCpfEmail } from './lib/cpf.ts';
import {
  filterReportDetailByDateRange,
  formatDateKeyBr,
  getDateBoundsFromIncidents,
} from './lib/dateFilter.ts';

const UploadReportModal = lazy(() =>
  import('./components/UploadReportModal.tsx').then((m) => ({
    default: m.UploadReportModal,
  }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView.tsx').then((m) => ({
    default: m.DashboardView,
  }))
);
const CrimeHotspotsView = lazy(() =>
  import('./components/CrimeHotspotsView.tsx').then((m) => ({
    default: m.CrimeHotspotsView,
  }))
);
const PrintableReportView = lazy(() =>
  import('./components/PrintableReportView.tsx').then((m) => ({
    default: m.PrintableReportView,
  }))
);
const IncidentsView = lazy(() =>
  import('./components/IncidentsView.tsx').then((m) => ({
    default: m.IncidentsView,
  }))
);
const DatabaseSchemaView = lazy(() =>
  import('./components/DatabaseSchemaView.tsx').then((m) => ({
    default: m.DatabaseSchemaView,
  }))
);
const UserManagementView = lazy(() =>
  import('./components/UserManagementView.tsx').then((m) => ({
    default: m.UserManagementView,
  }))
);
const ChangePasswordModal = lazy(() =>
  import('./components/ChangePasswordModal.tsx').then((m) => ({
    default: m.ChangePasswordModal,
  }))
);

type ActiveTab =
  | 'dashboard'
  | 'manchas'
  | 'impressao'
  | 'ocorrencias'
  | 'usuarios'
  | 'banco';

const ALL_NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  icon: typeof BarChart3;
  adminOnly?: boolean;
}> = [
  { id: 'dashboard', label: 'Painel & IA', icon: BarChart3 },
  { id: 'manchas', label: 'Manchas Criminais', icon: Flame },
  { id: 'impressao', label: 'Relatório p/ Impressão', icon: Printer },
  { id: 'ocorrencias', label: 'Ocorrências', icon: FileSearch },
  { id: 'usuarios', label: 'Gerenciamento de Usuários', icon: Users, adminOnly: true },
  { id: 'banco', label: 'Base de Dados', icon: Database, adminOnly: true },
];

export default function App() {
  const {
    user,
    profile,
    permissions,
    aiConfig,
    loading: authLoading,
    isPasswordRecovery,
    mustChangePassword,
    authError,
    signOut,
    getToken,
    completeFirstPassword,
    updatePassword,
  } = useAuth();

  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);

  const [reports, setReports] = useState<PoliceReportSummary[]>([]);
  const [selectedScope, setSelectedScope] = useState<'consolidated' | number>('consolidated');
  const [activeReportDetail, setActiveReportDetail] = useState<ReportDetail | null>(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState<number | null>(null);
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  const [initialLoading, setInitialLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [sampleImporting, setSampleImporting] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const navItems = useMemo(() => {
    const isAdmin = Boolean(permissions?.canManageUsers);
    return ALL_NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);
  }, [permissions?.canManageUsers]);

  // If role changes or tab is admin-only for a non-admin, bounce safely to dashboard
  useEffect(() => {
    if (!navItems.some((item) => item.id === activeTab)) {
      setActiveTab('dashboard');
    }
  }, [activeTab, navItems]);

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadScopeDetail = useCallback(
    async (scope: 'consolidated' | number) => {
      setReportLoading(true);
      try {
        const detail =
          scope === 'consolidated'
            ? await api.getConsolidatedReport(getToken)
            : await api.getReport(scope, getToken);
        setActiveReportDetail(detail);
        setSelectedScope(scope);
        setSelectedIncidentId(null);
      } catch (err: unknown) {
        showToast(
          'error',
          err instanceof Error ? err.message : 'Erro ao carregar detalhes do relatório.'
        );
      } finally {
        setReportLoading(false);
      }
    },
    [getToken, showToast]
  );

  // Initial authenticated bootstrap — defaults to Consolidated Base summing all imported reports
  useEffect(() => {
    if (!user || !profile || isPasswordRecovery || mustChangePassword) {
      setReports([]);
      setSelectedScope('consolidated');
      setActiveReportDetail(null);
      setStartDate('');
      setEndDate('');
      return;
    }

    let cancelled = false;
    setInitialLoading(true);

    api
      .listReports(getToken)
      .then(async (reportsRes) => {
        if (cancelled) return;
        setReports(reportsRes.reports);

        if (reportsRes.reports.length > 0) {
          setSelectedScope('consolidated');
          const consolidated = await api.getConsolidatedReport(getToken);
          if (!cancelled) setActiveReportDetail(consolidated);
        } else {
          setActiveReportDetail(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          showToast(
            'error',
            err instanceof Error ? err.message : 'Erro ao carregar seus dados.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setInitialLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user, profile, isPasswordRecovery, mustChangePassword, getToken, showToast]);

  const dateRangeBounds = useMemo(
    () =>
      activeReportDetail
        ? getDateBoundsFromIncidents(activeReportDetail.incidents)
        : { minDateKey: null, maxDateKey: null },
    [activeReportDetail]
  );

  const hasActiveDateFilter = Boolean(startDate || endDate);

  const filteredReportDetail = useMemo(
    () =>
      activeReportDetail
        ? filterReportDetailByDateRange(activeReportDetail, startDate, endDate)
        : null,
    [activeReportDetail, startDate, endDate]
  );

  const handleUploadFile = async (file: File, allowExternalAi: boolean) => {
    const created = await api.uploadReport(file, getToken, allowExternalAi);
    const [reportsRes, consolidated] = await Promise.all([
      api.listReports(getToken),
      api.getConsolidatedReport(getToken),
    ]);
    setReports(reportsRes.reports);
    setSelectedScope('consolidated');
    setActiveReportDetail(consolidated);
    setSelectedIncidentId(null);
    setActiveTab('dashboard');
    showToast(
      'success',
      `Relatório importado (${created.incidents.length} ocorrências finalizadas) e somado à base consolidada (${consolidated.incidents.length} no total).`
    );
  };

  const handleImportSample = async (allowExternalAi = false) => {
    setSampleImporting(true);
    try {
      const created = await api.importSampleReport(getToken, allowExternalAi);
      const [reportsRes, consolidated] = await Promise.all([
        api.listReports(getToken),
        api.getConsolidatedReport(getToken),
      ]);
      setReports(reportsRes.reports);
      setSelectedScope('consolidated');
      setActiveReportDetail(consolidated);
      setSelectedIncidentId(null);
      setActiveTab('dashboard');
      showToast(
        'success',
        `Relatório modelo importado (${created.incidents.length} ocorrências) e somado à base consolidada (${consolidated.incidents.length} no total).`
      );
    } catch (err: unknown) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'Erro ao importar o relatório modelo.'
      );
      throw err;
    } finally {
      setSampleImporting(false);
    }
  };

  const handleReanalyze = async (id: number) => {
    try {
      const { report } = await api.reanalyzeReport(
        id,
        getToken,
        Boolean(aiConfig?.authorized)
      );
      setReports((prev) => prev.map((r) => (r.id === report.id ? report : r)));
      setActiveReportDetail((prev) =>
        prev && prev.report.id === report.id ? { ...prev, report } : prev
      );
      showToast('success', 'Resumo executivo atualizado.');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Falha ao reanalisar relatório.');
    }
  };

  const handleDeleteReport = async (id: number) => {
    try {
      await api.deleteReport(id, getToken);
      const remaining = reports.filter((r) => r.id !== id);
      setReports(remaining);
      if (remaining.length > 0) {
        await loadScopeDetail('consolidated');
      } else {
        setSelectedScope('consolidated');
        setActiveReportDetail(null);
        setStartDate('');
        setEndDate('');
      }
      showToast('success', 'Relatório removido e base consolidada recalculada.');
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Falha ao excluir relatório.');
    }
  };

  const handleOpenIncidentFromDashboard = (incident: ReportIncident) => {
    setSelectedIncidentId(incident.id);
    setActiveTab('ocorrencias');
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-[#475569]">
          <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
          Validando sessão e permissões...
        </div>
      </div>
    );
  }

  if (!user || !profile || !permissions || isPasswordRecovery) {
    return <LoginScreen />;
  }

  if (mustChangePassword) {
    return (
      <FirstLoginPasswordScreen
        profile={profile}
        authError={authError}
        onCompleteFirstPassword={completeFirstPassword}
        onSignOut={signOut}
      />
    );
  }

  const activeNavMeta =
    navItems.find((n) => n.id === activeTab) ?? navItems[0];

  return (
    <div className="min-h-screen bg-[#F8FAFC] print:bg-white text-[#0F172A] flex">
      {/* Desktop Sidebar (248px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[248px] lg:fixed lg:inset-y-0 bg-white border-r border-[#E2E8F0] z-30 print:hidden">
        <div className="h-16 px-5 border-b border-[#E2E8F0] flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-[#1D4ED8] text-white flex items-center justify-center font-display font-bold text-sm shrink-0">
            CP
          </div>
          <div className="min-w-0">
            <p className="font-display font-semibold text-sm text-[#0F172A] truncate">
              CIOSP Pulse
            </p>
            <p className="text-[11px] text-[#64748B] truncate">Inteligência Policial</p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC]'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'ocorrencias' && filteredReportDetail && (
                  <span className="font-mono text-xs tabular-nums text-[#64748B]">
                    {filteredReportDetail.incidents.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* User Footer */}
        <div className="p-4 border-t border-[#E2E8F0] space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#0F172A] truncate">
                {profile.nomeCompleto}
              </p>
              <p className="text-[11px] font-mono text-[#64748B] truncate">
                {profile.cpf
                  ? formatCpf(profile.cpf)
                  : !isInternalCpfEmail(profile.email)
                    ? profile.email
                    : 'Conta autorizada'}
              </p>
              <div className="mt-1.5 inline-flex items-center gap-1 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-1.5 py-0.5 text-[10px] font-mono font-medium text-[#334155]">
                <Shield className="w-2.5 h-2.5 text-[#1D4ED8]" />
                {profile.perfilAcesso}
              </div>
            </div>
            <button
              type="button"
              onClick={signOut}
              className="p-2 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer shrink-0"
              aria-label="Sair"
              title="Encerrar sessão"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setPasswordModalOpen(true)}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#334155] text-xs font-medium py-1.5 px-2.5 transition-colors cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-[#64748B]" />
            Alterar senha
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-slate-900/40"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-64 h-full bg-white border-r border-[#E2E8F0] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-16 px-5 border-b border-[#E2E8F0] flex items-center justify-between">
              <span className="font-display font-semibold text-sm text-[#0F172A]">
                CIOSP Pulse
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-[#64748B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium ${
                      active ? 'bg-[#EFF6FF] text-[#1D4ED8]' : 'text-[#475569]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#E2E8F0] space-y-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setPasswordModalOpen(true);
                }}
                className="w-full flex items-center gap-2 text-xs font-medium text-[#334155] py-1.5"
              >
                <KeyRound className="w-4 h-4" />
                Alterar senha
              </button>
              <button
                type="button"
                onClick={signOut}
                className="w-full flex items-center gap-2 text-xs font-medium text-[#475569] py-1.5"
              >
                <LogOut className="w-4 h-4" />
                Sair ({profile.cpf ? formatCpf(profile.cpf) : profile.nomeCompleto})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex-1 lg:pl-[248px] print:pl-0 flex flex-col min-w-0">
        {/* Contextual Top Bar */}
        <header className="print:hidden sticky top-0 z-20 h-16 bg-white/95 backdrop-blur-xs border-b border-[#E2E8F0] px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-[#475569] hover:bg-[#F1F5F9]"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-[#64748B] hidden sm:inline">CIOSP Pulse</span>
              <span className="text-[#CBD5E1] hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-[#0F172A] truncate">
                {activeNavMeta.label}
              </h1>
            </div>
          </div>

          {permissions.canImport ? (
            <button
              type="button"
              onClick={() => setUploadModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs sm:text-sm font-medium px-3.5 py-2 transition-colors cursor-pointer shrink-0"
            >
              <FileUp className="w-4 h-4" />
              Importar Relatório
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#475569]">
              <Shield className="w-3.5 h-3.5 text-[#64748B]" />
              Modo Consulta (Somente Leitura)
            </span>
          )}
        </header>

        {/* Inline Toast Banner */}
        {toast && (
          <div className="px-4 sm:px-6 lg:px-8 pt-4">
            <div
              className={`rounded-lg border px-4 py-2.5 text-xs flex items-center justify-between ${
                toast.kind === 'error'
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="ml-4 opacity-70 hover:opacity-100 cursor-pointer"
                aria-label="Fechar aviso"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Main Content Canvas */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1440px] w-full mx-auto">
          <Suspense
            fallback={
              <div className="py-24 flex items-center justify-center gap-2.5 text-sm text-[#475569]">
                <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                Carregando módulo...
              </div>
            }
          >
            {activeTab === 'usuarios' && permissions.canManageUsers ? (
              <UserManagementView
                currentProfile={profile}
                getToken={getToken}
                onToast={showToast}
              />
            ) : activeTab === 'banco' && permissions.canViewDatabase ? (
              <DatabaseSchemaView getToken={getToken} />
            ) : initialLoading ? (
              <div className="py-24 flex items-center justify-center gap-2.5 text-sm text-[#475569]">
                <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                Carregando relatórios salvos...
              </div>
            ) : !filteredReportDetail || reportLoading ? (
              reportLoading ? (
                <div className="py-24 flex items-center justify-center gap-2.5 text-sm text-[#475569]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                  Carregando estatísticas do relatório...
                </div>
              ) : (
                /* Clean First-Run Empty State */
                <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 sm:p-14 max-w-2xl mx-auto mt-8 text-center">
                  <div className="w-12 h-12 rounded-xl bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center mx-auto mb-5">
                    <Sparkles className="w-6 h-6" />
                  </div>
                  <h2 className="font-display text-2xl font-semibold text-[#0F172A]">
                    Nenhum relatório policial importado na base
                  </h2>
                  <p className="mt-2.5 text-sm text-[#475569] leading-relaxed max-w-lg mx-auto">
                    {permissions.canImport
                      ? 'Envie um Relatório de Serviço em PDF, CSV ou Excel para extrair automaticamente ocorrências finalizadas com naturezas finais, manchas criminais PostGIS e gráficos interativos. Cada novo arquivo importado é somado automaticamente à base consolidada.'
                      : 'Seu perfil atual é CONSULTA (somente leitura) e ainda não há relatórios importados na base institucional.'}
                  </p>

                  {permissions.canImport && (
                    <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => setUploadModalOpen(true)}
                        disabled={sampleImporting}
                        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-medium px-5 py-2.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <FileUp className="w-4 h-4" />
                        Importar PDF, CSV ou Excel
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          handleImportSample(false).catch(() => {
                            /* handled via toast */
                          });
                        }}
                        disabled={sampleImporting}
                        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-sm font-medium px-5 py-2.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {sampleImporting ? (
                          <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                        ) : (
                          <Sparkles className="w-4 h-4 text-[#1D4ED8]" />
                        )}
                        {sampleImporting
                          ? 'Analisando 83 páginas...'
                          : 'Testar com Relatório Modelo CIOSP'}
                      </button>
                    </div>
                  )}
                </div>
              )
            ) : (
              <>
                {/* Global Scope (Consolidated / Individual) & Date Range Filter Bar */}
                <section
                  aria-label="Filtros de base e período"
                  className="print:hidden mb-5 bg-white border border-[#E2E8F0] rounded-xl px-4 py-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 min-w-0">
                    <div className="flex items-center gap-2 text-xs font-medium text-[#475569] shrink-0">
                      <Layers className="w-4 h-4 text-[#1D4ED8]" />
                      <span>Base:</span>
                    </div>
                    <select
                      aria-label="Selecionar base de relatórios"
                      value={selectedScope === 'consolidated' ? 'consolidated' : String(selectedScope)}
                      onChange={(e) => {
                        const val = e.target.value;
                        void loadScopeDetail(val === 'consolidated' ? 'consolidated' : Number(val));
                      }}
                      className="text-xs sm:text-sm font-medium text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg px-3 py-1.5 max-w-full sm:max-w-[380px] focus:outline-none focus:border-[#1D4ED8] focus:bg-white"
                    >
                      <option value="consolidated">
                        Base Consolidada — Todos os {reports.length}{' '}
                        {reports.length === 1 ? 'relatório' : 'relatórios'} somados
                      </option>
                      {reports.map((r) => (
                        <option key={r.id} value={String(r.id)}>
                          Individual: {r.title} ({r.totalOccurrences} ocorr.
                          {r.periodStart ? ` · ${r.periodStart}` : ''})
                        </option>
                      ))}
                    </select>
                    {dateRangeBounds.minDateKey && dateRangeBounds.maxDateKey && (
                      <span className="hidden 2xl:inline text-[11px] font-mono tabular-nums text-[#64748B] shrink-0">
                        Disponível: {formatDateKeyBr(dateRangeBounds.minDateKey)} –{' '}
                        {formatDateKeyBr(dateRangeBounds.maxDateKey)}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[#475569]">
                      <Calendar className="w-4 h-4 text-[#1D4ED8]" />
                      <span>Data:</span>
                    </div>
                    <label className="flex items-center gap-1.5 text-xs text-[#64748B]">
                      <span>De</span>
                      <input
                        type="date"
                        aria-label="Data inicial"
                        value={startDate}
                        min={dateRangeBounds.minDateKey ?? undefined}
                        max={endDate || dateRangeBounds.maxDateKey || undefined}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-xs text-[#64748B]">
                      <span>Até</span>
                      <input
                        type="date"
                        aria-label="Data final"
                        value={endDate}
                        min={startDate || dateRangeBounds.minDateKey || undefined}
                        max={dateRangeBounds.maxDateKey ?? undefined}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </label>

                    {hasActiveDateFilter && (
                      <>
                        <span className="text-xs font-mono tabular-nums text-[#1D4ED8] bg-[#EFF6FF] border border-blue-200 rounded-md px-2 py-1">
                          {filteredReportDetail.incidents.length} de{' '}
                          {activeReportDetail?.incidents.length ?? 0} ocorr.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setStartDate('');
                            setEndDate('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#475569] text-xs font-medium px-2.5 py-1.5 transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Limpar
                        </button>
                      </>
                    )}
                  </div>
                </section>

                {hasActiveDateFilter && filteredReportDetail.incidents.length === 0 ? (
                  <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 text-center max-w-xl mx-auto mt-6">
                    <Calendar className="w-8 h-8 text-[#94A3B8] mx-auto mb-3" />
                    <h3 className="font-display text-lg font-semibold text-[#0F172A]">
                      Nenhuma ocorrência encontrada neste período
                    </h3>
                    <p className="mt-1.5 text-sm text-[#64748B]">
                      Não há ocorrências finalizadas com natureza final entre{' '}
                      <span className="font-mono text-[#0F172A]">
                        {startDate ? formatDateKeyBr(startDate) : 'o início'}
                      </span>{' '}
                      e{' '}
                      <span className="font-mono text-[#0F172A]">
                        {endDate ? formatDateKeyBr(endDate) : 'o fim'}
                      </span>
                      .
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setStartDate('');
                        setEndDate('');
                      }}
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-medium px-4 py-2 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Exibir todas as datas
                    </button>
                  </div>
                ) : activeTab === 'dashboard' ? (
                  <DashboardView
                    detail={filteredReportDetail}
                    reports={reports}
                    aiConfig={aiConfig}
                    canEdit={permissions.canEdit}
                    canDelete={
                      permissions.canDelete &&
                      (profile.perfilAcesso === 'ADMINISTRADOR' ||
                        filteredReportDetail.report.userId === user.dbUserId)
                    }
                    onReanalyze={handleReanalyze}
                    onDeleteReport={handleDeleteReport}
                    onOpenIncident={handleOpenIncidentFromDashboard}
                  />
                ) : activeTab === 'manchas' ? (
                  <CrimeHotspotsView
                    detail={filteredReportDetail}
                    startDate={startDate}
                    endDate={endDate}
                    onOpenIncident={handleOpenIncidentFromDashboard}
                  />
                ) : activeTab === 'impressao' ? (
                  <PrintableReportView
                    detail={filteredReportDetail}
                    canExport={permissions.canExport}
                    startDate={startDate}
                    endDate={endDate}
                    getToken={getToken}
                    onOpenIncident={handleOpenIncidentFromDashboard}
                  />
                ) : (
                  <IncidentsView
                    incidents={filteredReportDetail.incidents}
                    vehicles={filteredReportDetail.vehicles}
                    selectedIncidentId={selectedIncidentId}
                    onSelectIncident={(inc) => setSelectedIncidentId(inc ? inc.id : null)}
                  />
                )}
              </>
            )}
          </Suspense>
        </main>
      </div>

      {/* Upload Modal (ANALISTA / ADMINISTRADOR only) */}
      {permissions.canImport && uploadModalOpen && (
        <Suspense fallback={null}>
          <UploadReportModal
            isOpen={uploadModalOpen}
            aiAuthorized={Boolean(aiConfig?.authorized)}
            onClose={() => setUploadModalOpen(false)}
            onUploadFile={handleUploadFile}
            onImportSample={() => handleImportSample(false)}
          />
        </Suspense>
      )}

      {/* Self Password Change Modal */}
      {passwordModalOpen && (
        <Suspense fallback={null}>
          <ChangePasswordModal
            isOpen={passwordModalOpen}
            onClose={() => setPasswordModalOpen(false)}
            onUpdatePassword={updatePassword}
          />
        </Suspense>
      )}
    </div>
  );
}
