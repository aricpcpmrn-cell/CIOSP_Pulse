import ExcelJS from 'exceljs';
import {
  ParsedIncident,
  ParsedPoliceReport,
  ParsedStatistic,
  ParsedVehicle,
} from './ciospParser.ts';
import {
  hasFinalNature,
  isFinalizedIncidentStatus,
} from './incidentFilter.ts';
import { resolveIncidentNeighborhood } from './crimeReportUtils.ts';
import { applyNarrativeLocationPrecedence } from './narrativeGeocoder.ts';

function normalizeKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function parseCoordinate(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < min || raw > max || Math.abs(raw) < 0.0001) {
      return null;
    }
    return raw;
  }
  const str = String(raw)
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!str) return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num < min || num > max || Math.abs(num) < 0.0001) {
    return null;
  }
  return num;
}

function parseBooleanFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw > 0;
  const text = normalizeKey(String(raw ?? ''));
  return ['sim', 's', 'true', '1', 'yes', 'flagrante', 'empenhado'].includes(text);
}

function inferSeverity(
  nature: string,
  isFlagrante: boolean
): 'critica' | 'alta' | 'media' | 'baixa' {
  const n = normalizeKey(nature);
  if (
    /homicidio|latrocinio|feminicidio|arma_de_fogo|disparo|sequestro|estupro|trafico/.test(n)
  ) {
    return 'critica';
  }
  if (
    /roubo|furto|arrombamento|violencia_domestica|maria_da_penha|lesao_corporal|agressao/.test(n) ||
    isFlagrante
  ) {
    return 'alta';
  }
  if (/ameaca|desacato|perturbacao|acidente|dano|invasao/.test(n)) {
    return 'media';
  }
  return 'baixa';
}

function extractHour(dateTimeStr: string | null): number | null {
  if (!dateTimeStr) return null;
  const m = dateTimeStr.match(/\b([01]?\d|2[0-3]):[0-5]\d/);
  if (!m) return null;
  const h = Number(m[1]);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : null;
}

function formatDateValue(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const dd = String(raw.getDate()).padStart(2, '0');
    const mm = String(raw.getMonth() + 1).padStart(2, '0');
    const yyyy = String(raw.getFullYear());
    const hh = String(raw.getHours()).padStart(2, '0');
    const mi = String(raw.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }
  const s = String(raw).trim();
  return s || null;
}

function pickColumn(
  row: Record<string, unknown>,
  candidates: string[]
): unknown {
  for (const key of candidates) {
    if (
      Object.prototype.hasOwnProperty.call(row, key) &&
      row[key] !== undefined &&
      row[key] !== null &&
      String(row[key]).trim() !== ''
    ) {
      return row[key];
    }
  }
  return null;
}

function parseCombinedLatLng(raw: unknown): { lat: number; lng: number } | null {
  if (!raw) return null;
  const text = String(raw).trim();
  const match = text.match(/(-?\d{1,2}[.,]\d+)\s*[,;\s/]+\s*(-?\d{1,3}[.,]\d+)/);
  if (!match) return null;
  const lat = parseCoordinate(match[1], -90, 90);
  const lng = parseCoordinate(match[2], -180, 180);
  if (lat === null || lng === null) return null;
  return { lat, lng };
}

function detectCsvDelimiter(firstLine: string): string {
  const candidates = [';', ',', '\t'];
  let best = ',';
  let bestCount = -1;
  for (const sep of candidates) {
    const count = firstLine.split(sep).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = sep;
    }
  }
  return best;
}

function parseCsvMatrix(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  const firstNewLine = cleaned.indexOf('\n');
  const firstLine = firstNewLine >= 0 ? cleaned.slice(0, firstNewLine) : cleaned;
  const delimiter = detectCsvDelimiter(firstLine);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

function unwrapExcelCellValue(value: ExcelJS.CellValue): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return value.result;
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
  }
  return value;
}

