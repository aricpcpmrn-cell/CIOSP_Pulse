import { useEffect, useMemo, useState } from 'react';
import { MapContainer, TileLayer } from 'react-leaflet';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  BarChart2,
  CalendarDays,
  Clock,
  Download,
  Eye,
  Flame,
  Loader2,
  MapPin,
  Printer,
  Table2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ReportDetail, ReportIncident } from '../types.ts';
import { api } from '../lib/api.ts';
import {
  PRIORITY_CRIME_META,
  PRIORITY_CRIME_ORDER,
  PriorityCrimeType,
  classifyPriorityCrime,
  resolveIncidentLocation,
} from '../lib/crimeReportUtils.ts';
import type { RenderedPdfPage } from '../lib/pdfPageRenderer.ts';
import {
  ANALYTICS_PALETTE,
  PRINT_TIME_SLOTS,
  computeReportPrintAnalytics,
} from '../lib/printAnalytics.ts';
import {
  OSM_TILE_PROVIDERS,
  OsmTileProviderId,
  getTileProvider,
  renderOsmMapToDataUrl,
} from '../lib/mapTiles.ts';
import {
  ClusterMarkerItem,
  LeafletBoundsFitter,
  LeafletMarkerClusterLayer,
} from './LeafletMapLayers.tsx';

interface PrintableReportViewProps {
  detail: ReportDetail;
  canExport: boolean;
  startDate?: string;
  endDate?: string;
  getToken: () => Promise<string>;
  onOpenIncident: (incident: ReportIncident) => void;
}

interface EnrichedCrimeIncident {
  incident: ReportIncident;
  crimeType: PriorityCrimeType;
  neighborhood: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  locationSource: 'narrativa' | 'coordenadas' | 'endereco' | 'indefinido';
}

