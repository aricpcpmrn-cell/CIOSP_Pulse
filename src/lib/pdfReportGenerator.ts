import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { PoliceReportSummary, ReportIncident } from '../types.ts';
import {
  PRIORITY_CRIME_META,
  PRIORITY_CRIME_ORDER,
  PriorityCrimeType,
} from './crimeReportUtils.ts';

export interface PdfCrimeItem {
  incident: ReportIncident;
  crimeType: PriorityCrimeType;
  neighborhood: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface PdfNeighborhoodBar {
  bairro: string;
  roubo: number;
  furto: number;
  arrombamento: number;
  homicidio: number;
  tentativa_homicidio: number;
  total: number;
}

export interface GeneratePriorityPdfOptions {
  report: PoliceReportSummary;
  items: PdfCrimeItem[];
  top10Neighborhoods: PdfNeighborhoodBar[];
  enabledTypes: Record<PriorityCrimeType, boolean>;
  chartMode: 'empilhado' | 'total';
  staticMapDataUrl: string | null;
}

type RgbTuple = [number, number, number];

const CRIME_RGB: Record<PriorityCrimeType, RgbTuple> = {
  roubo: [239, 68, 68],
  furto: [245, 158, 11],
  arrombamento: [139, 92, 246],
  homicidio: [153, 27, 27],
  tentativa_homicidio: [234, 88, 12],
};

function sanitizePdfText(value: string | null | undefined): string {
  if (!value) return '-';
  // jsPDF standard Helvetica supports Latin-1 (Portuguese accents included); strip control/non-Latin1 glyphs safely
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .trim();
}

function drawVectorFallbackMap(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  geoItems: PdfCrimeItem[]
) {
  // Light cartographic canvas
  doc.setFillColor(244, 247, 251);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.rect(x, y, w, h, 'FD');

  if (geoItems.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Sem ocorrências georreferenciadas para este recorte.', x + w / 2, y + h / 2, {
      align: 'center',
    });
    return;
  }

  let minLat = 90;
  let maxLat = -90;
  let minLng = 180;
  let maxLng = -180;
  geoItems.forEach((item) => {
    const lat = item.latitude ?? item.incident.latitude!;
    const lng = item.longitude ?? item.incident.longitude!;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  });

  // Add comfortable cartographic padding
  const latSpan = Math.max(maxLat - minLat, 0.025);
  const lngSpan = Math.max(maxLng - minLng, 0.025);
  const padLat = latSpan * 0.16;
  const padLng = lngSpan * 0.16;
  const bMinLat = minLat - padLat;
  const bMaxLat = maxLat + padLat;
  const bMinLng = minLng - padLng;
  const bMaxLng = maxLng + padLng;

  const innerPadX = 14;
  const innerPadY = 9;
  const plotX = x + innerPadX;
  const plotY = y + innerPadY;
  const plotW = w - innerPadX * 2;
  const plotH = h - innerPadY * 2;

  const project = (lat: number, lng: number) => {
    const px = plotX + ((lng - bMinLng) / (bMaxLng - bMinLng)) * plotW;
    const py = plotY + ((bMaxLat - lat) / (bMaxLat - bMinLat)) * plotH;
    return { px, py };
  };

  // Lat/Lng coordinate graticule (4x4 grid)
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.2);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(100, 116, 139);

  for (let i = 0; i <= 4; i++) {
    const gx = plotX + (plotW * i) / 4;
    const gy = plotY + (plotH * i) / 4;
    doc.line(gx, plotY, gx, plotY + plotH);
    doc.line(plotX, gy, plotX + plotW, gy);

    const lngVal = bMinLng + ((bMaxLng - bMinLng) * i) / 4;
    const latVal = bMaxLat - ((bMaxLat - bMinLat) * i) / 4;
    doc.text(`${lngVal.toFixed(3)}`, gx, y + h - 2.2, { align: 'center' });
    doc.text(`${latVal.toFixed(3)}`, x + 1.5, gy + 1.5);
  }

  // Group neighborhood centroids to print subtle neighborhood context labels
  const neighborhoodCenters: Record<string, { sumLat: number; sumLng: number; count: number }> = {};
  geoItems.forEach((item) => {
    const { neighborhood } = item;
    const lat = item.latitude ?? item.incident.latitude!;
    const lng = item.longitude ?? item.incident.longitude!;
    if (!neighborhoodCenters[neighborhood]) {
      neighborhoodCenters[neighborhood] = { sumLat: 0, sumLng: 0, count: 0 };
    }
    neighborhoodCenters[neighborhood].sumLat += lat;
    neighborhoodCenters[neighborhood].sumLng += lng;
    neighborhoodCenters[neighborhood].count += 1;
  });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(148, 163, 184);
  Object.entries(neighborhoodCenters)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .forEach(([name, c]) => {
      const { px, py } = project(c.sumLat / c.count, c.sumLng / c.count);
      doc.text(sanitizePdfText(name).toUpperCase(), px, Math.max(plotY + 4, py - 4.2), {
        align: 'center',
      });
    });

  // Draw markers (homicides on top)
  const ordered = [...geoItems].sort((a, b) => {
    const rank: Record<PriorityCrimeType, number> = {
      furto: 1,
      arrombamento: 2,
      roubo: 3,
      tentativa_homicidio: 4,
      homicidio: 5,
    };
    return rank[a.crimeType] - rank[b.crimeType];
  });

  ordered.forEach((item) => {
    const { crimeType } = item;
    const { px, py } = project(
      item.latitude ?? item.incident.latitude!,
      item.longitude ?? item.incident.longitude!
    );
    const rgb = CRIME_RGB[crimeType];
    const radius = crimeType === 'homicidio' || crimeType === 'tentativa_homicidio' ? 3.1 : 2.6;

    doc.setFillColor(rgb[0], rgb[1], rgb[2]);
    doc.setDrawColor(255, 255, 255);
    doc.setLineWidth(0.5);
    doc.circle(px, py, radius, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.5);
    doc.setTextColor(255, 255, 255);
    doc.text(PRIORITY_CRIME_META[crimeType].glyph, px, py + 1.6, { align: 'center' });
  });

  // North arrow badge (top-right)
  const nx = x + w - 9;
  const ny = y + 9;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.circle(nx, ny, 4.5, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(15, 23, 42);
  doc.text('N', nx, ny + 2.2, { align: 'center' });

  // Approximate metric scale bar (bottom-right)
  const kmPerDegLng = 111.32 * Math.cos(((bMinLat + bMaxLat) / 2) * (Math.PI / 180));
  const totalWidthKm = (bMaxLng - bMinLng) * kmPerDegLng;
  const scaleKm = totalWidthKm > 12 ? 3 : totalWidthKm > 6 ? 2 : 1;
  const scaleBarW = Math.min(34, Math.max(12, (scaleKm / totalWidthKm) * plotW));
  const sx = x + w - scaleBarW - 6;
  const sy = y + h - 6.5;
  doc.setFillColor(255, 255, 255);
  doc.rect(sx - 2, sy - 4.2, scaleBarW + 4, 6.2, 'F');
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(sx, sy, sx + scaleBarW, sy);
  doc.line(sx, sy - 1.5, sx, sy + 0.5);
  doc.line(sx + scaleBarW, sy - 1.5, sx + scaleBarW, sy + 0.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6);
  doc.setTextColor(15, 23, 42);
  doc.text(`${scaleKm} km`, sx + scaleBarW / 2, sy - 1.2, { align: 'center' });
}

