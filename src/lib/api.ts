import {
  AiConfigInfo,
  PoliceReportSummary,
  ProductivityTask,
  ReportDetail,
  TaskPriority,
  TaskStatus,
} from '../types.ts';

export interface SpatialRadiusIncident {
  id: number;
  protocol: string;
  initialNature: string;
  finalNature: string | null;
  severity: string;
  battalion: string | null;
  address: string | null;
  triggeredAt: string | null;
  latitude: number;
  longitude: number;
  isFlagrante: boolean;
  distanceMeters: number;
}

export interface SpatialRadiusQueryResult {
  engine: 'postgis' | 'haversine';
  center: { lat: number; lng: number };
  radiusMeters: number;
  totalCount: number;
  criticalCount: number;
  incidents: SpatialRadiusIncident[];
}

async function authFetch<T>(
  url: string,
  getToken: () => Promise<string>,
  options: RequestInit = {}
): Promise<T> {
  const token = await getToken();
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);

  if (options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let errorMsg = `Erro HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) errorMsg = errBody.error;
    } catch {
      // keep default status message
    }
    throw new Error(errorMsg);
  }

  return res.json() as Promise<T>;
}

export const api = {
  getMe: (getToken: () => Promise<string>) =>
    authFetch<{
      user: { id: number; email: string; displayName: string | null };
      aiConfig: AiConfigInfo;
    }>('/api/me', getToken),

  listReports: (getToken: () => Promise<string>) =>
    authFetch<{ reports: PoliceReportSummary[] }>('/api/reports', getToken),

  getReport: (id: number, getToken: () => Promise<string>) =>
    authFetch<ReportDetail>(`/api/reports/${id}`, getToken),

  uploadReport: (file: File, getToken: () => Promise<string>) => {
    const formData = new FormData();
    formData.append('file', file);
    return authFetch<ReportDetail>('/api/reports/upload', getToken, {
      method: 'POST',
      body: formData,
    });
  },

  importSampleReport: (getToken: () => Promise<string>) =>
    authFetch<ReportDetail>('/api/reports/import-sample', getToken, {
      method: 'POST',
    }),

  reanalyzeReport: (id: number, getToken: () => Promise<string>) =>
    authFetch<{ report: PoliceReportSummary }>(
      `/api/reports/${id}/reanalyze`,
      getToken,
      { method: 'POST' }
    ),

  deleteReport: (id: number, getToken: () => Promise<string>) =>
    authFetch<{ deleted: boolean }>(`/api/reports/${id}`, getToken, {
      method: 'DELETE',
    }),

  querySpatialRadius: (
    reportId: number,
    payload: { lat: number; lng: number; radiusMeters: number },
    getToken: () => Promise<string>
  ) =>
    authFetch<SpatialRadiusQueryResult>(
      `/api/reports/${reportId}/spatial-query`,
      getToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  listTasks: (getToken: () => Promise<string>) =>
    authFetch<{ tasks: ProductivityTask[] }>('/api/tasks', getToken),

  createTask: (
    payload: {
      title: string;
      description?: string | null;
      status?: TaskStatus;
      priority?: TaskPriority;
      category?: string;
      battalion?: string | null;
      assignee?: string | null;
      dueDate?: string | null;
      reportId?: number | null;
      incidentProtocol?: string | null;
    },
    getToken: () => Promise<string>
  ) =>
    authFetch<{ task: ProductivityTask }>('/api/tasks', getToken, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createBatchTasks: (
    tasks: Array<{
      title: string;
      description?: string | null;
      status?: TaskStatus;
      priority?: TaskPriority;
      category?: string;
      battalion?: string | null;
      assignee?: string | null;
      dueDate?: string | null;
      reportId?: number | null;
      incidentProtocol?: string | null;
    }>,
    getToken: () => Promise<string>
  ) =>
    authFetch<{ tasks: ProductivityTask[] }>('/api/tasks/batch', getToken, {
      method: 'POST',
      body: JSON.stringify({ tasks }),
    }),

  updateTask: (
    id: number,
    updates: Partial<{
      title: string;
      description: string | null;
      status: TaskStatus;
      priority: TaskPriority;
      category: string;
      battalion: string | null;
      assignee: string | null;
      dueDate: string | null;
    }>,
    getToken: () => Promise<string>
  ) =>
    authFetch<{ task: ProductivityTask }>(`/api/tasks/${id}`, getToken, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    }),

  deleteTask: (id: number, getToken: () => Promise<string>) =>
    authFetch<{ deleted: boolean }>(`/api/tasks/${id}`, getToken, {
      method: 'DELETE',
    }),

  getSchemaSql: (getToken: () => Promise<string>) =>
    authFetch<{ sql: string }>('/api/schema-sql', getToken),
};
