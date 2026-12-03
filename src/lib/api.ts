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

function buildNonJsonHttpErrorMessage(status: number, rawBody: string): string {
  const trimmed = rawBody.trim().toLowerCase();
  const isHtml = trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<');

  if (status === 413) {
    return 'O arquivo enviado excede o limite aceito pelo servidor (4,5 MB em ambiente Vercel serverless ou 25 MB no servidor local). Reduza o tamanho do arquivo ou divida o relatório em períodos menores.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return 'O servidor demorou para responder ou está reiniciando. Aguarde alguns segundos e tente novamente.';
  }
  if (isHtml) {
    return 'A resposta da API retornou uma página HTML em vez de dados JSON. Recarregue a página e tente importar novamente.';
  }
  return `Erro HTTP ${status}`;
}

async function authFetch<T>(
  url: string,
  getToken: () => Promise<string>,
  options: RequestInit = {}
): Promise<T> {
  const token = await getToken();
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const isBinaryOrForm =
    options.body instanceof FormData ||
    options.body instanceof Blob ||
    options.body instanceof ArrayBuffer ||
    ArrayBuffer.isView(options.body);

  if (options.body && !isBinaryOrForm && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...options,
    headers,
  });

  const rawText = await res.text();
  let parsedJson: unknown = null;
  let isValidJson = false;

  if (rawText.trim().length > 0) {
    try {
      parsedJson = JSON.parse(rawText);
      isValidJson = true;
    } catch {
      isValidJson = false;
    }
  }

  if (!res.ok) {
    if (isValidJson && parsedJson && typeof parsedJson === 'object') {
      const errBody = parsedJson as { error?: string; code?: string };
      throw new ApiHttpError(
        res.status,
        errBody.error || `Erro HTTP ${res.status}`,
        errBody.code
      );
    }
    throw new ApiHttpError(
      res.status,
      buildNonJsonHttpErrorMessage(res.status, rawText),
      res.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'NON_JSON_HTTP_ERROR'
    );
  }

  if (!rawText.trim()) {
    return {} as T;
  }

  if (!isValidJson) {
    throw new ApiHttpError(
      res.status,
      buildNonJsonHttpErrorMessage(res.status, rawText),
      'NON_JSON_RESPONSE'
    );
  }

  return parsedJson as T;
}

async function tryGzipCompressFile(
  file: File
): Promise<{ blob: Blob; encoding: 'gzip' | 'identity' }> {
  if (typeof CompressionStream === 'undefined') {
    return { blob: file, encoding: 'identity' };
  }
  try {
    const compressedStream = file.stream().pipeThrough(new CompressionStream('gzip'));
    const compressedBlob = await new Response(compressedStream).blob();
    if (compressedBlob.size > 0 && compressedBlob.size < file.size) {
      return { blob: compressedBlob, encoding: 'gzip' };
    }
  } catch {
    // Fallback to uncompressed upload if browser CompressionStream fails
  }
  return { blob: file, encoding: 'identity' };
}

async function uploadReportRaw(
  file: File,
  getToken: () => Promise<string>,
  allowExternalAi: boolean
): Promise<ReportDetail> {
  const { blob, encoding } = await tryGzipCompressFile(file);
  return authFetch<ReportDetail>('/api/reports/upload-raw', getToken, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
      'X-File-Encoding': encoding,
      'X-Allow-External-Ai': allowExternalAi ? 'true' : 'false',
    },
    body: blob,
  });
}

export const api = {
  getMe: (getToken: () => Promise<string>) =>
    authFetch<MeResponse>('/api/me', getToken),

  listReports: (getToken: () => Promise<string>) =>
    authFetch<{ reports: PoliceReportSummary[] }>('/api/reports', getToken),

  getConsolidatedReport: (getToken: () => Promise<string>) =>
    authFetch<ReportDetail>('/api/reports/consolidated', getToken),

  getReport: (id: number, getToken: () => Promise<string>) =>
    authFetch<ReportDetail>(`/api/reports/${id}`, getToken),

  uploadReport: async (
    file: File,
    getToken: () => Promise<string>,
    allowExternalAi = false
  ): Promise<ReportDetail> => {
    // For larger files (> 3.5 MB), prefer compressed raw binary upload to stay within serverless payload limits
    if (file.size > 3.5 * 1024 * 1024) {
      return uploadReportRaw(file, getToken, allowExternalAi);
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('allowExternalAi', allowExternalAi ? 'true' : 'false');

    try {
      return await authFetch<ReportDetail>('/api/reports/upload', getToken, {
        method: 'POST',
        body: formData,
      });
    } catch (err: unknown) {
      if (
        err instanceof ApiHttpError &&
        (err.code === 'NON_JSON_RESPONSE' ||
          err.code === 'NON_JSON_HTTP_ERROR' ||
          err.status === 413)
      ) {
        return uploadReportRaw(file, getToken, allowExternalAi);
      }
      throw err;
    }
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
    payload: {
      format: 'pdf' | 'print';
      fileName?: string;
      crimeTypes?: string[];
      startDate?: string;
      endDate?: string;
    },
    getToken: () => Promise<string>
  ) =>
    authFetch<{ authorized: boolean }>(
      id === 0
        ? '/api/reports/consolidated/audit-export'
        : `/api/reports/${id}/audit-export`,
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
    payload: {
      lat: number;
      lng: number;
      radiusMeters: number;
      startDate?: string;
      endDate?: string;
    },
    getToken: () => Promise<string>
  ) =>
    authFetch<SpatialRadiusQueryResult>(
      reportId === 0
        ? '/api/reports/consolidated/spatial-query'
        : `/api/reports/${reportId}/spatial-query`,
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
