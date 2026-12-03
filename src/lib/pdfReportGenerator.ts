import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { PoliceReportSummary, ReportIncident } from '../types.ts';
import {
  PRIORITY_CRIME_META,
  PRIORITY_CRIME_ORDER,
  PriorityCrimeType,
} from './crimeReportUtils.ts';
import {
  ANALYTICS_PALETTE_RGB,
  PRINT_TIME_SLOTS,
  ReportPrintAnalytics,
  computeReportPrintAnalytics,
} from './printAnalytics.ts';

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
  analytics?: ReportPrintAnalytics;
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

function drawCardFrame(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  subtitle?: string
): number {
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(x, y, w, h, 2, 2, 'FD');

  const headerH = subtitle ? 11.5 : 8;
  doc.setFillColor(248, 250, 252);
  doc.rect(x + 0.2, y + 0.2, w - 0.4, headerH, 'F');
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.2);
  doc.line(x, y + headerH, x + w, y + headerH);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text(sanitizePdfText(title), x + 3.2, y + 5.1);

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(sanitizePdfText(subtitle), x + 3.2, y + 9.4);
  }

  return y + headerH;
}

function drawNatureHorizontalChart(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  analytics: ReportPrintAnalytics
) {
  const rows = analytics.natureRanking;
  if (rows.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhuma natureza registrada neste período.', x + w / 2, y + h / 2, {
      align: 'center',
    });
    return;
  }

  const maxVal = Math.max(...rows.map((r) => r.count), 1);
  const padTop = 5;
  const padBottom = 4;
  const availH = h - padTop - padBottom;
  const rowStep = Math.min(12.2, availH / rows.length);
  const barH = Math.min(4.8, rowStep * 0.42);
  const barX = x + 3.5;
  const barMaxW = w - 20;

  rows.forEach((row, idx) => {
    const ry = y + padTop + idx * rowStep;
    const label = sanitizePdfText(row.rawLabel).toUpperCase();
    const trimmed = label.length > 36 ? `${label.slice(0, 35)}.` : label;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.3);
    doc.setTextColor(51, 65, 85);
    doc.text(trimmed, barX, ry + 2.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`${row.count} (${row.pct}%)`, x + w - 3.5, ry + 2.5, { align: 'right' });

    const trackY = ry + 3.8;
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(barX, trackY, barMaxW + 13, barH, 1, 1, 'F');

    const fillW = Math.max(1.5, (row.count / maxVal) * (barMaxW + 13));
    doc.setFillColor(row.rgb[0], row.rgb[1], row.rgb[2]);
    doc.roundedRect(barX, trackY, fillW, barH, 1, 1, 'F');
  });
}

function drawDonutSector(
  doc: jsPDF,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  rgb: RgbTuple
) {
  const sweep = endAngle - startAngle;
  if (sweep <= 0.001) return;
  const steps = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 72));
  const points: Array<[number, number]> = [];
  let prevX = cx;
  let prevY = cy;

  const firstX = cx + Math.cos(startAngle) * radius;
  const firstY = cy + Math.sin(startAngle) * radius;
  points.push([firstX - prevX, firstY - prevY]);
  prevX = firstX;
  prevY = firstY;

  for (let i = 1; i <= steps; i++) {
    const angle = startAngle + (sweep * i) / steps;
    const nx = cx + Math.cos(angle) * radius;
    const ny = cy + Math.sin(angle) * radius;
    points.push([nx - prevX, ny - prevY]);
    prevX = nx;
    prevY = ny;
  }

  doc.setFillColor(rgb[0], rgb[1], rgb[2]);
  doc.setDrawColor(255, 255, 255);
  doc.setLineWidth(0.5);
  doc.lines(points, cx, cy, [1, 1], 'FD', true);
}

