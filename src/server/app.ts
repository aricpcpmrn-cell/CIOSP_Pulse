import express from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { z } from 'zod';
import { fileURLToPath } from 'url';
import { AuthRequest, requireAuth } from '../middleware/auth.ts';
import { getDatabaseRuntimeInfo } from '../db/index.ts';
import { isPostgisAvailable, queryIncidentsWithinRadius } from '../db/spatial.ts';
import {
  createBatchTasksForUser,
  createFullReport,
  createTaskForUser,
  deleteReportForUser,
  deleteTaskForUser,
  getReportDetailForUser,
  listReportsByUser,
  listTasksByUser,
  updateReportAiAnalysis,
  updateTaskForUser,
} from '../db/queries.ts';
import { parseCiospPdf } from '../lib/ciospParser.ts';
import { parseCiospSpreadsheet } from '../lib/spreadsheetParser.ts';
import {
  AnalysisInput,
  analyzePoliceReportWithNemotron,
  resolveOpenRouterModel,
} from '../lib/openrouter.ts';
import { isSupabaseServerConfigured } from '../lib/supabase-server.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const SAMPLE_PDF_FILENAME = 'RelatorioServico_2026-12-01_15-01-28_52fda812.pdf';

function resolveProjectFile(relativeSegments: string[]): string | null {
  const roots = [process.cwd(), PROJECT_ROOT];
  for (const root of roots) {
    const baseDir = path.resolve(root);
    const candidate = path.resolve(baseDir, ...relativeSegments);
    if (
      candidate.startsWith(baseDir + path.sep) &&
      fs.existsSync(candidate)
    ) {
      return candidate;
    }
  }
  return null;
}

const ALLOWED_EXTENSIONS = ['.pdf', '.csv', '.xlsx', '.xls'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const lowerName = file.originalname.toLowerCase();
    const isSupported =
      ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext)) ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'text/csv' ||
      file.mimetype === 'application/vnd.ms-excel' ||
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (!isSupported) {
      cb(new Error('Formatos suportados: PDF (.pdf), CSV (.csv) e Excel (.xlsx, .xls).'));
      return;
    }
    cb(null, true);
  },
});

const createTaskSchema = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(['pendente', 'em_andamento', 'revisao', 'concluida']).default('pendente'),
  priority: z.enum(['critica', 'alta', 'media', 'baixa']).default('media'),
  category: z.string().trim().min(1).max(60).default('operacional'),
  battalion: z.string().trim().max(80).nullable().optional(),
  assignee: z.string().trim().max(120).nullable().optional(),
  dueDate: z.string().trim().max(40).nullable().optional(),
  reportId: z.number().int().positive().nullable().optional(),
  incidentProtocol: z.string().trim().max(80).nullable().optional(),
});

const updateTaskSchema = createTaskSchema.partial();

const batchTasksSchema = z.object({
  tasks: z.array(createTaskSchema).min(1).max(20),
});

const spatialQuerySchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusMeters: z.number().min(100).max(25000).default(1000),
});

