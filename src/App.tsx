import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Database,
  FileSearch,
  FileUp,
  Flame,
  Loader2,
  LogOut,
  Menu,
  Printer,
  Sparkles,
  X,
} from 'lucide-react';
import { useAuth } from './context/AuthContext.tsx';
import { api } from './lib/api.ts';
import {
  AiConfigInfo,
  PoliceReportSummary,
  ReportDetail,
  ReportIncident,
} from './types.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import { UploadReportModal } from './components/UploadReportModal.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { CrimeHotspotsView } from './components/CrimeHotspotsView.tsx';
import { PrintableReportView } from './components/PrintableReportView.tsx';
import { IncidentsView } from './components/IncidentsView.tsx';
import { DatabaseSchemaView } from './components/DatabaseSchemaView.tsx';

type ActiveTab = 'dashboard' | 'manchas' | 'impressao' | 'ocorrencias' | 'banco';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof BarChart3 }> = [
  { id: 'dashboard', label: 'Painel & IA', icon: BarChart3 },
  { id: 'manchas', label: 'Manchas Criminais', icon: Flame },
  { id: 'impressao', label: 'Relatório p/ Impressão', icon: Printer },
  { id: 'ocorrencias', label: 'Ocorrências', icon: FileSearch },
  { id: 'banco', label: 'Base de Dados', icon: Database },
];