export function PrintableReportView({
  detail,
  canExport,
  startDate,
  endDate,
  getToken,
  onOpenIncident,
}: PrintableReportViewProps) {
  const [enabledTypes, setEnabledTypes] = useState<Record<PriorityCrimeType, boolean>>({
    roubo: true,
    furto: true,
    arrombamento: true,
    homicidio: true,
    tentativa_homicidio: true,
  });
  const [chartMode, setChartMode] = useState<'empilhado' | 'total'>('empilhado');
  const [clusterMarkers, setClusterMarkers] = useState<boolean>(false);
  const [tileProviderId] = useState<OsmTileProviderId>(OSM_TILE_PROVIDERS[0].id);
  const [pdfBusyAction, setPdfBusyAction] = useState<'download' | 'print' | 'preview' | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [previewPdf, setPreviewPdf] = useState<{
    url: string;
    fileName: string;
    pages: RenderedPdfPage[];
  } | null>(null);
  const [previewZoom, setPreviewZoom] = useState(100);

  const activeTileProvider = useMemo(
    () => getTileProvider(tileProviderId),
    [tileProviderId]
  );

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      if (previewPdf?.url) {
        URL.revokeObjectURL(previewPdf.url);
      }
    };
  }, [previewPdf]);

  const toggleType = (type: PriorityCrimeType) => {
    setEnabledTypes((prev) => {
      const activeCount = PRIORITY_CRIME_ORDER.filter((t) => prev[t]).length;
      if (prev[type] && activeCount === 1) return prev;
      return { ...prev, [type]: !prev[type] };
    });
  };

  // All incidents matching ROUBO, FURTO, ARROMBAMENTO, HOMICÍDIO, or TENTATIVA DE HOMICÍDIO
  const allPriorityIncidents = useMemo<EnrichedCrimeIncident[]>(() => {
    const result: EnrichedCrimeIncident[] = [];
    for (const incident of detail.incidents) {
      const crimeType = classifyPriorityCrime(incident);
      if (!crimeType) continue;
      const loc = resolveIncidentLocation(incident, detail.statistics);
      result.push({
        incident,
        crimeType,
        neighborhood: loc.neighborhood,
        address: loc.address ?? incident.address,
        latitude: loc.latitude,
        longitude: loc.longitude,
        locationSource: loc.source,
      });
    }
    return result;
  }, [detail.incidents, detail.statistics]);

  const filteredItems = useMemo(
    () => allPriorityIncidents.filter((item) => enabledTypes[item.crimeType]),
    [allPriorityIncidents, enabledTypes]
  );

  const geoItems = useMemo(
    () =>
      filteredItems.filter(
        ({ latitude, longitude }) =>
          latitude !== null &&
          longitude !== null &&
          Number.isFinite(latitude) &&
          Number.isFinite(longitude) &&
          Math.abs(latitude) > 0.1 &&
          Math.abs(longitude) > 0.1
      ),
    [filteredItems]
  );

  const mapPoints = useMemo(
    () =>
      geoItems.map(({ latitude, longitude }) => ({
        lat: latitude!,
        lng: longitude!,
      })),
    [geoItems]
  );

  const defaultCenter = useMemo(() => {
    if (mapPoints.length === 0) return { lat: -5.7945, lng: -35.211 };
    const lat = mapPoints.reduce((acc, p) => acc + p.lat, 0) / mapPoints.length;
    const lng = mapPoints.reduce((acc, p) => acc + p.lng, 0) / mapPoints.length;
    return { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
  }, [mapPoints]);

  const leafletMarkerItems = useMemo<ClusterMarkerItem<ReportIncident>[]>(
    () =>
      geoItems.map((item) => {
        const meta = PRIORITY_CRIME_META[item.crimeType];
        const sourceTag =
          item.locationSource === 'narrativa' ? ' · Local via Narrativa' : '';
        return {
          id: item.incident.id,
          lat: item.latitude!,
          lng: item.longitude!,
          color: meta.color,
          size:
            item.crimeType === 'homicidio'
              ? 24
              : item.crimeType === 'tentativa_homicidio'
                ? 22
                : 20,
          glyph: meta.glyph,
          isCritical:
            item.crimeType === 'homicidio' ||
            item.crimeType === 'tentativa_homicidio' ||
            item.crimeType === 'roubo',
          title: `${meta.label}: ${item.incident.finalNature ?? 'Não classificada'} (${item.neighborhood})`,
          popupSubtitle: `${meta.label.toUpperCase()} · ${item.neighborhood}`,
          popupTitle: item.incident.finalNature ?? 'Não classificada',
          popupMeta: item.incident.protocol,
          popupAddress: item.address ?? 'Endereço não informado',
          popupFooter: `${item.incident.triggeredAt ?? '-'} · ${item.incident.battalion ?? 'CIOSP'}${sourceTag}`,
          payload: item.incident,
        };
      }),
    [geoItems]
  );

  const countsByType = useMemo(() => {
    const counts: Record<PriorityCrimeType, number> = {
      roubo: 0,
      furto: 0,
      arrombamento: 0,
      homicidio: 0,
      tentativa_homicidio: 0,
    };
    filteredItems.forEach((item) => {
      counts[item.crimeType] += 1;
    });
    return counts;
  }, [filteredItems]);

  // Top 10 Neighborhoods for the 5 distinct priority crime types (Column Chart)
  const top10Neighborhoods = useMemo(() => {
    const byBairro: Record<
      string,
      {
        bairro: string;
        shortName: string;
        roubo: number;
        furto: number;
        arrombamento: number;
        homicidio: number;
        tentativa_homicidio: number;
        total: number;
      }
    > = {};

    filteredItems.forEach(({ neighborhood, crimeType }) => {
      if (!byBairro[neighborhood]) {
        byBairro[neighborhood] = {
          bairro: neighborhood,
          shortName:
            neighborhood.length > 16 ? `${neighborhood.slice(0, 15)}…` : neighborhood,
          roubo: 0,
          furto: 0,
          arrombamento: 0,
          homicidio: 0,
          tentativa_homicidio: 0,
          total: 0,
        };
      }
      byBairro[neighborhood][crimeType] += 1;
      byBairro[neighborhood].total += 1;
    });

    return Object.values(byBairro)
      .sort(
        (a, b) =>
          b.total - a.total ||
          b.homicidio - a.homicidio ||
          b.tentativa_homicidio - a.tentativa_homicidio ||
          b.roubo - a.roubo
      )
      .slice(0, 10);
  }, [filteredItems]);

  const printAnalytics = useMemo(
    () => computeReportPrintAnalytics(detail.incidents),
    [detail.incidents]
  );

  const generatedDateLabel = useMemo(() => {
    return new Date().toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }, []);

  const buildRealPdf = async () => {
    // Compose OpenStreetMap basemap + R/F/A/H/T pins locally on canvas (zero Google APIs, zero external geocoding)
    let osmMapDataUrl: string | null = null;
    if (geoItems.length > 0) {
      try {
        osmMapDataUrl = await renderOsmMapToDataUrl(
          geoItems.slice(0, 120).map((g) => ({
            lat: g.latitude!,
            lng: g.longitude!,
            type: g.crimeType,
          }))
        );
      } catch {
        // Falls back cleanly to native vector cartographic map inside PDF
      }
    }

    const { generatePriorityCrimePdf } = await import('../lib/pdfReportGenerator.ts');
    return generatePriorityCrimePdf({
      report: detail.report,
      items: filteredItems,
      top10Neighborhoods,
      enabledTypes,
      chartMode,
      staticMapDataUrl: osmMapDataUrl,
      analytics: printAnalytics,
    });
  };

  const triggerBlobDownload = (blobUrl: string, fileName: string) => {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const authorizeAndAuditExport = async (format: 'pdf' | 'print', fileName?: string) => {
    const activeCrimes = PRIORITY_CRIME_ORDER.filter((t) => enabledTypes[t]);
    await api.auditReportExport(
      detail.report.id,
      {
        format,
        fileName,
        crimeTypes: activeCrimes,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      },
      getToken
    );
  };

  const handleDownloadPdf = async () => {
    if (pdfBusyAction || !canExport) return;
    setFeedback(null);
    setPdfBusyAction('download');
    try {
      await authorizeAndAuditExport('pdf');
      const { blob, fileName } = await buildRealPdf();
      const url = URL.createObjectURL(blob);
      triggerBlobDownload(url, fileName);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setFeedback({
        kind: 'info',
        text: `PDF vetorial "${fileName}" gerado, auditado e salvo com sucesso.`,
      });
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Erro ao gerar o arquivo PDF.',
      });
    } finally {
      setPdfBusyAction(null);
    }
  };

  const handlePreviewPdf = async () => {
    if (pdfBusyAction || !canExport) return;
    setFeedback(null);
    setPdfBusyAction('preview');
    try {
      await authorizeAndAuditExport('pdf');
      const { blob, fileName } = await buildRealPdf();
      const { renderPdfBlobToImages } = await import('../lib/pdfPageRenderer.ts');
      const pages = await renderPdfBlobToImages(blob, 2);
      if (previewPdf?.url) {
        URL.revokeObjectURL(previewPdf.url);
      }
      const url = URL.createObjectURL(blob);
      setPreviewZoom(100);
      setPreviewPdf({ url, fileName, pages });
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Erro ao gerar a pré-visualização do PDF.',
      });
    } finally {
      setPdfBusyAction(null);
    }
  };

  const handlePrintPdf = async () => {
    if (pdfBusyAction || !canExport) return;
    setFeedback(null);
    setPdfBusyAction('print');
    try {
      await authorizeAndAuditExport('print');
      const { blob, fileName } = await buildRealPdf();
      const { printRenderedPdfPages, renderPdfBlobToImages } = await import(
        '../lib/pdfPageRenderer.ts'
      );
      const pages = await renderPdfBlobToImages(blob, 2.2);
      const printed = await printRenderedPdfPages(pages, fileName);

      if (!printed) {
        if (previewPdf?.url) {
          URL.revokeObjectURL(previewPdf.url);
        }
        const url = URL.createObjectURL(blob);
        setPreviewZoom(100);
        setPreviewPdf({ url, fileName, pages });
        triggerBlobDownload(url, fileName);
        setFeedback({
          kind: 'info',
          text: `O PDF vetorial "${fileName}" foi baixado e aberto na visualização para impressão.`,
        });
      }
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Erro ao preparar o PDF para impressão.',
      });
    } finally {
      setPdfBusyAction(null);
    }
  };

  const handlePrintFromPreview = async () => {
    if (!previewPdf) return;
    const { printRenderedPdfPages } = await import('../lib/pdfPageRenderer.ts');
    const printed = await printRenderedPdfPages(previewPdf.pages, previewPdf.fileName);
    if (!printed) {
      triggerBlobDownload(previewPdf.url, previewPdf.fileName);
      setFeedback({
        kind: 'info',
        text: `Impressão bloqueada pelo navegador; o arquivo "${previewPdf.fileName}" foi baixado para impressão direta.`,
      });
    }
  };

  return (
    <div className="space-y-5">
      {/* Controls Toolbar */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#64748B]">
            Filtro do Relatório em PDF (Documento Vetorial A4 · OpenStreetMap)
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {PRIORITY_CRIME_ORDER.map((type) => {
              const meta = PRIORITY_CRIME_META[type];
              const active = enabledTypes[type];
              const count = allPriorityIncidents.filter((i) => i.crimeType === type).length;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => toggleType(type)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: meta.color }}
                  />
                  <span>{meta.pluralLabel}</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-80">({count})</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
            <button
              type="button"
              onClick={() => setChartMode('empilhado')}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                chartMode === 'empilhado'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B]'
              }`}
            >
              Empilhado
            </button>
            <button
              type="button"
              onClick={() => setChartMode('total')}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                chartMode === 'total'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B]'
              }`}
            >
              Total
            </button>
          </div>

          {canExport ? (
            <>
              <button
                type="button"
                disabled={pdfBusyAction !== null}
                onClick={handlePreviewPdf}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium px-3 py-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {pdfBusyAction === 'preview' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                ) : (
                  <Eye className="w-3.5 h-3.5 text-[#475569]" />
                )}
                Visualizar PDF
              </button>

              <button
                type="button"
                disabled={pdfBusyAction !== null}
                onClick={handlePrintPdf}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium px-3 py-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {pdfBusyAction === 'print' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                ) : (
                  <Printer className="w-3.5 h-3.5 text-[#475569]" />
                )}
                Imprimir PDF
              </button>

              <button
                type="button"
                disabled={pdfBusyAction !== null}
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs sm:text-sm font-medium px-4 py-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {pdfBusyAction === 'download' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                Salvar em PDF
              </button>
            </>
          ) : (
            <span className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
              Perfil Consulta: visualização em tela (exportação e impressão desabilitadas)
            </span>
          )}
        </div>
      </div>

      {/* Inline Feedback Notice */}
      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs flex items-center justify-between ${
            feedback.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-blue-200 bg-blue-50 text-blue-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="ml-4 opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Interactive Report Preview Surface */}
      <article className="bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 space-y-6">
        {/* Official Report Header */}
        <header className="pb-4 border-b-2 border-[#0F172A] flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#0F172A] text-white flex items-center justify-center font-display font-bold text-sm shrink-0">
              CP
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#1D4ED8]">
                CIOSP Pulse · Boletim Georreferenciado de Inteligência
              </p>
              <h2 className="font-display text-xl font-bold text-[#0F172A] leading-tight mt-0.5">
                Relatório de Ocorrências Prioritárias
              </h2>
              <p className="text-xs text-[#475569] mt-0.5">
                Recorte exclusivo: Roubo · Furto · Arrombamento · Homicídio · Tent. de Homicídio
              </p>
            </div>
          </div>

          <div className="text-xs text-[#475569] sm:text-right space-y-0.5 font-mono tabular-nums">
            <p className="font-sans font-semibold text-[#0F172A]">{detail.report.title}</p>
            {detail.report.periodStart && detail.report.periodEnd && (
              <p>
                Período: {detail.report.periodStart} a {detail.report.periodEnd}
              </p>
            )}
            <p>Emissão: {generatedDateLabel}</p>
          </div>
        </header>

        {/* 6-Column Summary Strip */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="border border-[#E2E8F0] rounded-lg p-3.5 bg-[#F8FAFC]">
            <p className="text-[11px] font-medium text-[#64748B]">Total Prioritárias</p>
            <p className="mt-1 font-display text-2xl font-bold text-[#0F172A] tabular-nums">
              {filteredItems.length}
            </p>
            <p className="text-[10px] text-[#64748B] tabular-nums mt-0.5">
              {geoItems.length} com GPS
            </p>
          </div>

          {PRIORITY_CRIME_ORDER.map((type) => {
            const meta = PRIORITY_CRIME_META[type];
            return (
              <div key={type} className="border border-[#E2E8F0] rounded-lg p-3.5 bg-white">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[11px] font-medium text-[#64748B]">{meta.pluralLabel}</p>
                  <span
                    className="w-4 h-4 rounded-full text-white text-[9px] font-bold flex items-center justify-center shrink-0"
                    style={{ backgroundColor: meta.color }}
                  >
                    {meta.glyph}
                  </span>
                </div>
                <p
                  className="mt-1 font-display text-2xl font-bold tabular-nums"
                  style={{ color: meta.color }}
                >
                  {countsByType[type]}
                </p>
                <p className="text-[10px] text-[#64748B] tabular-nums mt-0.5">
                  {filteredItems.length > 0
                    ? `${Math.round((countsByType[type] / filteredItems.length) * 100)}% do recorte`
                    : '0% do recorte'}
                </p>
              </div>
            );
          })}
        </section>

        {/* Section 1: Georeferenced Map (OpenStreetMap + Leaflet + MarkerCluster) */}
        <section className="border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-[#1D4ED8]" />
              <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                1. Mapa Georreferenciado — Roubo, Furto, Arrombamento, Homicídio e Tent. de Homicídio
              </h3>
            </div>
            <div className="flex items-center gap-4">
              <label className="inline-flex items-center gap-1.5 text-xs text-[#475569] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={clusterMarkers}
                  onChange={(e) => setClusterMarkers(e.target.checked)}
                  className="accent-[#1D4ED8]"
                />
                Agrupar (Cluster)
              </label>
              <span className="font-mono text-xs text-[#64748B] tabular-nums">
                {geoItems.length} pontos plotados
              </span>
            </div>
          </div>

          {geoItems.length === 0 ? (
            <div className="h-[320px] flex items-center justify-center p-6 text-sm text-[#64748B] bg-[#F8FAFC]">
              Nenhuma ocorrência georreferenciada encontrada para os tipos selecionados neste relatório.
            </div>
          ) : (
            <div className="h-[430px] w-full relative">
              <MapContainer
                center={[defaultCenter.lat, defaultCenter.lng]}
                zoom={12}
                scrollWheelZoom={true}
                className="w-full h-full"
              >
                <TileLayer
                  url={activeTileProvider.url}
                  attribution={activeTileProvider.attribution}
                  subdomains={activeTileProvider.subdomains ?? 'abc'}
                  maxZoom={activeTileProvider.maxZoom}
                />

                <LeafletBoundsFitter points={mapPoints} />

                <LeafletMarkerClusterLayer
                  items={leafletMarkerItems}
                  enabled={true}
                  clustered={clusterMarkers}
                  onActionClick={onOpenIncident}
                  actionLabel="Ver ocorrência completa"
                />
              </MapContainer>
            </div>
          )}

          {/* Map Legend */}
          <div className="px-5 py-2.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              {PRIORITY_CRIME_ORDER.map((type) => {
                const meta = PRIORITY_CRIME_META[type];
                return (
                  <span key={type} className="inline-flex items-center gap-1.5 text-[#334155]">
                    <span
                      className="w-4 h-4 rounded-full text-white text-[9px] font-bold inline-flex items-center justify-center"
                      style={{ backgroundColor: meta.color }}
                    >
                      {meta.glyph}
                    </span>
                    <span className="font-medium">{meta.label}</span>
                    <span className="font-mono text-[#64748B] tabular-nums">
                      ({countsByType[type]})
                    </span>
                  </span>
                );
              })}
            </div>
            <span className="text-[11px] text-[#64748B]">
              Base OpenStreetMap · Prioridade: Narrativa principal (Logradouro/Bairro) → Lat/Lng
            </span>
          </div>
        </section>

        {/* Section 2: Top 10 Neighborhoods Column Chart */}
        <section className="border border-[#E2E8F0] rounded-xl p-5">
          <div className="pb-3.5 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <BarChart2 className="w-4 h-4 text-[#1D4ED8]" />
                <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                  2. Top 10 Bairros — Maiores Índices (Roubo, Furto, Arrombamento, Homicídio e Tent. de Homicídio)
                </h3>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Gráfico em colunas ordenando os bairros com maior concentração das tipologias prioritárias (com Homicídio e Tentativa de Homicídio separados)
              </p>
            </div>
          </div>

          {top10Neighborhoods.length === 0 ? (
            <p className="py-12 text-center text-sm text-[#64748B]">
              Sem ocorrências dos tipos selecionados para gerar o ranking de bairros.
            </p>
          ) : (
            <>
              <div className="h-[340px] w-full mt-4">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={top10Neighborhoods}
                    margin={{ top: 24, right: 16, left: -12, bottom: 56 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis
                      dataKey="shortName"
                      interval={0}
                      angle={-28}
                      textAnchor="end"
                      height={64}
                      tick={{ fontSize: 11, fill: '#334155', fontWeight: 500 }}
                      tickLine={false}
                      axisLine={{ stroke: '#CBD5E1' }}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: '#F8FAFC' }}
                      labelFormatter={(_label, payload) =>
                        payload?.[0]?.payload?.bairro ?? ''
                      }
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#CBD5E1',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />

                    {chartMode === 'empilhado' ? (
                      <>
                        {enabledTypes.roubo && (
                          <Bar
                            dataKey="roubo"
                            name="Roubo"
                            stackId="crimes"
                            fill={PRIORITY_CRIME_META.roubo.color}
                            maxBarSize={44}
                            isAnimationActive={false}
                          />
                        )}
                        {enabledTypes.furto && (
                          <Bar
                            dataKey="furto"
                            name="Furto"
                            stackId="crimes"
                            fill={PRIORITY_CRIME_META.furto.color}
                            maxBarSize={44}
                            isAnimationActive={false}
                          />
                        )}
                        {enabledTypes.arrombamento && (
                          <Bar
                            dataKey="arrombamento"
                            name="Arrombamento"
                            stackId="crimes"
                            fill={PRIORITY_CRIME_META.arrombamento.color}
                            maxBarSize={44}
                            isAnimationActive={false}
                          />
                        )}
                        {enabledTypes.homicidio && (
                          <Bar
                            dataKey="homicidio"
                            name="Homicídio"
                            stackId="crimes"
                            fill={PRIORITY_CRIME_META.homicidio.color}
                            maxBarSize={44}
                            radius={enabledTypes.tentativa_homicidio ? [0, 0, 0, 0] : [4, 4, 0, 0]}
                            isAnimationActive={false}
                          />
                        )}
                        {enabledTypes.tentativa_homicidio && (
                          <Bar
                            dataKey="tentativa_homicidio"
                            name="Tent. de Homicídio"
                            stackId="crimes"
                            fill={PRIORITY_CRIME_META.tentativa_homicidio.color}
                            maxBarSize={44}
                            radius={[4, 4, 0, 0]}
                            isAnimationActive={false}
                          />
                        )}
                        <Bar
                          dataKey="total"
                          fill="transparent"
                          maxBarSize={1}
                          legendType="none"
                          tooltipType="none"
                          isAnimationActive={false}
                        >
                          <LabelList
                            dataKey="total"
                            position="top"
                            style={{
                              fill: '#0F172A',
                              fontSize: 11,
                              fontWeight: 700,
                              fontFamily: 'JetBrains Mono, monospace',
                            }}
                          />
                        </Bar>
                      </>
                    ) : (
                      <Bar
                        dataKey="total"
                        name="Total de Ocorrências"
                        fill="#1D4ED8"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={44}
                        isAnimationActive={false}
                      >
                        <LabelList
                          dataKey="total"
                          position="top"
                          style={{
                            fill: '#0F172A',
                            fontSize: 11,
                            fontWeight: 700,
                            fontFamily: 'JetBrains Mono, monospace',
                          }}
                        />
                      </Bar>
                    )}
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-center gap-5 text-xs">
                {PRIORITY_CRIME_ORDER.filter((t) => enabledTypes[t]).map((type) => {
                  const meta = PRIORITY_CRIME_META[type];
                  return (
                    <span
                      key={type}
                      className="inline-flex items-center gap-1.5 font-medium"
                      style={{ color: meta.color }}
                    >
                      <span
                        className="w-3 h-2.5 rounded-[2px]"
                        style={{ backgroundColor: meta.color }}
                      />
                      {meta.pluralLabel.toUpperCase()}
                    </span>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {/* Sections 3 & 4: Natureza (Tipologia Criminal) + Motivos de Finalização dos Chamados */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Section 3: Natureza (Tipologia Criminal) */}
          <section className="lg:col-span-6 border border-[#E2E8F0] rounded-xl p-5 flex flex-col">
            <div className="pb-3 border-b border-[#F1F5F9]">
              <div className="flex items-center gap-2">
                <Flame className="w-4 h-4 text-[#EF4444] shrink-0" />
                <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                  3. Natureza (Tipologia Criminal)
                </h3>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Principais naturezas finais confirmadas no período ({printAnalytics.totalIncidents} ocorrências)
              </p>
            </div>

            {printAnalytics.natureRanking.length === 0 ? (
              <p className="py-12 text-center text-sm text-[#64748B]">
                Nenhuma natureza registrada neste período.
              </p>
            ) : (
              <div className="h-[300px] w-full mt-4">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={printAnalytics.natureRanking}
                    layout="vertical"
                    margin={{ top: 4, right: 32, left: 4, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" horizontal={false} />
                    <XAxis
                      type="number"
                      allowDecimals={false}
                      tick={{ fontSize: 10, fill: '#64748B' }}
                      tickLine={{ stroke: '#CBD5E1' }}
                      axisLine={{ stroke: '#CBD5E1' }}
                    />
                    <YAxis
                      type="category"
                      dataKey="axisLabel"
                      width={150}
                      tick={{ fontSize: 10, fill: '#334155', fontWeight: 500 }}
                      tickLine={{ stroke: '#CBD5E1' }}
                      axisLine={{ stroke: '#CBD5E1' }}
                    />
                    <Tooltip
                      cursor={{ fill: '#F8FAFC' }}
                      formatter={(val: unknown) => [`${val} ocorrências`, 'Volume']}
                      labelFormatter={(_label, payload) =>
                        payload?.[0]?.payload?.rawLabel ?? ''
                      }
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderColor: '#CBD5E1',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar dataKey="count" radius={[0, 4, 4, 0]} barSize={22} isAnimationActive={false}>
                      {printAnalytics.natureRanking.map((entry) => (
                        <Cell key={entry.rawLabel} fill={entry.color} />
                      ))}
                      <LabelList
                        dataKey="count"
                        position="right"
                        style={{
                          fill: '#0F172A',
                          fontSize: 10,
                          fontWeight: 700,
                          fontFamily: 'JetBrains Mono, monospace',
                        }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          {/* Section 4: Motivos de Finalização dos Chamados */}
          <section className="lg:col-span-6 border border-[#E2E8F0] rounded-xl p-5 flex flex-col">
            <div className="pb-3 border-b border-[#F1F5F9]">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#10B981] shrink-0" />
                <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                  4. Motivos de Finalização dos Chamados
                </h3>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Proporção dos motivos de encerramento das ocorrências finalizadas ({printAnalytics.totalIncidents} registros)
              </p>
            </div>

            {printAnalytics.finalizationData.length === 0 ? (
              <p className="py-12 text-center text-sm text-[#64748B]">
                Nenhum motivo de finalização disponível neste período.
              </p>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center pt-3">
                <div className="h-[220px] w-full max-w-[300px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={printAnalytics.finalizationData}
                        dataKey="value"
                        nameKey="label"
                        cx="50%"
                        cy="50%"
                        innerRadius={50}
                        outerRadius={92}
                        paddingAngle={3}
                        stroke="#FFFFFF"
                        strokeWidth={2}
                        isAnimationActive={false}
                      >
                        {printAnalytics.finalizationData.map((slice) => (
                          <Cell key={slice.label} fill={slice.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(
                          val: unknown,
                          _name: unknown,
                          item: { payload?: { pct?: number } }
                        ) => [`${val} chamados (${item?.payload?.pct ?? 0}%)`, 'Encerramentos']}
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#CBD5E1',
                          borderRadius: '8px',
                          fontSize: '12px',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
                  {printAnalytics.finalizationData.map((slice) => (
                    <div
                      key={slice.label}
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-[2px] shrink-0"
                        style={{ backgroundColor: slice.color }}
                      />
                      <span style={{ color: slice.color }}>
                        {slice.label.length > 30 ? `${slice.label.slice(0, 29)}…` : slice.label} (
                        {slice.value} · {slice.pct}%)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Sections 5 & 6: Horários de Maior Incidência (00h–23h) + Distribuição por Dia da Semana */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Section 5: Horários de Maior Incidência (00h–23h) */}
          <section className="lg:col-span-7 border border-[#E2E8F0] rounded-xl p-5">
            <div className="pb-3 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-[#3B82F6] shrink-0" />
                  <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                    5. Horários de Maior Incidência (00h–23h)
                  </h3>
                </div>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Distribuição horária das ocorrências finalizadas (faixas de pico destacadas em vermelho)
                </p>
              </div>
              {printAnalytics.hourlyDistribution.peakHourLabel && (
                <span className="font-mono text-[11px] font-semibold text-red-700 tabular-nums">
                  Pico: {printAnalytics.hourlyDistribution.peakHourLabel} (
                  {printAnalytics.hourlyDistribution.maxHourVal})
                </span>
              )}
            </div>

            <div className="h-[240px] w-full mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={printAnalytics.hourlyDistribution.buckets}
                  margin={{ top: 18, right: 8, left: -22, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                  <XAxis
                    dataKey="hourLabel"
                    tick={{ fontSize: 10, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={{ stroke: '#E2E8F0' }}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 10, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: '#F8FAFC' }}
                    formatter={(val: unknown) => [`${val} ocorrências`, 'Volume']}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#CBD5E1',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="total" radius={[4, 4, 0, 0]} barSize={15} isAnimationActive={false}>
                    {printAnalytics.hourlyDistribution.buckets.map((b) => {
                      const isPeak =
                        b.total > 0 &&
                        b.total >= printAnalytics.hourlyDistribution.maxHourVal * 0.8;
                      return (
                        <Cell
                          key={b.hourLabel}
                          fill={isPeak ? '#EF4444' : '#3B82F6'}
                          fillOpacity={b.total === 0 ? 0.15 : isPeak ? 1 : 0.84}
                        />
                      );
                    })}
                    <LabelList
                      dataKey="total"
                      position="top"
                      formatter={(v: unknown) => (Number(v) > 0 ? String(v) : '')}
                      style={{
                        fill: '#334155',
                        fontSize: 9,
                        fontWeight: 600,
                        fontFamily: 'JetBrains Mono, monospace',
                      }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Section 6: Distribuição por Dia da Semana */}
          <section className="lg:col-span-5 border border-[#E2E8F0] rounded-xl p-5">
            <div className="pb-3 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-[#8B5CF6] shrink-0" />
                  <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                    6. Distribuição por Dia da Semana
                  </h3>
                </div>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Volume de acionamentos por dia da semana no período
                </p>
              </div>
              {printAnalytics.weekdayDistribution.peakDayLabel && (
                <span className="font-mono text-[11px] font-semibold text-[#6D28D9] tabular-nums">
                  Maior volume: {printAnalytics.weekdayDistribution.peakDayLabel}
                </span>
              )}
            </div>

            <div className="h-[240px] w-full mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={printAnalytics.weekdayDistribution.counts}
                  margin={{ top: 18, right: 8, left: -22, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                  <XAxis
                    dataKey="day"
                    tick={{ fontSize: 11, fill: '#475569', fontWeight: 600 }}
                    tickLine={false}
                    axisLine={{ stroke: '#E2E8F0' }}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 10, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: '#F8FAFC' }}
                    formatter={(val: unknown) => [`${val} ocorrências`, 'Total']}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#CBD5E1',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="total" radius={[4, 4, 0, 0]} barSize={28} isAnimationActive={false}>
                    {printAnalytics.weekdayDistribution.counts.map((d, idx) => (
                      <Cell
                        key={d.day}
                        fill={
                          d.total > 0 && d.total === printAnalytics.weekdayDistribution.maxDayVal
                            ? '#8B5CF6'
                            : ANALYTICS_PALETTE[idx % ANALYTICS_PALETTE.length]
                        }
                        fillOpacity={d.total === 0 ? 0.18 : 0.9}
                      />
                    ))}
                    <LabelList
                      dataKey="total"
                      position="top"
                      formatter={(v: unknown) => (Number(v) > 0 ? String(v) : '')}
                      style={{
                        fill: '#0F172A',
                        fontSize: 10,
                        fontWeight: 700,
                        fontFamily: 'JetBrains Mono, monospace',
                      }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        </div>

        {/* Section 7: Matriz Mancha Temporal × Batalhão */}
        <section className="border border-[#E2E8F0] rounded-xl p-5">
          <div className="pb-3.5 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Table2 className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                  7. Matriz Mancha Temporal × Batalhão
                </h3>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Concentração de ocorrências finalizadas por batalhão (RA) e turno do dia
              </p>
            </div>
            <div className="flex items-center gap-2 text-[10px] text-[#64748B]">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-blue-50 border border-blue-200" /> Baixa
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-blue-200" /> Moderada
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-400/80" /> Alta
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-red-600" /> Crítica
              </span>
            </div>
          </div>

          {printAnalytics.temporalMatrix.rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#64748B]">
              Sem registros para compor a matriz temporal.
            </p>
          ) : (
            <div className="overflow-x-auto mt-4">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-[#64748B] uppercase tracking-wider text-[11px]">
                    <th className="py-2 pr-3 font-semibold">Batalhão (RA)</th>
                    {PRINT_TIME_SLOTS.map((slot) => (
                      <th key={slot.id} className="py-2 px-2 font-semibold text-center">
                        <div>{slot.label}</div>
                        <div className="font-mono font-normal text-[10px]">{slot.range}</div>
                      </th>
                    ))}
                    <th className="py-2 pl-3 font-semibold text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {printAnalytics.temporalMatrix.rows.map((row) => (
                    <tr key={row.battalion}>
                      <td className="py-2 pr-3 font-medium text-[#0F172A]">{row.battalion}</td>
                      {PRINT_TIME_SLOTS.map((slot) => {
                        const val = row[slot.id];
                        const ratio = val / printAnalytics.temporalMatrix.maxCell;
                        const bgStyle =
                          val === 0
                            ? 'bg-[#F8FAFC] text-[#94A3B8]'
                            : ratio >= 0.75
                              ? 'bg-red-600 text-white font-semibold'
                              : ratio >= 0.45
                                ? 'bg-amber-400/80 text-[#0F172A] font-semibold'
                                : ratio >= 0.2
                                  ? 'bg-blue-200/80 text-[#0F172A] font-medium'
                                  : 'bg-blue-50 text-[#1D4ED8]';
                        return (
                          <td key={slot.id} className="py-1.5 px-1.5 text-center">
                            <div className={`rounded-md py-1.5 font-mono tabular-nums ${bgStyle}`}>
                              {val}
                            </div>
                          </td>
                        );
                      })}
                      <td className="py-2 pl-3 text-right font-mono font-semibold text-[#0F172A] tabular-nums">
                        {row.total}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-[#CBD5E1] bg-[#F8FAFC] font-semibold text-[#0F172A]">
                    <td className="py-2.5 pr-3 pl-2">Total Geral</td>
                    {PRINT_TIME_SLOTS.map((slot) => (
                      <td
                        key={slot.id}
                        className="py-2.5 px-2 text-center font-mono tabular-nums"
                      >
                        {printAnalytics.temporalMatrix.totals[slot.id]}
                      </td>
                    ))}
                    <td className="py-2.5 pl-3 pr-2 text-right font-mono tabular-nums">
                      {printAnalytics.temporalMatrix.totals.total}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      </article>

      {/* Native PDF.js Rendered Document Preview Modal (immune to Chrome iframe PDF blocking) */}
      {previewPdf && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewPdf(null)}
        >
          <div
            className="w-full max-w-5xl h-[90vh] bg-white border border-[#E2E8F0] rounded-xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 sm:px-5 py-3 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC]">
              <div className="min-w-0">
                <h3 className="font-display text-sm font-semibold text-[#0F172A] truncate">
                  Pré-visualização do Documento PDF ({previewPdf.fileName})
                </h3>
                <p className="text-[11px] text-[#64748B]">
                  Relatório vetorial A4 gerado automaticamente · {previewPdf.pages.length}{' '}
                  {previewPdf.pages.length === 1 ? 'página' : 'páginas'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="inline-flex items-center rounded-lg border border-[#CBD5E1] bg-white">
                  <button
                    type="button"
                    onClick={() => setPreviewZoom((z) => Math.max(60, z - 15))}
                    className="p-1.5 text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] rounded-l-lg cursor-pointer"
                    aria-label="Diminuir zoom"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="px-2 font-mono text-[11px] text-[#334155] tabular-nums select-none">
                    {previewZoom}%
                  </span>
                  <button
                    type="button"
                    onClick={() => setPreviewZoom((z) => Math.min(150, z + 15))}
                    className="p-1.5 text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] rounded-r-lg cursor-pointer"
                    aria-label="Aumentar zoom"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handlePrintFromPreview}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-medium px-3 py-2 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[#475569]" />
                  Imprimir
                </button>

                <button
                  type="button"
                  onClick={() => triggerBlobDownload(previewPdf.url, previewPdf.fileName)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-medium px-3.5 py-2 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar PDF
                </button>

                <button
                  type="button"
                  onClick={() => setPreviewPdf(null)}
                  className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#E2E8F0] cursor-pointer"
                  aria-label="Fechar pré-visualização"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-[#475569] p-4 sm:p-6">
              <div className="flex flex-col items-center gap-5">
                {previewPdf.pages.map((page) => (
                  <div
                    key={page.pageNumber}
                    className="flex flex-col items-center gap-1.5"
                    style={{ width: `${Math.round(760 * (previewZoom / 100))}px`, maxWidth: '100%' }}
                  >
                    <div className="w-full bg-white shadow-lg rounded-[2px] overflow-hidden border border-slate-300">
                      <img
                        src={page.dataUrl}
                        alt={`Página ${page.pageNumber} de ${previewPdf.pages.length}`}
                        className="w-full h-auto block"
                      />
                    </div>
                    <span className="font-mono text-[11px] text-slate-200 tabular-nums">
                      Página {page.pageNumber} de {previewPdf.pages.length}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