function buildAnalysisInputFromParsed(
  parsed: Awaited<ReturnType<typeof parseCiospPdf>>
): AnalysisInput {
  const topNatures = parsed.statistics
    .filter((s) => s.dimension === 'natureza_inicial')
    .sort((a, b) => b.count - a.count)
    .map((s) => ({ label: s.label, count: s.count }));

  const topNeighborhoods = parsed.statistics
    .filter((s) => s.dimension === 'bairro')
    .sort((a, b) => b.count - a.count)
    .map((s) => ({ label: s.label, count: s.count }));

  const battalionDispatch = parsed.statistics
    .filter((s) => s.dimension === 'empenhos_batalhao')
    .map((s) => ({
      label: s.label,
      withDispatch: s.count,
      withoutDispatch: s.secondaryCount,
    }));

  const severityRank: Record<string, number> = {
    critica: 0,
    alta: 1,
    media: 2,
    baixa: 3,
  };

  const criticalIncidents = [...parsed.incidents]
    .sort((a, b) => {
      const diff = (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3);
      if (diff !== 0) return diff;
      return (b.isFlagrante ? 1 : 0) - (a.isFlagrante ? 1 : 0);
    })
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
    }));

  return {
    title: parsed.title,
    periodStart: parsed.periodStart,
    periodEnd: parsed.periodEnd,
    ccoName: parsed.ccoName,
    totalCalls: parsed.totalCalls,
    totalOccurrences: parsed.totalOccurrences,
    totalWithDispatch: parsed.totalWithDispatch,
    totalWithoutDispatch: parsed.totalWithoutDispatch,
    totalUnitsDispatched: parsed.totalUnitsDispatched,
    totalFlagrantes: parsed.totalFlagrantes,
    avgResponseMinutes: parsed.avgResponseMinutes,
    topNatures,
    topNeighborhoods,
    battalionDispatch,
    criticalIncidents,
    vehiclesCount: parsed.vehicles.length,
  };
}

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', async (_req, res) => {
    const postgis = await isPostgisAvailable();
    res.json({
      ok: true,
      database: getDatabaseRuntimeInfo(),
      spatialEngine: postgis ? 'postgis' : 'haversine',
      mapStack: 'leaflet+openstreetmap',
      authProvider: isSupabaseServerConfigured() ? 'supabase' : 'firebase',
    });
  });

  app.get('/api/me', requireAuth, async (req: AuthRequest, res) => {
    const postgis = await isPostgisAvailable();
    res.json({
      user: req.dbUser,
      runtime: {
        ...getDatabaseRuntimeInfo(),
        spatialEngine: postgis ? 'postgis' : 'haversine',
      },
      aiConfig: {
        provider: 'OpenRouter.ai',
        model: resolveOpenRouterModel(process.env.OPENROUTER_MODEL),
        configured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
      },
    });
  });

  app.get('/api/schema-sql', requireAuth, (_req: AuthRequest, res) => {
    try {
      const schemaPath = resolveProjectFile(['supabase', 'schema.sql']);
      const sqlContent = schemaPath ? fs.readFileSync(schemaPath, 'utf-8') : '';
      res.json({ sql: sqlContent });
    } catch (error) {
      console.error('Failed to read schema.sql:', error);
      res.status(500).json({ error: 'Não foi possível ler o script SQL.' });
    }
  });

  // Reports endpoints
  app.get('/api/reports', requireAuth, async (req: AuthRequest, res) => {
    try {
      const reports = await listReportsByUser(req.dbUser!.id);
      res.json({ reports });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao listar relatórios.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/reports/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de relatório inválido.' });
    }
    try {
      const detail = await getReportDetailForUser(id, req.dbUser!.id);
      if (!detail) {
        return res.status(404).json({ error: 'Relatório não encontrado.' });
      }
      res.json(detail);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao buscar relatório.';
      res.status(500).json({ error: message });
    }
  });

  // PostGIS Spatial Radius Analysis (with Haversine fallback when PostGIS is unavailable)
  app.post('/api/reports/:id/spatial-query', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de relatório inválido.' });
    }
    const parsed = spatialQuerySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Parâmetros espaciais inválidos.' });
    }
    try {
      const result = await queryIncidentsWithinRadius({
        userId: req.dbUser!.id,
        reportId: id,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        radiusMeters: parsed.data.radiusMeters,
      });
      if (!result) {
        return res.status(404).json({ error: 'Relatório não encontrado.' });
      }
      res.json(result);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro na consulta espacial.';
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/reports/upload',
    requireAuth,
    (req, res, next) => {
      upload.single('file')(req, res, (err) => {
        if (err) {
          return res.status(400).json({
            error: err instanceof Error ? err.message : 'Falha no upload do arquivo.',
          });
        }
        next();
      });
    },
    async (req: AuthRequest, res) => {
      try {
        if (!req.file || !req.file.buffer) {
          return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
        }

        const safeFileName = path.basename(req.file.originalname || 'relatorio.pdf');
        const lowerName = safeFileName.toLowerCase();
        const isSpreadsheet =
          lowerName.endsWith('.csv') ||
          lowerName.endsWith('.xlsx') ||
          lowerName.endsWith('.xls');

        const parsed = isSpreadsheet
          ? await parseCiospSpreadsheet(req.file.buffer, safeFileName)
          : await parseCiospPdf(req.file.buffer, safeFileName);

        const analysis = await analyzePoliceReportWithNemotron(
          buildAnalysisInputFromParsed(parsed)
        );

        const created = await createFullReport({
          userId: req.dbUser!.id,
          fileName: safeFileName,
          ...parsed,
          ...analysis,
        });

        const detail = await getReportDetailForUser(created.id, req.dbUser!.id);
        res.status(201).json(detail);
      } catch (error: unknown) {
        console.error('Error processing uploaded report:', error);
        const message =
          error instanceof Error ? error.message : 'Erro ao processar arquivo.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post('/api/reports/import-sample', requireAuth, async (req: AuthRequest, res) => {
    try {
      const resolvedPath = resolveProjectFile([
        'public',
        'assets',
        'aistudio',
        SAMPLE_PDF_FILENAME,
      ]);
      if (!resolvedPath) {
        return res
          .status(404)
          .json({ error: 'Arquivo PDF de referência não encontrado.' });
      }

      const buffer = fs.readFileSync(resolvedPath);
      const parsed = await parseCiospPdf(buffer, SAMPLE_PDF_FILENAME);
      const analysis = await analyzePoliceReportWithNemotron(
        buildAnalysisInputFromParsed(parsed)
      );

      const created = await createFullReport({
        userId: req.dbUser!.id,
        fileName: SAMPLE_PDF_FILENAME,
        ...parsed,
        ...analysis,
      });

      const detail = await getReportDetailForUser(created.id, req.dbUser!.id);
      res.status(201).json(detail);
    } catch (error: unknown) {
      console.error('Error importing sample PDF:', error);
      const message =
        error instanceof Error ? error.message : 'Erro ao importar relatório modelo.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/reports/:id/reanalyze', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }
    try {
      const detail = await getReportDetailForUser(id, req.dbUser!.id);
      if (!detail) {
        return res.status(404).json({ error: 'Relatório não encontrado.' });
      }

      const { report, incidents, vehicles, statistics } = detail;
      const severityRank: Record<string, number> = {
        critica: 0,
        alta: 1,
        media: 2,
        baixa: 3,
      };

      const input: AnalysisInput = {
        title: report.title,
        periodStart: report.periodStart,
        periodEnd: report.periodEnd,
        ccoName: report.ccoName,
        totalCalls: report.totalCalls,
        totalOccurrences: report.totalOccurrences,
        totalWithDispatch: report.totalWithDispatch,
        totalWithoutDispatch: report.totalWithoutDispatch,
        totalUnitsDispatched: report.totalUnitsDispatched,
        totalFlagrantes: report.totalFlagrantes,
        avgResponseMinutes: report.avgResponseMinutes,
        topNatures: statistics
          .filter((s) => s.dimension === 'natureza_inicial')
          .sort((a, b) => b.count - a.count)
          .map((s) => ({ label: s.label, count: s.count })),
        topNeighborhoods: statistics
          .filter((s) => s.dimension === 'bairro')
          .sort((a, b) => b.count - a.count)
          .map((s) => ({ label: s.label, count: s.count })),
        battalionDispatch: statistics
          .filter((s) => s.dimension === 'empenhos_batalhao')
          .map((s) => ({
            label: s.label,
            withDispatch: s.count,
            withoutDispatch: s.secondaryCount,
          })),
        criticalIncidents: [...incidents]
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
      };

      const analysis = await analyzePoliceReportWithNemotron(input);
      const updated = await updateReportAiAnalysis(id, req.dbUser!.id, analysis);
      res.json({ report: updated });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao reanalisar.';
      res.status(500).json({ error: message });
    }
  });

  app.delete('/api/reports/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }
    try {
      const ok = await deleteReportForUser(id, req.dbUser!.id);
      if (!ok) {
        return res.status(404).json({ error: 'Relatório não encontrado.' });
      }
      res.json({ deleted: true });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao excluir.';
      res.status(500).json({ error: message });
    }
  });

  // Tasks endpoints (kept for DB/API compatibility)
  app.get('/api/tasks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const tasks = await listTasksByUser(req.dbUser!.id);
      res.json({ tasks });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao listar tarefas.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tasks', requireAuth, async (req: AuthRequest, res) => {
    const parsed = createTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Dados inválidos para criação de tarefa.',
        details: parsed.error.flatten(),
      });
    }
    try {
      const task = await createTaskForUser({
        userId: req.dbUser!.id,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        status: parsed.data.status,
        priority: parsed.data.priority,
        category: parsed.data.category,
        battalion: parsed.data.battalion ?? null,
        assignee: parsed.data.assignee ?? null,
        dueDate: parsed.data.dueDate ?? null,
        reportId: parsed.data.reportId ?? null,
        incidentProtocol: parsed.data.incidentProtocol ?? null,
      });
      res.status(201).json({ task });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao criar tarefa.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tasks/batch', requireAuth, async (req: AuthRequest, res) => {
    const parsed = batchTasksSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Lista de tarefas inválida.',
      });
    }
    try {
      const tasks = await createBatchTasksForUser(
        parsed.data.tasks.map((t) => ({
          userId: req.dbUser!.id,
          title: t.title,
          description: t.description ?? null,
          status: t.status,
          priority: t.priority,
          category: t.category,
          battalion: t.battalion ?? null,
          assignee: t.assignee ?? null,
          dueDate: t.dueDate ?? null,
          reportId: t.reportId ?? null,
          incidentProtocol: t.incidentProtocol ?? null,
        }))
      );
      res.status(201).json({ tasks });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao criar tarefas.';
      res.status(500).json({ error: message });
    }
  });

  app.patch('/api/tasks/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }
    const parsed = updateTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Campos de atualização inválidos.' });
    }
    try {
      const updated = await updateTaskForUser(id, req.dbUser!.id, parsed.data);
      if (!updated) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }
      res.json({ task: updated });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao atualizar tarefa.';
      res.status(500).json({ error: message });
    }
  });

  app.delete('/api/tasks/:id', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }
    try {
      const ok = await deleteTaskForUser(id, req.dbUser!.id);
      if (!ok) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }
      res.json({ deleted: true });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Erro ao excluir tarefa.';
      res.status(500).json({ error: message });
    }
  });

  return app;
}
