import {
  AccessRole,
  AiConfigInfo,
  AuditLogEntry,
  PoliceReportSummary,
  ProductivityTask,
  ReportDetail,
  TaskPriority,
  TaskStatus,
  UserPermissions,
  UserProfile,
  UserStatus,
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

export interface MeResponse {
  user: { id: number; email: string; displayName: string | null };
  profile: UserProfile;
  permissions: UserPermissions;
  aiConfig: AiConfigInfo;
}

export class ApiHttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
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
    let code: string | undefined;
    try {
      const errBody = (await res.json()) as { error?: string; code?: string };
      if (errBody.error) errorMsg = errBody.error;
      if (errBody.code) code = errBody.code;
    } catch {
      // keep default status message
    }
    throw new ApiHttpError(res.status, errorMsg, code);
  }

  return res.json() as Promise<T>;
}

export const api = {
  getMe: (getToken: () => Promise<string>) =>
    authFetch<MeResponse>('/api/me', getToken),

  listReports: (getToken: () => Promise<string>) =>
    authFetch<{ reports: PoliceReportSummary[] }>('/api/reports', getToken),

  getReport: (id: number, getToken: () => Promise<string>) =>
    authFetch<ReportDetail>(`/api/reports/${id}`, getToken),

  uploadReport: (
    file: File,
    getToken: () => Promise<string>,
    allowExternalAi = false
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('allowExternalAi', allowExternalAi ? 'true' : 'false');
    return authFetch<ReportDetail>('/api/reports/upload', getToken, {
      method: 'POST',
      body: formData,
    });
  },

  importSampleReport: (getToken: () => Promise<string>, allowExternalAi = false) =>
    authFetch<ReportDetail>('/api/reports/import-sample', getToken, {
      method: 'POST',
      body: JSON.stringify({ allowExternalAi }),
    }),

  reanalyzeReport: (
    id: number,
    getToken: () => Promise<string>,
    allowExternalAi = false
  ) =>
    authFetch<{ report: PoliceReportSummary }>(
      `/api/reports/${id}/reanalyze`,
      getToken,
      {
        method: 'POST',
        body: JSON.stringify({ allowExternalAi }),
      }
    ),

  auditReportExport: (
    id: number,
    payload: { format: 'pdf' | 'print'; fileName?: string; crimeTypes?: string[] },
    getToken: () => Promise<string>
  ) =>
    authFetch<{ authorized: boolean }>(
      `/api/reports/${id}/audit-export`,
      getToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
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

  completeFirstPassword: (newPassword: string, getToken: () => Promise<string>) =>
    authFetch<{ ok: boolean; profile: UserProfile; message: string }>(
      '/api/auth/complete-first-password',
      getToken,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      }
    ),

  changePassword: (newPassword: string, getToken: () => Promise<string>) =>
    authFetch<{ ok: boolean; message: string }>(
      '/api/auth/change-password',
      getToken,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      }
    ),

  getSchemaSql: (getToken: () => Promise<string>) =>
    authFetch<{ sql: string; migrationSql: string; migration003Sql?: string }>(
      '/api/schema-sql',
      getToken
    ),

  // Admin User Management & Audit Logs (ADMINISTRADOR only)
  listAdminUsers: (
    filters: { search?: string; unidade?: string; perfil?: string; status?: string },
    getToken: () => Promise<string>
  ) => {
    const qs = new URLSearchParams();
    if (filters.search?.trim()) qs.set('search', filters.search.trim());
    if (filters.unidade?.trim()) qs.set('unidade', filters.unidade.trim());
    if (filters.perfil?.trim()) qs.set('perfil', filters.perfil.trim());
    if (filters.status?.trim()) qs.set('status', filters.status.trim());
    const query = qs.toString();
    return authFetch<{
      users: UserProfile[];
      adminProvisioningConfigured: boolean;
    }>(`/api/admin/users${query ? `?${query}` : ''}`, getToken);
  },

  createAdminUser: (
    payload: {
      nomeCompleto: string;
      cpf: string;
      matriculaFuncional: string;
      email?: string;
      postoGraduacao?: string | null;
      unidadeLotacao?: string | null;
      perfilAcesso: AccessRole;
      status: UserStatus;
    },
    getToken: () => Promise<string>
  ) =>
    authFetch<{ user: UserProfile }>(
      '/api/admin/users',
      getToken,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateAdminUser: (
    id: string,
    payload: {
      nomeCompleto?: string;
      cpf?: string;
      matriculaFuncional?: string | null;
      postoGraduacao?: string | null;
      unidadeLotacao?: string | null;
      perfilAcesso?: AccessRole;
      status?: UserStatus;
    },
    getToken: () => Promise<string>
  ) =>
    authFetch<{ user: UserProfile }>(`/api/admin/users/${id}`, getToken, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  resetAdminUserToMatricula: (id: string, getToken: () => Promise<string>) =>
    authFetch<{ ok: boolean; user: UserProfile; message: string }>(
      `/api/admin/users/${id}/reset-to-matricula`,
      getToken,
      { method: 'POST' }
    ),

  sendAdminPasswordReset: (id: string, getToken: () => Promise<string>) =>
    authFetch<{ ok: boolean; message: string }>(
      `/api/admin/users/${id}/send-reset`,
      getToken,
      { method: 'POST' }
    ),

  revokeAdminUserSessions: (id: string, getToken: () => Promise<string>) =>
    authFetch<{ ok: boolean; user: UserProfile; message: string }>(
      `/api/admin/users/${id}/revoke-sessions`,
      getToken,
      { method: 'POST' }
    ),

  listAuditLogs: (
    filters: { action?: string; search?: string; limit?: number },
    getToken: () => Promise<string>
  ) => {
    const qs = new URLSearchParams();
    if (filters.action?.trim()) qs.set('action', filters.action.trim());
    if (filters.search?.trim()) qs.set('search', filters.search.trim());
    if (filters.limit) qs.set('limit', String(filters.limit));
    const query = qs.toString();
    return authFetch<{ logs: AuditLogEntry[] }>(
      `/api/admin/audit-logs${query ? `?${query}` : ''}`,
      getToken
    );
  },
};