async function readRowsFromBuffer(
  buffer: Buffer,
  fileName: string
): Promise<{ sheetName: string; rows: Record<string, unknown>[] }> {
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.csv')) {
    let text = buffer.toString('utf-8');
    if (text.includes('\uFFFD')) {
      text = buffer.toString('latin1');
    }
    const matrix = parseCsvMatrix(text);
    if (matrix.length < 2) {
      throw new Error('Arquivo CSV sem linhas de dados.');
    }
    const headers = matrix[0].map((h, idx) => normalizeKey(h) || `col_${idx + 1}`);
    const rows: Record<string, unknown>[] = [];
    for (let i = 1; i < matrix.length; i++) {
      const cells = matrix[i];
      const obj: Record<string, unknown> = Object.create(null);
      headers.forEach((header, cIdx) => {
        obj[header] = cells[cIdx] ?? null;
      });
      rows.push(obj);
    }
    return { sheetName: 'CSV', rows };
  }

  if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
    throw new Error(
      'Formato binário legado .xls não suportado. Salve a planilha como .xlsx ou .csv e importe novamente.'
    );
  }

  const workbook = new ExcelJS.Workbook();
  const arrayBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  );
  await workbook.xlsx.load(arrayBuffer as ArrayBuffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet || worksheet.rowCount < 2) {
    throw new Error('Planilha Excel vazia ou sem linhas de dados.');
  }

  const headerRow = worksheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    const val = unwrapExcelCellValue(cell.value);
    headers[colNumber] = normalizeKey(String(val ?? '')) || `col_${colNumber}`;
  });

  const rows: Record<string, unknown>[] = [];
  for (let r = 2; r <= worksheet.rowCount; r++) {
    const row = worksheet.getRow(r);
    const obj: Record<string, unknown> = Object.create(null);
    let hasValue = false;
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const key = headers[colNumber];
      if (!key) return;
      const val = unwrapExcelCellValue(cell.value);
      if (val !== null && val !== undefined && String(val).trim() !== '') {
        obj[key] = val;
        hasValue = true;
      }
    });
    if (hasValue) rows.push(obj);
  }

  return { sheetName: worksheet.name || 'Planilha1', rows };
}

/**
 * Parses police incident CSV or Excel (.xlsx) spreadsheets directly into ParsedPoliceReport.
 * Strictly prioritizes existing latitude/longitude columns from the uploaded file and NEVER sends
 * sensitive police records to any external geocoding service.
 */
