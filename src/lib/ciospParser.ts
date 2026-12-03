import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import {
  buildFinalizedStatistics,
  computeFinalizedSummaryMetrics,
  isCountableIncident,
} from './incidentFilter.ts';
import { resolveIncidentNeighborhood } from './crimeReportUtils.ts';
import { applyNarrativeLocationPrecedence } from './narrativeGeocoder.ts';

// Pre-register the legacy worker handler on globalThis so pdfjs-dist runs its
// fake worker directly in-process without dynamically importing workerSrc
// (which fails on Vercel Serverless when NFT cannot trace dynamic import()).
const globalWithPdfWorker = globalThis as typeof globalThis & {
  pdfjsWorker?: typeof pdfjsWorker;
};
if (!globalWithPdfWorker.pdfjsWorker) {
  globalWithPdfWorker.pdfjsWorker = pdfjsWorker;
}

export interface ParsedIncident {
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
  dispatchedUnits: string[];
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

export interface ParsedVehicle {
  incidentProtocol: string;
  plate: string;
  brandModel: string | null;
  color: string | null;
  involvement: string | null;
}

export interface ParsedStatistic {
  dimension: string;
  groupName: string | null;
  label: string;
  count: number;
  secondaryCount: number;
}

export interface ParsedPoliceReport {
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
  incidents: ParsedIncident[];
  vehicles: ParsedVehicle[];
  statistics: ParsedStatistic[];
}

interface TextItemWithPos {
  str: string;
  x: number;
  y: number;
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function parseBrDateTime(str: string | null): Date | null {
  if (!str) return null;
  const m = str.match(/(\d{2})\/(\d{2})\/(\d{4})\s+(?:às\s+)?(\d{2}):(\d{2})/i);
  if (!m) return null;
  const [, dd, mm, yyyy, hh, min] = m;
  return new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min));
}

function diffMinutes(start: string | null, end: string | null): number | null {
  const d1 = parseBrDateTime(start);
  const d2 = parseBrDateTime(end);
  if (!d1 || !d2) return null;
  const diff = Math.round((d2.getTime() - d1.getTime()) / 60000);
  if (diff < 0 || diff > 10000) return null;
  return diff;
}

function normalizeBattalion(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = normalizeWhitespace(raw);
  const bpmMatch = cleaned.match(/(\d+)[º°]\s*Batalh[aã]o/i) || cleaned.match(/\((\d+)[º°]BPM/i);
  if (bpmMatch) return `${bpmMatch[1]}º BPM`;
  if (/CIPTUR/i.test(cleaned) || /Tur[ií]stico/i.test(cleaned)) return 'CIPTUR';
  if (/BPRV/i.test(cleaned) || /Rodovi[aá]rio/i.test(cleaned)) return 'BPRV';
  if (/BPRED/i.test(cleaned) || /Escolar/i.test(cleaned)) return 'BPRED';
  if (/Bombeiros/i.test(cleaned) || /CBM/i.test(cleaned)) return 'CBMRN';
  if (/Guarda Municipal/i.test(cleaned) || /GMNAT/i.test(cleaned)) return 'GMNAT';
  if (/Pol[ií]cia Civil/i.test(cleaned)) return 'PCRN';
  if (/Pol[ií]cia Cient[ií]fica/i.test(cleaned)) return 'PCI-RN';
  if (/Pol[ií]cia Penal/i.test(cleaned)) return 'PP-RN';
  return cleaned.slice(0, 60);
}

function classifySeverity(
  finalGroup: string | null,
  finalNature: string | null,
  narrative: string | null,
  fieldReport: string | null
): 'critica' | 'alta' | 'media' | 'baixa' {
  const combined = `${finalGroup || ''} ${finalNature || ''} ${narrative || ''} ${fieldReport || ''}`.toLowerCase();

  if (
    /homic[ií]dio|cad[aá]ver|[oó]bito|chacina|disparo de arma|porte ilegal de arma|arma de fogo|suic[ií]dio|inc[eê]ndio|tr[aá]fico de drogas|alerta c[oó]rtex|roubo de ve[ií]culo|roubo a ve[ií]culo|mandado de pris[aã]o|foragid/.test(
      combined
    )
  ) {
    return 'critica';
  }

  if (
    /viol[eê]ncia dom[eé]stica|maria da penha|medida protetiva|agress[aã]o f[ií]sica|les[aã]o corporal|invas[aã]o de domic[ií]lio|arrombamento|furto de ve[ií]culo|roubo|recepta[cç][aã]o|dire[cç][aã]o perigosa|maus[- ]tratos|flagrante/.test(
      combined
    )
  ) {
    return 'alta';
  }

  if (
    /amea[cç]a|furto|consumo de drogas|dano a propriedade|vias de fato|estelionato|fraude|suspeit|desacato|apreens[aã]o/.test(
      combined
    )
  ) {
    return 'media';
  }

  return 'baixa';
}

function isRepeatedPageChrome(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^Central de Atendimento e Despacho$/i.test(t)) return true;
  if (/^Relat[oó]rio de Servi[cç]o$/i.test(t)) return true;
  if (/^Pesquisar por:/i.test(t)) return true;
  if (/^Acionamentos:\s*de\s+/i.test(t)) return true;
  if (/^Emitido por\s+/i.test(t)) return true;
  if (/^\d+\s+de\s+\d+$/i.test(t)) return true;
  if (/^\*\s*(Eventuais discrep[aâ]ncias|Ocorr[eê]ncias vinculadas|Uma mesma)/i.test(t)) return true;
  return false;
}

