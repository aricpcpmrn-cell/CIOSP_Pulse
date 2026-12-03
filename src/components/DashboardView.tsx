import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  ArrowRight,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AiConfigInfo,
  AiRecommendation,
  PoliceReportSummary,
  ReportDetail,
  ReportIncident,
} from '../types.ts';
import { CrimeAnalyticsCharts } from './CrimeAnalyticsCharts.tsx';
import { resolveIncidentLocation } from '../lib/crimeReportUtils.ts';

interface DashboardViewProps {
  detail: ReportDetail;
  reports: PoliceReportSummary[];
  aiConfig: AiConfigInfo | null;
  canEdit?: boolean;
  canDelete?: boolean;
  onReanalyze: (id: number) => Promise<void>;
  onDeleteReport: (id: number) => Promise<void>;
  onOpenIncident: (incident: ReportIncident) => void;
}

const SEVERITY_COLORS: Record<ReportIncident['severity'], string> = {
  critica: '#DC2626',
  alta: '#D97706',
  media: '#1D4ED8',
  baixa: '#64748B',
};

const PRIORITY_TEXT: Record<AiRecommendation['priority'], { label: string; cls: string }> = {
  critica: { label: 'Crítica', cls: 'text-red-700 font-semibold' },
  alta: { label: 'Alta', cls: 'text-amber-700 font-medium' },
  media: { label: 'Média', cls: 'text-[#1D4ED8] font-medium' },
  baixa: { label: 'Baixa', cls: 'text-[#64748B]' },
};

