import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  AiRecommendation,
  CriticalHighlight,
  policeReports,
  productivityTasks,
  reportIncidents,
  reportStatistics,
  reportVehicles,
} from './schema.ts';
import {
  buildFinalizedStatistics,
  computeFinalizedSummaryMetrics,
  isCountableIncident,
} from '../lib/incidentFilter.ts';
import {
  deduplicateIncidentsByProtocol,
  formatDateKeyBr,
  getDateBoundsFromIncidents,
  parseIncidentDateKey,
} from '../lib/dateFilter.ts';
import { resolveIncidentNeighborhood } from '../lib/crimeReportUtils.ts';
import { analyzePoliceReportWithNemotron } from '../lib/openrouter.ts';

export interface CreateReportPayload {
  userId: number;
  fileName: string;
  title: string;
  searchScope: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  issuedBy: string | null;
  issuedAt: string | null;
  ccoName: string | null;
  rcapName: string | null;
  totalPages: number;
  totalCalls: number;
  totalOccurrences: number;
  totalWithDispatch: number;
  totalWithoutDispatch: number;
  totalUnitsDispatched: number;
  totalFlagrantes: number;
  avgResponseMinutes: number | null;
  rawFilters: string[];
  aiSummary: string | null;
  aiKeyInsights: string[] | null;
  aiCriticalHighlights: CriticalHighlight[] | null;
  aiRecommendations: AiRecommendation[] | null;
  aiModelUsed: string | null;
  incidents: Array<Omit<typeof reportIncidents.$inferInsert, 'id' | 'reportId'>>;
  vehicles: Array<Omit<typeof reportVehicles.$inferInsert, 'id' | 'reportId'>>;
  statistics: Array<Omit<typeof reportStatistics.$inferInsert, 'id' | 'reportId'>>;
}

async function applyFinalizedSummaryCounts(
  reports: Array<typeof policeReports.$inferSelect>
) {
  if (reports.length === 0) return reports;

  const reportIds = reports.map((r) => r.id);
  const countableCondition = sql`(
    lower(trim(coalesce(${reportIncidents.status}, ''))) in ('finalizado', 'finalizada')
    and trim(coalesce(${reportIncidents.finalNature}, '')) <> ''
    and lower(trim(coalesce(${reportIncidents.finalNature}, ''))) not in ('nao informado', 'não informado', 'nao informada', 'não informada', 'n/a', '-')
  )`;

  const aggRows = await db
    .select({
      reportId: reportIncidents.reportId,
      totalRows: sql<number>`count(*)::int`,
      finalizedCount: sql<number>`count(*) filter (where ${countableCondition})::int`,
      withDispatch: sql<number>`count(*) filter (where ${countableCondition} and ${reportIncidents.wasDispatched} = true)::int`,
      withoutDispatch: sql<number>`count(*) filter (where ${countableCondition} and ${reportIncidents.wasDispatched} = false)::int`,
      flagrantes: sql<number>`count(*) filter (where ${countableCondition} and ${reportIncidents.isFlagrante} = true)::int`,
    })
    .from(reportIncidents)
    .where(inArray(reportIncidents.reportId, reportIds))
    .groupBy(reportIncidents.reportId);

  const aggByReport = new Map(aggRows.map((row) => [row.reportId, row]));

  return reports.map((report) => {
    const agg = aggByReport.get(report.id);
    if (!agg || agg.totalRows === 0) return report;
    if (
      agg.finalizedCount === report.totalOccurrences &&
      agg.finalizedCount === report.totalCalls &&
      agg.totalRows === agg.finalizedCount
    ) {
      return report;
    }
    return {
      ...report,
      totalCalls: agg.finalizedCount,
      totalOccurrences: agg.finalizedCount,
      totalWithDispatch: agg.withDispatch,
      totalWithoutDispatch: agg.withoutDispatch,
      totalFlagrantes: agg.flagrantes,
    };
  });
}

export async function listAllReports() {
  try {
    const rows = await db
      .select()
      .from(policeReports)
      .orderBy(desc(policeReports.createdAt));
    return await applyFinalizedSummaryCounts(rows);
  } catch (error) {
    console.error('Database error in listAllReports:', error);
    throw new Error('Não foi possível carregar os relatórios.', { cause: error });
  }
}

