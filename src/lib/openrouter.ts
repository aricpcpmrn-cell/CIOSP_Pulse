import { AiRecommendation, CriticalHighlight } from '../db/schema.ts';

export interface AnalysisInput {
  title: string;
  periodStart: string | null;
  periodEnd: string | null;
  ccoName: string | null;
  totalCalls: number;
  totalOccurrences: number;
  totalWithDispatch: number;
  totalWithoutDispatch: number;
  totalUnitsDispatched: number;
  totalFlagrantes: number;
  avgResponseMinutes: number | null;
  topNatures: Array<{ label: string; count: number }>;
  topNeighborhoods: Array<{ label: string; count: number }>;
  battalionDispatch: Array<{ label: string; withDispatch: number; withoutDispatch: number }>;
  criticalIncidents: Array<{
    protocol: string;
    initialNature: string;
    finalNature: string | null;
    battalion: string | null;
    triggeredAt: string | null;
    address: string | null;
    wasDispatched: boolean;
    isFlagrante: boolean;
    finalizationReason: string | null;
    narrative: string | null;
    fieldReport: string | null;
  }>;
  vehiclesCount: number;
}

export interface AnalysisResult {
  aiSummary: string;
  aiKeyInsights: string[];
  aiCriticalHighlights: CriticalHighlight[];
  aiRecommendations: AiRecommendation[];
  aiModelUsed: string;
}

function buildDeterministicAnalysis(input: AnalysisInput, reasonSuffix?: string): AnalysisResult {
  const totalEvaluated = input.totalWithDispatch + input.totalWithoutDispatch;
  const dispatchRate =
    totalEvaluated > 0
      ? Math.round((input.totalWithDispatch / totalEvaluated) * 100)
      : 0;
  const undispatchRate = 100 - dispatchRate;

  const topNature = input.topNatures[0];
  const secondNature = input.topNatures[1];
  const topBairro = input.topNeighborhoods[0];
  const topBatalhao = [...input.battalionDispatch].sort(
    (a, b) => b.withDispatch + b.withoutDispatch - (a.withDispatch + a.withoutDispatch)
  )[0];
  const bottleneckBatalhao = [...input.battalionDispatch].sort(
    (a, b) => b.withoutDispatch - a.withoutDispatch
  )[0];

  const aiSummary = `No plantão analisado (${input.periodStart || 'período do relatório'} até ${input.periodEnd || 'encerramento'}), o ${input.ccoName || 'CIOSP'} contabilizou ${input.totalCalls} chamados e ${input.totalOccurrences} ocorrências operacionais, com taxa de atendimento com empenho de viatura de ${dispatchRate}% (${input.totalWithDispatch} atendidas vs. ${input.totalWithoutDispatch} encerradas sem despacho). ${topNature ? `A natureza inicial predominante foi ${topNature.label} (${topNature.count} chamados)${secondNature ? `, seguida por ${secondNature.label} (${secondNature.count})` : ''}.` : ''} ${topBairro ? `Geograficamente, o bairro ${topBairro.label} liderou a demanda com ${topBairro.count} acionamentos.` : ''} Foram registrados ${input.totalFlagrantes} procedimentos com prisão/flagrante e ${input.vehiclesCount} veículos catalogados em boletins.`;

  const aiKeyInsights: string[] = [
    `Eficiência de despacho em ${dispatchRate}%: ${input.totalWithoutDispatch} ocorrências (${undispatchRate}%) ficaram sem empenho, principalmente por indisponibilidade de viaturas em horários de pico.`,
    topBatalhao
      ? `Maior carga operacional concentrada no ${topBatalhao.label}, somando ${topBatalhao.withDispatch + topBatalhao.withoutDispatch} ocorrências (${topBatalhao.withDispatch} empenhadas e ${topBatalhao.withoutDispatch} sem despacho).`
      : `Foram empenhadas ${input.totalUnitsDispatched} ações de viaturas distribuídas entre os batalhões de área.`,
    topBairro
      ? `Hotspots territoriais liderados por ${input.topNeighborhoods
          .slice(0, 3)
          .map((b) => `${b.label} (${b.count})`)
          .join(', ')}.`
      : `Distribuição territorial mapeada por coordenadas GPS para priorização de patrulhamento.`,
    `Produtividade repressiva: ${input.totalFlagrantes} conduções com flagrante ou captura de foragido e ${input.vehiclesCount} registros veiculares (furtados/roubados/averiguados).`,
    input.avgResponseMinutes !== null
      ? `Tempo médio entre acionamento no 190 e geração da ocorrência para despacho de ${input.avgResponseMinutes} minutos.`
      : `Ciclo de despacho monitorado com base nos registros do CAD-Ocorrências e Sinesp+.`,
  ];

  const aiCriticalHighlights: CriticalHighlight[] = input.criticalIncidents
    .slice(0, 5)
    .map((inc) => ({
      protocol: inc.protocol,
      title: `${inc.finalNature || inc.initialNature}`,
      battalion: inc.battalion || 'CIOSP',
      impact: (inc.fieldReport || inc.narrative || 'Ocorrência crítica registrada no relatório.').slice(
        0,
        220
      ),
    }));

  const aiRecommendations: AiRecommendation[] = [
    {
      title: `Reforço de viaturas em horários críticos no ${bottleneckBatalhao?.label || '4º BPM'}`,
      description: `Rever escala de 1/4 de hora e redistribuir viaturas de apoio para reduzir os ${bottleneckBatalhao?.withoutDispatch || input.totalWithoutDispatch} registros sem despacho por indisponibilidade de recursos.`,
      priority: 'critica',
      category: 'despacho',
      battalion: bottleneckBatalhao?.label || '4º BPM',
    },
    {
      title: `Operação focalizada nos bairros de maior incidência (${input.topNeighborhoods
        .slice(0, 2)
        .map((b) => b.label)
        .join(' e ') || 'Zona Norte/Oeste'})`,
      description: `Direcionar patrulhamento ostensivo preventivo nos horários de pico com foco em crimes violentos, violência doméstica e furto/roubo de veículos.`,
      priority: 'alta',
      category: 'inteligencia',
      battalion: topBatalhao?.label || '9º BPM',
    },
    {
      title: 'Auditoria e encaminhamento das ocorrências críticas à Polícia Civil / DHPP',
      description: `Consolidar protocolos de homicídios, disparos de arma de fogo e descumprimentos de medida protetiva com placas e relatos de campo para integração investigativa.`,
      priority: 'critica',
      category: 'relatorio',
      battalion: '9º BPM',
    },
    {
      title: 'Monitoramento de veículos com restrição e alertas Córtex',
      description: `Atualizar quadro de placas furtadas/roubadas extraídas do relatório (${input.vehiclesCount} registros) na frequência dos batalhões para recuperação rápida.`,
      priority: 'alta',
      category: 'viatura',
      battalion: '5º BPM',
    },
  ];

  return {
    aiSummary,
    aiKeyInsights,
    aiCriticalHighlights,
    aiRecommendations,
    aiModelUsed: reasonSuffix
      ? `Análise Estruturada Local (${reasonSuffix})`
      : 'Análise Estruturada Local (Configure OPENROUTER_API_KEY para NVIDIA Nemotron 3 Ultra)',
  };
}

