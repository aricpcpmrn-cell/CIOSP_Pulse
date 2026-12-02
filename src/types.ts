export type AccessRole = 'ADMINISTRADOR' | 'ANALISTA' | 'CONSULTA';
export type UserStatus = 'PENDENTE' | 'ATIVO' | 'INATIVO' | 'BLOQUEADO';

export interface UserProfile {
  id: string;
  nomeCompleto: string;
  cpf: string | null;
  email: string;
  matriculaFuncional: string | null;
  postoGraduacao: string | null;
  unidadeLotacao: string | null;
  perfilAcesso: AccessRole;
  status: UserStatus;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
  ultimoAcesso: string | null;
  createdBy: string | null;
  sessionRevokedAt: string | null;
}

export interface UserPermissions {
  canImport: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
  canManageUsers: boolean;
  canViewAudit: boolean;
  canViewDatabase: boolean;
}

export interface AuditLogEntry {
  id: number;
  actorProfileId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface CriticalHighlight {
  protocol: string;
  title: string;
  battalion: string;
  impact: string;
}

export interface AiRecommendation {
  title: string;
  description: string;
  priority: 'critica' | 'alta' | 'media' | 'baixa';
  category: string;
  battalion?: string;
}

export interface PoliceReportSummary {
  id: number;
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
  aiSummary: string | null;
  aiKeyInsights: string[] | null;
  aiCriticalHighlights: CriticalHighlight[] | null;
  aiRecommendations: AiRecommendation[] | null;
  aiModelUsed: string | null;
  aiGeneratedAt: string | null;
  rawFilters: string[] | null;
  createdAt: string;
}

export interface ReportIncident {
  id: number;
  reportId: number;
  sequenceNumber: number;
  protocol: string;
  initialNature: string;
  finalGroup: string | null;
  finalNature: string | null;
  callerName: string | null;
  callerPhone: string | null;
  status: string | null;
  triggeredAt: string | null;
  occurrenceAt: string | null;
  finishedAt: string | null;
  triggerHour: number | null;
  durationMinutes: number | null;
  dispatchDelayMinutes: number | null;
  address: string | null;
  locationType: string | null;
  latitude: number | null;
  longitude: number | null;
  agency: string | null;
  battalion: string | null;
  dispatchedUnits: string[] | null;
  wasDispatched: boolean;
  finalizationCategory: string | null;
  finalizationReason: string | null;
  finalizationDescription: string | null;
  narrative: string | null;
  fieldReport: string | null;
  severity: 'critica' | 'alta' | 'media' | 'baixa';
  linkedMainProtocol: string | null;
  isFlagrante: boolean;
}

export interface ReportVehicle {
  id: number;
  reportId: number;
  incidentProtocol: string;
  plate: string;
  brandModel: string | null;
  color: string | null;
  involvement: string | null;
}

export interface ReportStatistic {
  id: number;
  reportId: number;
  dimension: string;
  groupName: string | null;
  label: string;
  count: number;
  secondaryCount: number;
}

export interface ReportDetail {
  report: PoliceReportSummary;
  incidents: ReportIncident[];
  vehicles: ReportVehicle[];
  statistics: ReportStatistic[];
}

export type TaskStatus = 'pendente' | 'em_andamento' | 'revisao' | 'concluida';
export type TaskPriority = 'critica' | 'alta' | 'media' | 'baixa';

export interface ProductivityTask {
  id: number;
  userId: number;
  reportId: number | null;
  incidentProtocol: string | null;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  category: string;
  battalion: string | null;
  assignee: string | null;
  dueDate: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiConfigInfo {
  provider: string;
  model: string;
  configured: boolean;
  authorized: boolean;
}