export async function listReportsByUser(userId: number) {
  try {
    const rows = await db
      .select()
      .from(policeReports)
      .where(eq(policeReports.userId, userId))
      .orderBy(desc(policeReports.createdAt));
    return await applyFinalizedSummaryCounts(rows);
  } catch (error) {
    console.error('Database error in listReportsByUser:', error);
    throw new Error('Não foi possível carregar os relatórios.', { cause: error });
  }
}

async function hydrateReportDetail(report: typeof policeReports.$inferSelect) {
  const [allIncidents, allVehicles, allStatistics] = await Promise.all([
    db
      .select()
      .from(reportIncidents)
      .where(eq(reportIncidents.reportId, report.id))
      .orderBy(reportIncidents.sequenceNumber),
    db
      .select()
      .from(reportVehicles)
      .where(eq(reportVehicles.reportId, report.id)),
    db
      .select()
      .from(reportStatistics)
      .where(eq(reportStatistics.reportId, report.id)),
  ]);

  const incidents = allIncidents.filter((inc) => isCountableIncident(inc));
  const hasLegacyInitialStats = allStatistics.some(
    (s) => s.dimension === 'natureza_inicial'
  );
  const needsRecompute =
    allIncidents.length > 0 &&
    (incidents.length !== allIncidents.length ||
      hasLegacyInitialStats ||
      report.totalCalls !== incidents.length ||
      report.totalOccurrences !== incidents.length);

  // Recompute bairro counts honoring Narrativa principal (Logradouro/Bairro) -> Lat/Lng precedence
  const buildBairroStatsFromIncidents = () => {
    const bairroCounts = new Map<string, number>();
    for (const inc of incidents) {
      const bairro = resolveIncidentNeighborhood(inc, allStatistics);
      if (bairro) {
        bairroCounts.set(bairro, (bairroCounts.get(bairro) ?? 0) + 1);
      }
    }
    return Array.from(bairroCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => ({
        dimension: 'bairro',
        groupName: null as string | null,
        label,
        count,
        secondaryCount: 0,
      }));
  };

  if (!needsRecompute) {
    const nonBairroStats = allStatistics.filter((s) => s.dimension !== 'bairro');
    const recomputedBairros = buildBairroStatsFromIncidents().map((s, idx) => ({
      id: -(idx + 10000),
      reportId: report.id,
      dimension: s.dimension,
      groupName: s.groupName,
      label: s.label,
      count: s.count,
      secondaryCount: s.secondaryCount,
    }));
    return {
      report,
      incidents,
      vehicles: allVehicles,
      statistics: [...nonBairroStats, ...recomputedBairros],
    };
  }

  const finalizedProtocols = new Set(incidents.map((inc) => inc.protocol));
  const vehicles = allVehicles.filter((v) =>
    finalizedProtocols.has(v.incidentProtocol)
  );
  const metrics = computeFinalizedSummaryMetrics(incidents);
  const preservedStatsWithBairros = [
    ...allStatistics.filter((s) => s.dimension !== 'bairro'),
    ...buildBairroStatsFromIncidents(),
  ];
  const rebuiltStats = buildFinalizedStatistics(
    incidents,
    preservedStatsWithBairros
  ).map((s, idx) => ({
    id: -(idx + 1),
    reportId: report.id,
    dimension: s.dimension,
    groupName: s.groupName,
    label: s.label,
    count: s.count,
    secondaryCount: s.secondaryCount,
  }));

  return {
    report: {
      ...report,
      totalCalls: metrics.totalCalls,
      totalOccurrences: metrics.totalOccurrences,
      totalWithDispatch: metrics.totalWithDispatch,
      totalWithoutDispatch: metrics.totalWithoutDispatch,
      totalUnitsDispatched: metrics.totalUnitsDispatched,
      totalFlagrantes: metrics.totalFlagrantes,
      avgResponseMinutes: metrics.avgResponseMinutes,
    },
    incidents,
    vehicles,
    statistics: rebuiltStats,
  };
}