interface OpenRouterChoiceMessage {
  content?: string | Array<{ type?: string; text?: string }> | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
}

interface OpenRouterCompletionResponse {
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: OpenRouterChoiceMessage;
  }>;
}

function extractTextFromMessage(message?: OpenRouterChoiceMessage): string {
  if (!message) return '';

  if (typeof message.content === 'string' && message.content.trim().length > 0) {
    return message.content.trim();
  }

  if (Array.isArray(message.content)) {
    const joined = message.content
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('\n')
      .trim();
    if (joined.length > 0) return joined;
  }

  // Some reasoning models emit the JSON block inside reasoning/reasoning_content when max_tokens is tight
  const reasoningFallback =
    (typeof message.reasoning === 'string' && message.reasoning.trim()) ||
    (typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) ||
    '';

  if (reasoningFallback.includes('{') && reasoningFallback.includes('}')) {
    return reasoningFallback;
  }

  return '';
}

async function sendOpenRouterRequest(
  apiKey: string,
  payload: Record<string, unknown>
): Promise<Response> {
  return fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'HTTP-Referer': process.env.APP_URL || 'https://ciosp-pulse.vercel.app',
      'X-Title': 'CIOSP Pulse Operational Intelligence',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
}

async function callOpenRouterModel(
  apiKey: string,
  model: string,
  input: AnalysisInput
): Promise<AnalysisResult> {
  const systemPrompt = `Você é um analista sênior de inteligência policial e gestão operacional do CIOSP (Central Integrada de Operações de Segurança Pública).
Sua tarefa é analisar os dados estruturados de um Relatório de Serviço Policial e produzir um resumo executivo rigoroso, objetivo e acionável em português do Brasil.
Responda APENAS com um objeto JSON válido (sem blocos markdown extras e sem texto fora do JSON) seguindo exatamente esta estrutura:
{
  "aiSummary": "Parágrafo executivo denso (4 a 6 frases) sintetizando o volume do plantão, taxa de despacho, ocorrências mais graves, tendências criminais e eficiência operacional.",
  "aiKeyInsights": ["Insight 1 com dados numéricos exatos", "Insight 2", "Insight 3", "Insight 4", "Insight 5"],
  "aiCriticalHighlights": [
    { "protocol": "CODIGO-PROTOCOLO", "title": "Título conciso da ocorrência", "battalion": "9º BPM", "impact": "Síntese factual do ocorrido e desfecho (máx 220 caracteres)" }
  ],
  "aiRecommendations": [
    { "title": "Ação operacional específica", "description": "Justificativa prática baseada nos dados do relatório", "priority": "critica|alta|media|baixa", "category": "despacho|inteligencia|viatura|relatorio|administrativo", "battalion": "Batalhão alvo ou CIOSP" }
  ]
}`;

  const compactPayload = {
    relatorio: input.title,
    periodo: { inicio: input.periodStart, fim: input.periodEnd },
    centro: input.ccoName,
    metricas: {
      totalChamados: input.totalCalls,
      totalOcorrencias: input.totalOccurrences,
      comEmpenho: input.totalWithDispatch,
      semEmpenho: input.totalWithoutDispatch,
      acoesViaturas: input.totalUnitsDispatched,
      flagrantesPrisoes: input.totalFlagrantes,
      tempoMedioDespachoMin: input.avgResponseMinutes,
      veiculosCatalogados: input.vehiclesCount,
    },
    topNaturezasIniciais: input.topNatures.slice(0, 12),
    topBairros: input.topNeighborhoods.slice(0, 12),
    empenhosPorBatalhao: input.battalionDispatch,
    ocorrenciasCriticasAmostra: input.criticalIncidents.slice(0, 18).map((c) => ({
      protocolo: c.protocol,
      naturezaInicial: c.initialNature,
      naturezaFinal: c.finalNature,
      batalhao: c.battalion,
      hora: c.triggeredAt,
      despachada: c.wasDispatched,
      flagrante: c.isFlagrante,
      desfecho: c.finalizationReason,
      narrativa: (c.narrative || '').slice(0, 260),
      relatoCampo: (c.fieldReport || '').slice(0, 280),
    })),
  };

  const basePayload: Record<string, unknown> = {
    model,
    temperature: 0.25,
    max_tokens: 4096,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `Analise o relatório policial abaixo e retorne apenas o JSON solicitado:\n${JSON.stringify(compactPayload)}`,
      },
    ],
  };

  // Limit reasoning effort on thinking models (e.g. Nemotron 3 Ultra) so tokens are reserved for the JSON output
  let response = await sendOpenRouterRequest(apiKey, {
    ...basePayload,
    reasoning: { effort: 'low', exclude: true },
  });

  // If the upstream provider does not support the `reasoning` parameter, retry once with standard fields
  if (response.status === 400) {
    const errText = await response.text().catch(() => '');
    if (/reasoning/i.test(errText)) {
      response = await sendOpenRouterRequest(apiKey, basePayload);
    } else {
      throw new Error(`OpenRouter HTTP 400: ${errText.slice(0, 200)}`);
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`OpenRouter HTTP ${response.status}: ${errText.slice(0, 200)}`);
  }

  const rawBody = await response.text();
  let json: OpenRouterCompletionResponse;
  try {
    json = JSON.parse(rawBody) as OpenRouterCompletionResponse;
  } catch {
    throw new Error('Resposta inválida (não-JSON) recebida do OpenRouter.');
  }

  const content = extractTextFromMessage(json.choices?.[0]?.message);
  if (!content) {
    throw new Error('Resposta vazia do modelo OpenRouter.');
  }

  // Extract JSON block safely even if the model wraps it in markdown fences or reasoning tags
  const cleaned = content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const startBrace = cleaned.indexOf('{');
  const endBrace = cleaned.lastIndexOf('}');
  if (startBrace === -1 || endBrace === -1) {
    throw new Error('JSON estruturado não encontrado na resposta da IA.');
  }

  const parsed = JSON.parse(cleaned.slice(startBrace, endBrace + 1)) as Partial<AnalysisResult>;

  const validPriorities = new Set(['critica', 'alta', 'media', 'baixa']);

  return {
    aiSummary:
      typeof parsed.aiSummary === 'string' && parsed.aiSummary.length > 20
        ? parsed.aiSummary
        : buildDeterministicAnalysis(input).aiSummary,
    aiKeyInsights: Array.isArray(parsed.aiKeyInsights)
      ? parsed.aiKeyInsights.filter((x): x is string => typeof x === 'string').slice(0, 8)
      : [],
    aiCriticalHighlights: Array.isArray(parsed.aiCriticalHighlights)
      ? parsed.aiCriticalHighlights.slice(0, 8).map((h) => ({
          protocol: String(h.protocol || ''),
          title: String(h.title || 'Ocorrência Crítica'),
          battalion: String(h.battalion || 'CIOSP'),
          impact: String(h.impact || ''),
        }))
      : [],
    aiRecommendations: Array.isArray(parsed.aiRecommendations)
      ? parsed.aiRecommendations.slice(0, 8).map((r) => ({
          title: String(r.title || 'Ação recomendada'),
          description: String(r.description || ''),
          priority: validPriorities.has(String(r.priority))
            ? (r.priority as AiRecommendation['priority'])
            : 'alta',
          category: String(r.category || 'operacional'),
          battalion: r.battalion ? String(r.battalion) : undefined,
        }))
      : [],
    aiModelUsed: json.model || model,
  };
}

