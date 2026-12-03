import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, CalendarDays, Clock, Flame, X } from 'lucide-react';
import { ReportIncident } from '../types.ts';

interface CrimeAnalyticsChartsProps {
  incidents: ReportIncident[];
  /** Optional controlled filter synced with parent (e.g. Google Maps Crime Hotspots) */
  selectedNature?: string;
  onSelectNature?: (nature: string) => void;
}

const CHART_PALETTE = [
  '#3B82F6', // Cobalt Blue
  '#EF4444', // Coral Red
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#8B5CF6', // Violet
  '#06B6D4', // Cyan
  '#EC4899', // Magenta
  '#F97316', // Orange
];

const WEEKDAYS = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];

function parseWeekdayFromTriggeredAt(triggeredAt: string | null): number | null {
  if (!triggeredAt) return null;
  const match = triggeredAt.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return null;
  return date.getDay();
}

function truncateLabel(text: string, max: number): string {
  const upper = text.toUpperCase();
  return upper.length > max ? `${upper.slice(0, max - 1)}…` : upper;
}

export function CrimeAnalyticsCharts({
  incidents,
  selectedNature: controlledNature,
  onSelectNature,
}: CrimeAnalyticsChartsProps) {
  const [internalNature, setInternalNature] = useState<string>('todas');
  const activeNature = controlledNature !== undefined ? controlledNature : internalNature;

  const setActiveNature = (next: string) => {
    const resolved = next === activeNature && next !== 'todas' ? 'todas' : next;
    if (onSelectNature) {
      onSelectNature(resolved);
    } else {
      setInternalNature(resolved);
    }
  };

  // Top 8 Naturezas Finais (Tipologia Criminal Confirmada)
  const natureRanking = useMemo(() => {
    const counts: Record<string, number> = {};
    incidents.forEach((inc) => {
      const label = (inc.finalNature || '').trim();
      if (!label) return;
      counts[label] = (counts[label] ?? 0) + 1;
    });

    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([rawLabel, count], idx) => ({
        rawLabel,
        shortLabel: truncateLabel(rawLabel, 24),
        axisLabel: truncateLabel(rawLabel, 22),
        count,
        color: CHART_PALETTE[idx % CHART_PALETTE.length],
      }));
  }, [incidents]);

  // Cross-filtered incidents based on activeNature (Naturezas Finais)
  const filteredIncidents = useMemo(() => {
    if (activeNature === 'todas') return incidents;
    return incidents.filter((inc) => (inc.finalNature || '').trim() === activeNature);
  }, [incidents, activeNature]);

  // Motivos de Finalização dos Chamados (Top 5 específicos + OUTROS consolidado)
  const finalizationData = useMemo(() => {
    const counts: Record<string, number> = {};
    filteredIncidents.forEach((inc) => {
      const reason =
        inc.finalizationReason?.trim() ||
        inc.finalizationCategory?.trim() ||
        inc.status?.trim() ||
        'Outros';
      const normalized = reason.toUpperCase();
      counts[normalized] = (counts[normalized] ?? 0) + 1;
    });

    const existingOthers = counts['OUTROS'] ?? 0;
    delete counts['OUTROS'];

    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const topFive = sorted.slice(0, 5);
    const othersSum =
      existingOthers + sorted.slice(5).reduce((acc, [, v]) => acc + v, 0);

    const combined =
      othersSum > 0 ? [...topFive, ['OUTROS', othersSum] as [string, number]] : topFive;

    const total = combined.reduce((acc, [, v]) => acc + v, 0) || 1;

    return combined.map(([label, value], idx) => ({
      label,
      value,
      pct: Math.round((value / total) * 100),
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
    }));
  }, [filteredIncidents]);

  // Horários (00h–23h) cross-filtered
  const hourlyDistribution = useMemo(() => {
    const buckets = Array.from({ length: 24 }, (_, hour) => ({
      hourLabel: `${String(hour).padStart(2, '0')}h`,
      total: 0,
    }));
    filteredIncidents.forEach((inc) => {
      if (inc.triggerHour !== null && inc.triggerHour >= 0 && inc.triggerHour <= 23) {
        buckets[inc.triggerHour].total += 1;
      }
    });
    const maxHourVal = Math.max(...buckets.map((b) => b.total), 1);
    return { buckets, maxHourVal };
  }, [filteredIncidents]);

  // Dias da Semana (DOM–SÁB) cross-filtered
  const weekdayDistribution = useMemo(() => {
    const counts = WEEKDAYS.map((day, index) => ({ day, index, total: 0 }));
    filteredIncidents.forEach((inc) => {
      const wd = parseWeekdayFromTriggeredAt(inc.triggeredAt);
      if (wd !== null && counts[wd]) {
        counts[wd].total += 1;
      }
    });
    const maxDayVal = Math.max(...counts.map((c) => c.total), 1);
    return { counts, maxDayVal };
  }, [filteredIncidents]);

  const activeColor = useMemo(() => {
    if (activeNature === 'todas') return '#3B82F6';
    return natureRanking.find((n) => n.rawLabel === activeNature)?.color ?? '#3B82F6';
  }, [activeNature, natureRanking]);

  return (
    <div className="space-y-5">
      {/* Row 1: Natureza (Tipologia Criminal) + Motivos de Finalização dos Chamados */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left Card: Natureza (Tipologia Criminal) */}
        <div className="xl:col-span-6 bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col">
          <div className="pb-3.5 border-b border-[#F1F5F9]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Flame className="w-4 h-4 text-[#EF4444] shrink-0" />
                <h3 className="font-display text-base font-semibold text-[#0F172A]">
                  Natureza (Tipologia Criminal)
                </h3>
              </div>
              {activeNature !== 'todas' && (
                <button
                  type="button"
                  onClick={() => setActiveNature('todas')}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  Limpar filtro
                </button>
              )}
            </div>
            <p className="text-xs text-[#64748B] mt-1">
              Clique em qualquer natureza no gráfico ou nos botões abaixo para filtrar os horários, dias da semana e finalizações
            </p>
          </div>

          {/* Interactive Filter Buttons */}
          <div className="flex flex-wrap gap-2 mt-4 mb-4">
            <button
              type="button"
              onClick={() => setActiveNature('todas')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                activeNature === 'todas'
                  ? 'bg-[#0F172A] text-white'
                  : 'bg-[#F1F5F9] text-[#334155] hover:bg-[#E2E8F0]'
              }`}
            >
              <span>Todas ({incidents.length})</span>
            </button>

            {natureRanking.map((item) => {
              const isSelected = activeNature === item.rawLabel;
              return (
                <button
                  key={item.rawLabel}
                  type="button"
                  onClick={() => setActiveNature(item.rawLabel)}
                  title={item.rawLabel}
                  className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer border ${
                    isSelected
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-[#F8FAFC] text-[#334155] border-[#E2E8F0] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <span className="truncate max-w-[165px]">{item.shortLabel}</span>
                  <span
                    className={`font-mono text-[10px] tabular-nums px-1.5 py-0.5 rounded ${
                      isSelected
                        ? 'bg-white/20 text-white'
                        : 'bg-[#E2E8F0]/80 text-[#475569]'
                    }`}
                  >
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Multi-Color Clickable Horizontal Bar Chart */}
          {natureRanking.length === 0 ? (
            <p className="text-sm text-[#64748B] py-16 text-center">
              Nenhuma natureza registrada neste relatório.
            </p>
          ) : (
            <div className="h-[310px] w-full mt-auto">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={natureRanking}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 6, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" horizontal={false} />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickLine={{ stroke: '#CBD5E1' }}
                    axisLine={{ stroke: '#CBD5E1' }}
                  />
                  <YAxis
                    type="category"
                    dataKey="axisLabel"
                    width={158}
                    tick={{ fontSize: 10, fill: '#475569', fontWeight: 500 }}
                    tickLine={{ stroke: '#CBD5E1' }}
                    axisLine={{ stroke: '#CBD5E1' }}
                  />
                  <Tooltip
                    cursor={{ fill: '#F8FAFC' }}
                    formatter={(val: unknown) => [`${val} ocorrências`, 'Volume']}
                    labelFormatter={(_label, payload) =>
                      payload?.[0]?.payload?.rawLabel ?? ''
                    }
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#CBD5E1',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar
                    dataKey="count"
                    radius={[0, 4, 4, 0]}
                    barSize={24}
                    className="cursor-pointer"
                    onClick={(entry) => {
                      const raw = (entry as unknown as { rawLabel?: string })?.rawLabel;
                      if (raw) setActiveNature(raw);
                    }}
                  >
                    {natureRanking.map((entry) => {
                      const dimmed =
                        activeNature !== 'todas' && activeNature !== entry.rawLabel;
                      return (
                        <Cell
                          key={entry.rawLabel}
                          fill={entry.color}
                          fillOpacity={dimmed ? 0.28 : 1}
                        />
                      );
                    })}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Right Card: Motivos de Finalização dos Chamados */}
        <div className="xl:col-span-6 bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col">
          <div className="pb-3.5 border-b border-[#F1F5F9]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#10B981] shrink-0" />
                <h3 className="font-display text-base font-semibold text-[#0F172A]">
                  Motivos de Finalização dos Chamados
                </h3>
              </div>
              {activeNature !== 'todas' && (
                <span className="font-mono text-[11px] text-[#1D4ED8] truncate max-w-[200px]">
                  {truncateLabel(activeNature, 26)}
                </span>
              )}
            </div>
            <p className="text-xs text-[#64748B] mt-1">
              Proporção de motivos de encerramento das ocorrências finalizadas ({filteredIncidents.length} registros)
            </p>
          </div>

          {finalizationData.length === 0 ? (
            <p className="text-sm text-[#64748B] py-20 text-center">
              Nenhum motivo de finalização disponível para o filtro selecionado.
            </p>
          ) : (
            <div className="flex-1 flex flex-col justify-center items-center pt-4">
              <div className="h-[250px] w-full max-w-[340px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={finalizationData}
                      dataKey="value"
                      nameKey="label"
                      cx="50%"
                      cy="50%"
                      innerRadius={56}
                      outerRadius={104}
                      paddingAngle={3}
                      stroke="#FFFFFF"
                      strokeWidth={2}
                    >
                      {finalizationData.map((slice) => (
                        <Cell key={slice.label} fill={slice.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val: unknown, _name: unknown, item: { payload?: { pct?: number } }) => [
                        `${val} chamados (${item?.payload?.pct ?? 0}%)`,
                        'Encerramentos',
                      ]}
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#CBD5E1',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              {/* Centered Color-Coded Legend matching reference layout */}
              <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 max-w-xl">
                {finalizationData.map((slice) => (
                  <div
                    key={slice.label}
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                  >
                    <span
                      className="w-3 h-2.5 rounded-[2px] shrink-0"
                      style={{ backgroundColor: slice.color }}
                    />
                    <span style={{ color: slice.color }}>
                      {truncateLabel(slice.label, 34)} ({slice.pct}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Cross-Filtered Horários (00h–23h) + Dias da Semana */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="pb-3.5 border-b border-[#F1F5F9] flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#3B82F6]" />
                <h3 className="font-display text-base font-semibold text-[#0F172A]">
                  Horários de Maior Incidência (00h–23h)
                </h3>
              </div>
              <p className="text-xs text-[#64748B] mt-1">
                {activeNature === 'todas'
                  ? 'Distribuição horária de todas as naturezas registradas no plantão'
                  : `Filtrado por: ${activeNature} (${filteredIncidents.length} ocorrências)`}
              </p>
            </div>
          </div>

          <div className="h-[240px] w-full mt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={hourlyDistribution.buckets}
                margin={{ top: 8, right: 8, left: -22, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis
                  dataKey="hourLabel"
                  tick={{ fontSize: 10, fill: '#64748B' }}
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
                  cursor={{ fill: '#F8FAFC' }}
                  formatter={(val: unknown) => [`${val} ocorrências`, 'Volume']}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#CBD5E1',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="total" radius={[4, 4, 0, 0]} barSize={16}>
                  {hourlyDistribution.buckets.map((b) => {
                    const isPeak =
                      b.total > 0 && b.total >= hourlyDistribution.maxHourVal * 0.8;
                    return (
                      <Cell
                        key={b.hourLabel}
                        fill={isPeak ? '#EF4444' : activeColor}
                        fillOpacity={b.total === 0 ? 0.15 : isPeak ? 1 : 0.82}
                      />
                    );
                  })}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="pb-3.5 border-b border-[#F1F5F9]">
            <div className="flex items-center gap-2">
              <CalendarDays className="w-4 h-4 text-[#8B5CF6]" />
              <h3 className="font-display text-base font-semibold text-[#0F172A]">
                Distribuição por Dia da Semana
              </h3>
            </div>
            <p className="text-xs text-[#64748B] mt-1">
              {activeNature === 'todas'
                ? 'Volume de acionamentos por dia da semana no período do relatório'
                : `Dias da semana para ${truncateLabel(activeNature, 32)}`}
            </p>
          </div>

          <div className="h-[240px] w-full mt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={weekdayDistribution.counts}
                margin={{ top: 8, right: 8, left: -22, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis
                  dataKey="day"
                  tick={{ fontSize: 11, fill: '#475569', fontWeight: 500 }}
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
                  cursor={{ fill: '#F8FAFC' }}
                  formatter={(val: unknown) => [`${val} ocorrências`, 'Total']}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#CBD5E1',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="total" radius={[4, 4, 0, 0]} barSize={28}>
                  {weekdayDistribution.counts.map((d, idx) => (
                    <Cell
                      key={d.day}
                      fill={
                        d.total > 0 && d.total === weekdayDistribution.maxDayVal
                          ? '#8B5CF6'
                          : CHART_PALETTE[idx % CHART_PALETTE.length]
                      }
                      fillOpacity={d.total === 0 ? 0.18 : 0.9}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}
