import { ReportDetail, ReportIncident, ReportStatistic } from '../types.ts';
import {
  buildFinalizedStatistics,
  computeFinalizedSummaryMetrics,
} from './incidentFilter.ts';
import { resolveIncidentNeighborhood } from './crimeReportUtils.ts';

const ISO_DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const SYNTHETIC_PROTOCOL_REGEX = /^(plan|row|linha|csv|xls|xlsx)[-_]?\d+$/i;

export function isValidIsoDateKey(value: string | null | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!ISO_DATE_KEY_REGEX.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  return true;
}

/**
 * Parses common Brazilian (DD/MM/YYYY, DD-MM-YYYY) and ISO (YYYY-MM-DD) date strings
 * into a canonical timezone-independent YYYY-MM-DD key.
 */
export function parseDateStringToKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Brazilian format: DD/MM/YYYY or DD-MM-YYYY (optionally followed by time, "às HH:mm", etc.)
  const brMatch = trimmed.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    const year = Number(brMatch[3]);
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 2. ISO format: YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = trimmed.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return null;
}

export function parseIncidentDateKey(incident: {
  triggeredAt?: string | null;
  occurrenceAt?: string | null;
  finishedAt?: string | null;
}): string | null {
  return (
    parseDateStringToKey(incident.triggeredAt) ??
    parseDateStringToKey(incident.occurrenceAt) ??
    parseDateStringToKey(incident.finishedAt)
  );
}

export function formatDateKeyBr(dateKey: string): string {
  if (!isValidIsoDateKey(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split('-');
  return `${d}/${m}/${y}`;
}

export function isIncidentInDateRange(
  incident: {
    triggeredAt?: string | null;
    occurrenceAt?: string | null;
    finishedAt?: string | null;
  },
  startDate?: string | null,
  endDate?: string | null
): boolean {
  const hasStart = isValidIsoDateKey(startDate);
  const hasEnd = isValidIsoDateKey(endDate);
  if (!hasStart && !hasEnd) return true;

  const dateKey = parseIncidentDateKey(incident);
  if (!dateKey) return false;

  if (hasStart && dateKey < startDate) return false;
  if (hasEnd && dateKey > endDate) return false;
  return true;
}

export function getDateBoundsFromIncidents(
  incidents: Array<{
    triggeredAt?: string | null;
    occurrenceAt?: string | null;
    finishedAt?: string | null;
  }>
): { minDateKey: string | null; maxDateKey: string | null } {
  let minDateKey: string | null = null;
  let maxDateKey: string | null = null;

  for (const inc of incidents) {
    const key = parseIncidentDateKey(inc);
    if (!key) continue;
    if (!minDateKey || key < minDateKey) minDateKey = key;
    if (!maxDateKey || key > maxDateKey) maxDateKey = key;
  }

  return { minDateKey, maxDateKey };
}

/**
 * Deduplicates incidents across multiple imported reports by real CIOSP protocol,
 * preserving the first occurrence (caller should pass incidents ordered newest report first).
 * Synthetic row protocols (e.g. PLAN-1 from spreadsheets without a protocol column)
 * are scoped by reportId so distinct spreadsheets still accumulate cleanly.
 */
export function deduplicateIncidentsByProtocol<
  T extends { id: number; reportId: number; protocol: string },
>(incidents: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];

  for (const inc of incidents) {
    const rawProto = (inc.protocol || '').trim();
    const normProto = rawProto.toLowerCase();
    const dedupKey =
      !normProto || SYNTHETIC_PROTOCOL_REGEX.test(normProto)
        ? `report:${inc.reportId}:id:${inc.id}`
        : `proto:${normProto}`;

    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    result.push(inc);
  }

  return result;
}

/**
 * Filters a ReportDetail (single report or consolidated base) by ISO date range (YYYY-MM-DD),
 * recalculating KPI totals, vehicle links, and chart statistics for the active date slice.
 */
export function filterReportDetailByDateRange(
  detail: ReportDetail,
  startDate?: string | null,
  endDate?: string | null
): ReportDetail {
  const hasStart = isValidIsoDateKey(startDate);
  const hasEnd = isValidIsoDateKey(endDate);
  if (!hasStart && !hasEnd) {
    return detail;
  }

  const filteredIncidents: ReportIncident[] = detail.incidents.filter((inc) =>
    isIncidentInDateRange(inc, startDate, endDate)
  );

  const retainedProtocolKeys = new Set<string>();
  const retainedProtocols = new Set<string>();
  for (const inc of filteredIncidents) {
    const proto = (inc.protocol || '').trim().toLowerCase();
    if (!proto) continue;
    retainedProtocolKeys.add(`${inc.reportId}:${proto}`);
    retainedProtocols.add(proto);
  }

  const filteredVehicles = detail.vehicles.filter((v) => {
    const proto = (v.incidentProtocol || '').trim().toLowerCase();
    if (!proto) return false;
    return (
      retainedProtocolKeys.has(`${v.reportId}:${proto}`) ||
      (detail.report.id !== 0 && retainedProtocols.has(proto))
    );
  });

  const metrics = computeFinalizedSummaryMetrics(filteredIncidents);
  const rebuiltBaseStats = buildFinalizedStatistics(filteredIncidents, []);

  // Recompute neighborhood counts strictly from the filtered date slice
  const bairroMap = new Map<string, number>();
  for (const inc of filteredIncidents) {
    const bairro = resolveIncidentNeighborhood(inc, detail.statistics);
    if (bairro) {
      bairroMap.set(bairro, (bairroMap.get(bairro) ?? 0) + 1);
    }
  }

  const filteredStats: ReportStatistic[] = [
    ...rebuiltBaseStats.map((s, idx) => ({
      id: -(idx + 1),
      reportId: detail.report.id,
      dimension: s.dimension,
      groupName: s.groupName,
      label: s.label,
      count: s.count,
      secondaryCount: s.secondaryCount,
    })),
    ...Array.from(bairroMap.entries()).map(([label, count], idx) => ({
      id: -(rebuiltBaseStats.length + idx + 100),
      reportId: detail.report.id,
      dimension: 'bairro',
      groupName: null,
      label,
      count,
      secondaryCount: 0,
    })),
  ];

  const bounds = getDateBoundsFromIncidents(filteredIncidents);
  const displayStart = hasStart
    ? formatDateKeyBr(startDate)
    : bounds.minDateKey
      ? formatDateKeyBr(bounds.minDateKey)
      : detail.report.periodStart;
  const displayEnd = hasEnd
    ? formatDateKeyBr(endDate)
    : bounds.maxDateKey
      ? formatDateKeyBr(bounds.maxDateKey)
      : detail.report.periodEnd;

  return {
    report: {
      ...detail.report,
      periodStart: displayStart,
      periodEnd: displayEnd,
      totalCalls: metrics.totalCalls,
      totalOccurrences: metrics.totalOccurrences,
      totalWithDispatch: metrics.totalWithDispatch,
      totalWithoutDispatch: metrics.totalWithoutDispatch,
      totalUnitsDispatched: metrics.totalUnitsDispatched,
      totalFlagrantes: metrics.totalFlagrantes,
      avgResponseMinutes: metrics.avgResponseMinutes,
    },
    incidents: filteredIncidents,
    vehicles: filteredVehicles,
    statistics: filteredStats,
  };
}