async function extractLinesFromPdf(buffer: Buffer): Promise<{ pages: string[][]; totalPages: number }> {
  const uint8Array = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8Array,
    useSystemFonts: true,
    disableFontFace: true,
  });

  const pdf = await loadingTask.promise;
  const pages: string[][] = [];

  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const textContent = await page.getTextContent();
      const positioned: TextItemWithPos[] = [];

      for (const item of textContent.items) {
        if ('str' in item && item.str.trim().length > 0) {
          const tx = item.transform;
          positioned.push({
            str: item.str,
            x: tx[4],
            y: tx[5],
          });
        }
      }

      // Group items into visual rows by Y coordinate (top to bottom)
      positioned.sort((a, b) => {
        if (Math.abs(b.y - a.y) > 2.5) return b.y - a.y;
        return a.x - b.x;
      });

      const rows: TextItemWithPos[][] = [];
      for (const item of positioned) {
        const lastRow = rows[rows.length - 1];
        if (!lastRow || Math.abs(lastRow[0].y - item.y) > 2.8) {
          rows.push([item]);
        } else {
          lastRow.push(item);
        }
      }

      const lines = rows.map((row) => {
        row.sort((a, b) => a.x - b.x);
        return normalizeWhitespace(row.map((r) => r.str).join(' '));
      });

      pages.push(lines);
    }

    return { pages, totalPages: pdf.numPages };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