function drawVectorColumnChart(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  bars: PdfNeighborhoodBar[],
  enabledTypes: Record<PriorityCrimeType, boolean>,
  chartMode: 'empilhado' | 'total'
) {
  if (bars.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Sem ocorrências para compor o gráfico de bairros.', x + w / 2, y + h / 2, {
      align: 'center',
    });
    return;
  }

  const padLeft = 10;
  const padRight = 6;
  const padTop = 9;
  const padBottom = 22;
  const plotX = x + padLeft;
  const plotY = y + padTop;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const rawMax = Math.max(...bars.map((b) => b.total), 1);
  const yTicks = Math.min(5, Math.max(2, rawMax));
  const yMax = Math.ceil(rawMax / yTicks) * yTicks;

  // Horizontal gridlines & Y-axis labels
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  for (let i = 0; i <= yTicks; i++) {
    const val = Math.round((yMax * i) / yTicks);
    const gy = plotY + plotH - (plotH * i) / yTicks;
    doc.setDrawColor(i === 0 ? 148 : 226, i === 0 ? 163 : 232, i === 0 ? 184 : 240);
    doc.setLineWidth(i === 0 ? 0.35 : 0.2);
    doc.line(plotX, gy, plotX + plotW, gy);
    doc.setTextColor(100, 116, 139);
    doc.text(String(val), plotX - 2, gy + 1.8, { align: 'right' });
  }

  const slotW = plotW / bars.length;
  const barW = Math.min(11, slotW * 0.58);

  bars.forEach((bar, idx) => {
    const cx = plotX + slotW * idx + slotW / 2;
    const bx = cx - barW / 2;
    const baseY = plotY + plotH;

    if (chartMode === 'total') {
      const segH = (bar.total / yMax) * plotH;
      doc.setFillColor(29, 78, 216);
      doc.rect(bx, baseY - segH, barW, segH, 'F');
    } else {
      let currentY = baseY;
      PRIORITY_CRIME_ORDER.forEach((type) => {
        if (!enabledTypes[type]) return;
        const val = bar[type];
        if (val <= 0) return;
        const segH = (val / yMax) * plotH;
        const rgb = CRIME_RGB[type];
        doc.setFillColor(rgb[0], rgb[1], rgb[2]);
        doc.rect(bx, currentY - segH, barW, segH, 'F');
        currentY -= segH;
      });
    }

    // Numeric total above column
    const totalH = (bar.total / yMax) * plotH;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);
    doc.text(String(bar.total), cx, baseY - totalH - 1.8, { align: 'center' });

    // Multi-line neighborhood label under X-axis
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(51, 65, 85);
    const cleanName = sanitizePdfText(bar.bairro);
    const wrapped = doc.splitTextToSize(cleanName, Math.max(slotW - 1.2, 13)) as string[];
    const lines = wrapped.slice(0, 2);
    lines.forEach((line, lIdx) => {
      const trimmed = line.length > 13 ? `${line.slice(0, 12)}.` : line;
      doc.text(trimmed, cx, baseY + 4.2 + lIdx * 3.1, { align: 'center' });
    });
  });

  // Legend centered at the very bottom
  const activeTypes = PRIORITY_CRIME_ORDER.filter((t) => enabledTypes[t]);
  const legendY = y + h - 4.2;
  if (chartMode === 'total') {
    doc.setFillColor(29, 78, 216);
    doc.rect(x + w / 2 - 22, legendY - 2.3, 3.2, 2.4, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(29, 78, 216);
    doc.text('TOTAL DE OCORRÊNCIAS PRIORITÁRIAS', x + w / 2 - 17.5, legendY);
  } else {
    const itemSpacing = Math.min(34, (w - 4) / Math.max(activeTypes.length, 1));
    const totalLegendW = activeTypes.length * itemSpacing;
    let lx = x + (w - totalLegendW) / 2 + 1;
    activeTypes.forEach((type) => {
      const rgb = CRIME_RGB[type];
      doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      doc.rect(lx, legendY - 2.3, 3.0, 2.3, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.2);
      doc.setTextColor(rgb[0], rgb[1], rgb[2]);
      doc.text(PRIORITY_CRIME_META[type].pluralLabel.toUpperCase(), lx + 4.0, legendY);
      lx += itemSpacing;
    });
  }
}