export function DashboardView({
  detail,
  reports,
  aiConfig,
  canEdit = true,
  canDelete = true,
  onReanalyze,
  onDeleteReport,
  onOpenIncident,
}: DashboardViewProps) {
  const { report, incidents, statistics, vehicles } = detail;

  const [rankingTab, setRankingTab] = useState<
    'viatura' | 'operador_atendimento' | 'operador_despacho' | 'veiculos'
  >('viatura');
  const [reanalyzing, setReanalyzing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const dispatchRate = useMemo(() => {
    const denom = report.totalWithDispatch + report.totalWithoutDispatch;
    if (denom === 0) return 0;
    return Math.round((report.totalWithDispatch / denom) * 100);
  }, [report.totalWithDispatch, report.totalWithoutDispatch]);

  // 1. Battalions Dispatch Stacked Data
  const battalionData = useMemo(() => {
    const fromStats = statistics.filter((s) => s.dimension === 'empenhos_batalhao');
    if (fromStats.length > 0) {
      return fromStats
        .map((s) => ({
          name: s.label.replace(/^PMRN\s*-\s*/i, ''),
          comEmpenho: s.count,
          semEmpenho: s.secondaryCount,
          total: s.count + s.secondaryCount,
        }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 8);
    }
    const map = new Map<string, { com: number; sem: number }>();
    incidents.forEach((i) => {
      const key = i.battalion ?? 'Sem Batalhão';
      const entry = map.get(key) ?? { com: 0, sem: 0 };
      if (i.wasDispatched) entry.com += 1;
      else entry.sem += 1;
      map.set(key, entry);
    });
    return Array.from(map.entries())
      .map(([name, v]) => ({ name, comEmpenho: v.com, semEmpenho: v.sem, total: v.com + v.sem }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8);
  }, [statistics, incidents]);

  // 2. Top Neighborhoods
  const topNeighborhoods = useMemo(() => {
    return statistics
      .filter((s) => s.dimension === 'bairro')
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map((s) => ({
        name: s.label.length > 22 ? `${s.label.slice(0, 20)}…` : s.label,
        fullName: s.label,
        total: s.count,
      }));
  }, [statistics]);

  // 5. Geo Scatter Plot Data (prioritizing Narrativa principal -> Lat/Lng)
  const geoPoints = useMemo(() => {
    const pts: Array<{
      x: number;
      y: number;
      z: number;
      severity: ReportIncident['severity'];
      incident: ReportIncident;
      resolvedAddress: string | null;
      resolvedNeighborhood: string;
    }> = [];
    for (const i of incidents) {
      const loc = resolveIncidentLocation(i, statistics);
      if (
        loc.latitude !== null &&
        loc.longitude !== null &&
        Number.isFinite(loc.latitude) &&
        Number.isFinite(loc.longitude) &&
        Math.abs(loc.latitude) > 0.1 &&
        Math.abs(loc.longitude) > 0.1
      ) {
        pts.push({
          x: Number(loc.longitude.toFixed(5)),
          y: Number(loc.latitude.toFixed(5)),
          z: i.severity === 'critica' ? 140 : i.severity === 'alta' ? 95 : 55,
          severity: i.severity,
          incident: i,
          resolvedAddress: loc.address ?? i.address,
          resolvedNeighborhood: loc.neighborhood,
        });
      }
    }
    return pts;
  }, [incidents, statistics]);

  // 6. Operational Rankings
  const rankingRows = useMemo(() => {
    if (rankingTab === 'veiculos') return [];
    return statistics
      .filter((s) => s.dimension === rankingTab)
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
  }, [statistics, rankingTab]);

  const handleReanalyze = async () => {
    setReanalyzing(true);
    try {
      await onReanalyze(report.id);
    } finally {
      setReanalyzing(false);
    }
  };

  const handleHighlightClick = (protocol: string) => {
    const found = incidents.find(
      (i) => i.protocol === protocol || i.protocol.includes(protocol)
    );
    if (found) onOpenIncident(found);
  };

  const isConsolidated = report.id === 0;

  return (
    <div className="space-y-6">
      {/* Report Context Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-[#E2E8F0]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-xl font-semibold text-[#0F172A]">
              {report.title}
            </h2>
            {isConsolidated && (
              <span className="inline-flex items-center rounded-md border border-blue-200 bg-[#EFF6FF] px-2 py-0.5 text-[11px] font-medium text-[#1D4ED8]">
                Soma acumulada ({reports.length}{' '}
                {reports.length === 1 ? 'relatório' : 'relatórios'})
              </span>
            )}
          </div>
          <p className="text-xs text-[#64748B] font-mono tabular-nums">
            {report.periodStart && report.periodEnd
              ? `${report.periodStart} até ${report.periodEnd}`
              : report.fileName}
            {' · '}
            {report.totalPages} págs
            {report.ccoName ? ` · ${report.ccoName}` : ''}
            {!isConsolidated && report.issuedBy ? ` · Emitido por ${report.issuedBy}` : ''}
          </p>
        </div>

        {!isConsolidated && (canEdit || canDelete) && (
          <div className="flex items-center gap-2 shrink-0">
            {canEdit && (
              <button
                type="button"
                onClick={handleReanalyze}
                disabled={reanalyzing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium px-3 py-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {reanalyzing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 text-[#475569]" />
                )}
                Reanalisar com IA
              </button>
            )}

            {canDelete &&
              (confirmDelete ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDelete(false);
                      onDeleteReport(report.id);
                    }}
                    className="rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium px-3 py-2 cursor-pointer"
                  >
                    Confirmar exclusão
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-lg border border-[#CBD5E1] bg-white text-xs text-[#475569] px-2.5 py-2 cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-[#64748B] text-xs font-medium px-2.5 py-2 transition-colors cursor-pointer"
                  aria-label="Excluir relatório"
                  title="Excluir relatório"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ))}
          </div>
        )}
      </div>

      {/* 4-Column Flat KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Ocorrências Finalizadas</p>
          <p className="mt-2 font-display text-3xl font-semibold text-[#0F172A] tabular-nums">
            {report.totalOccurrences}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            Situação: Finalizado · Naturezas Finais ({incidents.length} registros)
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Taxa de Empenho de VTR</p>
          <p className="mt-2 font-display text-3xl font-semibold text-[#0F172A] tabular-nums">
            {dispatchRate}%
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            <span className="text-emerald-700 font-medium">{report.totalWithDispatch} com empenho</span>
            {' · '}
            <span>{report.totalWithoutDispatch} sem empenho</span>
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Conduções / Flagrantes</p>
          <p className="mt-2 font-display text-3xl font-semibold text-[#0F172A] tabular-nums">
            {report.totalFlagrantes}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            {report.totalUnitsDispatched} empenhos totais de unidades
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Tempo Médio de Despacho</p>
          <p className="mt-2 font-display text-3xl font-semibold text-[#0F172A] tabular-nums">
            {report.avgResponseMinutes !== null ? `${report.avgResponseMinutes} min` : '—'}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            {vehicles.length} veículos catalogados no plantão
          </p>
        </div>
      </div>

      {/* AI Executive Briefing (NVIDIA Nemotron 3 Ultra) */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#1D4ED8]" />
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Resumo Executivo por IA
            </h3>
          </div>
          <p className="text-xs font-mono text-[#64748B]">
            Modelo: {report.aiModelUsed ?? aiConfig?.model ?? 'nvidia/nemotron-3-ultra-550b-a55b'}
          </p>
        </div>

        <div className="p-6 space-y-6">
          {/* Narrative Summary */}
          <p className="text-sm text-[#334155] leading-relaxed whitespace-pre-line">
            {report.aiSummary ??
              'Clique em "Reanalisar com IA" para gerar o resumo executivo deste relatório.'}
          </p>

          {/* Insights + Critical Highlights 2-column split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 pt-4 border-t border-[#F1F5F9]">
            {/* Key Analytical Insights */}
            <div className="lg:col-span-6 space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Principais Achados Operacionais
              </h4>
              <ul className="space-y-2.5">
                {(report.aiKeyInsights ?? []).map((insight, idx) => (
                  <li key={idx} className="text-sm text-[#334155] flex items-start gap-2.5 leading-snug">
                    <span className="font-mono text-xs text-[#1D4ED8] font-semibold mt-0.5 tabular-nums">
                      0{idx + 1}
                    </span>
                    <span>{insight}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Critical Highlights */}
            <div className="lg:col-span-6 space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                Ocorrências de Alto Impacto
              </h4>
              <div className="divide-y divide-[#F1F5F9] border-t border-b border-[#F1F5F9]">
                {(report.aiCriticalHighlights ?? []).map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleHighlightClick(item.protocol)}
                    className="w-full text-left py-3 hover:bg-[#F8FAFC] transition-colors flex items-start justify-between gap-3 cursor-pointer"
                  >
                    <div>
                      <p className="text-xs font-mono text-[#1D4ED8]">
                        {item.protocol} · {item.battalion}
                      </p>
                      <p className="text-sm font-medium text-[#0F172A] mt-0.5">{item.title}</p>
                      <p className="text-xs text-[#64748B] mt-0.5 leading-relaxed">{item.impact}</p>
                    </div>
                    <ArrowRight className="w-4 h-4 text-[#94A3B8] shrink-0 mt-1" />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Actionable Recommendations */}
          {report.aiRecommendations && report.aiRecommendations.length > 0 && (
            <div className="pt-5 border-t border-[#E2E8F0]">
              <div className="mb-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
                  Plano de Ação Recomendado pela IA ({report.aiRecommendations.length})
                </h4>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Diretrizes operacionais sugeridas a partir dos indicadores do relatório.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {report.aiRecommendations.map((rec, idx) => {
                  const pMeta = PRIORITY_TEXT[rec.priority] ?? PRIORITY_TEXT.media;
                  return (
                    <div
                      key={idx}
                      className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-4 flex flex-col justify-between gap-2"
                    >
                      <div>
                        <p className="text-[11px] text-[#64748B]">
                          <span className={pMeta.cls}>Prioridade {pMeta.label}</span>
                          {' · '}
                          <span>{rec.category}</span>
                          {rec.battalion ? ` · ${rec.battalion}` : ''}
                        </p>
                        <p className="text-sm font-medium text-[#0F172A] mt-1">{rec.title}</p>
                        <p className="text-xs text-[#475569] mt-1 leading-relaxed">
                          {rec.description}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Interactive Cross-Filtered Analytics Suite (Natureza, Finalizações, Horários, Dias da Semana) */}
      <CrimeAnalyticsCharts incidents={incidents} />

      {/* Territorial & Battalion Performance Row */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="mb-4">
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Empenhos por Batalhão (RA)
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Comparativo entre ocorrências atendidas com VTR e sem empenho
            </p>
          </div>
          <div className="h-[310px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={battalionData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={{ stroke: '#E2E8F0' }}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#CBD5E1',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Bar
                  dataKey="comEmpenho"
                  name="Com Empenho"
                  stackId="a"
                  fill="#3B82F6"
                  radius={[0, 0, 0, 0]}
                />
                <Bar
                  dataKey="semEmpenho"
                  name="Sem Empenho"
                  stackId="a"
                  fill="#CBD5E1"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="mb-4">
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Top 10 Bairros com Maior Incidência
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Concentração territorial de chamados registrados no plantão
            </p>
          </div>
          {topNeighborhoods.length === 0 ? (
            <p className="text-sm text-[#64748B] py-16 text-center">
              Sem estatísticas de bairro disponíveis neste PDF.
            </p>
          ) : (
            <div className="h-[310px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={topNeighborhoods}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={{ stroke: '#E2E8F0' }}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={132}
                    tick={{ fontSize: 11, fill: '#334155' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    formatter={(val: unknown) => [`${val} chamados`, 'Incidência']}
                    labelFormatter={(_label, payload) =>
                      payload?.[0]?.payload?.fullName ?? ''
                    }
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#CBD5E1',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="total" fill="#0F172A" radius={[0, 4, 4, 0]} barSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Geo-Dispersion Scatter + Operational Productivity Table */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Geo Dispersion */}
        <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="mb-4">
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Dispersão Geográfica (GPS)
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
              {geoPoints.length} ocorrências georreferenciadas · Clique em um ponto para abrir detalhes
            </p>
          </div>
          {geoPoints.length === 0 ? (
            <p className="text-sm text-[#64748B] py-16 text-center">
              Nenhuma coordenada GPS identificada neste relatório.
            </p>
          ) : (
            <>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ScatterChart margin={{ top: 8, right: 12, bottom: 8, left: -12 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis
                      type="number"
                      dataKey="x"
                      name="Longitude"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 10, fill: '#64748B' }}
                      tickFormatter={(v: number) => v.toFixed(2)}
                    />
                    <YAxis
                      type="number"
                      dataKey="y"
                      name="Latitude"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 10, fill: '#64748B' }}
                      tickFormatter={(v: number) => v.toFixed(2)}
                    />
                    <ZAxis type="number" dataKey="z" range={[45, 160]} />
                    <Tooltip
                      cursor={{ strokeDasharray: '3 3' }}
                      content={({ active, payload }) => {
                        if (!active || !payload?.length) return null;
                        const pt = payload[0].payload as {
                          incident: ReportIncident;
                          resolvedAddress: string | null;
                          resolvedNeighborhood: string;
                        };
                        const inc = pt.incident;
                        return (
                          <div className="bg-white border border-[#CBD5E1] rounded-lg px-3 py-2 text-xs shadow-sm max-w-[230px]">
                            <p className="font-mono font-semibold text-[#0F172A]">{inc.protocol}</p>
                            <p className="text-[#334155] mt-0.5">
                              {inc.finalNature ?? 'Não classificada'}
                            </p>
                            <p className="text-[#64748B] mt-0.5 truncate">
                              {pt.resolvedNeighborhood} · {pt.resolvedAddress ?? 'Sem endereço'}
                            </p>
                          </div>
                        );
                      }}
                    />
                    <Scatter
                      data={geoPoints}
                      onClick={(point) => {
                        const inc = (
                          point as unknown as {
                            incident?: ReportIncident;
                            payload?: { incident?: ReportIncident };
                          }
                        )?.payload?.incident ??
                          (point as unknown as { incident?: ReportIncident })?.incident;
                        if (inc) onOpenIncident(inc);
                      }}
                      className="cursor-pointer"
                    >
                      {geoPoints.map((pt, index) => (
                        <Cell
                          key={`cell-${index}`}
                          fill={SEVERITY_COLORS[pt.severity]}
                          fillOpacity={0.78}
                        />
                      ))}
                    </Scatter>
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] text-[#64748B]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" /> Crítica
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#D97706]" /> Alta
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#1D4ED8]" /> Média
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#64748B]" /> Baixa
                </span>
              </div>
            </>
          )}
        </div>

        {/* Productivity Rankings Table */}
        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-[#0F172A]">
                Produtividade de Recursos e Veículos
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5">
                Desempenho consolidado de viaturas, operadores e veículos catalogados
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
              {(
                [
                  { id: 'viatura', label: 'Viaturas' },
                  { id: 'operador_atendimento', label: 'Atendimento' },
                  { id: 'operador_despacho', label: 'Despacho' },
                  { id: 'veiculos', label: `Veículos (${vehicles.length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setRankingTab(t.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    rankingTab === t.id ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#64748B]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto flex-1">
            {rankingTab === 'veiculos' ? (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-[#64748B] uppercase tracking-wider text-[11px]">
                    <th className="py-2 pr-3 font-semibold">Placa</th>
                    <th className="py-2 px-3 font-semibold">Marca / Modelo</th>
                    <th className="py-2 px-3 font-semibold">Cor</th>
                    <th className="py-2 pl-3 font-semibold text-right">Envolvimento</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {vehicles.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-[#64748B]">
                        Nenhum veículo registrado neste relatório.
                      </td>
                    </tr>
                  ) : (
                    vehicles.slice(0, 12).map((v) => (
                      <tr key={v.id}>
                        <td className="py-2.5 pr-3 font-mono font-semibold text-[#0F172A]">
                          {v.plate}
                        </td>
                        <td className="py-2.5 px-3 text-[#334155]">{v.brandModel ?? '—'}</td>
                        <td className="py-2.5 px-3 text-[#64748B]">{v.color ?? '—'}</td>
                        <td className="py-2.5 pl-3 text-right font-medium text-[#1D4ED8]">
                          {v.involvement ?? 'Envolvido'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-[#64748B] uppercase tracking-wider text-[11px]">
                    <th className="py-2 pr-3 font-semibold">#</th>
                    <th className="py-2 px-3 font-semibold">Recurso / Operador</th>
                    <th className="py-2 px-3 font-semibold">Participação</th>
                    <th className="py-2 pl-3 font-semibold text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {rankingRows.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-[#64748B]">
                        Sem registros nesta dimensão.
                      </td>
                    </tr>
                  ) : (
                    (() => {
                      const maxVal = Math.max(...rankingRows.map((r) => r.count), 1);
                      return rankingRows.map((row, idx) => (
                        <tr key={row.id}>
                          <td className="py-2.5 pr-3 font-mono text-[#64748B] tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-[#0F172A]">
                            {row.label}
                          </td>
                          <td className="py-2.5 px-3 w-40">
                            <div className="h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                              <div
                                className="h-full bg-[#1D4ED8] rounded-full"
                                style={{ width: `${Math.round((row.count / maxVal) * 100)}%` }}
                              />
                            </div>
                          </td>
                          <td className="py-2.5 pl-3 text-right font-mono font-semibold text-[#0F172A] tabular-nums">
                            {row.count}
                          </td>
                        </tr>
                      ));
                    })()
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