export const DEFAULT_OPENROUTER_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const VALID_OPENROUTER_SLUG_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i;

export function resolveOpenRouterModel(raw?: string | null): string {
  const value = raw?.trim();
  if (!value) {
    return DEFAULT_OPENROUTER_MODEL;
  }

  if (VALID_OPENROUTER_SLUG_RE.test(value)) {
    return value;
  }

  const normalized = value.toLowerCase();
  const wantsFree = /\bfree\b|:free/.test(normalized);

  if (normalized.includes('nemotron')) {
    if (normalized.includes('3.5') && normalized.includes('super')) {
      return wantsFree ? 'nvidia/nemotron-3.5-super-vl:free' : 'nvidia/nemotron-3.5-super-vl';
    }
    if (normalized.includes('3.5') && normalized.includes('lightning')) {
      return wantsFree ? 'nvidia/nemotron-3.5-lightning:free' : 'nvidia/nemotron-3.5-lightning';
    }
    if (normalized.includes('ultra')) {
      return wantsFree
        ? 'nvidia/nemotron-3-ultra-550b-a55b:free'
        : 'nvidia/nemotron-3-ultra-550b-a55b';
    }
    if (normalized.includes('super')) {
      return 'nvidia/nemotron-3-super-120b-a12b';
    }
    if (normalized.includes('nano')) {
      return 'nvidia/nemotron-3-nano-30b-a3b';
    }
  }

  return DEFAULT_OPENROUTER_MODEL;
}

