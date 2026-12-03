import { ReportIncident } from '../types.ts';

export const ANALYTICS_PALETTE = [
  '#3B82F6', // Cobalt Blue
  '#EF4444', // Coral Red
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#8B5CF6', // Violet
  '#06B6D4', // Cyan
  '#EC4899', // Magenta
  '#F97316', // Orange
] as const;

export const ANALYTICS_PALETTE_RGB: Array<[number, number, number]> = [
  [59, 130, 246],
  [239, 68, 68],
  [16, 185, 129],
  [245, 158, 11],
  [139, 92, 246],
  [6, 182, 212],
  [236, 72, 153],
  [249, 115, 22],
];

export const PRINT_WEEKDAYS = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'] as const;

export const PRINT_TIME_SLOTS = [
  { id: 'madrugada', label: 'Madrugada', range: '00h–05h' },
  { id: 'manha', label: 'Manhã', range: '06h–11h' },
  { id: 'tarde', label: 'Tarde', range: '12h–17h' },
  { id: 'noite', label: 'Noite', range: '18h–23h' },
] as const;

export type PrintTimeSlotId = (typeof PRINT_TIME_SLOTS)[number]['id'];

export interface NatureRankingItem {
  rawLabel: string;
  shortLabel: string;
  axisLabel: string;
  count: number;
  pct: number;
  color: string;
  rgb: [number, number, number];
}

export interface FinalizationSliceItem {
  label: string;
  value: number;
  pct: number;
  color: string;
  rgb: [number, number, number];
}

export interface HourlyBucketItem {
  hour: number;
  hourLabel: string;
  total: number;
}

export interface WeekdayBucketItem {
  day: string;
  index: number;
  total: number;
}

export interface TemporalMatrixRow {
  battalion: string;
  madrugada: number;
  manha: number;
  tarde: number;
  noite: number;
  total: number;
}

export interface ReportPrintAnalytics {
  totalIncidents: number;
  natureRanking: NatureRankingItem[];
  finalizationData: FinalizationSliceItem[];
  hourlyDistribution: {
    buckets: HourlyBucketItem[];
    maxHourVal: number;
    peakHourLabel: string | null;
  };
  weekdayDistribution: {
    counts: WeekdayBucketItem[];
    maxDayVal: number;
    peakDayLabel: string | null;
  };
  temporalMatrix: {
    rows: TemporalMatrixRow[];
    maxCell: number;
    totals: {
      madrugada: number;
      manha: number;
      tarde: number;
      noite: number;
      total: number;
    };
  };
}

function truncateUpper(text: string, max: number): string {
  const upper = text.toUpperCase();
  return upper.length > max ? `${upper.slice(0, max - 1)}…` : upper;
}

function parseWeekday(triggeredAt: string | null): number | null {
  if (!triggeredAt) return null;
  const brMatch = triggeredAt.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) {
    const date = new Date(Number(brMatch[3]), Number(brMatch[2]) - 1, Number(brMatch[1]));
    return Number.isNaN(date.getTime()) ? null : date.getDay();
  }
  const isoMatch = triggeredAt.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const date = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    return Number.isNaN(date.getTime()) ? null : date.getDay();
  }
  return null;
}

function getSlotFromHour(hour: number | null): PrintTimeSlotId | null {
  if (hour === null || hour < 0 || hour > 23) return null;
  if (hour < 6) return 'madrugada';
  if (hour < 12) return 'manha';
  if (hour < 18) return 'tarde';
  return 'noite';
}