export async function getReportDetailById(reportId: number) {
  try {
    const [report] = await db
      .select()
      .from(policeReports)
      .where(eq(policeReports.id, reportId))
      .limit(1);

    if (!report) return null;
    return await hydrateReportDetail(report);
  } catch (error) {
    console.error('Database error in getReportDetailById:', error);
    throw new Error('Não foi possível carregar os detalhes do relatório.', {
      cause: error,
    });
  }
}

export async function getReportDetailForUser(reportId: number, userId: number) {
  try {
    const [report] = await db
      .select()
      .from(policeReports)
      .where(and(eq(policeReports.id, reportId), eq(policeReports.userId, userId)))
      .limit(1);

    if (!report) return null;
    return await hydrateReportDetail(report);
  } catch (error) {
    console.error('Database error in getReportDetailForUser:', error);
    throw new Error('Não foi possível carregar os detalhes do relatório.', {
      cause: error,
    });
  }
}

/**
 * Consolidates (accumulates) all imported institutional reports into a single unified view,
 * filtering strictly by Situação: Finalizado + Naturezas Finais and deduplicating overlapping
 * protocols across reports (newest import takes precedence).
 */
export async function getConsolidatedReportDetail() {
  try {
    const reports = await db
      .select()
      .from(policeReports)
      .orderBy(desc(policeReports.createdAt));

    if (reports.length === 0) return null;

    const reportIds = reports.map((r) => r.id);
    const reportRank = new Map<number, number>(reports.map((r, idx) => [r.id, idx]));

    const [allIncidents, allVehicles, allStatistics] = await Promise.all([
      db
        .select()
        .from(reportIncidents)
        .where(inArray(reportIncidents.reportId, reportIds)),
      db
        .select()
        .from(reportVehicles)
        .where(inArray(reportVehicles.reportId, reportIds)),
      db
        .select()
        .from(reportStatistics)
        .where(inArray(reportStatistics.reportId, reportIds)),
    ]);

    const countableIncidents = allIncidents
      .filter((inc) => isCountableIncident(inc))
      .sort((a, b) => {
        const rankDiff = (reportRank.get(a.reportId) ?? 9999) - (reportRank.get(b.reportId) ?? 9999);
        if (rankDiff !== 0) return rankDiff;
        const seqDiff = a.sequenceNumber - b.sequenceNumber;
        if (seqDiff !== 0) return seqDiff;
        return b.id - a.id;
      });

    const deduplicatedIncidents = deduplicateIncidentsByProtocol(countableIncidents).sort(
      (a, b) => {
        const keyA = parseIncidentDateKey(a) ?? '';
        const keyB = parseIncidentDateKey(b) ?? '';
        if (keyA !== keyB) return keyB.localeCompare(keyA);
        const hourA = a.triggerHour ?? -1;
        const hourB = b.triggerHour ?? -1;
        if (hourA !== hourB) return hourB - hourA;
        return a.sequenceNumber - b.sequenceNumber;
      }
    );

    const retainedReportProtocols = new Set<string>();
    for (const inc of deduplicatedIncidents) {
      const proto = (inc.protocol || '').trim().toLowerCase();
      if (proto) {
        retainedReportProtocols.add(`${inc.reportId}:${proto}`);
      }
    }

    const vehicles = allVehicles.filter((v) => {
      const proto = (v.incidentProtocol || '').trim().toLowerCase();
      return proto ? retainedReportProtocols.has(`${v.reportId}:${proto}`) : false;
    });

    // Sum operator rankings across reports
    const preservedMap = new Map<
      string,
      { dimension: string; groupName: string | null; label: string; count: number; secondaryCount: number }
    >();
    for (const s of allStatistics) {
      if (
        s.dimension === 'operador_atendimento' ||
        s.dimension === 'operador_despacho'
      ) {
        const key = `${s.dimension}::${s.label.trim().toLowerCase()}`;
        const prev = preservedMap.get(key);
        if (prev) {
          prev.count += s.count;
          prev.secondaryCount += s.secondaryCount;
        } else {
          preservedMap.set(key, {
            dimension: s.dimension,
            groupName: s.groupName,
            label: s.label.trim(),
            count: s.count,
            secondaryCount: s.secondaryCount,
          });
        }
      }
    }

    // Recompute bairro counts directly from deduplicated finalized incidents (no double-counting)
    const bairroCounts = new Map<string, number>();
    for (const inc of deduplicatedIncidents) {
      const bairro = resolveIncidentNeighborhood(inc, allStatistics);
      if (bairro) {
        bairroCounts.set(bairro, (bairroCounts.get(bairro) ?? 0) + 1);
      }
    }
    bairroCounts.forEach((count, label) => {
      preservedMap.set(`bairro::${label.toLowerCase()}`, {
        dimension: 'bairro',
        groupName: null,
        label,
        count,
        secondaryCount: 0,
      });
    });

    const rebuiltStats = buildFinalizedStatistics(
      deduplicatedIncidents,
      Array.from(preservedMap.values())
    ).map((s, idx) => ({
      id: -(idx + 1),
      reportId: 0,
      dimension: s.dimension,
      groupName: s.groupName,
      label: s.label,
      count: s.count,
      secondaryCount: s.secondaryCount,
    }));

    const metrics = computeFinalizedSummaryMetrics(deduplicatedIncidents);
    const bounds = getDateBoundsFromIncidents(deduplicatedIncidents);
    const latestReport = reports[0];
    const oldestReport = reports[reports.length - 1];

    const periodStart = bounds.minDateKey
      ? formatDateKeyBr(bounds.minDateKey)
      : oldestReport.periodStart;
    const periodEnd = bounds.maxDateKey
      ? formatDateKeyBr(bounds.maxDateKey)
      : latestReport.periodEnd;

    const totalPages = reports.reduce((acc, r) => acc + (r.totalPages || 0), 0);
    const title = `Base Consolidada · ${reports.length} ${
      reports.length === 1 ? 'relatório' : 'relatórios'
    }`;

    let aiSummary = latestReport.aiSummary;
    let aiKeyInsights = latestReport.aiKeyInsights;
    let aiCriticalHighlights = latestReport.aiCriticalHighlights;
    let aiRecommendations = latestReport.aiRecommendations;
    let aiModelUsed = latestReport.aiModelUsed;

    if (reports.length > 1 || !aiSummary) {
      const severityRank: Record<string, number> = {
        critica: 0,
        alta: 1,
        media: 2,
        baixa: 3,
      };
      const localAnalysis = await analyzePoliceReportWithNemotron(
        {
          title,
          periodStart,
          periodEnd,
          ccoName: latestReport.ccoName || 'CIOSP',
          totalCalls: metrics.totalCalls,
          totalOccurrences: metrics.totalOccurrences,
          totalWithDispatch: metrics.totalWithDispatch,
          totalWithoutDispatch: metrics.totalWithoutDispatch,
          totalUnitsDispatched: metrics.totalUnitsDispatched,
          totalFlagrantes: metrics.totalFlagrantes,
          avgResponseMinutes: metrics.avgResponseMinutes,
          topNatures: rebuiltStats
            .filter((s) => s.dimension === 'natureza_final')
            .sort((a, b) => b.count - a.count)
            .map((s) => ({ label: s.label, count: s.count })),
          topNeighborhoods: rebuiltStats
            .filter((s) => s.dimension === 'bairro')
            .sort((a, b) => b.count - a.count)
            .map((s) => ({ label: s.label, count: s.count })),
          battalionDispatch: rebuiltStats
            .filter((s) => s.dimension === 'empenhos_batalhao')
            .map((s) => ({
              label: s.label,
              withDispatch: s.count,
              withoutDispatch: s.secondaryCount,
            })),
          criticalIncidents: [...deduplicatedIncidents]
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
        },
        { allowExternalAi: false }
      );
      aiSummary = localAnalysis.aiSummary;
      aiKeyInsights = localAnalysis.aiKeyInsights;
      aiCriticalHighlights = localAnalysis.aiCriticalHighlights;
      aiRecommendations = localAnalysis.aiRecommendations;
      aiModelUsed = localAnalysis.aiModelUsed;
    }

    return {
      report: {
        ...latestReport,
        id: 0,
        fileName: `${reports.length} relatórios consolidados`,
        title,
        periodStart,
        periodEnd,
        totalPages,
        totalCalls: metrics.totalCalls,
        totalOccurrences: metrics.totalOccurrences,
        totalWithDispatch: metrics.totalWithDispatch,
        totalWithoutDispatch: metrics.totalWithoutDispatch,
        totalUnitsDispatched: metrics.totalUnitsDispatched,
        totalFlagrantes: metrics.totalFlagrantes,
        avgResponseMinutes: metrics.avgResponseMinutes,
        aiSummary,
        aiKeyInsights,
        aiCriticalHighlights,
        aiRecommendations,
        aiModelUsed,
      },
      incidents: deduplicatedIncidents,
      vehicles,
      statistics: rebuiltStats,
    };
  } catch (error) {
    console.error('Database error in getConsolidatedReportDetail:', error);
    throw new Error('Não foi possível consolidar os relatórios da base.', {
      cause: error,
    });
  }
}

