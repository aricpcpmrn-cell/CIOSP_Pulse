import { and, desc, eq } from 'drizzle-orm';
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

export async function listReportsByUser(userId: number) {
  try {
    return await db
      .select()
      .from(policeReports)
      .where(eq(policeReports.userId, userId))
      .orderBy(desc(policeReports.createdAt));
  } catch (error) {
    console.error('Database error in listReportsByUser:', error);
    throw new Error('Não foi possível carregar os relatórios.', { cause: error });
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

    const [incidents, vehicles, statistics] = await Promise.all([
      db
        .select()
        .from(reportIncidents)
        .where(eq(reportIncidents.reportId, reportId))
        .orderBy(reportIncidents.sequenceNumber),
      db
        .select()
        .from(reportVehicles)
        .where(eq(reportVehicles.reportId, reportId)),
      db
        .select()
        .from(reportStatistics)
        .where(eq(reportStatistics.reportId, reportId)),
    ]);

    return {
      report,
      incidents,
      vehicles,
      statistics,
    };
  } catch (error) {
    console.error('Database error in getReportDetailForUser:', error);
    throw new Error('Não foi possível carregar os detalhes do relatório.', {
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

export async function updateReportAiAnalysis(
  reportId: number,
  userId: number,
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
      .where(and(eq(policeReports.id, reportId), eq(policeReports.userId, userId)))
      .returning();

    return updated || null;
  } catch (error) {
    console.error('Database error in updateReportAiAnalysis:', error);
    throw new Error('Erro ao atualizar análise de IA do relatório.', {
      cause: error,
    });
  }
}

export async function deleteReportForUser(reportId: number, userId: number) {
  try {
    const deleted = await db
      .delete(policeReports)
      .where(and(eq(policeReports.id, reportId), eq(policeReports.userId, userId)))
      .returning({ id: policeReports.id });

    return deleted.length > 0;
  } catch (error) {
    console.error('Database error in deleteReportForUser:', error);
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