export async function parseCiospSpreadsheet(
  buffer: Buffer,
  fileName: string
): Promise<ParsedPoliceReport> {
  const { sheetName, rows } = await readRowsFromBuffer(buffer, fileName);

  if (rows.length === 0) {
    throw new Error('Nenhuma linha de ocorrência encontrada na planilha.');
  }

  const incidents: ParsedIncident[] = [];
  const vehicles: ParsedVehicle[] = [];
  const natureCounts: Record<string, number> = {};
  const finalNatureCounts: Record<string, number> = {};
  const neighborhoodCounts: Record<string, number> = {};
  const battalionStats: Record<string, { withDispatch: number; withoutDispatch: number }> = {};
  const finalizationCounts: Record<string, number> = {};

  let totalWithDispatch = 0;
  let totalWithoutDispatch = 0;
  let totalFlagrantes = 0;
  let firstDate: string | null = null;
  let lastDate: string | null = null;

  rows.forEach((row, index) => {
    // Prioritize explicit latitude/longitude columns directly from CSV/Excel
    let latitude = parseCoordinate(
      pickColumn(row, [
        'latitude',
        'lat',
        'lat_ocorrencia',
        'latitude_ocorrencia',
        'coord_y',
        'y',
        'geo_lat',
      ]),
      -90,
      90
    );
    let longitude = parseCoordinate(
      pickColumn(row, [
        'longitude',
        'lng',
        'lon',
        'long',
        'lng_ocorrencia',
        'longitude_ocorrencia',
        'coord_x',
        'x',
        'geo_lng',
        'geo_lon',
      ]),
      -180,
      180
    );

    if (latitude === null || longitude === null) {
      const combined = parseCombinedLatLng(
        pickColumn(row, ['coordenadas', 'coordenada', 'lat_lng', 'latlong', 'gps', 'localizacao'])
      );
      if (combined) {
        latitude = combined.lat;
        longitude = combined.lng;
      }
    }

    const protocolRaw = pickColumn(row, [
      'protocolo',
      'protocol',
      'ocorrencia',
      'bo',
      'numero_bo',
      'chamado',
      'id',
      'codigo',
    ]);
    const protocol = protocolRaw
      ? String(protocolRaw).trim()
      : `PLAN-${String(index + 1).padStart(4, '0')}`;

    const hasExplicitFinalNatureColumn = Object.keys(row).some((k) => {
      const nk = normalizeKey(k);
      return (
        nk === 'natureza_final' ||
        nk === 'naturezas_finais' ||
        nk === 'subnatureza' ||
        nk === 'enquadramento' ||
        nk.includes('natureza_final') ||
        nk.includes('naturezas_finais')
      );
    });

    const finalNatureRaw = pickColumn(row, [
      'natureza_final',
      'naturezas_finais',
      'subnatureza',
      'enquadramento',
    ]);
    const genericNatureRaw = pickColumn(row, [
      'natureza',
      'tipo',
      'tipo_crime',
      'tipologia',
      'crime',
      'delito',
      'classificacao',
      'ocorrencia_tipo',
    ]);
    const initialNatureRaw = pickColumn(row, ['natureza_inicial']) ?? genericNatureRaw;

    const resolvedFinalNatureRaw = hasExplicitFinalNatureColumn
      ? finalNatureRaw
      : finalNatureRaw ?? genericNatureRaw;

    const finalNature = resolvedFinalNatureRaw
      ? String(resolvedFinalNatureRaw).trim().toUpperCase()
      : null;

    if (!hasFinalNature(finalNature)) {
      return;
    }

    const initialNature = initialNatureRaw
      ? String(initialNatureRaw).trim().toUpperCase()
      : finalNature!;

    const neighborhoodRaw = pickColumn(row, [
      'bairro',
      'neighborhood',
      'setor',
      'regiao',
      'localidade',
    ]);
    const neighborhood = neighborhoodRaw ? String(neighborhoodRaw).trim() : null;

    const addressRaw = pickColumn(row, ['endereco', 'logradouro', 'rua', 'local', 'address']);
    const addressBase = addressRaw ? String(addressRaw).trim() : null;
    const address =
      addressBase && neighborhood && !normalizeKey(addressBase).includes(normalizeKey(neighborhood))
        ? `${addressBase} - ${neighborhood}`
        : addressBase || (neighborhood ? `${neighborhood}` : null);

    const battalionRaw = pickColumn(row, [
      'batalhao',
      'battalion',
      'opm',
      'aisp',
      'unidade',
      'ra',
      'area',
      'cia',
    ]);
    const battalion = battalionRaw ? String(battalionRaw).trim() : null;

    const triggeredAt = formatDateValue(
      pickColumn(row, [
        'data_hora',
        'data_acionamento',
        'acionamento',
        'data_fato',
        'data_ocorrencia',
        'data',
        'triggered_at',
      ])
    );
    const hourCol = pickColumn(row, ['hora', 'hora_fato', 'trigger_hour']);
    let triggerHour = extractHour(triggeredAt);
    if (triggerHour === null && hourCol !== null) {
      const fromCol = extractHour(String(hourCol));
      if (fromCol !== null) {
        triggerHour = fromCol;
      } else {
        const numericHour = Number(hourCol);
        if (Number.isInteger(numericHour) && numericHour >= 0 && numericHour <= 23) {
          triggerHour = numericHour;
        }
      }
    }

    if (triggeredAt) {
      if (!firstDate) firstDate = triggeredAt;
      lastDate = triggeredAt;
    }

    const statusColRaw = pickColumn(row, ['situacao', 'status']);
    if (statusColRaw !== null && !isFinalizedIncidentStatus(String(statusColRaw))) {
      return;
    }

    const finalizationReasonRaw = pickColumn(row, [
      'motivo_finalizacao',
      'finalizacao',
      'desfecho',
      'resultado',
    ]);
    const finalizationReason = finalizationReasonRaw
      ? String(finalizationReasonRaw).trim().toUpperCase()
      : null;

    const flagranteCol = pickColumn(row, ['flagrante', 'is_flagrante', 'prisao_flagrante']);
    const isFlagrante =
      (flagranteCol !== null && parseBooleanFlag(flagranteCol)) ||
      /flagrante/i.test(finalizationReason || '');

    const dispatchedUnitsRaw = pickColumn(row, ['viatura', 'viaturas', 'vtr', 'guarnicao']);
    const dispatchedUnits = dispatchedUnitsRaw
      ? String(dispatchedUnitsRaw)
          .split(/[,;/]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const dispatchCol = pickColumn(row, ['empenho', 'com_empenho', 'despachado', 'was_dispatched']);
    const wasDispatched =
      dispatchedUnits.length > 0 ||
      (dispatchCol !== null ? parseBooleanFlag(dispatchCol) : true);

    const severityRaw = pickColumn(row, ['gravidade', 'severidade', 'prioridade', 'severity']);
    const normalizedSev = severityRaw ? normalizeKey(String(severityRaw)) : '';
    const severity: 'critica' | 'alta' | 'media' | 'baixa' =
      normalizedSev === 'critica' ||
      normalizedSev === 'alta' ||
      normalizedSev === 'media' ||
      normalizedSev === 'baixa'
        ? normalizedSev
        : inferSeverity(finalNature!, isFlagrante);

    const narrativeRaw = pickColumn(row, [
      'relato',
      'historico',
      'descricao',
      'narrative',
      'observacao',
    ]);
    const fieldReportRaw = pickColumn(row, ['relatorio_campo', 'field_report', 'providencias']);

    const plateRaw = pickColumn(row, ['placa', 'plate', 'veiculo_placa']);
    if (plateRaw) {
      const plate = String(plateRaw).trim().toUpperCase();
      if (plate.length >= 6) {
        const modelRaw = pickColumn(row, ['veiculo', 'marca_modelo', 'modelo']);
        const colorRaw = pickColumn(row, ['cor', 'veiculo_cor']);
        vehicles.push({
          incidentProtocol: protocol,
          plate,
          brandModel: modelRaw ? String(modelRaw).trim() : null,
          color: colorRaw ? String(colorRaw).trim() : null,
          involvement: finalNature,
        });
      }
    }

    incidents.push({
      sequenceNumber: index + 1,
      protocol,
      initialNature,
      finalGroup: null,
      finalNature,
      callerName: null,
      callerPhone: null,
      status: 'Finalizado',
      triggeredAt,
      occurrenceAt: triggeredAt,
      finishedAt: null,
      triggerHour,
      durationMinutes: null,
      dispatchDelayMinutes: null,
      address,
      locationType: null,
      latitude,
      longitude,
      agency: 'CIOSP / Planilha',
      battalion,
      dispatchedUnits,
      wasDispatched,
      finalizationCategory: null,
      finalizationReason,
      finalizationDescription: null,
      narrative: narrativeRaw ? String(narrativeRaw).trim() : null,
      fieldReport: fieldReportRaw ? String(fieldReportRaw).trim() : null,
      severity,
      linkedMainProtocol: null,
      isFlagrante,
    });

    if (wasDispatched) totalWithDispatch += 1;
    else totalWithoutDispatch += 1;
    if (isFlagrante) totalFlagrantes += 1;

    if (finalNature) {
      finalNatureCounts[finalNature] = (finalNatureCounts[finalNature] ?? 0) + 1;
    }
    if (neighborhood) {
      neighborhoodCounts[neighborhood] = (neighborhoodCounts[neighborhood] ?? 0) + 1;
    }
    if (battalion) {
      if (!battalionStats[battalion]) {
        battalionStats[battalion] = { withDispatch: 0, withoutDispatch: 0 };
      }
      if (wasDispatched) battalionStats[battalion].withDispatch += 1;
      else battalionStats[battalion].withoutDispatch += 1;
    }
    if (finalizationReason) {
      finalizationCounts[finalizationReason] = (finalizationCounts[finalizationReason] ?? 0) + 1;
    }
  });

  const knownBairros = Object.keys(neighborhoodCounts);
  const enrichedIncidents = await applyNarrativeLocationPrecedence(incidents, knownBairros);

  const statHint = knownBairros.map((label) => ({ dimension: 'bairro', label }));
  const resolvedNeighborhoodCounts: Record<string, number> = {};
  for (const inc of enrichedIncidents) {
    const b = resolveIncidentNeighborhood(inc, statHint);
    if (b) {
      resolvedNeighborhoodCounts[b] = (resolvedNeighborhoodCounts[b] ?? 0) + 1;
    }
  }

  const statistics: ParsedStatistic[] = [
    ...Object.entries(finalNatureCounts).map(([label, count]) => ({
      dimension: 'natureza_final',
      groupName: null,
      label,
      count,
      secondaryCount: 0,
    })),
    ...Object.entries(resolvedNeighborhoodCounts).map(([label, count]) => ({
      dimension: 'bairro',
      groupName: null,
      label,
      count,
      secondaryCount: 0,
    })),
    ...Object.entries(battalionStats).map(([label, vals]) => ({
      dimension: 'empenhos_batalhao',
      groupName: null,
      label,
      count: vals.withDispatch,
      secondaryCount: vals.withoutDispatch,
    })),
    ...Object.entries(finalizationCounts).map(([label, count]) => ({
      dimension: 'motivo_finalizacao',
      groupName: null,
      label,
      count,
      secondaryCount: 0,
    })),
  ];

  const baseTitle = fileName
    .replace(/\.(csv|xlsx|xls)$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();

  return {
    title: baseTitle || 'Planilha de Ocorrências',
    searchScope: 'Importação CSV/Excel (Coordenadas Originais)',
    periodStart: firstDate,
    periodEnd: lastDate,
    issuedBy: 'Upload CSV/Excel',
    issuedAt: new Date().toLocaleString('pt-BR'),
    ccoName: sheetName,
    rcapName: null,
    totalPages: 1,
    totalCalls: enrichedIncidents.length,
    totalOccurrences: enrichedIncidents.length,
    totalWithDispatch,
    totalWithoutDispatch,
    totalUnitsDispatched: enrichedIncidents.reduce(
      (acc, i) => acc + i.dispatchedUnits.length,
      0
    ),
    totalFlagrantes,
    avgResponseMinutes: null,
    rawFilters: [`Arquivo: ${fileName}`, `Aba: ${sheetName}`],
    incidents: enrichedIncidents,
    vehicles,
    statistics,
  };
}
