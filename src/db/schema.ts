import { relations } from 'drizzle-orm';
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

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

export const profiles = pgTable('profiles', {
  id: uuid('id').primaryKey(),
  nomeCompleto: text('nome_completo').notNull(),
  cpf: text('cpf').unique(),
  email: text('email').notNull().unique(),
  matriculaFuncional: text('matricula_funcional'),
  postoGraduacao: text('posto_graduacao'),
  unidadeLotacao: text('unidade_lotacao'),
  perfilAcesso: text('perfil_acesso').notNull().default('CONSULTA'),
  status: text('status').notNull().default('PENDENTE'),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  ultimoAcesso: timestamp('ultimo_acesso', { withTimezone: true }),
  createdBy: uuid('created_by'),
  sessionRevokedAt: timestamp('session_revoked_at', { withTimezone: true }),
});

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorProfileId: uuid('actor_profile_id'),
  actorEmail: text('actor_email'),
  actorRole: text('actor_role'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  details: jsonb('details').$type<Record<string, unknown>>(),
  ipAddress: text('ip_address'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const legacyUidMigrations = pgTable('legacy_uid_migrations', {
  id: serial('id').primaryKey(),
  legacyUid: text('legacy_uid').notNull().unique(),
  supabaseUid: uuid('supabase_uid').notNull(),
  migratedBy: uuid('migrated_by').notNull(),
  notes: text('notes'),
  migratedAt: timestamp('migrated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const authLocalCredentials = pgTable('auth_local_credentials', {
  profileId: uuid('profile_id').primaryKey(),
  passwordHash: text('password_hash').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  photoUrl: text('photo_url'),
  role: text('role').notNull().default('CONSULTA'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const policeReports = pgTable('police_reports', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  fileName: text('file_name').notNull(),
  title: text('title').notNull(),
  searchScope: text('search_scope'),
  periodStart: text('period_start'),
  periodEnd: text('period_end'),
  issuedBy: text('issued_by'),
  issuedAt: text('issued_at'),
  ccoName: text('cco_name'),
  rcapName: text('rcap_name'),
  totalPages: integer('total_pages').notNull().default(0),
  totalCalls: integer('total_calls').notNull().default(0),
  totalOccurrences: integer('total_occurrences').notNull().default(0),
  totalWithDispatch: integer('total_with_dispatch').notNull().default(0),
  totalWithoutDispatch: integer('total_without_dispatch').notNull().default(0),
  totalUnitsDispatched: integer('total_units_dispatched').notNull().default(0),
  totalFlagrantes: integer('total_flagrantes').notNull().default(0),
  avgResponseMinutes: real('avg_response_minutes'),
  aiSummary: text('ai_summary'),
  aiKeyInsights: jsonb('ai_key_insights').$type<string[]>(),
  aiCriticalHighlights: jsonb('ai_critical_highlights').$type<CriticalHighlight[]>(),
  aiRecommendations: jsonb('ai_recommendations').$type<AiRecommendation[]>(),
  aiModelUsed: text('ai_model_used'),
  aiGeneratedAt: timestamp('ai_generated_at'),
  rawFilters: jsonb('raw_filters').$type<string[]>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const reportIncidents = pgTable('report_incidents', {
  id: serial('id').primaryKey(),
  reportId: integer('report_id')
    .references(() => policeReports.id, { onDelete: 'cascade' })
    .notNull(),
  sequenceNumber: integer('sequence_number').notNull(),
  protocol: text('protocol').notNull(),
  initialNature: text('initial_nature').notNull(),
  finalGroup: text('final_group'),
  finalNature: text('final_nature'),
  callerName: text('caller_name'),
  callerPhone: text('caller_phone'),
  status: text('status'),
  triggeredAt: text('triggered_at'),
  occurrenceAt: text('occurrence_at'),
  finishedAt: text('finished_at'),
  triggerHour: integer('trigger_hour'),
  durationMinutes: integer('duration_minutes'),
  dispatchDelayMinutes: integer('dispatch_delay_minutes'),
  address: text('address'),
  locationType: text('location_type'),
  latitude: real('latitude'),
  longitude: real('longitude'),
  agency: text('agency'),
  battalion: text('battalion'),
  dispatchedUnits: jsonb('dispatched_units').$type<string[]>(),
  wasDispatched: boolean('was_dispatched').notNull().default(false),
  finalizationCategory: text('finalization_category'),
  finalizationReason: text('finalization_reason'),
  finalizationDescription: text('finalization_description'),
  narrative: text('narrative'),
  fieldReport: text('field_report'),
  severity: text('severity').notNull().default('media'),
  linkedMainProtocol: text('linked_main_protocol'),
  isFlagrante: boolean('is_flagrante').notNull().default(false),
});

export const reportVehicles = pgTable('report_vehicles', {
  id: serial('id').primaryKey(),
  reportId: integer('report_id')
    .references(() => policeReports.id, { onDelete: 'cascade' })
    .notNull(),
  incidentProtocol: text('incident_protocol').notNull(),
  plate: text('plate').notNull(),
  brandModel: text('brand_model'),
  color: text('color'),
  involvement: text('involvement'),
});

export const reportStatistics = pgTable('report_statistics', {
  id: serial('id').primaryKey(),
  reportId: integer('report_id')
    .references(() => policeReports.id, { onDelete: 'cascade' })
    .notNull(),
  dimension: text('dimension').notNull(),
  groupName: text('group_name'),
  label: text('label').notNull(),
  count: integer('count').notNull().default(0),
  secondaryCount: integer('secondary_count').notNull().default(0),
});

export const productivityTasks = pgTable('productivity_tasks', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  reportId: integer('report_id').references(() => policeReports.id, {
    onDelete: 'set null',
  }),
  incidentProtocol: text('incident_protocol'),
  title: text('title').notNull(),
  description: text('description'),
  status: text('status').notNull().default('pendente'),
  priority: text('priority').notNull().default('media'),
  category: text('category').notNull().default('operacional'),
  battalion: text('battalion'),
  assignee: text('assignee'),
  dueDate: text('due_date'),
  completedAt: timestamp('completed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  reports: many(policeReports),
  tasks: many(productivityTasks),
}));

export const policeReportsRelations = relations(policeReports, ({ one, many }) => ({
  user: one(users, {
    fields: [policeReports.userId],
    references: [users.id],
  }),
  incidents: many(reportIncidents),
  vehicles: many(reportVehicles),
  statistics: many(reportStatistics),
  tasks: many(productivityTasks),
}));

export const reportIncidentsRelations = relations(reportIncidents, ({ one }) => ({
  report: one(policeReports, {
    fields: [reportIncidents.reportId],
    references: [policeReports.id],
  }),
}));

export const reportVehiclesRelations = relations(reportVehicles, ({ one }) => ({
  report: one(policeReports, {
    fields: [reportVehicles.reportId],
    references: [policeReports.id],
  }),
}));

export const reportStatisticsRelations = relations(reportStatistics, ({ one }) => ({
  report: one(policeReports, {
    fields: [reportStatistics.reportId],
    references: [policeReports.id],
  }),
}));

export const productivityTasksRelations = relations(productivityTasks, ({ one }) => ({
  user: one(users, {
    fields: [productivityTasks.userId],
    references: [users.id],
  }),
  report: one(policeReports, {
    fields: [productivityTasks.reportId],
    references: [policeReports.id],
  }),
}));