function drawFinalizationDonutChart(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  analytics: ReportPrintAnalytics
) {
  const slices = analytics.finalizationData;
  if (slices.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhum motivo de finalização registrado.', x + w / 2, y + h / 2, {
      align: 'center',
    });
    return;
  }

  const total = slices.reduce((acc, s) => acc + s.value, 0) || 1;
  const outerR = Math.min(23, h * 0.25);
  const innerR = outerR * 0.54;
  const cx = x + w / 2;
  const cy = y + outerR + 6;

  let currentAngle = -Math.PI / 2;
  slices.forEach((slice) => {
    const sweep = (slice.value / total) * Math.PI * 2;
    drawDonutSector(doc, cx, cy, outerR, currentAngle, currentAngle + sweep, slice.rgb);
    currentAngle += sweep;
  });

  // White inner cutout for crisp donut appearance
  doc.setFillColor(255, 255, 255);
  doc.circle(cx, cy, innerR, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(String(total), cx, cy + 1.2, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.8);
  doc.setTextColor(100, 116, 139);
  doc.text('CHAMADOS', cx, cy + 4.8, { align: 'center' });

  // Structured color-coded legend beneath the donut
  let ly = cy + outerR + 6.5;
  const lineStep = Math.min(6.4, (y + h - ly - 2) / Math.max(slices.length, 1));
  slices.forEach((slice) => {
    doc.setFillColor(slice.rgb[0], slice.rgb[1], slice.rgb[2]);
    doc.roundedRect(x + 3.5, ly - 2.3, 2.6, 2.6, 0.4, 0.4, 'F');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(30, 41, 59);
    const clean = sanitizePdfText(slice.label);
    const trimmed = clean.length > 34 ? `${clean.slice(0, 33)}.` : clean;
    doc.text(trimmed, x + 7.4, ly - 0.1);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.3);
    doc.setTextColor(slice.rgb[0], slice.rgb[1], slice.rgb[2]);
    doc.text(`${slice.value} (${slice.pct}%)`, x + w - 3.5, ly - 0.1, { align: 'right' });

    ly += lineStep;
  });
}

function drawHourlyColumnChart(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  analytics: ReportPrintAnalytics
) {
  const { buckets, maxHourVal } = analytics.hourlyDistribution;
  const padLeft = 9;
  const padRight = 3.5;
  const padTop = 9;
  const padBottom = 14;
  const plotX = x + padLeft;
  const plotY = y + padTop;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const yTicks = Math.min(4, Math.max(2, maxHourVal));
  const yMax = Math.ceil(maxHourVal / yTicks) * yTicks;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.2);
  for (let i = 0; i <= yTicks; i++) {
    const val = Math.round((yMax * i) / yTicks);
    const gy = plotY + plotH - (plotH * i) / yTicks;
    doc.setDrawColor(i === 0 ? 148 : 226, i === 0 ? 163 : 232, i === 0 ? 184 : 240);
    doc.setLineWidth(i === 0 ? 0.3 : 0.18);
    doc.line(plotX, gy, plotX + plotW, gy);
    doc.setTextColor(100, 116, 139);
    doc.text(String(val), plotX - 1.8, gy + 1.5, { align: 'right' });
  }

  const slotW = plotW / 24;
  const barW = Math.max(1.8, slotW * 0.66);
  const baseY = plotY + plotH;

  buckets.forEach((b, idx) => {
    const cx = plotX + slotW * idx + slotW / 2;
    const bx = cx - barW / 2;
    const isPeak = b.total > 0 && b.total >= maxHourVal * 0.8;

    if (b.total > 0) {
      const barH = Math.max(1.2, (b.total / yMax) * plotH);
      if (isPeak) {
        doc.setFillColor(239, 68, 68);
      } else {
        doc.setFillColor(59, 130, 246);
      }
      doc.rect(bx, baseY - barH, barW, barH, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.4);
      doc.setTextColor(isPeak ? 185 : 51, isPeak ? 28 : 65, isPeak ? 28 : 85);
      doc.text(String(b.total), cx, baseY - barH - 1.2, { align: 'center' });
    } else {
      doc.setFillColor(226, 232, 240);
      doc.rect(bx, baseY - 0.6, barW, 0.6, 'F');
    }

    // Show every 2nd hour label cleanly to avoid crowding (00h, 02h, ..., 22h) + 23h
    if (idx % 2 === 0 || idx === 23) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.5);
      doc.setTextColor(100, 116, 139);
      doc.text(String(idx).padStart(2, '0'), cx, baseY + 3.8, { align: 'center' });
    }
  });

  // Compact footer legend
  const legY = y + h - 3.5;
  doc.setFillColor(239, 68, 68);
  doc.rect(plotX, legY - 2.1, 2.8, 2.1, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6);
  doc.setTextColor(71, 85, 105);
  doc.text('Faixa de Pico (>=80%)', plotX + 3.8, legY);

  doc.setFillColor(59, 130, 246);
  doc.rect(plotX + 34, legY - 2.1, 2.8, 2.1, 'F');
  doc.text('Demais Horários (00h–23h)', plotX + 37.8, legY);
}