export function isExternalAiAuthorized(): boolean {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const authorized = process.env.OPENROUTER_AI_AUTHORIZED?.trim().toLowerCase() === 'true';
  return Boolean(apiKey && authorized);
}

export async function analyzePoliceReportWithNemotron(
  input: AnalysisInput,
  options?: { allowExternalAi?: boolean }
): Promise<AnalysisResult> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const primaryModel = resolveOpenRouterModel(process.env.OPENROUTER_MODEL);

  if (!apiKey) {
    return buildDeterministicAnalysis(input);
  }

  if (!isExternalAiAuthorized() || options?.allowExternalAi === false) {
    return buildDeterministicAnalysis(
      input,
      'Sigilo operacional preservado — envio à IA externa requer autorização institucional (OPENROUTER_AI_AUTHORIZED=true)'
    );
  }

  const candidates: string[] = [primaryModel];
  if (!primaryModel.endsWith(':free')) {
    candidates.push(`${primaryModel}:free`);
  }
  if (!candidates.includes(`${DEFAULT_OPENROUTER_MODEL}:free`)) {
    candidates.push(`${DEFAULT_OPENROUTER_MODEL}:free`);
  }

  for (let i = 0; i < candidates.length; i++) {
    const modelId = candidates[i];
    try {
      return await callOpenRouterModel(apiKey, modelId, input);
    } catch {
      // Gracefully try next fallback candidate or local deterministic analysis
    }
  }

  return buildDeterministicAnalysis(
    input,
    'Fallback automático — modelo OpenRouter indisponível no momento'
  );
}