export async function createFullReport(payload: CreateReportPayload) {
  try {
    return await db.transaction(async (tx) => {
      const [insertedReport] = await tx
        .insert(policeReports)
        .values({
          userId: payload.userId,
          fileName: payload.fileName,
          title: payload.title,
          searchScope: payload.searchScope,
          periodStart: payload.periodStart,
          periodEnd: payload.periodEnd,
          issuedBy: payload.issuedBy,
          issuedAt: payload.issuedAt,
          ccoName: payload.ccoName,
          rcapName: payload.rcapName,
          totalPages: payload.totalPages,
          totalCalls: payload.totalCalls,
          totalOccurrences: payload.totalOccurrences,
          totalWithDispatch: payload.totalWithDispatch,
          totalWithoutDispatch: payload.totalWithoutDispatch,
          totalUnitsDispatched: payload.totalUnitsDispatched,
          totalFlagrantes: payload.totalFlagrantes,
          avgResponseMinutes: payload.avgResponseMinutes,
          rawFilters: payload.rawFilters,
          aiSummary: payload.aiSummary,
          aiKeyInsights: payload.aiKeyInsights,
          aiCriticalHighlights: payload.aiCriticalHighlights,
          aiRecommendations: payload.aiRecommendations,
          aiModelUsed: payload.aiModelUsed,
          aiGeneratedAt: payload.aiSummary ? new Date() : null,
        })
        .returning();

      const reportId = insertedReport.id;

      if (payload.incidents.length > 0) {
        const chunkSize = 50;
        for (let i = 0; i < payload.incidents.length; i += chunkSize) {
          const chunk = payload.incidents.slice(i, i + chunkSize).map((inc) => ({
            ...inc,
            reportId,
          }));
          await tx.insert(reportIncidents).values(chunk);
        }
      }

      if (payload.vehicles.length > 0) {
        const vehicleChunkSize = 100;
        for (let i = 0; i < payload.vehicles.length; i += vehicleChunkSize) {
          const chunk = payload.vehicles.slice(i, i + vehicleChunkSize).map((v) => ({
            ...v,
            reportId,
          }));
          await tx.insert(reportVehicles).values(chunk);
        }
      }

      if (payload.statistics.length > 0) {
        const chunkSize = 80;
        for (let i = 0; i < payload.statistics.length; i += chunkSize) {
          const chunk = payload.statistics.slice(i, i + chunkSize).map((stat) => ({
            ...stat,
            reportId,
          }));
          await tx.insert(reportStatistics).values(chunk);
        }
      }

      return insertedReport;
    });
  } catch (error) {
    console.error('Database error in createFullReport:', error);
    throw new Error('Erro ao salvar o relatório analisado no banco de dados.', {
      cause: error,
    });
  }
}

