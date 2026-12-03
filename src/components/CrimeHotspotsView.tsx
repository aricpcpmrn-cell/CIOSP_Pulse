import { useCallback, useEffect, useMemo, useState } from 'react';
import { Circle, MapContainer, TileLayer } from 'react-leaflet';
import {
  Crosshair,
  Flame,
  Layers,
  Loader2,
  MapPin,
  Radar,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { ReportDetail, ReportIncident } from '../types.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { api, SpatialRadiusQueryResult } from '../lib/api.ts';
import {
  OSM_TILE_PROVIDERS,
  OsmTileProviderId,
  getTileProvider,
} from '../lib/mapTiles.ts';
import {
  ClusterMarkerItem,
  HeatPointInput,
  LeafletCameraController,
  LeafletHeatLayer,
  LeafletMapClickHandler,
  LeafletMarkerClusterLayer,
} from './LeafletMapLayers.tsx';
import { CrimeAnalyticsCharts } from './CrimeAnalyticsCharts.tsx';
import { resolveIncidentLocation } from '../lib/crimeReportUtils.ts';

interface CrimeHotspotsViewProps {
  detail: ReportDetail;
  startDate?: string;
  endDate?: string;
  onOpenIncident: (incident: ReportIncident) => void;
}

type TimeSlot = 'todos' | 'madrugada' | 'manha' | 'tarde' | 'noite';
type LayerMode = 'ambos' | 'calor' | 'marcadores';

interface HotspotCluster {
  id: string;
  label: string;
  battalion: string;
  lat: number;
  lng: number;
  count: number;
  criticalCount: number;
  dominantNature: string;
  riskScore: number;
}

const SEVERITY_WEIGHT: Record<ReportIncident['severity'], number> = {
  critica: 5,
  alta: 3,
  media: 2,
  baixa: 1,
};

const SEVERITY_HEX: Record<ReportIncident['severity'], string> = {
  critica: '#DC2626',
  alta: '#D97706',
  media: '#1D4ED8',
  baixa: '#475569',
};

const SEVERITY_LABEL: Record<ReportIncident['severity'], string> = {
  critica: 'Crítica',
  alta: 'Alta',
  media: 'Média',
  baixa: 'Baixa',
};

const TIME_SLOTS: Array<{ id: Exclude<TimeSlot, 'todos'>; label: string; range: string }> = [
  { id: 'madrugada', label: 'Madrugada', range: '00h–05h' },
  { id: 'manha', label: 'Manhã', range: '06h–11h' },
  { id: 'tarde', label: 'Tarde', range: '12h–17h' },
  { id: 'noite', label: 'Noite', range: '18h–23h' },
];

const RADIUS_OPTIONS = [500, 1000, 2000, 3000];

function getTimeSlot(hour: number | null): Exclude<TimeSlot, 'todos'> | null {
  if (hour === null || hour < 0 || hour > 23) return null;
  if (hour < 6) return 'madrugada';
  if (hour < 12) return 'manha';
  if (hour < 18) return 'tarde';
  return 'noite';
}

interface ResolvedGeoIncident extends ReportIncident {
  originalIncident: ReportIncident;
  resolvedNeighborhood: string;
  resolvedLogradouro: string | null;
  locationSource: 'narrativa' | 'coordenadas' | 'endereco' | 'indefinido';
}

export function CrimeHotspotsView({
  detail,
  startDate,
  endDate,
  onOpenIncident,
}: CrimeHotspotsViewProps) {
  const { getToken } = useAuth();

  const [battalionFilter, setBattalionFilter] = useState<string>('todos');
  const [severityFilter, setSeverityFilter] = useState<string>('todas');
  const [natureFilter, setNatureFilter] = useState<string>('todas');
  const [timeSlotFilter, setTimeSlotFilter] = useState<TimeSlot>('todos');
  const [layerMode, setLayerMode] = useState<LayerMode>('ambos');
  const [clusterEnabled, setClusterEnabled] = useState<boolean>(true);
  const [tileProviderId, setTileProviderId] = useState<OsmTileProviderId>(
    OSM_TILE_PROVIDERS[0].id
  );
  const [radiusPixels, setRadiusPixels] = useState<number>(36);
  const [intensity, setIntensity] = useState<number>(1.2);
  const [cameraTarget, setCameraTarget] = useState<{
    lat: number;
    lng: number;
    zoom: number;
    nonce: number;
  } | null>(null);

  // Interactive PostGIS spatial radius analysis state
  const [spatialProbeMode, setSpatialProbeMode] = useState<boolean>(false);
  const [spatialRadiusMeters, setSpatialRadiusMeters] = useState<number>(1000);
  const [spatialLoading, setSpatialLoading] = useState<boolean>(false);
  const [spatialResult, setSpatialResult] = useState<SpatialRadiusQueryResult | null>(null);
  const [spatialError, setSpatialError] = useState<string | null>(null);

  const activeTileProvider = useMemo(
    () => getTileProvider(tileProviderId),
    [tileProviderId]
  );

  const geoIncidents = useMemo<ResolvedGeoIncident[]>(() => {
    const resolved: ResolvedGeoIncident[] = [];
    for (const inc of detail.incidents) {
      const loc = resolveIncidentLocation(inc, detail.statistics);
      if (
        loc.latitude !== null &&
        loc.longitude !== null &&
        Number.isFinite(loc.latitude) &&
        Number.isFinite(loc.longitude) &&
        Math.abs(loc.latitude) > 0.1 &&
        Math.abs(loc.longitude) > 0.1
      ) {
        resolved.push({
          ...inc,
          latitude: loc.latitude,
          longitude: loc.longitude,
          address: loc.address ?? inc.address,
          originalIncident: inc,
          resolvedNeighborhood: loc.neighborhood,
          resolvedLogradouro: loc.logradouro,
          locationSource: loc.source,
        });
      }
    }
    return resolved;
  }, [detail.incidents, detail.statistics]);

  const battalions = useMemo(() => {
    const unique: Record<string, true> = {};
    geoIncidents.forEach((i) => {
      if (i.battalion) unique[i.battalion] = true;
    });
    return Object.keys(unique).sort();
  }, [geoIncidents]);

  const topNatureOptions = useMemo(() => {
    const counts: Record<string, number> = {};
    geoIncidents.forEach((i) => {
      const nat = (i.finalNature || '').trim();
      if (!nat) return;
      counts[nat] = (counts[nat] ?? 0) + 1;
    });
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([label, count]) => ({ label, count }));
  }, [geoIncidents]);

  const filteredIncidents = useMemo(() => {
    return geoIncidents.filter((inc) => {
      if (battalionFilter !== 'todos' && (inc.battalion ?? '') !== battalionFilter) return false;
      if (severityFilter !== 'todas' && inc.severity !== severityFilter) return false;
      if (natureFilter !== 'todas' && (inc.finalNature || '').trim() !== natureFilter) return false;
      if (timeSlotFilter !== 'todos') {
        const slot = getTimeSlot(inc.triggerHour);
        if (slot !== timeSlotFilter) return false;
      }
      return true;
    });
  }, [geoIncidents, battalionFilter, severityFilter, natureFilter, timeSlotFilter]);

  const defaultCenter = useMemo(() => {
    if (geoIncidents.length === 0) {
      return { lat: -5.7945, lng: -35.211 };
    }
    const sumLat = geoIncidents.reduce((acc, i) => acc + (i.latitude ?? 0), 0);
    const sumLng = geoIncidents.reduce((acc, i) => acc + (i.longitude ?? 0), 0);
    return {
      lat: Number((sumLat / geoIncidents.length).toFixed(5)),
      lng: Number((sumLng / geoIncidents.length).toFixed(5)),
    };
  }, [geoIncidents]);

  const heatPoints = useMemo<HeatPointInput[]>(
    () =>
      filteredIncidents.map((inc) => ({
        lat: inc.latitude!,
        lng: inc.longitude!,
        weight: SEVERITY_WEIGHT[inc.severity] ?? 1,
      })),
    [filteredIncidents]
  );

  const clusterItems = useMemo<ClusterMarkerItem<ReportIncident>[]>(
    () =>
      filteredIncidents.map((inc) => ({
        id: inc.id,
        lat: inc.latitude!,
        lng: inc.longitude!,
        color: SEVERITY_HEX[inc.severity],
        size: inc.severity === 'critica' ? 16 : inc.severity === 'alta' ? 14 : 12,
        isCritical: inc.severity === 'critica' || inc.severity === 'alta',
        title: `${inc.finalNature ?? 'Não classificada'} (${inc.protocol})`,
        popupSubtitle: `${inc.protocol} · ${inc.resolvedNeighborhood}`,
        popupTitle: inc.finalNature ?? 'Não classificada',
        popupMeta: `${inc.battalion ?? 'CIOSP'} · Gravidade ${SEVERITY_LABEL[inc.severity]}${
          inc.isFlagrante ? ' · Flagrante' : ''
        }`,
        popupAddress: inc.address ?? 'Endereço não informado',
        popupFooter: `${inc.triggeredAt ?? '-'} · ${
          inc.wasDispatched ? 'Com empenho' : 'Sem empenho'
        }${inc.locationSource === 'narrativa' ? ' · Local via Narrativa' : ''}`,
        payload: inc.originalIncident,
      })),
    [filteredIncidents]
  );

  // Spatial hotspot clusters (~1.3 km grid cells)
  const spatialHotspots = useMemo<HotspotCluster[]>(() => {
    const buckets: Record<
      string,
      {
        items: ReportIncident[];
        sumLat: number;
        sumLng: number;
        criticalCount: number;
        riskScore: number;
        natureCounts: Record<string, number>;
        battalionCounts: Record<string, number>;
        areaCounts: Record<string, number>;
      }
    > = {};

    filteredIncidents.forEach((inc) => {
      const lat = inc.latitude!;
      const lng = inc.longitude!;
      const cellKey = `${Math.round(lat / 0.012)}_${Math.round(lng / 0.012)}`;
      if (!buckets[cellKey]) {
        buckets[cellKey] = {
          items: [],
          sumLat: 0,
          sumLng: 0,
          criticalCount: 0,
          riskScore: 0,
          natureCounts: {},
          battalionCounts: {},
          areaCounts: {},
        };
      }
      const b = buckets[cellKey];
      b.items.push(inc);
      b.sumLat += lat;
      b.sumLng += lng;
      if (inc.severity === 'critica' || inc.severity === 'alta') b.criticalCount += 1;
      b.riskScore += SEVERITY_WEIGHT[inc.severity];
      const finalNat = (inc.finalNature || 'Não classificada').trim();
      b.natureCounts[finalNat] = (b.natureCounts[finalNat] ?? 0) + 1;
      const bat = inc.battalion ?? 'CIOSP';
      b.battalionCounts[bat] = (b.battalionCounts[bat] ?? 0) + 1;
      const area =
        inc.locationSource === 'narrativa' && inc.resolvedLogradouro
          ? `${inc.resolvedLogradouro} (${inc.resolvedNeighborhood})`
          : inc.resolvedNeighborhood || 'Área sem bairro identificado';
      b.areaCounts[area] = (b.areaCounts[area] ?? 0) + 1;
    });

    return Object.entries(buckets)
      .map(([id, b]) => {
        const dominantNature =
          Object.entries(b.natureCounts).sort((a, c) => c[1] - a[1])[0]?.[0] ?? 'Diversos';
        const battalion =
          Object.entries(b.battalionCounts).sort((a, c) => c[1] - a[1])[0]?.[0] ?? 'CIOSP';
        const label =
          Object.entries(b.areaCounts).sort((a, c) => c[1] - a[1])[0]?.[0] ?? 'Zona Urbana';
        return {
          id,
          label,
          battalion,
          lat: b.sumLat / b.items.length,
          lng: b.sumLng / b.items.length,
          count: b.items.length,
          criticalCount: b.criticalCount,
          dominantNature,
          riskScore: b.riskScore,
        };
      })
      .sort((a, b) => b.riskScore - a.riskScore || b.count - a.count)
      .slice(0, 10);
  }, [filteredIncidents]);

  // Temporal x Battalion Heatmap Matrix
  const temporalMatrix = useMemo(() => {
    const rows: Record<
      string,
      { madrugada: number; manha: number; tarde: number; noite: number; total: number }
    > = {};
    filteredIncidents.forEach((inc) => {
      const bat = inc.battalion ?? 'Sem RA';
      if (!rows[bat]) {
        rows[bat] = { madrugada: 0, manha: 0, tarde: 0, noite: 0, total: 0 };
      }
      const slot = getTimeSlot(inc.triggerHour);
      if (slot) rows[bat][slot] += 1;
      rows[bat].total += 1;
    });

    const list = Object.entries(rows)
      .map(([battalion, vals]) => ({ battalion, ...vals }))
      .sort((a, b) => b.total - a.total);

    let maxCell = 1;
    list.forEach((r) => {
      maxCell = Math.max(maxCell, r.madrugada, r.manha, r.tarde, r.noite);
    });

    return { list, maxCell };
  }, [filteredIncidents]);

  // Peak Time Slot KPI
  const peakSlotMeta = useMemo(() => {
    const counts: Record<Exclude<TimeSlot, 'todos'>, number> = {
      madrugada: 0,
      manha: 0,
      tarde: 0,
      noite: 0,
    };
    filteredIncidents.forEach((inc) => {
      const s = getTimeSlot(inc.triggerHour);
      if (s) counts[s] += 1;
    });
    return TIME_SLOTS.reduce(
      (acc, slot) => (counts[slot.id] > acc.count ? { slot, count: counts[slot.id] } : acc),
      { slot: TIME_SLOTS[0], count: 0 }
    );
  }, [filteredIncidents]);

  // Top crime natures in current spatial slice
  const filteredNatureBreakdown = useMemo(() => {
    const counts: Record<string, { count: number; critical: number }> = {};
    filteredIncidents.forEach((inc) => {
      const nat = (inc.finalNature || '').trim();
      if (!nat) return;
      if (!counts[nat]) counts[nat] = { count: 0, critical: 0 };
      counts[nat].count += 1;
      if (inc.severity === 'critica' || inc.severity === 'alta') {
        counts[nat].critical += 1;
      }
    });
    return Object.entries(counts)
      .map(([label, v]) => ({ label, ...v }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  }, [filteredIncidents]);

  const criticalAndHighCount = useMemo(
    () =>
      filteredIncidents.filter((i) => i.severity === 'critica' || i.severity === 'alta').length,
    [filteredIncidents]
  );

  useEffect(() => {
    setSpatialResult(null);
    setSpatialError(null);
  }, [detail.report.id, startDate, endDate]);

  const runSpatialRadiusQuery = useCallback(
    async (lat: number, lng: number, radiusOverride?: number) => {
      const radiusMeters = radiusOverride ?? spatialRadiusMeters;
      setSpatialError(null);
      setSpatialLoading(true);
      try {
        const res = await api.querySpatialRadius(
          detail.report.id,
          {
            lat,
            lng,
            radiusMeters,
            ...(startDate ? { startDate } : {}),
            ...(endDate ? { endDate } : {}),
          },
          getToken
        );
        setSpatialResult(res);
      } catch (err: unknown) {
        setSpatialError(
          err instanceof Error ? err.message : 'Erro ao executar consulta espacial.'
        );
      } finally {
        setSpatialLoading(false);
      }
    },
    [detail.report.id, endDate, getToken, spatialRadiusMeters, startDate]
  );

  const handleFocusHotspot = useCallback(
    (spot: HotspotCluster) => {
      setCameraTarget({
        lat: spot.lat,
        lng: spot.lng,
        zoom: 14,
        nonce: Date.now(),
      });
      if (spatialProbeMode) {
        void runSpatialRadiusQuery(spot.lat, spot.lng);
      }
    },
    [runSpatialRadiusQuery, spatialProbeMode]
  );

  const handleResetView = useCallback(() => {
    setCameraTarget({
      lat: defaultCenter.lat,
      lng: defaultCenter.lng,
      zoom: 12,
      nonce: Date.now(),
    });
  }, [defaultCenter]);

  const handleMapSpatialClick = useCallback(
    (lat: number, lng: number) => {
      void runSpatialRadiusQuery(lat, lng);
    },
    [runSpatialRadiusQuery]
  );

  const handleRadiusChange = (nextRadius: number) => {
    setSpatialRadiusMeters(nextRadius);
    if (spatialResult) {
      void runSpatialRadiusQuery(
        spatialResult.center.lat,
        spatialResult.center.lng,
        nextRadius
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-[#E2E8F0]">
        <div>
          <h2 className="font-display text-xl font-semibold text-[#0F172A]">
            Dashboard das Manchas Criminais
          </h2>
          <p className="text-sm text-[#64748B] mt-0.5">
            Análise geoespacial retrospectiva em OpenStreetMap (Leaflet · Leaflet.heat · MarkerCluster · PostGIS)
          </p>
        </div>

        {/* Layer Switcher */}
        <div className="flex flex-wrap items-center gap-2 self-start">
          <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-white p-1">
            {(
              [
                { id: 'ambos', label: 'Calor + Clusters' },
                { id: 'calor', label: 'Mapa de Calor' },
                { id: 'marcadores', label: 'Somente Clusters' },
              ] as const
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setLayerMode(mode.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  layerMode === mode.id
                    ? 'bg-[#0F172A] text-white'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setSpatialProbeMode((prev) => {
                const next = !prev;
                if (!next) {
                  setSpatialResult(null);
                  setSpatialError(null);
                }
                return next;
              });
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
              spatialProbeMode
                ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                : 'bg-white text-[#0F172A] border-[#CBD5E1] hover:bg-[#F8FAFC]'
            }`}
          >
            <Radar className="w-3.5 h-3.5" />
            Raio PostGIS
          </button>
        </div>
      </div>

      {/* 4-Column Flat KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Ocorrências no Mapa</p>
          <p className="mt-2 font-display text-3xl font-semibold text-[#0F172A] tabular-nums">
            {filteredIncidents.length}
            <span className="text-base font-normal text-[#64748B] ml-2">
              / {geoIncidents.length}
            </span>
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            {spatialHotspots.length} zonas de concentração mapeadas
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Focos Críticos e Altos</p>
          <p className="mt-2 font-display text-3xl font-semibold text-red-700 tabular-nums">
            {criticalAndHighCount}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums">
            {filteredIncidents.length > 0
              ? `${Math.round((criticalAndHighCount / filteredIncidents.length) * 100)}% do recorte filtrado`
              : 'Sem registros no filtro'}
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Principal Mancha Criminal</p>
          <p className="mt-2 font-display text-lg font-semibold text-[#0F172A] truncate">
            {spatialHotspots[0]?.label ?? '—'}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] tabular-nums truncate">
            {spatialHotspots[0]
              ? `${spatialHotspots[0].count} registros · ${spatialHotspots[0].battalion}`
              : 'Sem concentração ativa'}
          </p>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5">
          <p className="text-xs font-medium text-[#64748B]">Janela Horária de Pico</p>
          <p className="mt-2 font-display text-2xl font-semibold text-[#0F172A]">
            {peakSlotMeta.count > 0 ? peakSlotMeta.slot.label : '—'}
          </p>
          <p className="mt-1.5 text-xs text-[#64748B] font-mono tabular-nums">
            {peakSlotMeta.count > 0
              ? `${peakSlotMeta.slot.range} · ${peakSlotMeta.count} ocorrências`
              : 'Sem dados horários'}
          </p>
        </div>
      </div>

      {/* Filters & Thermal/Cartographic Controls */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-[#64748B] mb-1">Batalhão (RA)</label>
            <select
              value={battalionFilter}
              onChange={(e) => setBattalionFilter(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="todos">Todos os batalhões</option>
              {battalions.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#64748B] mb-1">Gravidade</label>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="todas">Todas as gravidades</option>
              <option value="critica">Crítica (Peso 5)</option>
              <option value="alta">Alta (Peso 3)</option>
              <option value="media">Média (Peso 2)</option>
              <option value="baixa">Baixa (Peso 1)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#64748B] mb-1">Natureza</label>
            <select
              value={natureFilter}
              onChange={(e) => setNatureFilter(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="todas">Todas as naturezas</option>
              {topNatureOptions.map((n) => (
                <option key={n.label} value={n.label}>
                  {n.label} ({n.count})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#64748B] mb-1">Faixa Horária</label>
            <select
              value={timeSlotFilter}
              onChange={(e) => setTimeSlotFilter(e.target.value as TimeSlot)}
              className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="todos">Todo o plantão (00h–23h)</option>
              {TIME_SLOTS.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {slot.label} ({slot.range})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#64748B] mb-1">
              Base Cartográfica (OSM)
            </label>
            <select
              value={tileProviderId}
              onChange={(e) => setTileProviderId(e.target.value as OsmTileProviderId)}
              className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
            >
              {OSM_TILE_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Thermal Radius, Intensity, Clustering & Reset Controls */}
        <div className="pt-3 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-4 text-xs text-[#475569]">
          <div className="flex flex-wrap items-center gap-5">
            {layerMode !== 'marcadores' && (
              <>
                <span className="inline-flex items-center gap-1.5 font-medium text-[#0F172A]">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  Mancha (Leaflet.heat):
                </span>
                <label className="inline-flex items-center gap-2">
                  <span>Raio</span>
                  <input
                    type="range"
                    min={18}
                    max={64}
                    step={2}
                    value={radiusPixels}
                    onChange={(e) => setRadiusPixels(Number(e.target.value))}
                    className="w-24 accent-[#1D4ED8]"
                  />
                  <span className="font-mono tabular-nums text-[#0F172A] w-10">
                    {radiusPixels}px
                  </span>
                </label>

                <label className="inline-flex items-center gap-2">
                  <span>Intensidade</span>
                  <input
                    type="range"
                    min={0.5}
                    max={2.5}
                    step={0.1}
                    value={intensity}
                    onChange={(e) => setIntensity(Number(e.target.value))}
                    className="w-24 accent-[#1D4ED8]"
                  />
                  <span className="font-mono tabular-nums text-[#0F172A] w-8">
                    {intensity.toFixed(1)}
                  </span>
                </label>
              </>
            )}

            {layerMode !== 'calor' && (
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={clusterEnabled}
                  onChange={(e) => setClusterEnabled(e.target.checked)}
                  className="accent-[#1D4ED8] rounded"
                />
                <span className="font-medium text-[#0F172A]">
                  Agrupar marcadores (MarkerCluster)
                </span>
              </label>
            )}
          </div>

          <button
            type="button"
            onClick={handleResetView}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5 text-[#1D4ED8]" />
            Centralizar Mapa
          </button>
        </div>

        {/* Interactive PostGIS Spatial Radius Bar */}
        {spatialProbeMode && (
          <div className="pt-3 border-t border-blue-100 bg-blue-50/50 -mx-4 px-4 pb-1 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1E3A8A]">
                <Radar className="w-3.5 h-3.5 text-[#1D4ED8]" />
                Consulta Espacial por Raio (PostGIS):
              </span>
              <span className="text-[#475569]">
                Clique em qualquer ponto do mapa ou no ranking lateral para analisar ocorrências no perímetro.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {RADIUS_OPTIONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => handleRadiusChange(r)}
                  className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-medium border cursor-pointer ${
                    spatialRadiusMeters === r
                      ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                      : 'bg-white text-[#334155] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                  }`}
                >
                  {r >= 1000 ? `${r / 1000} km` : `${r} m`}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Main Geospatial Grid: Interactive Leaflet/OSM Map (8 cols) + Hotspot Ranking / PostGIS Panel (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-red-600" />
              <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                Mapa Interativo de Densidade Criminal ({activeTileProvider.label})
              </h3>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[#64748B]">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626]" /> Crítica
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-[#D97706]" /> Alta
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-[#1D4ED8]" /> Média
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full bg-[#475569]" /> Baixa
              </span>
            </div>
          </div>

          {geoIncidents.length === 0 ? (
            <div className="h-[540px] flex flex-col items-center justify-center p-8 text-center bg-[#F8FAFC]">
              <Layers className="w-8 h-8 text-[#94A3B8] mb-3" />
              <p className="font-display text-base font-semibold text-[#0F172A]">
                Nenhuma coordenada geográfica encontrada neste relatório
              </p>
              <p className="text-xs text-[#64748B] mt-1 max-w-md">
                Importe um relatório PDF do CIOSP ou uma planilha CSV/Excel com colunas de latitude e longitude.
              </p>
            </div>
          ) : (
            <div className="h-[540px] w-full relative">
              <MapContainer
                center={[defaultCenter.lat, defaultCenter.lng]}
                zoom={12}
                scrollWheelZoom={true}
                className="w-full h-full"
              >
                <TileLayer
                  key={activeTileProvider.id}
                  url={activeTileProvider.url}
                  attribution={activeTileProvider.attribution}
                  subdomains={activeTileProvider.subdomains ?? 'abc'}
                  maxZoom={activeTileProvider.maxZoom}
                />

                <LeafletCameraController target={cameraTarget} />

                <LeafletMapClickHandler
                  enabled={spatialProbeMode}
                  onMapClick={handleMapSpatialClick}
                />

                <LeafletHeatLayer
                  points={heatPoints}
                  radius={radiusPixels}
                  intensity={intensity}
                  enabled={layerMode !== 'marcadores'}
                />

                <LeafletMarkerClusterLayer
                  items={clusterItems}
                  enabled={layerMode !== 'calor'}
                  clustered={clusterEnabled}
                  onActionClick={onOpenIncident}
                  actionLabel="Abrir ocorrência completa"
                />

                {spatialResult && (
                  <Circle
                    center={[spatialResult.center.lat, spatialResult.center.lng]}
                    radius={spatialResult.radiusMeters}
                    pathOptions={{
                      color: '#1D4ED8',
                      weight: 2,
                      fillColor: '#3B82F6',
                      fillOpacity: 0.12,
                      dashArray: '6 4',
                    }}
                  />
                )}
              </MapContainer>

              {/* Thermal Gradient Legend Bar */}
              {layerMode !== 'marcadores' && (
                <div className="absolute bottom-4 left-4 z-[400] bg-white/95 backdrop-blur-xs border border-[#CBD5E1] rounded-lg px-3 py-2 text-[11px] text-[#334155] pointer-events-none">
                  <p className="font-medium text-[#0F172A] mb-1">Densidade Ponderada</p>
                  <div
                    className="h-2 w-36 rounded-full"
                    style={{
                      background:
                        'linear-gradient(90deg, #2563EB 0%, #0EA5E9 25%, #FACC15 50%, #F97316 75%, #DC2626 100%)',
                    }}
                  />
                  <div className="flex justify-between mt-1 text-[10px] text-[#64748B]">
                    <span>Baixa</span>
                    <span>Moderada</span>
                    <span>Crítica</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Column: PostGIS Radius Result (if active) + Spatial Hotspot Zones Ranking */}
        <div className="xl:col-span-4 space-y-4">
          {(spatialLoading || spatialResult || spatialError) && (
            <div className="bg-white border border-blue-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-blue-100 bg-blue-50/70 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Radar className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                  <div className="min-w-0">
                    <h3 className="font-display text-xs font-semibold text-[#0F172A] truncate">
                      Análise de Perímetro ({spatialRadiusMeters >= 1000 ? `${spatialRadiusMeters / 1000} km` : `${spatialRadiusMeters} m`})
                    </h3>
                    {spatialResult && (
                      <p className="text-[10px] font-mono text-[#475569] tabular-nums">
                        Motor: {spatialResult.engine === 'postgis' ? 'PostGIS ST_DWithin' : 'SQL Haversine'} ·{' '}
                        {spatialResult.center.lat.toFixed(4)}, {spatialResult.center.lng.toFixed(4)}
                      </p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSpatialResult(null);
                    setSpatialError(null);
                  }}
                  className="p-1 rounded text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  aria-label="Limpar raio"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {spatialLoading ? (
                <div className="p-5 flex items-center justify-center gap-2 text-xs text-[#64748B]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
                  Consultando ocorrências no perímetro...
                </div>
              ) : spatialError ? (
                <p className="p-4 text-xs text-red-700">{spatialError}</p>
              ) : spatialResult ? (
                <div className="divide-y divide-[#F1F5F9]">
                  <div className="px-4 py-3 grid grid-cols-2 gap-3 bg-[#F8FAFC] text-xs">
                    <div>
                      <p className="text-[#64748B] text-[11px]">No perímetro</p>
                      <p className="font-display text-lg font-semibold text-[#0F172A] tabular-nums">
                        {spatialResult.totalCount}
                      </p>
                    </div>
                    <div>
                      <p className="text-[#64748B] text-[11px]">Críticas / Altas</p>
                      <p className="font-display text-lg font-semibold text-red-700 tabular-nums">
                        {spatialResult.criticalCount}
                      </p>
                    </div>
                  </div>
                  <div className="max-h-[210px] overflow-y-auto divide-y divide-[#F1F5F9]">
                    {spatialResult.incidents.length === 0 ? (
                      <p className="p-4 text-center text-xs text-[#64748B]">
                        Nenhuma ocorrência neste raio.
                      </p>
                    ) : (
                      spatialResult.incidents.slice(0, 12).map((item) => {
                        const fullInc = detail.incidents.find((i) => i.id === item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => fullInc && onOpenIncident(fullInc)}
                            className="w-full text-left px-4 py-2.5 hover:bg-[#F8FAFC] flex items-start justify-between gap-2 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-[#0F172A] truncate">
                                {item.finalNature ?? 'Não classificada'}
                              </p>
                              <p className="text-[11px] text-[#64748B] truncate">
                                {item.address ?? item.protocol}
                              </p>
                            </div>
                            <span className="font-mono text-[11px] font-semibold text-[#1D4ED8] tabular-nums shrink-0">
                              {Math.round(item.distanceMeters)} m
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0]">
              <h3 className="font-display text-sm font-semibold text-[#0F172A]">
                Ranking de Manchas Ativas
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5">
                Clique em uma zona para focar o mapa na coordenada central
              </p>
            </div>

            <div className="divide-y divide-[#F1F5F9] max-h-[540px] overflow-y-auto">
              {spatialHotspots.length === 0 ? (
                <p className="p-8 text-center text-xs text-[#64748B]">
                  Nenhuma mancha encontrada para os filtros selecionados.
                </p>
              ) : (
                spatialHotspots.map((spot, idx) => (
                  <button
                    key={spot.id}
                    type="button"
                    onClick={() => handleFocusHotspot(spot)}
                    className="w-full text-left px-5 py-3.5 hover:bg-[#F8FAFC] transition-colors flex items-start justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-[#1D4ED8] tabular-nums">
                          #{idx + 1}
                        </span>
                        <p className="text-sm font-medium text-[#0F172A] truncate">
                          {spot.label}
                        </p>
                      </div>
                      <p className="text-xs text-[#64748B] mt-0.5 truncate">
                        {spot.battalion} · Predominância: {spot.dominantNature}
                      </p>
                      <p className="text-[11px] font-mono text-[#64748B] mt-1 tabular-nums">
                        {spot.count} ocorrências ·{' '}
                        <span className={spot.criticalCount > 0 ? 'text-red-700 font-semibold' : ''}>
                          {spot.criticalCount} críticas/altas
                        </span>{' '}
                        · Índice {spot.riskScore}
                      </p>
                    </div>
                    <MapPin className="w-4 h-4 text-[#94A3B8] shrink-0 mt-1" />
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Interactive Cross-Filtered Charts synced with Leaflet Heatmap */}
      <CrimeAnalyticsCharts
        incidents={geoIncidents}
        selectedNature={natureFilter}
        onSelectNature={setNatureFilter}
      />

      {/* Bottom Analytical Row: Temporal x Battalion Matrix + Filtered Nature Concentration */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="mb-4">
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Matriz Mancha Temporal × Batalhão
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Concentração de ocorrências por batalhão e turno do dia
            </p>
          </div>

          {temporalMatrix.list.length === 0 ? (
            <p className="text-sm text-[#64748B] py-10 text-center">
              Sem registros para compor a matriz temporal.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-[#64748B] uppercase tracking-wider text-[11px]">
                    <th className="py-2 pr-3 font-semibold">Batalhão</th>
                    {TIME_SLOTS.map((slot) => (
                      <th key={slot.id} className="py-2 px-2 font-semibold text-center">
                        <div>{slot.label}</div>
                        <div className="font-mono font-normal text-[10px]">{slot.range}</div>
                      </th>
                    ))}
                    <th className="py-2 pl-3 font-semibold text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {temporalMatrix.list.map((row) => (
                    <tr key={row.battalion}>
                      <td className="py-2.5 pr-3 font-medium text-[#0F172A]">{row.battalion}</td>
                      {TIME_SLOTS.map((slot) => {
                        const val = row[slot.id];
                        const ratio = val / temporalMatrix.maxCell;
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
                            <div
                              className={`rounded-md py-2 font-mono tabular-nums ${bgStyle}`}
                            >
                              {val}
                            </div>
                          </td>
                        );
                      })}
                      <td className="py-2.5 pl-3 text-right font-mono font-semibold text-[#0F172A] tabular-nums">
                        {row.total}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="mb-4">
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Tipologias Criminais no Recorte
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Principais naturezas presentes nas manchas filtradas
            </p>
          </div>

          {filteredNatureBreakdown.length === 0 ? (
            <p className="text-sm text-[#64748B] py-10 text-center">
              Nenhuma tipologia registrada neste filtro.
            </p>
          ) : (
            <div className="space-y-3">
              {(() => {
                const maxVal = Math.max(...filteredNatureBreakdown.map((n) => n.count), 1);
                return filteredNatureBreakdown.map((item) => (
                  <div key={item.label} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#0F172A] truncate">{item.label}</span>
                      <span className="font-mono text-[#475569] tabular-nums shrink-0">
                        {item.count}
                        {item.critical > 0 ? ` (${item.critical} crít./alt.)` : ''}
                      </span>
                    </div>
                    <div className="h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          item.critical > 0 ? 'bg-red-600' : 'bg-[#1D4ED8]'
                        }`}
                        style={{ width: `${Math.round((item.count / maxVal) * 100)}%` }}
                      />
                    </div>
                  </div>
                ));
              })()}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
