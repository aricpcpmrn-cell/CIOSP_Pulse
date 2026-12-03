export interface IncidentMetricsInput {
  initialNature?: string;
  finalNature: string | null;
  finalGroup?: string | null;
  battalion: string | null;
  dispatchedUnits: string[] | null;
  wasDispatched: boolean;
  finalizationReason: string | null;
  locationType?: string | null;
  dispatchDelayMinutes: number | null;
  isFlagrante: boolean;
}

export interface StatisticItem {
  dimension: string;
  groupName: string | null;
  label: string;
  count: number;
  secondaryCount: number;
}

export function normalizeIncidentText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeIncidentStatus(status: string | null | undefined): string {
  return normalizeIncidentText(status);
}

/**
 * Returns true strictly for occurrences whose Situação is "Finalizado" (or "Finalizada").
 * Explicitly excludes "Finalizada por Vinculação", "Cancelado", "Em Atendimento", "Pendente", etc.
 */
export function isFinalizedIncidentStatus(status: string | null | undefined): boolean {
  const normalized = normalizeIncidentStatus(status);
  return normalized === 'finalizado' || normalized === 'finalizada';
}

/**
 * Returns true strictly when the occurrence has a valid classification recorded under "Naturezas Finais".
 */
export function hasFinalNature(finalNature: string | null | undefined): boolean {
  const normalized = normalizeIncidentText(finalNature);
  if (!normalized) return false;
  return (
    normalized !== 'nao informado' &&
    normalized !== 'nao informada' &&
    normalized !== 'n/a' &&
    normalized !== '-'
  );
}

/**
 * An occurrence is countable in CIOSP Pulse ONLY when:
 * 1. Situação is strictly "Finalizado" (or "Finalizada"), AND
 * 2. It has a recorded classification in "Naturezas Finais".
 */
export function isCountableIncident(incident: {
  status?: string | null;
  finalNature?: string | null;
}): boolean {
  return (
    isFinalizedIncidentStatus(incident.status) &&
    hasFinalNature(incident.finalNature)
  );
}

export function getPrimaryFinalNature(incident: {
  finalNature?: string | null;
}): string {
  return incident.finalNature?.trim() || 'Não classificada';
}

export function computeFinalizedSummaryMetrics(incidents: IncidentMetricsInput[]) {
  const totalCalls = incidents.length;
  const totalOccurrences = incidents.length;
  const totalWithDispatch = incidents.filter((i) => i.wasDispatched).length;
  const totalWithoutDispatch = incidents.filter((i) => !i.wasDispatched).length;
  const totalUnitsDispatched = incidents.reduce(
    (acc, i) => acc + (Array.isArray(i.dispatchedUnits) ? i.dispatchedUnits.length : 0),
    0
  );
  const totalFlagrantes = incidents.filter((i) => i.isFlagrante).length;

  const validDelays = incidents
    .map((i) => i.dispatchDelayMinutes)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0 && v <= 180);

  const avgResponseMinutes =
    validDelays.length > 0
      ? Number((validDelays.reduce((a, b) => a + b, 0) / validDelays.length).toFixed(1))
      : null;

  return {
    totalCalls,
    totalOccurrences,
    totalWithDispatch,
    totalWithoutDispatch,
    totalUnitsDispatched,
    totalFlagrantes,
    avgResponseMinutes,
  };
}

const REBUILT_DIMENSIONS = new Set([
  'natureza_inicial',
  'natureza_final',
  'empenhos_batalhao',
  'motivo_finalizacao',
  'tipo_local',
  'viatura',
]);

export function buildFinalizedStatistics(
  incidents: IncidentMetricsInput[],
  fallbackStatistics: StatisticItem[] = []
): StatisticItem[] {
  const preserved = fallbackStatistics.filter((s) => !REBUILT_DIMENSIONS.has(s.dimension));

  const natureFinalMap = new Map<string, { count: number; groupName: string | null }>();
  const battalionMap = new Map<string, { dispatched: number; undispatched: number }>();
  const reasonMap = new Map<string, number>();
  const locationTypeMap = new Map<string, number>();
  const unitMap = new Map<string, { count: number; groupName: string | null }>();

  for (const inc of incidents) {
    if (hasFinalNature(inc.finalNature)) {
      const label = inc.finalNature!.trim();
      const prev = natureFinalMap.get(label) ?? {
        count: 0,
        groupName: inc.finalGroup ?? null,
      };
      prev.count += 1;
      natureFinalMap.set(label, prev);
    }

    const battalion = inc.battalion || 'Outros';
    const bEntry = battalionMap.get(battalion) ?? { dispatched: 0, undispatched: 0 };
    if (inc.wasDispatched) bEntry.dispatched += 1;
    else bEntry.undispatched += 1;
    battalionMap.set(battalion, bEntry);

    if (inc.finalizationReason) {
      reasonMap.set(inc.finalizationReason, (reasonMap.get(inc.finalizationReason) ?? 0) + 1);
    }

    if (inc.locationType) {
      locationTypeMap.set(inc.locationType, (locationTypeMap.get(inc.locationType) ?? 0) + 1);
    }

    if (Array.isArray(inc.dispatchedUnits)) {
      for (const unit of inc.dispatchedUnits) {
        const cleaned = unit.trim();
        if (!cleaned) continue;
        const prev = unitMap.get(cleaned) ?? { count: 0, groupName: inc.battalion ?? null };
        prev.count += 1;
        unitMap.set(cleaned, prev);
      }
    }
  }

  const rebuilt: StatisticItem[] = [...preserved];

  natureFinalMap.forEach((val, label) => {
    rebuilt.push({
      dimension: 'natureza_final',
      groupName: val.groupName,
      label,
      count: val.count,
      secondaryCount: 0,
    });
  });

  battalionMap.forEach((val, label) => {
    rebuilt.push({
      dimension: 'empenhos_batalhao',
      groupName: 'PMRN',
      label,
      count: val.dispatched,
      secondaryCount: val.undispatched,
    });
  });

  reasonMap.forEach((count, label) => {
    rebuilt.push({
      dimension: 'motivo_finalizacao',
      groupName: null,
      label,
      count,
      secondaryCount: 0,
    });
  });

  locationTypeMap.forEach((count, label) => {
    rebuilt.push({
      dimension: 'tipo_local',
      groupName: null,
      label,
      count,
      secondaryCount: 0,
    });
  });

  unitMap.forEach((val, label) => {
    rebuilt.push({
      dimension: 'viatura',
      groupName: val.groupName,
      label,
      count: val.count,
      secondaryCount: 0,
    });
  });

  return rebuilt;
}