export function generatePriorityCrimePdf(options: GeneratePriorityPdfOptions): {
  blob: Blob;
  fileName: string;
} {
  const { report, items, top10Neighborhoods, enabledTypes, chartMode, staticMapDataUrl } = options;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth(); // 210
  const pageH = doc.internal.pageSize.getHeight(); // 297
  const margin = 12;
  const contentW = pageW - margin * 2; // 186

  const countsByType: Record<PriorityCrimeType, number> = {
    roubo: 0,
    furto: 0,
    arrombamento: 0,
    homicidio: 0,
    tentativa_homicidio: 0,
  };
  items.forEach((it) => {
    countsByType[it.crimeType] += 1;
  });

  const geoItems = items.filter((item) => {
    const lat = item.latitude ?? item.incident.latitude;
    const lng = item.longitude ?? item.incident.longitude;
    return (
      lat !== null &&
      lng !== null &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      Math.abs(lat) > 0.1 &&
      Math.abs(lng) > 0.1
    );
  });

  // ================= PAGE 1: OFFICIAL HEADER =================
  let cursorY = margin;

  // Emblem box
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(margin, cursorY, 10, 10, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(255, 255, 255);
  doc.text('CP', margin + 5, cursorY + 6.4, { align: 'center' });

  // Title block
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(29, 78, 216);
  doc.text('CIOSP PULSE · BOLETIM GEORREFERENCIADO DE INTELIGÊNCIA', margin + 13, cursorY + 2.6);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Relatório de Ocorrências Prioritárias', margin + 13, cursorY + 7.8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  const activeLabels = PRIORITY_CRIME_ORDER.filter((t) => enabledTypes[t])
    .map((t) => PRIORITY_CRIME_META[t].pluralLabel)
    .join(' · ');
  doc.text(`Recorte exclusivo: ${activeLabels}`, margin + 13, cursorY + 11.6);

  // Right metadata block
  const issuedNow = new Date().toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(15, 23, 42);
  doc.text(sanitizePdfText(report.title), pageW - margin, cursorY + 3, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(71, 85, 105);
  if (report.periodStart && report.periodEnd) {
    doc.text(
      `Período: ${sanitizePdfText(report.periodStart)} a ${sanitizePdfText(report.periodEnd)}`,
      pageW - margin,
      cursorY + 7,
      { align: 'right' }
    );
  }
  doc.text(`Emissão: ${issuedNow}`, pageW - margin, cursorY + 11, { align: 'right' });

  cursorY += 14.5;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.6);
  doc.line(margin, cursorY, pageW - margin, cursorY);
  cursorY += 4.5;

  // ================= DYNAMIC KPI SUMMARY STRIP =================
  const kpiGap = 2.2;
  const kpiH = 18;

  const kpiCards: Array<{
    label: string;
    value: number;
    sub: string;
    rgb: RgbTuple;
    glyph?: string;
    fillBg: RgbTuple;
  }> = [
    {
      label: 'Total Prioritárias',
      value: items.length,
      sub: `${geoItems.length} com GPS`,
      rgb: [15, 23, 42],
      fillBg: [248, 250, 252],
    },
    ...PRIORITY_CRIME_ORDER.map((type) => ({
      label: PRIORITY_CRIME_META[type].pluralLabel,
      value: countsByType[type],
      sub:
        items.length > 0
          ? `${Math.round((countsByType[type] / items.length) * 100)}% do recorte`
          : '0% do recorte',
      rgb: CRIME_RGB[type],
      glyph: PRIORITY_CRIME_META[type].glyph,
      fillBg: [255, 255, 255] as RgbTuple,
    })),
  ];

  const kpiW = (contentW - kpiGap * (kpiCards.length - 1)) / kpiCards.length;

  kpiCards.forEach((card, i) => {
    const cx = margin + i * (kpiW + kpiGap);
    doc.setFillColor(card.fillBg[0], card.fillBg[1], card.fillBg[2]);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.roundedRect(cx, cursorY, kpiW, kpiH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, cx + 3, cursorY + 4.8);

    if (card.glyph) {
      doc.setFillColor(card.rgb[0], card.rgb[1], card.rgb[2]);
      doc.circle(cx + kpiW - 4.2, cursorY + 4.3, 2.2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.5);
      doc.setTextColor(255, 255, 255);
      doc.text(card.glyph, cx + kpiW - 4.2, cursorY + 5.7, { align: 'center' });
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(card.rgb[0], card.rgb[1], card.rgb[2]);
    doc.text(String(card.value), cx + 3, cursorY + 12.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(card.sub, cx + 3, cursorY + 16);
  });

  cursorY += kpiH + 5;

  // ================= SECTION 1: GEOREFERENCED MAP =================
  const mapHeaderH = 7.5;
  const mapImgH = 92;
  const mapLegendH = 7.5;
  const mapBoxH = mapHeaderH + mapImgH + mapLegendH;

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, cursorY, contentW, mapBoxH, 2, 2, 'S');
  doc.rect(margin, cursorY, contentW, mapHeaderH, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    '1. Mapa Georreferenciado - Roubo, Furto, Arrombamento, Homicídio e Tent. de Homicídio',
    margin + 3.5,
    cursorY + 5.1
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(100, 116, 139);
  doc.text(`${geoItems.length} pontos georreferenciados`, pageW - margin - 3.5, cursorY + 5.1, {
    align: 'right',
  });

  const mapAreaY = cursorY + mapHeaderH;
  if (staticMapDataUrl && geoItems.length > 0) {
    try {
      doc.addImage(staticMapDataUrl, 'PNG', margin + 0.3, mapAreaY, contentW - 0.6, mapImgH);
    } catch {
      drawVectorFallbackMap(doc, margin + 0.3, mapAreaY, contentW - 0.6, mapImgH, geoItems);
    }
  } else {
    drawVectorFallbackMap(doc, margin + 0.3, mapAreaY, contentW - 0.6, mapImgH, geoItems);
  }

  // Map legend strip
  const mapLegendY = mapAreaY + mapImgH;
  doc.setFillColor(248, 250, 252);
  doc.rect(margin + 0.2, mapLegendY, contentW - 0.4, mapLegendH - 0.2, 'F');
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, mapLegendY, pageW - margin, mapLegendY);

  let mlx = margin + 3.5;
  const legendStep = Math.min(31.5, (contentW - 36) / PRIORITY_CRIME_ORDER.length);
  PRIORITY_CRIME_ORDER.forEach((type) => {
    const rgb = CRIME_RGB[type];
    const meta = PRIORITY_CRIME_META[type];
    doc.setFillColor(rgb[0], rgb[1], rgb[2]);
    doc.circle(mlx + 1.6, mapLegendY + 3.8, 1.9, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.2);
    doc.setTextColor(255, 255, 255);
    doc.text(meta.glyph, mlx + 1.6, mapLegendY + 5.0, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.4);
    doc.setTextColor(51, 65, 85);
    doc.text(`${meta.label} (${countsByType[type]})`, mlx + 4.4, mapLegendY + 4.8);
    mlx += legendStep;
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.2);
  doc.setTextColor(100, 116, 139);
  doc.text('Narrativa / GPS · CIOSP', pageW - margin - 3.0, mapLegendY + 4.8, { align: 'right' });

  cursorY += mapBoxH + 5;

  // ================= SECTION 2: TOP 10 BAIRROS VECTOR COLUMN CHART =================
  const chartBoxH = pageH - cursorY - 14; // Fill remaining A4 page cleanly (~100mm)
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(margin, cursorY, contentW, chartBoxH, 2, 2, 'FD');

  doc.setFillColor(248, 250, 252);
  doc.rect(margin + 0.2, cursorY + 0.2, contentW - 0.4, 8, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    '2. Top 10 Bairros - Maiores Índices (Roubo, Furto, Arrombamento, Homicídio e Tent. de Homicídio)',
    margin + 3.5,
    cursorY + 5.4
  );

  drawVectorColumnChart(
    doc,
    margin + 2,
    cursorY + 9,
    contentW - 4,
    chartBoxH - 10,
    top10Neighborhoods,
    enabledTypes,
    chartMode
  );

  // ================= PAGE 2+: DETAILED NOMINAL TABLE =================
  doc.addPage('a4', 'portrait');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `3. Relação Nominal das Ocorrências Prioritárias (${items.length})`,
    margin,
    margin + 4
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `${sanitizePdfText(report.title)} · Recorte: ${activeLabels}`,
    margin,
    margin + 8.5
  );

  autoTable(doc, {
    startY: margin + 12,
    margin: { left: margin, right: margin, bottom: 16 },
    head: [['Tipo', 'Protocolo / Data', 'Natureza', 'Bairro', 'Endereço', 'Batalhão']],
    body: items.map(({ incident, crimeType, neighborhood, address }) => [
      PRIORITY_CRIME_META[crimeType].label,
      `${sanitizePdfText(incident.protocol)}\n${sanitizePdfText(incident.triggeredAt)}`,
      sanitizePdfText(incident.finalNature ?? 'Não classificada'),
      sanitizePdfText(neighborhood),
      sanitizePdfText(address ?? incident.address),
      sanitizePdfText(incident.battalion),
    ]),
    styles: {
      font: 'helvetica',
      fontSize: 7.2,
      cellPadding: 2.2,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      valign: 'middle',
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.2,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 22, fontStyle: 'bold' },
      1: { cellWidth: 37 },
      2: { cellWidth: 32 },
      3: { cellWidth: 24 },
      4: { cellWidth: 53 },
      5: { cellWidth: 18, halign: 'right' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 0) {
        const rowItem = items[data.row.index];
        if (rowItem) {
          data.cell.styles.textColor = CRIME_RGB[rowItem.crimeType];
        }
      }
    },
  });

  // ================= PAGE FOOTERS ON ALL PAGES =================
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(margin, pageH - 10.5, pageW - margin, pageH - 10.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `CIOSP Pulse · Relatório Georreferenciado de Ocorrências Prioritárias · Emitido em ${issuedNow}`,
      margin,
      pageH - 6.5
    );
    doc.text(`Página ${p} de ${totalPages}`, pageW - margin, pageH - 6.5, { align: 'right' });
  }

  const safeSlug = sanitizePdfText(report.title)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const fileName = `Relatorio_Prioritario_${safeSlug || 'CIOSP'}.pdf`;

  return {
    blob: doc.output('blob'),
    fileName,
  };
}
