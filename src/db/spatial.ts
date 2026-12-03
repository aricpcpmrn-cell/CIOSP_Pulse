import { sql } from 'drizzle-orm';
import { db } from './index.ts';
import { getConsolidatedReportDetail, getReportDetailById } from './queries.ts';
import {
  deduplicateIncidentsByProtocol,
  isIncidentInDateRange,
} from '../lib/dateFilter.ts';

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

interface RawPostgisSpatialRow extends SpatialRadiusIncident {
  reportId: number;
  occurrenceAt: string | null;
  finishedAt: string | null;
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
 * Supports either a single reportId or consolidated across all reports (reportId = null),
 * with optional ISO date range filtering (startDate / endDate).
 * Uses native PostGIS ST_DWithin + ST_Distance on Supabase when PostGIS is enabled,
 * and falls back cleanly to exact spherical Haversine distance when PostGIS is unavailable.
 * Called exclusively behind requireAuth for active authorized CIOSP Pulse accounts.
 */
export async function queryIncidentsWithinRadius(params: {
  reportId: number | null;
  lat: number;
  lng: number;
  radiusMeters: number;
  startDate?: string | null;
  endDate?: string | null;
}): Promise<SpatialRadiusQueryResult | null> {
  const { reportId, lat, lng, radiusMeters, startDate, endDate } = params;
  const hasPostgis = await isPostgisAvailable();

  if (hasPostgis) {
    try {
      if (reportId !== null) {
        const checkReport = await db.execute(
          sql`SELECT id FROM public.police_reports WHERE id = ${reportId} LIMIT 1`
        );
        if (!checkReport.rows || checkReport.rows.length === 0) {
          return null;
        }
      } else {
        const checkAny = await db.execute(
          sql`SELECT id FROM public.police_reports LIMIT 1`
        );
        if (!checkAny.rows || checkAny.rows.length === 0) {
          return null;
        }
      }

      const result =
        reportId !== null
          ? await db.execute(sql`
              SELECT
                ri.id,
                ri.report_id AS "reportId",
                ri.protocol,
                ri.initial_nature AS "initialNature",
                ri.final_nature AS "finalNature",
                ri.severity,
                ri.battalion,
                ri.address,
                ri.triggered_at AS "triggeredAt",
                ri.occurrence_at AS "occurrenceAt",
                ri.finished_at AS "finishedAt",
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
              LIMIT 1000
            `)
          : await db.execute(sql`
              SELECT
                ri.id,
                ri.report_id AS "reportId",
                ri.protocol,
                ri.initial_nature AS "initialNature",
                ri.final_nature AS "finalNature",
                ri.severity,
                ri.battalion,
                ri.address,
                ri.triggered_at AS "triggeredAt",
                ri.occurrence_at AS "occurrenceAt",
                ri.finished_at AS "finishedAt",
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
              INNER JOIN public.police_reports pr ON pr.id = ri.report_id
              WHERE LOWER(TRIM(COALESCE(ri.status, ''))) IN ('finalizado', 'finalizada')
                AND TRIM(COALESCE(ri.final_nature, '')) <> ''
                AND LOWER(TRIM(COALESCE(ri.final_nature, ''))) NOT IN ('nao informado', 'não informado', 'nao informada', 'não informada', 'n/a', '-')
                AND ri.latitude IS NOT NULL
                AND ri.longitude IS NOT NULL
                AND ST_DWithin(
                  ST_SetSRID(ST_MakePoint(ri.longitude::double precision, ri.latitude::double precision), 4326)::geography,
                  ST_SetSRID(ST_MakePoint(${lng}::double precision, ${lat}::double precision), 4326)::geography,
                  ${radiusMeters}::double precision
                )
              ORDER BY pr.created_at DESC, ri.id DESC
              LIMIT 2000
            `);

      const rawRows = (result.rows as unknown as RawPostgisSpatialRow[]).map((r) => ({
        ...r,
        id: Number(r.id),
        reportId: Number(r.reportId),
        latitude: Number(r.latitude),
        longitude: Number(r.longitude),
        distanceMeters: Number(r.distanceMeters),
        isFlagrante: Boolean(r.isFlagrante),
      }));

      const deduplicated =
        reportId === null ? deduplicateIncidentsByProtocol(rawRows) : rawRows;

      const dateFiltered = deduplicated
        .filter((row) => isIncidentInDateRange(row, startDate, endDate))
        .sort((a, b) => a.distanceMeters - b.distanceMeters);

      const incidents: SpatialRadiusIncident[] = dateFiltered.slice(0, 250).map((r) => ({
        id: r.id,
        protocol: r.protocol,
        initialNature: r.initialNature,
        finalNature: r.finalNature,
        severity: r.severity,
        battalion: r.battalion,
        address: r.address,
        triggeredAt: r.triggeredAt,
        latitude: r.latitude,
        longitude: r.longitude,
        isFlagrante: r.isFlagrante,
        distanceMeters: r.distanceMeters,
      }));

      return {
        engine: 'postgis',
        center: { lat, lng },
        radiusMeters,
        totalCount: dateFiltered.length,
        criticalCount: dateFiltered.filter(
          (i) => i.severity === 'critica' || i.severity === 'alta'
        ).length,
        incidents,
      };
    } catch (error) {
      console.error('PostGIS spatial query failed, falling back to Haversine:', error);
    }
  }

  // Fallback for non-PostGIS PostgreSQL (e.g. preview Cloud SQL)
  const detail =
    reportId === null
      ? await getConsolidatedReportDetail()
      : await getReportDetailById(reportId);
  if (!detail) return null;

  const incidents: SpatialRadiusIncident[] = [];
  for (const inc of detail.incidents) {
    if (!isIncidentInDateRange(inc, startDate, endDate)) {
      continue;
    }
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