export async function updateReportAiAnalysisById(
  reportId: number,
  data: {
    aiSummary: string;
    aiKeyInsights: string[];
    aiCriticalHighlights: CriticalHighlight[];
    aiRecommendations: AiRecommendation[];
    aiModelUsed: string;
  }
) {
  try {
    const [updated] = await db
      .update(policeReports)
      .set({
        aiSummary: data.aiSummary,
        aiKeyInsights: data.aiKeyInsights,
        aiCriticalHighlights: data.aiCriticalHighlights,
        aiRecommendations: data.aiRecommendations,
        aiModelUsed: data.aiModelUsed,
        aiGeneratedAt: new Date(),
      })
      .where(eq(policeReports.id, reportId))
      .returning();

    return updated || null;
  } catch (error) {
    console.error('Database error in updateReportAiAnalysisById:', error);
    throw new Error('Erro ao atualizar análise de IA do relatório.', {
      cause: error,
    });
  }
}

export async function deleteReportByScope(
  reportId: number,
  actor: { userId: number; role: 'ADMINISTRADOR' | 'ANALISTA' | 'CONSULTA' }
): Promise<'deleted' | 'not_found' | 'forbidden'> {
  try {
    const [existing] = await db
      .select({ id: policeReports.id, userId: policeReports.userId })
      .from(policeReports)
      .where(eq(policeReports.id, reportId))
      .limit(1);

    if (!existing) {
      return 'not_found';
    }

    if (actor.role !== 'ADMINISTRADOR') {
      if (actor.role !== 'ANALISTA' || existing.userId !== actor.userId) {
        return 'forbidden';
      }
    }

    const deleted = await db
      .delete(policeReports)
      .where(eq(policeReports.id, reportId))
      .returning({ id: policeReports.id });

    return deleted.length > 0 ? 'deleted' : 'not_found';
  } catch (error) {
    console.error('Database error in deleteReportByScope:', error);
    throw new Error('Erro ao excluir relatório.', { cause: error });
  }
}