function drawWeekdayColumnChart(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  analytics: ReportPrintAnalytics
) {
  const { counts, maxDayVal } = analytics.weekdayDistribution;
  const padLeft = 9;
  const padRight = 3.5;
  const padTop = 9;
  const padBottom = 14;
  const plotX = x + padLeft;
  const plotY = y + padTop;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const yTicks = Math.min(4, Math.max(2, maxDayVal));
  const yMax = Math.ceil(maxDayVal / yTicks) * yTicks;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.2);
  for (let i = 0; i <= yTicks; i++) {
    const val = Math.round((yMax * i) / yTicks);
    const gy = plotY + plotH - (plotH * i) / yTicks;
    doc.setDrawColor(i === 0 ? 148 : 226, i === 0 ? 163 : 232, i === 0 ? 184 : 240);
    doc.setLineWidth(i === 0 ? 0.3 : 0.18);
    doc.line(plotX, gy, plotX + plotW, gy);
    doc.setTextColor(100, 116, 139);
    doc.text(String(val), plotX - 1.8, gy + 1.5, { align: 'right' });
  }

  const slotW = plotW / counts.length;
  const barW = Math.min(6.4, slotW * 0.62);
  const baseY = plotY + plotH;

  counts.forEach((d, idx) => {
    const cx = plotX + slotW * idx + slotW / 2;
    const bx = cx - barW / 2;
    const isPeak = d.total > 0 && d.total === maxDayVal;
    const rgb = isPeak
      ? ([139, 92, 246] as RgbTuple)
      : ANALYTICS_PALETTE_RGB[idx % ANALYTICS_PALETTE_RGB.length];

    if (d.total > 0) {
      const barH = Math.max(1.2, (d.total / yMax) * plotH);
      doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      doc.rect(bx, baseY - barH, barW, barH, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(15, 23, 42);
      doc.text(String(d.total), cx, baseY - barH - 1.5, { align: 'center' });
    } else {
      doc.setFillColor(226, 232, 240);
      doc.rect(bx, baseY - 0.6, barW, 0.6, 'F');
    }

    doc.setFont('helvetica', isPeak ? 'bold' : 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(isPeak ? 109 : 71, isPeak ? 40 : 85, isPeak ? 217 : 105);
    doc.text(sanitizePdfText(d.day), cx, baseY + 4.2, { align: 'center' });
  });

  if (analytics.weekdayDistribution.peakDayLabel) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Maior concentração: ${sanitizePdfText(analytics.weekdayDistribution.peakDayLabel)} (${maxDayVal} ocorrências)`,
      x + w / 2,
      y + h - 3.5,
      { align: 'center' }
    );
  }
}

export function generatePriorityCrimePdf(options: GeneratePriorityPdfOptions): {
  blob: Blob;
  fileName: string;
} {
  const { report, items, top10Neighborhoods, enabledTypes, chartMode, staticMapDataUrl } = options;
  const analytics =
    options.analytics ?? computeReportPrintAnalytics(items.map((item) => item.incident));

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

  // ================= PAGE 2: OPERATIONAL & TEMPORAL ANALYTICS =================
  doc.addPage('a4', 'portrait');

  let p2Y = margin;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Análise de Tipologias, Finalizações e Sazonalidade', margin, p2Y + 3.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.3);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `${sanitizePdfText(report.title)} · Base: ${analytics.totalIncidents} ocorrências finalizadas`,
    margin,
    p2Y + 7.8
  );
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.35);
  doc.line(margin, p2Y + 10, pageW - margin, p2Y + 10);
  p2Y += 13;

  const colGap = 4;

  // Row 1 on Page 2: Section 3 (Natureza) + Section 4 (Motivos de Finalização)
  const row1H = 114;
  const sec3W = 96;
  const sec4W = contentW - sec3W - colGap;

  const sec3BodyY = drawCardFrame(
    doc,
    margin,
    p2Y,
    sec3W,
    row1H,
    '3. Natureza (Tipologia Criminal)',
    `Top 8 naturezas finais confirmadas (${analytics.totalIncidents} ocorrências)`
  );
  drawNatureHorizontalChart(
    doc,
    margin,
    sec3BodyY,
    sec3W,
    row1H - (sec3BodyY - p2Y),
    analytics
  );

  const sec4X = margin + sec3W + colGap;
  const sec4BodyY = drawCardFrame(
    doc,
    sec4X,
    p2Y,
    sec4W,
    row1H,
    '4. Motivos de Finalização dos Chamados',
    'Proporção de encerramentos no período'
  );
  drawFinalizationDonutChart(
    doc,
    sec4X,
    sec4BodyY,
    sec4W,
    row1H - (sec4BodyY - p2Y),
    analytics
  );

  p2Y += row1H + 5;

  // Row 2 on Page 2: Section 5 (Horários 00h–23h) + Section 6 (Dia da Semana)
  const row2H = pageH - p2Y - 14;
  const sec5W = 110;
  const sec6W = contentW - sec5W - colGap;

  const sec5BodyY = drawCardFrame(
    doc,
    margin,
    p2Y,
    sec5W,
    row2H,
    '5. Horários de Maior Incidência (00h–23h)',
    analytics.hourlyDistribution.peakHourLabel
      ? `Distribuição horária · Pico: ${analytics.hourlyDistribution.peakHourLabel} (${analytics.hourlyDistribution.maxHourVal} ocorrências)`
      : 'Distribuição horária das ocorrências finalizadas'
  );
  drawHourlyColumnChart(
    doc,
    margin,
    sec5BodyY,
    sec5W,
    row2H - (sec5BodyY - p2Y),
    analytics
  );

  const sec6X = margin + sec5W + colGap;
  const sec6BodyY = drawCardFrame(
    doc,
    sec6X,
    p2Y,
    sec6W,
    row2H,
    '6. Distribuição por Dia da Semana',
    'Acionamentos por dia (DOM–SÁB)'
  );
  drawWeekdayColumnChart(
    doc,
    sec6X,
    sec6BodyY,
    sec6W,
    row2H - (sec6BodyY - p2Y),
    analytics
  );

  // ================= PAGE 3: SECTION 7 — MATRIZ MANCHA TEMPORAL × BATALHÃO =================
  doc.addPage('a4', 'portrait');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text('7. Matriz Mancha Temporal × Batalhão', margin, margin + 4);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `${sanitizePdfText(report.title)} · Concentração de ocorrências finalizadas por batalhão (RA) e turno do dia`,
    margin,
    margin + 8.5
  );

  const matrixRows = analytics.temporalMatrix.rows;
  const maxMatrixCell = analytics.temporalMatrix.maxCell || 1;
  const totals = analytics.temporalMatrix.totals;

  autoTable(doc, {
    startY: margin + 12.5,
    margin: { left: margin, right: margin, bottom: 18 },
    head: [
      [
        'Batalhão (RA)',
        ...PRINT_TIME_SLOTS.map((slot) => `${slot.label}\n${slot.range}`),
        'Total',
      ],
    ],
    body:
      matrixRows.length > 0
        ? matrixRows.map((row) => [
            sanitizePdfText(row.battalion),
            String(row.madrugada),
            String(row.manha),
            String(row.tarde),
            String(row.noite),
            String(row.total),
          ])
        : [['Sem registros no período', '0', '0', '0', '0', '0']],
    foot: [
      [
        'Total Geral',
        String(totals.madrugada),
        String(totals.manha),
        String(totals.tarde),
        String(totals.noite),
        String(totals.total),
      ],
    ],
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 3,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.25,
      valign: 'middle',
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.5,
      halign: 'center',
    },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 8,
      halign: 'center',
    },
    columnStyles: {
      0: { cellWidth: 58, halign: 'left', fontStyle: 'bold' },
      1: { cellWidth: 26, halign: 'center' },
      2: { cellWidth: 26, halign: 'center' },
      3: { cellWidth: 26, halign: 'center' },
      4: { cellWidth: 26, halign: 'center' },
      5: { cellWidth: 24, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section === 'head' && data.column.index === 0) {
        data.cell.styles.halign = 'left';
      }
      if (data.section === 'head' && data.column.index === 5) {
        data.cell.styles.halign = 'right';
      }
      if (data.section === 'foot' && data.column.index === 0) {
        data.cell.styles.halign = 'left';
      }
      if (data.section === 'foot' && data.column.index === 5) {
        data.cell.styles.halign = 'right';
      }
      if (
        data.section === 'body' &&
        matrixRows.length > 0 &&
        data.column.index >= 1 &&
        data.column.index <= 4
      ) {
        const val = Number(data.cell.raw) || 0;
        const ratio = val / maxMatrixCell;
        if (val === 0) {
          data.cell.styles.fillColor = [248, 250, 252];
          data.cell.styles.textColor = [148, 163, 184];
        } else if (ratio >= 0.75) {
          data.cell.styles.fillColor = [220, 38, 38];
          data.cell.styles.textColor = [255, 255, 255];
          data.cell.styles.fontStyle = 'bold';
        } else if (ratio >= 0.45) {
          data.cell.styles.fillColor = [251, 191, 36];
          data.cell.styles.textColor = [15, 23, 42];
          data.cell.styles.fontStyle = 'bold';
        } else if (ratio >= 0.2) {
          data.cell.styles.fillColor = [191, 219, 254];
          data.cell.styles.textColor = [15, 23, 42];
          data.cell.styles.fontStyle = 'bold';
        } else {
          data.cell.styles.fillColor = [239, 246, 255];
          data.cell.styles.textColor = [29, 78, 216];
        }
      }
    },
  });

  // Intensity scale legend right beneath the temporal matrix table
  const afterMatrixY =
    ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ??
      margin + 40) + 6;
  if (afterMatrixY < pageH - 18) {
    const scaleItems: Array<{ label: string; rgb: RgbTuple }> = [
      { label: 'Sem ocorrência (0)', rgb: [248, 250, 252] },
      { label: 'Baixa (<20%)', rgb: [239, 246, 255] },
      { label: 'Moderada (20–44%)', rgb: [191, 219, 254] },
      { label: 'Alta (45–74%)', rgb: [251, 191, 36] },
      { label: 'Crítica (>=75%)', rgb: [220, 38, 38] },
    ];
    let sx = margin;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    scaleItems.forEach((item) => {
      doc.setFillColor(item.rgb[0], item.rgb[1], item.rgb[2]);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.2);
      doc.rect(sx, afterMatrixY - 2.4, 3.2, 2.6, 'FD');
      doc.setTextColor(71, 85, 105);
      doc.text(item.label, sx + 4.3, afterMatrixY - 0.2);
      sx += 36.5;
    });
  }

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