function parseSummaryStatistics(summaryLines: string[]): {
  statistics: ParsedStatistic[];
  ccoName: string | null;
  rcapName: string | null;
  totalCallsFromTable: number | null;
  totalOccurrencesFromTable: number | null;
  totalWithDispatchFromTable: number | null;
  totalWithoutDispatchFromTable: number | null;
  totalUnitsDispatchedFromTable: number | null;
} {
  const statistics: ParsedStatistic[] = [];
  let ccoName: string | null = null;
  let rcapName: string | null = null;
  let totalCallsFromTable: number | null = null;
  let totalOccurrencesFromTable: number | null = null;
  let totalWithDispatchFromTable: number | null = null;
  let totalWithoutDispatchFromTable: number | null = null;
  let totalUnitsDispatchedFromTable: number | null = null;

  let section:
    | 'none'
    | 'classificacao'
    | 'natureza_inicial'
    | 'bairro'
    | 'cco_rcap'
    | 'operadores_atendimento'
    | 'tipo_local'
    | 'natureza_final'
    | 'agencia_ra'
    | 'operadores_despacho'
    | 'unidade_servico'
    | 'empenhos'
    | 'apoios'
    | 'transferencia'
    | 'alertas' = 'none';

  let currentFinalGroup: string | null = null;
  let currentVtrUnit: string | null = null;

  for (let i = 0; i < summaryLines.length; i++) {
    const line = summaryLines[i];
    if (isRepeatedPageChrome(line)) continue;

    // Detect section headers
    if (/^Classifica[cç][aã]o da Chamada$/i.test(line)) {
      section = 'classificacao';
      continue;
    }
    if (/^Natureza Inicial$/i.test(line)) {
      section = 'natureza_inicial';
      continue;
    }
    if (/^UF\s*\/\s*Munic[ií]pio\s*\/\s*Bairro$/i.test(line)) {
      section = 'bairro';
      continue;
    }
    if (/^CCO\/RCAP$/i.test(line)) {
      section = 'cco_rcap';
      continue;
    }
    if (/^Operadores do Atendimento$/i.test(line)) {
      section = 'operadores_atendimento';
      continue;
    }
    if (/^Tipo de Local$/i.test(line)) {
      section = 'tipo_local';
      continue;
    }
    if (/^Natureza Final$/i.test(line)) {
      section = 'natureza_final';
      currentFinalGroup = null;
      continue;
    }
    if (/^Ag[eê]ncia\/RA$/i.test(line)) {
      section = 'agencia_ra';
      continue;
    }
    if (/^Operadores do Despacho$/i.test(line)) {
      section = 'operadores_despacho';
      continue;
    }
    if (/^Unidade de Servi[cç]o$/i.test(line)) {
      section = 'unidade_servico';
      currentVtrUnit = null;
      continue;
    }
    if (/^Empenhos$/i.test(line)) {
      section = 'empenhos';
      continue;
    }
    if (/^Solicita[cç][oõ]es de Apoio$/i.test(line)) {
      section = 'apoios';
      continue;
    }
    if (/^Transfer[eê]ncia$/i.test(line)) {
      section = 'transferencia';
      continue;
    }
    if (/^Alertas (Ativados|Recebidos)$/i.test(line)) {
      section = 'alertas';
      continue;
    }

    // Skip repeated table column headers
    if (
      /^(Classifica[cç][aã]o|Natureza|UF\s+Munic[ií]pio|CCO\s+Regi[aã]o|CCO\s+RCAP|Tipo de Local\s+Quantidade|Grupo\s+Natureza Final|Ag[eê]ncia\s+Regi[aã]o|Ag[eê]ncia\s+RA|Unidade\s+Equipe)/i.test(
        line
      )
    ) {
      continue;
    }

    // Parse rows per section
    if (section === 'classificacao') {
      const m = line.match(/^Total\s+(\d+)$/i);
      if (m) totalCallsFromTable = Number(m[1]);
      continue;
    }

    if (section === 'natureza_inicial') {
      if (/^Total\s+\d+$/i.test(line)) {
        const m = line.match(/(\d+)$/);
        if (m) totalCallsFromTable = Number(m[1]);
        continue;
      }
      const m = line.match(/^(.+?)\s+(\d+)$/);
      if (m && m[1].length > 2) {
        statistics.push({
          dimension: 'natureza_inicial',
          groupName: null,
          label: m[1].trim(),
          count: Number(m[2]),
          secondaryCount: 0,
        });
      }
      continue;
    }

    if (section === 'bairro') {
      if (/^(SubTotal|Total)\s+\d+$/i.test(line)) continue;
      const m = line.match(/^(.+?)\s+(\d+)$/);
      if (m) {
        let label = m[1].trim();
        label = label.replace(/^Rio Grande do Norte\s*-\s*RN\s+Natal\s+/i, '').trim();
        label = label.replace(/^[A-Za-zÀ-ÿ\s]+\s*-\s*[A-Z]{2}\s+[A-Za-zÀ-ÿ\s]+\s+/, (match) => {
          // Only strip if it looks like UF - XX City prefix on the very first row
          return /Rio Grande do Norte/i.test(match) ? '' : match;
        });
        if (label && !/^(SubTotal|Total)$/i.test(label)) {
          statistics.push({
            dimension: 'bairro',
            groupName: 'Natal - RN',
            label,
            count: Number(m[2]),
            secondaryCount: 0,
          });
        }
      }
      continue;
    }

    if (section === 'cco_rcap') {
      if (/CIOSP/i.test(line)) {
        const m = line.match(/(CIOSP\s+[A-ZÀ-ÿ]+)\s+(\d+)\s+(\d+)/i);
        if (m) {
          rcapName = m[1].trim();
          totalCallsFromTable = Number(m[2]);
          totalOccurrencesFromTable = Number(m[3]);
        }
      }
      if (/Centro Integrado/i.test(line)) {
        ccoName = 'Centro Integrado de Operações de Segurança Pública - Natal';
      }
      const totM = line.match(/^Total\s+(\d+)\s+(\d+)$/i);
      if (totM) {
        totalCallsFromTable = Number(totM[1]);
        totalOccurrencesFromTable = Number(totM[2]);
      }
      continue;
    }

    if (section === 'operadores_atendimento') {
      if (/^(SubTotal|Total)\s+\d+$/i.test(line)) continue;
      const m = line.match(/([A-Za-zÀ-ÿ\s.'-]+?)\s*-\s*\*{3}\.\*{3}\.\d{3}-\*{2}\s+(\d+)$/);
      if (m) {
        let opName = m[1].trim();
        opName = opName.replace(/^.*CIOSP\s+NATAL\s+/i, '').trim();
        statistics.push({
          dimension: 'operador_atendimento',
          groupName: 'Atendimento',
          label: opName,
          count: Number(m[2]),
          secondaryCount: 0,
        });
      }
      continue;
    }

    if (section === 'tipo_local') {
      if (/^Total\s+\d+$/i.test(line)) continue;
      const m = line.match(/^(.+?)\s+(\d+)$/);
      if (m) {
        statistics.push({
          dimension: 'tipo_local',
          groupName: null,
          label: m[1].trim(),
          count: Number(m[2]),
          secondaryCount: 0,
        });
      }
      continue;
    }

    if (section === 'natureza_final') {
      if (/^(SubTotal|Total)\s+\d+$/i.test(line)) {
        if (/^SubTotal/i.test(line)) currentFinalGroup = null;
        continue;
      }
      const m = line.match(/^(.+?)\s+(\d+)$/);
      if (m) {
        const textPart = m[1].trim();
        const count = Number(m[2]);
        // Known group prefixes that may appear on the first row of each group
        const knownGroups = [
          'Furto',
          'Ordem Pública - Sossego',
          'Policiamento Preventivo',
          'Policiamento Ostensivo',
          'Apoio',
          'Violência doméstica',
          'Crimes Patrimoniais',
          'Roubo',
          'Agressão',
          'DESCUMPRIMENTO DE MEDIDAS PROTETIVAS DE URGÊNCIA',
          'Ameaça',
          'Averiguação',
          'DIREÇÃO PERIGOSA DE VEÍCULO EM VIA PÚBLICA',
          'DROGAS - TRÁFICO',
          'Homicídio',
          'Ordem Pública - Conflitos',
          'Apreensão de objetos',
          'Atendimento Pré-hospitalar - Clínico',
          'Policiamento - Operações',
          'Receptação',
          'Vias de Fato',
          'CONSUMO PESSOAL DE DROGAS',
          'Crimes e Ilícitos Diversos',
          'Estelionato',
          'Maus tratos a pessoa',
          'Salvamento Terrestre',
          'Serviços Técnicos',
          'Violação de Domicílio',
        ];

        let matchedGroup: string | null = null;
        let natureLabel = textPart;

        for (const g of knownGroups) {
          if (textPart.toLowerCase().startsWith(g.toLowerCase() + ' ')) {
            matchedGroup = g;
            natureLabel = textPart.slice(g.length).trim();
            break;
          }
        }

        if (matchedGroup) {
          currentFinalGroup = matchedGroup;
        }

        statistics.push({
          dimension: 'natureza_final',
          groupName: currentFinalGroup || natureLabel,
          label: natureLabel,
          count,
          secondaryCount: 0,
        });
      }
      continue;
    }

    if (section === 'agencia_ra') {
      if (/^(SubTotal|Total)/i.test(line)) continue;
      // Match battalion lines like "4º Batalhão ... 49" or continuation lines with just the number
      const bpmInLine = line.match(/(\d+)[º°]\s*Batalh[aã]o/i);
      const countAtEnd = line.match(/\s(\d+)$/);
      if (bpmInLine && countAtEnd) {
        statistics.push({
          dimension: 'batalhao',
          groupName: 'PMRN',
          label: `${bpmInLine[1]}º BPM`,
          count: Number(countAtEnd[1]),
          secondaryCount: 0,
        });
      } else if (bpmInLine && i + 1 < summaryLines.length) {
        const nextLine = summaryLines[i + 1];
        const nextCount = nextLine.match(/(\d+)$/);
        if (nextCount && !/SubTotal|Total/i.test(nextLine)) {
          statistics.push({
            dimension: 'batalhao',
            groupName: 'PMRN',
            label: `${bpmInLine[1]}º BPM`,
            count: Number(nextCount[1]),
            secondaryCount: 0,
          });
        }
      }
      continue;
    }

    if (section === 'operadores_despacho') {
      if (/^(SubTotal|Total)\s+\d+$/i.test(line)) continue;
      const m = line.match(/([A-Za-zÀ-ÿ\s.'-]+?)\s*-\s*\*{3}\.\*{3}\.\d{3}-\*{2}\s+(\d+)$/);
      if (m) {
        let opName = m[1].trim();
        opName = opName.replace(/^.*(?:Norte|pmrn)\s+/i, '').trim();
        statistics.push({
          dimension: 'operador_despacho',
          groupName: 'Despacho',
          label: opName,
          count: Number(m[2]),
          secondaryCount: 0,
        });
      }
      continue;
    }

    if (section === 'unidade_servico') {
      const totM = line.match(/^Total\s+(\d+)$/i);
      if (totM) {
        totalUnitsDispatchedFromTable = Number(totM[1]);
        continue;
      }
      const subM = line.match(/^SubTotal\s+(\d+)$/i);
      if (subM && currentVtrUnit) {
        statistics.push({
          dimension: 'viatura',
          groupName: 'VTR',
          label: currentVtrUnit,
          count: Number(subM[1]),
          secondaryCount: 0,
        });
        currentVtrUnit = null;
        continue;
      }
      const vtrMatch = line.match(/((?:VTR|MCL|1ºBPM)[^()]*\(PMRN\d+\))/i);
      if (vtrMatch) {
        currentVtrUnit = normalizeWhitespace(vtrMatch[1]);
      } else if (/^(?:VTR|MCL|1ºBPM)/i.test(line)) {
        const nextLine = summaryLines[i + 1] || '';
        const combined = `${line} ${nextLine}`;
        const combinedMatch = combined.match(/((?:VTR|MCL|1ºBPM)[^()]*\(PMRN\d+\))/i);
        if (combinedMatch) {
          currentVtrUnit = normalizeWhitespace(combinedMatch[1]);
        }
      }
      continue;
    }

    if (section === 'empenhos') {
      const totM = line.match(/^Total\s+(\d+)\s+(\d+)$/i);
      if (totM) {
        totalWithDispatchFromTable = Number(totM[1]);
        totalWithoutDispatchFromTable = Number(totM[2]);
        continue;
      }
      if (/^SubTotal/i.test(line)) continue;
      const bpmInLine = line.match(/(\d+)[º°]\s*Batalh[aã]o/i);
      const pairInLine = line.match(/(\d+)\s+(\d+)$/);
      if (bpmInLine && pairInLine) {
        statistics.push({
          dimension: 'empenhos_batalhao',
          groupName: 'PMRN',
          label: `${bpmInLine[1]}º BPM`,
          count: Number(pairInLine[1]),
          secondaryCount: Number(pairInLine[2]),
        });
      } else if (bpmInLine && i + 1 < summaryLines.length) {
        const nextLine = summaryLines[i + 1];
        const nextPair = nextLine.match(/(\d+)\s+(\d+)$/);
        if (nextPair && !/SubTotal|Total/i.test(nextLine)) {
          statistics.push({
            dimension: 'empenhos_batalhao',
            groupName: 'PMRN',
            label: `${bpmInLine[1]}º BPM`,
            count: Number(nextPair[1]),
            secondaryCount: Number(nextPair[2]),
          });
        }
      }
      continue;
    }
  }

  return {
    statistics,
    ccoName,
    rcapName,
    totalCallsFromTable,
    totalOccurrencesFromTable,
    totalWithDispatchFromTable,
    totalWithoutDispatchFromTable,
    totalUnitsDispatchedFromTable,
  };
}

function parseIncidentBlock(
  seq: number,
  protocol: string,
  lines: string[]
): { incident: ParsedIncident; vehicles: ParsedVehicle[] } {
  const fullText = lines.join('\n');
  const vehicles: ParsedVehicle[] = [];

  // Split main chamado part and sub-occurrence part (first X.1 sub-occurrence)
  const subIdx = lines.findIndex((l) =>
    /^\d+\.\d+\s+[A-Z0-9]+-\d+-OC/i.test(l)
  );
  const chamadoLines = subIdx >= 0 ? lines.slice(0, subIdx) : lines;
  const subLines = subIdx >= 0 ? lines.slice(subIdx) : [];

  const chamadoText = chamadoLines.join('\n');
  const subText = subLines.join('\n');

  const extractField = (text: string, regex: RegExp): string | null => {
    const m = text.match(regex);
    return m ? normalizeWhitespace(m[1]) : null;
  };

  const initialNature =
    extractField(
      chamadoText,
      /Natureza inicial:\s*(.+?)(?:\s+Situa[cç][aã]o:|\n|$)/i
    ) || 'Não informada';

  const callerName = extractField(
    chamadoText,
    /Solicitante principal:\s*(.+?)(?:\s+Data acionamento:|\n|$)/i
  );

  const callerPhone = extractField(
    chamadoText,
    /Telefone:\s*([()\d\s-]+?)(?:\s+Data de finaliza[cç][aã]o:|\n|$)/i
  );

  const status =
    extractField(subText, /Situa[cç][aã]o:\s*(.+?)(?:\n|$)/i) ||
    extractField(chamadoText, /Situa[cç][aã]o:\s*(.+?)(?:\n|$)/i);

  const triggeredAt = extractField(
    chamadoText,
    /Data acionamento:\s*(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})/i
  );

  const occurrenceAt = extractField(
    subText,
    /Data ocorr[eê]ncia:\s*(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})/i
  );

  const finishedAt =
    extractField(
      chamadoText,
      /Data de finaliza[cç][aã]o:\s*(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})/i
    ) ||
    extractField(
      subText,
      /Data de finaliza[cç][aã]o:\s*(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})/i
    );

  // Extract address & coordinates
  const rawAddress =
    extractField(
      chamadoText,
      /Endere[cç]o:\s*([\s\S]+?)(?=\nNarrativa principal:|\n\d+\.\d+\s|$)/i
    ) ||
    extractField(
      subText,
      /Endere[cç]o:\s*([\s\S]+?)(?=\nRelato|\nEmpenhos:|\nFinaliza[cç][aã]o:|\nVeiculos:|$)/i
    );

  let latitude: number | null = null;
  let longitude: number | null = null;
  let cleanAddress = rawAddress;
  let locationType: string | null = null;

  if (rawAddress) {
    const coordMatch = rawAddress.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
    if (coordMatch) {
      latitude = Number(coordMatch[1]);
      longitude = Number(coordMatch[2]);
      cleanAddress = normalizeWhitespace(rawAddress.replace(coordMatch[0], ''));
    }
    const locTypeMatch = cleanAddress?.match(
      /\b(Resid[eê]ncia|Via urbana|Zona Urbana|Estabelecimento comercial|Vegeta[cç][aã]o)\b/i
    );
    if (locTypeMatch) {
      locationType = locTypeMatch[1];
    }
  }

  // Extract narrative
  const narrativeMatch = chamadoText.match(
    /Narrativa principal:\s*([\s\S]+)$/i
  );
  const narrative = narrativeMatch ? normalizeWhitespace(narrativeMatch[1]) : null;

  // Extract agency and battalion from first PM sub-occurrence
  const agency = extractField(
    subText,
    /Ag[eê]ncia:\s*(.+?)(?:\s+Situa[cç][aã]o:|\n|$)/i
  );

  const rawRegion = extractField(
    subText,
    /Regi[aã]o de atua[cç][aã]o:\s*([\s\S]+?)(?=\s+Data|\nOcorr[eê]ncia Principal:|\nAlerta:|\nEndere[cç]o:|\nSitua[cç][aã]o:|$)/i
  );
  const battalion = normalizeBattalion(rawRegion);

  const linkedMainProtocol = extractField(
    subText,
    /Ocorr[eê]ncia Principal:\s*([A-Z0-9-]+)/i
  );

  // Extract field reports (Relato 01...)
  const relatos: string[] = [];
  const relatoRegex =
    /Relato\s+\d+\([^)]+\)\s+em\s+[^:]+:\s*([\s\S]+?)(?=\nRelato\s+\d+|\nVeiculos:|\nEmpenhos:|\nFinaliza[cç][aã]o:|\nNaturezas Finais:|\n\d+\.\d+\s|$)/gi;
  let rm: RegExpExecArray | null;
  while ((rm = relatoRegex.exec(subText)) !== null) {
    const cleaned = normalizeWhitespace(rm[1]);
    if (cleaned) relatos.push(cleaned);
  }
  const fieldReport = relatos.length > 0 ? relatos.join(' | ') : null;

  // Extract vehicles
  const vehicleRegex =
    /\d+\.\s*Placa:\s*([A-Z0-9-]+)\s+Marca\/Modelo:\s*(.+?)\s+Cor:\s*(.+?)\s+Envolvimento:\s*(.+?)(?:\n|$)/gi;
  let vm: RegExpExecArray | null;
  while ((vm = vehicleRegex.exec(fullText)) !== null) {
    vehicles.push({
      incidentProtocol: protocol,
      plate: vm[1].trim().toUpperCase(),
      brandModel: normalizeWhitespace(vm[2]),
      color: normalizeWhitespace(vm[3]),
      involvement: normalizeWhitespace(vm[4]),
    });
  }

  // Extract dispatched units (Empenhos)
  const dispatchedUnitsSet = new Set<string>();
  const empenhoRegex =
    /Empenhos:\s*([\s\S]+?)(?=\nFinaliza[cç][aã]o:|\nNaturezas Finais:|\n\d+\.\d+\s|$)/gi;
  let em: RegExpExecArray | null;
  while ((em = empenhoRegex.exec(subText)) !== null) {
    const rawUnits = normalizeWhitespace(em[1]);
    rawUnits.split(',').forEach((u) => {
      const cleaned = u.trim();
      if (cleaned && cleaned.length > 3) {
        dispatchedUnitsSet.add(cleaned);
      }
    });
  }
  const dispatchedUnits = Array.from(dispatchedUnitsSet);

  // Extract finalization
  const finCatMotivo = extractField(
    subText,
    /Categoria\s*\/\s*Motivo:\s*(.+?)(?:\n|$)/i
  );
  let finalizationCategory: string | null = null;
  let finalizationReason: string | null = null;
  if (finCatMotivo) {
    const parts = finCatMotivo.split('/');
    finalizationCategory = parts[0]?.trim() || null;
    finalizationReason = parts.slice(1).join('/').trim() || null;
  }

  const finalizationDescriptionRaw = extractField(
    subText,
    /Descri[cç][aã]o:\s*([\s\S]+?)(?=\nNaturezas Finais:|\n\d+\.\d+\s|$)/i
  );
  const finalizationDescription =
    finalizationDescriptionRaw && !/^N[aã]o Informado$/i.test(finalizationDescriptionRaw)
      ? finalizationDescriptionRaw
      : null;

  // Extract all entries under "Naturezas Finais:" (e.g., "1. Grupo / Natureza: ...", "2. Grupo / Natureza: ...")
  const natFinalSectionMatch = subText.match(/Naturezas Finais:\s*([\s\S]+)$/i);
  const natFinalSearchText = natFinalSectionMatch ? natFinalSectionMatch[1] : subText;
  const natFinalRegex = /\d+\.\s*Grupo\s*\/\s*Natureza:\s*([^/\n]+)\s*\/\s*([^\n]+)/gi;
  const finalGroups: string[] = [];
  const finalNatures: string[] = [];
  let natMatch: RegExpExecArray | null;
  while ((natMatch = natFinalRegex.exec(natFinalSearchText)) !== null) {
    const grp = normalizeWhitespace(natMatch[1]);
    const nat = normalizeWhitespace(natMatch[2]);
    if (grp && !finalGroups.includes(grp)) finalGroups.push(grp);
    if (nat && !finalNatures.includes(nat)) finalNatures.push(nat);
  }
  const finalGroup = finalGroups.length > 0 ? finalGroups.join(' · ') : null;
  const finalNature = finalNatures.length > 0 ? finalNatures.join(' / ') : null;

  const wasDispatched =
    dispatchedUnits.length > 0 ||
    (finalizationCategory !== null && !/Sem Despacho/i.test(finalizationCategory));

  const isFlagrante =
    /flagrante/i.test(finalizationReason || '') ||
    /auto de pris[aã]o|apreens[aã]o em flagrante|ficou preso|ficaram presos|foragido capturado/i.test(
      `${finalizationReason || ''} ${finalizationDescription || ''} ${fieldReport || ''}`
    );

  const triggeredDate = parseBrDateTime(triggeredAt);
  const triggerHour = triggeredDate ? triggeredDate.getHours() : null;
  const durationMinutes = diffMinutes(triggeredAt, finishedAt);
  const dispatchDelayMinutes = diffMinutes(triggeredAt, occurrenceAt);

  const severity = classifySeverity(
    finalGroup,
    finalNature,
    narrative,
    fieldReport
  );

  return {
    incident: {
      sequenceNumber: seq,
      protocol,
      initialNature,
      finalGroup,
      finalNature,
      callerName,
      callerPhone,
      status,
      triggeredAt,
      occurrenceAt,
      finishedAt,
      triggerHour,
      durationMinutes,
      dispatchDelayMinutes,
      address: cleanAddress,
      locationType,
      latitude,
      longitude,
      agency,
      battalion,
      dispatchedUnits,
      wasDispatched,
      finalizationCategory,
      finalizationReason,
      finalizationDescription,
      narrative,
      fieldReport,
      severity,
      linkedMainProtocol,
      isFlagrante,
    },
    vehicles,
  };
}

export async function parseCiospPdf(
  buffer: Buffer,
  fileName: string
): Promise<ParsedPoliceReport> {
  const { pages, totalPages } = await extractLinesFromPdf(buffer);
  const allLines = pages.flat();

  // Extract global header metadata from first page
  const page1Text = (pages[0] || []).join('\n');
  const searchScopeMatch = page1Text.match(/Pesquisar por:\s*(.+)/i);
  const periodMatch = page1Text.match(
    /Acionamentos:\s*de\s*(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})\s*até\s*(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})/i
  );
  const issuedMatch = page1Text.match(
    /Emitido por\s+(.+?)\s+em\s+(\d{2}\/\d{2}\/\d{4}\s+às\s+\d{2}:\d{2})/i
  );

  const periodStart = periodMatch ? periodMatch[1].trim() : null;
  const periodEnd = periodMatch ? periodMatch[2].trim() : null;
  const issuedBy = issuedMatch ? issuedMatch[1].trim() : null;
  const issuedAt = issuedMatch ? issuedMatch[2].trim() : null;
  const searchScope = searchScopeMatch ? searchScopeMatch[1].trim() : 'Ocorrências';

  // Find where individual incidents start
  const firstIncidentIdx = allLines.findIndex((line) =>
    /^1\s+[A-Z0-9]+-\d+-OC\s*\(Chamado\)/i.test(line)
  );

  const summaryLines =
    firstIncidentIdx > 0 ? allLines.slice(0, firstIncidentIdx) : allLines;

  // Find trailing filters section
  const filtersIdx = allLines.findIndex((line) => /^Filtros aplicados:/i.test(line));
  const rawFilters: string[] = [];
  if (filtersIdx >= 0) {
    for (let i = filtersIdx + 1; i < allLines.length; i++) {
      const l = allLines[i];
      if (!isRepeatedPageChrome(l)) {
        rawFilters.push(l.replace(/^[•\-]\s*/, '').trim());
      }
    }
  }

  const incidentEndIdx =
    filtersIdx > firstIncidentIdx
      ? filtersIdx
      : allLines.findIndex(
          (l, idx) => idx > firstIncidentIdx && /^Ocorr[eê]ncias transferidas:/i.test(l)
        );

  const incidentSectionLines =
    firstIncidentIdx >= 0
      ? allLines
          .slice(
            firstIncidentIdx,
            incidentEndIdx > firstIncidentIdx ? incidentEndIdx : allLines.length
          )
          .filter((l) => !isRepeatedPageChrome(l))
      : [];

  // Parse summary statistics tables
  const summaryData = parseSummaryStatistics(summaryLines);

  // Split incident blocks
  const incidents: ParsedIncident[] = [];
  const vehicles: ParsedVehicle[] = [];
  const incidentStartRegex = /^(\d+)\s+([A-Z0-9]+-\d+-OC)\s*\(Chamado\)/i;

  let currentSeq: number | null = null;
  let currentProto: string | null = null;
  let currentLines: string[] = [];

  for (const line of incidentSectionLines) {
    const m = line.match(incidentStartRegex);
    if (m) {
      if (currentSeq !== null && currentProto !== null) {
        const parsed = parseIncidentBlock(currentSeq, currentProto, currentLines);
        incidents.push(parsed.incident);
        vehicles.push(...parsed.vehicles);
      }
      currentSeq = Number(m[1]);
      currentProto = m[2].trim();
      currentLines = [line];
    } else if (currentSeq !== null) {
      currentLines.push(line);
    }
  }

  if (currentSeq !== null && currentProto !== null) {
    const parsed = parseIncidentBlock(currentSeq, currentProto, currentLines);
    incidents.push(parsed.incident);
    vehicles.push(...parsed.vehicles);
  }

  // Keep strictly occurrences with Situação: Finalizado AND recorded Naturezas Finais
  const rawFinalizedIncidents = incidents.filter((inc) => isCountableIncident(inc));
  const knownSummaryBairros = summaryData.statistics
    .filter((s) => s.dimension === 'bairro' && s.label.trim().length > 2)
    .map((s) => s.label.trim());

  // Prioritize Logradouro/Bairro from Narrativa principal; fallback strictly to Lat/Lng
  const finalizedIncidents = await applyNarrativeLocationPrecedence(
    rawFinalizedIncidents,
    knownSummaryBairros
  );
  const finalizedProtocols = new Set(finalizedIncidents.map((inc) => inc.protocol));

  // Deduplicate vehicles by plate + protocol and keep only those linked to finalized occurrences
  const seenVehicles = new Set<string>();
  const uniqueVehicles = vehicles.filter((v) => {
    if (!finalizedProtocols.has(v.incidentProtocol)) return false;
    const key = `${v.incidentProtocol}:${v.plate}`;
    if (seenVehicles.has(key)) return false;
    seenVehicles.add(key);
    return true;
  });

  // Recompute bairro counts directly from finalized incidents using Narrative -> Lat/Lng precedence
  const nonBairroSummaryStats = summaryData.statistics.filter(
    (s) => s.dimension !== 'bairro'
  );
  const bairroMap = new Map<string, number>();
  for (const inc of finalizedIncidents) {
    const bairro = resolveIncidentNeighborhood(inc, summaryData.statistics);
    if (bairro) {
      bairroMap.set(bairro, (bairroMap.get(bairro) ?? 0) + 1);
    }
  }
  const rebuiltBairroStats: ParsedStatistic[] = Array.from(bairroMap.entries()).map(
    ([label, count]) => ({
      dimension: 'bairro',
      groupName: 'Natal - RN',
      label,
      count,
      secondaryCount: 0,
    })
  );

  const statistics = buildFinalizedStatistics(finalizedIncidents, [
    ...nonBairroSummaryStats,
    ...rebuiltBairroStats,
  ]);

  const {
    totalCalls,
    totalOccurrences,
    totalWithDispatch,
    totalWithoutDispatch,
    totalUnitsDispatched,
    totalFlagrantes,
    avgResponseMinutes,
  } = computeFinalizedSummaryMetrics(finalizedIncidents);

  const title = periodStart
    ? `Relatório CIOSP · ${periodStart.split(' ')[0]}${periodEnd ? ` a ${periodEnd.split(' ')[0]}` : ''}`
    : `Relatório CIOSP · ${fileName.replace(/\.pdf$/i, '')}`;

  const filtersWithStatus = [...rawFilters];
  if (!filtersWithStatus.includes('Situação: Finalizado')) {
    filtersWithStatus.push('Situação: Finalizado');
  }
  if (!filtersWithStatus.includes('Classificação: Naturezas Finais')) {
    filtersWithStatus.push('Classificação: Naturezas Finais');
  }

  return {
    title,
    searchScope,
    periodStart,
    periodEnd,
    issuedBy,
    issuedAt,
    ccoName:
      summaryData.ccoName ||
      'Centro Integrado de Operações de Segurança Pública - Natal',
    rcapName: summaryData.rcapName || 'CIOSP NATAL',
    totalPages,
    totalCalls,
    totalOccurrences,
    totalWithDispatch,
    totalWithoutDispatch,
    totalUnitsDispatched,
    totalFlagrantes,
    avgResponseMinutes,
    rawFilters: filtersWithStatus,
    incidents: finalizedIncidents,
    vehicles: uniqueVehicles,
    statistics,
  };
}
