import { sql } from 'drizzle-orm';
import { db } from './index.ts';
import { getReportDetailById } from './queries.ts';

let cachedHasPostgis: boolean | null = null;

export async function isPostgisAvailable(): Promise<boolean> {
  if (cachedHasPostgis !== null) return cachedHasPostgis;
  try {
    const result = await db.execute(
      sql`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS enabled`
    );
    const row = (result.rows?.[0] ?? {}) as { enabled?: boolean | string };
    cachedHasPostgis = row.enabled === true || row.enabled === 't';
  } catch {
    cachedHasPostgis = false;
  }
  return cachedHasPostgis;
}

export interface SpatialRadiusIncident {
  id: number;
  protocol: string;
  initialNature: string;
  finalNature: string | null;
  severity: string;
  battalion: string | null;
  address: string | null;
  triggeredAt: string | null;
  latitude: number;
  longitude: number;
  isFlagrante: boolean;
  distanceMeters: number;
}

export interface SpatialRadiusQueryResult {
  engine: 'postgis' | 'haversine';
  center: { lat: number; lng: number };
  radiusMeters: number;
  totalCount: number;
  criticalCount: number;
  incidents: SpatialRadiusIncident[];
}

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Queries incidents within a geographic radius (in meters) around a point.
 * Uses native PostGIS ST_DWithin + ST_Distance on Supabase when PostGIS is enabled,
 * and falls back cleanly to exact spherical Haversine distance when PostGIS is unavailable.
 * Called exclusively behind requireAuth for active authorized CIOSP Pulse accounts.
 */
export async function queryIncidentsWithinRadius(params: {
  reportId: number;
  lat: number;
  lng: number;
  radiusMeters: number;
}): Promise<SpatialRadiusQueryResult | null> {
  const { reportId, lat, lng, radiusMeters } = params;
  const hasPostgis = await isPostgisAvailable();

  if (hasPostgis) {
    try {
      const checkReport = await db.execute(
        sql`SELECT id FROM public.police_reports WHERE id = ${reportId} LIMIT 1`
      );
      if (!checkReport.rows || checkReport.rows.length === 0) {
        return null;
      }

      const result = await db.execute(sql`
        SELECT
          ri.id,
          ri.protocol,
          ri.initial_nature AS "initialNature",
          ri.final_nature AS "finalNature",
          ri.severity,
          ri.battalion,
          ri.address,
          ri.triggered_at AS "triggeredAt",
          ri.latitude,
          ri.longitude,
          ri.is_flagrante AS "isFlagrante",
          ROUND(
            ST_Distance(
              ST_SetSRID(ST_MakePoint(ri.longitude::double precision, ri.latitude::double precision), 4326)::geography,
              ST_SetSRID(ST_MakePoint(${lng}::double precision, ${lat}::double precision), 4326)::geography
            )::numeric,
            1
          )::double precision AS "distanceMeters"
        FROM public.report_incidents ri
        WHERE ri.report_id = ${reportId}
          AND LOWER(TRIM(COALESCE(ri.status, ''))) IN ('finalizado', 'finalizada')
          AND TRIM(COALESCE(ri.final_nature, '')) <> ''
          AND LOWER(TRIM(COALESCE(ri.final_nature, ''))) NOT IN ('nao informado', 'não informado', 'nao informada', 'não informada', 'n/a', '-')
          AND ri.latitude IS NOT NULL
          AND ri.longitude IS NOT NULL
          AND ST_DWithin(
            ST_SetSRID(ST_MakePoint(ri.longitude::double precision, ri.latitude::double precision), 4326)::geography,
            ST_SetSRID(ST_MakePoint(${lng}::double precision, ${lat}::double precision), 4326)::geography,
            ${radiusMeters}::double precision
          )
        ORDER BY "distanceMeters" ASC
        LIMIT 250
      `);

      const incidents = (result.rows as unknown as SpatialRadiusIncident[]).map((r) => ({
        ...r,
        id: Number(r.id),
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        distanceMeters: Number(r.distanceMeters),
        isFlagrante: Boolean(r.isFlagrante),
      }));

      return {
        engine: 'postgis',
        center: { lat, lng },
        radiusMeters,
        totalCount: incidents.length,
        criticalCount: incidents.filter(
          (i) => i.severity === 'critica' || i.severity === 'alta'
        ).length,
        incidents,
      };
    } catch (error) {
      console.error('PostGIS spatial query failed, falling back to Haversine:', error);
    }
  }

  // Fallback for non-PostGIS PostgreSQL (e.g. preview Cloud SQL)
  const detail = await getReportDetailById(reportId);
  if (!detail) return null;

  const incidents: SpatialRadiusIncident[] = [];
  for (const inc of detail.incidents) {
    if (
      inc.latitude === null ||
      inc.longitude === null ||
      !Number.isFinite(inc.latitude) ||
      !Number.isFinite(inc.longitude)
    ) {
      continue;
    }
    const dist = haversineMeters(lat, lng, inc.latitude, inc.longitude);
    if (dist <= radiusMeters) {
      incidents.push({
        id: inc.id,
        protocol: inc.protocol,
        initialNature: inc.initialNature,
        finalNature: inc.finalNature,
        severity: inc.severity,
        battalion: inc.battalion,
        address: inc.address,
        triggeredAt: inc.triggeredAt,
        latitude: inc.latitude,
        longitude: inc.longitude,
        isFlagrante: inc.isFlagrante,
        distanceMeters: Math.round(dist * 10) / 10,
      });
    }
  }

  incidents.sort((a, b) => a.distanceMeters - b.distanceMeters);

  return {
    engine: 'haversine',
    center: { lat, lng },
    radiusMeters,
    totalCount: incidents.length,
    criticalCount: incidents.filter(
      (i) => i.severity === 'critica' || i.severity === 'alta'
    ).length,
    incidents: incidents.slice(0, 250),
  };
}