export default function App() {
  const { user, loading: authLoading, signOut, getToken } = useAuth();

  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);

  const [aiConfig, setAiConfig] = useState<AiConfigInfo | null>(null);
  const [reports, setReports] = useState<PoliceReportSummary[]>([]);
  const [activeReportId, setActiveReportId] = useState<number | null>(null);
  const [activeReportDetail, setActiveReportDetail] = useState<ReportDetail | null>(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState<number | null>(null);

  const [initialLoading, setInitialLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [sampleImporting, setSampleImporting] = useState(false);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadReportDetail = useCallback(
    async (id: number) => {
      setReportLoading(true);
      try {
        const detail = await api.getReport(id, getToken);
        setActiveReportDetail(detail);
        setActiveReportId(id);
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

  // Initial authenticated bootstrap
  useEffect(() => {
    if (!user) {
      setReports([]);
      setActiveReportId(null);
      setActiveReportDetail(null);
      return;
    }

    let cancelled = false;
    setInitialLoading(true);

    Promise.all([api.getMe(getToken), api.listReports(getToken)])
      .then(async ([meRes, reportsRes]) => {
        if (cancelled) return;
        setAiConfig(meRes.aiConfig);
        setReports(reportsRes.reports);

        if (reportsRes.reports.length > 0) {
          const firstId = reportsRes.reports[0].id;
          setActiveReportId(firstId);
          const detail = await api.getReport(firstId, getToken);
          if (!cancelled) setActiveReportDetail(detail);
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
  }, [user, getToken, showToast]);

  const handleUploadFile = async (file: File) => {
    const created = await api.uploadReport(file, getToken);
    setReports((prev) => [created.report, ...prev]);
    setActiveReportId(created.report.id);
    setActiveReportDetail(created);
    setActiveTab('dashboard');
    showToast(
      'success',
      `Relatório analisado: ${created.incidents.length} ocorrências extraídas e salvas.`
    );
  };

  const handleImportSample = async () => {
    setSampleImporting(true);
    try {
      const created = await api.importSampleReport(getToken);
      setReports((prev) => [created.report, ...prev]);
      setActiveReportId(created.report.id);
      setActiveReportDetail(created);
      setActiveTab('dashboard');
      showToast(
        'success',
        `Relatório modelo CIOSP Natal importado (${created.incidents.length} ocorrências).`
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
      const { report } = await api.reanalyzeReport(id, getToken);
      setReports((prev) => prev.map((r) => (r.id === report.id ? report : r)));
      setActiveReportDetail((prev) => (prev && prev.report.id === report.id ? { ...prev, report } : prev));
      showToast('success', 'Resumo executivo atualizado com IA.');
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
        await loadReportDetail(remaining[0].id);
      } else {
        setActiveReportId(null);
        setActiveReportDetail(null);
      }
      showToast('success', 'Relatório removido da base de dados.');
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
          Carregando sessão...
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab)!;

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
            <p className="text-[11px] text-[#64748B] truncate">Produtividade Policial</p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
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
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </span>
                {item.id === 'ocorrencias' && activeReportDetail && (
                  <span className="font-mono text-xs tabular-nums text-[#64748B]">
                    {activeReportDetail.incidents.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* User Footer */}
        <div className="p-4 border-t border-[#E2E8F0]">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#0F172A] truncate">
                {user.displayName ?? 'Usuário Autenticado'}
              </p>
              <p className="text-[11px] text-[#64748B] truncate">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={signOut}
              className="p-2 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer shrink-0"
              aria-label="Sair"
              title="Sair da conta"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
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
              {NAV_ITEMS.map((item) => {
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
            <div className="p-4 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={signOut}
                className="w-full flex items-center gap-2 text-xs font-medium text-[#475569] py-2"
              >
                <LogOut className="w-4 h-4" />
                Sair ({user.email})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex-1 lg:pl-[248px] print:pl-0 flex flex-col min-w-0">
        {mapsQuotaExceeded && (
          <div className="print:hidden bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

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

          <button
            type="button"
            onClick={() => setUploadModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs sm:text-sm font-medium px-3.5 py-2 transition-colors cursor-pointer shrink-0"
          >
            <FileUp className="w-4 h-4" />
            Importar Relatório PDF
          </button>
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
          {initialLoading ? (
            <div className="py-24 flex items-center justify-center gap-2.5 text-sm text-[#475569]">
              <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
              Carregando relatórios salvos...
            </div>
          ) : activeTab === 'banco' ? (
            <DatabaseSchemaView getToken={getToken} />
          ) : !activeReportDetail || reportLoading ? (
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
                  Nenhum relatório policial importado ainda
                </h2>
                <p className="mt-2.5 text-sm text-[#475569] leading-relaxed max-w-lg mx-auto">
                  Envie um Relatório de Serviço em PDF para extrair automaticamente todas as
                  ocorrências, gráficos por batalhão, bairro e horário, e gerar o resumo executivo
                  com NVIDIA Nemotron 3 Ultra.
                </p>

                <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setUploadModalOpen(true)}
                    disabled={sampleImporting}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-medium px-5 py-2.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <FileUp className="w-4 h-4" />
                    Enviar Relatório PDF
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      handleImportSample().catch(() => {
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
              </div>
            )
          ) : activeTab === 'dashboard' ? (
            <DashboardView
              detail={activeReportDetail}
              reports={reports}
              aiConfig={aiConfig}
              onSelectReport={loadReportDetail}
              onReanalyze={handleReanalyze}
              onDeleteReport={handleDeleteReport}
              onOpenIncident={handleOpenIncidentFromDashboard}
            />
          ) : activeTab === 'manchas' ? (
            <CrimeHotspotsView
              detail={activeReportDetail}
              onOpenIncident={handleOpenIncidentFromDashboard}
            />
          ) : activeTab === 'impressao' ? (
            <PrintableReportView
              detail={activeReportDetail}
              onOpenIncident={handleOpenIncidentFromDashboard}
            />
          ) : (
            <IncidentsView
              incidents={activeReportDetail.incidents}
              vehicles={activeReportDetail.vehicles}
              selectedIncidentId={selectedIncidentId}
              onSelectIncident={(inc) => setSelectedIncidentId(inc ? inc.id : null)}
            />
          )}
        </main>
      </div>

      {/* Upload Modal */}
      <UploadReportModal
        isOpen={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
        onUploadFile={handleUploadFile}
        onImportSample={handleImportSample}
      />
    </div>
  );
}