export function computeReportPrintAnalytics(
  incidents: ReportIncident[]
): ReportPrintAnalytics {
  const totalIncidents = incidents.length;
  const denom = totalIncidents || 1;

  // 1. Natureza (Tipologia Criminal) — Top 8 Naturezas Finais
  const natureCounts: Record<string, number> = {};
  for (const inc of incidents) {
    const label = (inc.finalNature || '').trim();
    if (!label) continue;
    natureCounts[label] = (natureCounts[label] ?? 0) + 1;
  }
  const natureRanking: NatureRankingItem[] = Object.entries(natureCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([rawLabel, count], idx) => ({
      rawLabel,
      shortLabel: truncateUpper(rawLabel, 24),
      axisLabel: truncateUpper(rawLabel, 22),
      count,
      pct: Math.round((count / denom) * 100),
      color: ANALYTICS_PALETTE[idx % ANALYTICS_PALETTE.length],
      rgb: ANALYTICS_PALETTE_RGB[idx % ANALYTICS_PALETTE_RGB.length],
    }));

  // 2. Motivos de Finalização dos Chamados (Top 5 específicos + OUTROS consolidado)
  const finCounts: Record<string, number> = {};
  for (const inc of incidents) {
    const reason =
      inc.finalizationReason?.trim() ||
      inc.finalizationCategory?.trim() ||
      inc.status?.trim() ||
      'Outros';
    const normalized = reason.toUpperCase();
    finCounts[normalized] = (finCounts[normalized] ?? 0) + 1;
  }
  const existingOthers = finCounts['OUTROS'] ?? 0;
  delete finCounts['OUTROS'];

  const sortedFin = Object.entries(finCounts).sort((a, b) => b[1] - a[1]);
  const topFiveFin = sortedFin.slice(0, 5);
  const othersSum =
    existingOthers + sortedFin.slice(5).reduce((acc, [, v]) => acc + v, 0);

  const combinedFin =
    othersSum > 0
      ? [...topFiveFin, ['OUTROS', othersSum] as [string, number]]
      : topFiveFin;

  const finTotal = combinedFin.reduce((acc, [, v]) => acc + v, 0) || 1;
  const finalizationData: FinalizationSliceItem[] = combinedFin.map(([label, value], idx) => ({
    label,
    value,
    pct: Math.round((value / finTotal) * 100),
    color: ANALYTICS_PALETTE[idx % ANALYTICS_PALETTE.length],
    rgb: ANALYTICS_PALETTE_RGB[idx % ANALYTICS_PALETTE_RGB.length],
  }));

  // 3. Horários de Maior Incidência (00h–23h)
  const hourlyBuckets: HourlyBucketItem[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    hourLabel: `${String(hour).padStart(2, '0')}h`,
    total: 0,
  }));
  for (const inc of incidents) {
    if (inc.triggerHour !== null && inc.triggerHour >= 0 && inc.triggerHour <= 23) {
      hourlyBuckets[inc.triggerHour].total += 1;
    }
  }
  const maxHourVal = Math.max(...hourlyBuckets.map((b) => b.total), 1);
  const peakHour = hourlyBuckets.reduce<HourlyBucketItem | null>(
    (best, curr) => (curr.total > (best?.total ?? 0) ? curr : best),
    null
  );

  // 4. Distribuição por Dia da Semana (DOM–SÁB)
  const weekdayCounts: WeekdayBucketItem[] = PRINT_WEEKDAYS.map((day, index) => ({
    day,
    index,
    total: 0,
  }));
  for (const inc of incidents) {
    const wd = parseWeekday(inc.triggeredAt);
    if (wd !== null && weekdayCounts[wd]) {
      weekdayCounts[wd].total += 1;
    }
  }
  const maxDayVal = Math.max(...weekdayCounts.map((c) => c.total), 1);
  const peakDay = weekdayCounts.reduce<WeekdayBucketItem | null>(
    (best, curr) => (curr.total > (best?.total ?? 0) ? curr : best),
    null
  );

  // 5. Matriz Mancha Temporal × Batalhão
  const matrixMap: Record<
    string,
    { madrugada: number; manha: number; tarde: number; noite: number; total: number }
  > = {};
  const matrixTotals = { madrugada: 0, manha: 0, tarde: 0, noite: 0, total: 0 };

  for (const inc of incidents) {
    const bat = (inc.battalion || 'Sem RA').trim();
    if (!matrixMap[bat]) {
      matrixMap[bat] = { madrugada: 0, manha: 0, tarde: 0, noite: 0, total: 0 };
    }
    const slot = getSlotFromHour(inc.triggerHour);
    if (slot) {
      matrixMap[bat][slot] += 1;
      matrixTotals[slot] += 1;
    }
    matrixMap[bat].total += 1;
    matrixTotals.total += 1;
  }

  const matrixRows: TemporalMatrixRow[] = Object.entries(matrixMap)
    .map(([battalion, vals]) => ({ battalion, ...vals }))
    .sort((a, b) => b.total - a.total);

  let maxCell = 1;
  for (const row of matrixRows) {
    maxCell = Math.max(maxCell, row.madrugada, row.manha, row.tarde, row.noite);
  }

  return {
    totalIncidents,
    natureRanking,
    finalizationData,
    hourlyDistribution: {
      buckets: hourlyBuckets,
      maxHourVal,
      peakHourLabel: peakHour && peakHour.total > 0 ? peakHour.hourLabel : null,
    },
    weekdayDistribution: {
      counts: weekdayCounts,
      maxDayVal,
      peakDayLabel: peakDay && peakDay.total > 0 ? peakDay.day : null,
    },
    temporalMatrix: {
      rows: matrixRows,
      maxCell,
      totals: matrixTotals,
    },
  };
}