export async function listTasksByUser(userId: number) {
  try {
    return await db
      .select()
      .from(productivityTasks)
      .where(eq(productivityTasks.userId, userId))
      .orderBy(desc(productivityTasks.createdAt));
  } catch (error) {
    console.error('Database error in listTasksByUser:', error);
    throw new Error('Erro ao carregar tarefas de produtividade.', { cause: error });
  }
}

export async function createTaskForUser(
  data: Omit<typeof productivityTasks.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>
) {
  try {
    const [task] = await db
      .insert(productivityTasks)
      .values({
        ...data,
        completedAt: data.status === 'concluida' ? new Date() : null,
        updatedAt: new Date(),
      })
      .returning();
    return task;
  } catch (error) {
    console.error('Database error in createTaskForUser:', error);
    throw new Error('Erro ao criar tarefa.', { cause: error });
  }
}

export async function createBatchTasksForUser(
  tasks: Array<
    Omit<typeof productivityTasks.$inferInsert, 'id' | 'createdAt' | 'updatedAt'>
  >
) {
  try {
    if (tasks.length === 0) return [];
    return await db
      .insert(productivityTasks)
      .values(
        tasks.map((t) => ({
          ...t,
          completedAt: t.status === 'concluida' ? new Date() : null,
          updatedAt: new Date(),
        }))
      )
      .returning();
  } catch (error) {
    console.error('Database error in createBatchTasksForUser:', error);
    throw new Error('Erro ao criar tarefas em lote.', { cause: error });
  }
}

export async function updateTaskForUser(
  taskId: number,
  userId: number,
  updates: Partial<{
    title: string;
    description: string | null;
    status: string;
    priority: string;
    category: string;
    battalion: string | null;
    assignee: string | null;
    dueDate: string | null;
    incidentProtocol: string | null;
  }>
) {
  try {
    const completedAt =
      updates.status === 'concluida'
        ? new Date()
        : updates.status !== undefined
          ? null
          : undefined;

    const [updated] = await db
      .update(productivityTasks)
      .set({
        ...updates,
        ...(completedAt !== undefined ? { completedAt } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(eq(productivityTasks.id, taskId), eq(productivityTasks.userId, userId))
      )
      .returning();

    return updated || null;
  } catch (error) {
    console.error('Database error in updateTaskForUser:', error);
    throw new Error('Erro ao atualizar tarefa.', { cause: error });
  }
}

export async function deleteTaskForUser(taskId: number, userId: number) {
  try {
    const deleted = await db
      .delete(productivityTasks)
      .where(
        and(eq(productivityTasks.id, taskId), eq(productivityTasks.userId, userId))
      )
      .returning({ id: productivityTasks.id });

    return deleted.length > 0;
  } catch (error) {
    console.error('Database error in deleteTaskForUser:', error);
    throw new Error('Erro ao excluir tarefa.', { cause: error });
  }
}
