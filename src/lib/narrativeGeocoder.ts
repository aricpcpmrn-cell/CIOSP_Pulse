import {
  extractAddressFromNarrative,
  getNeighborhoodCentroid,
  resolveIncidentLocation,
} from './crimeReportUtils.ts';
import type { ParsedIncident } from './ciospParser.ts';

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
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

function normalizeSimple(val: string | null | undefined): string {
  if (!val) return '';
  return val
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Bounded, SSRF-safe OpenStreetMap Nominatim lookup for a narrative street + neighborhood
 * in Natal / Rio Grande do Norte. Strict 2.2s timeout; returns null on any network/rate-limit failure.
 */
async function geocodeNarrativeAddressOsm(
  logradouro: string,
  bairro: string | null
): Promise<{ lat: number; lng: number } | null> {
  if (process.env.NODE_ENV === 'test') return null;

  const queryParts = [logradouro, bairro, 'Natal', 'Rio Grande do Norte', 'Brasil'].filter(
    Boolean
  );
  const query = queryParts.join(', ');

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  url.searchParams.set('countrycodes', 'br');
  url.searchParams.set('q', query);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2200);

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CIOSPPulse/1.0 (Inteligencia Operacional PMRN)',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ lat?: string; lon?: string }>;
    const first = Array.isArray(data) ? data[0] : null;
    if (!first?.lat || !first?.lon) return null;
    const lat = Number(first.lat);
    const lng = Number(first.lon);
    // Validate result falls within Rio Grande do Norte geographic bounding box
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -6.99 ||
      lat > -4.8 ||
      lng < -38.6 ||
      lng > -34.9
    ) {
      return null;
    }
    return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Enriches parsed incidents at import time so that:
 * - Whenever "Narrativa principal" describes an explicit Logradouro and/or Bairro,
 *   that location takes precedence for address and georeferencing (using bounded OSM Nominatim
 *   lookup for differing/missing street coordinates, falling back cleanly to the official Bairro centroid).
 * - Whenever "Narrativa principal" does NOT describe an address, the original latitude & longitude
 *   are preserved untouched.
 */
export async function applyNarrativeLocationPrecedence(
  incidents: ParsedIncident[],
  knownBairros: string[] = []
): Promise<ParsedIncident[]> {
  const MAX_EXTERNAL_GEOCODES = 6;
  let externalGeocodeCount = 0;
  const geocodeCache = new Map<string, { lat: number; lng: number } | null>();

  const enriched: ParsedIncident[] = [];
  const statHint = knownBairros.map((label) => ({ dimension: 'bairro', label }));

  for (const inc of incidents) {
    const narrativeLoc = extractAddressFromNarrative(inc.narrative, knownBairros);

    if (!narrativeLoc.hasLocation) {
      // No Logradouro/Bairro in Narrativa principal -> keep original lat/lng strictly as-is
      enriched.push(inc);
      continue;
    }

    let nextLat = inc.latitude;
    let nextLng = inc.longitude;

    const existingAddrNorm = normalizeSimple(inc.address);
    const narrLogNorm = normalizeSimple(narrativeLoc.logradouro);
    const streetDiffersFromAddress =
      Boolean(narrLogNorm && narrLogNorm.length >= 5) &&
      (!existingAddrNorm || !existingAddrNorm.includes(narrLogNorm));

    const targetCentroid = narrativeLoc.bairro
      ? getNeighborhoodCentroid(narrativeLoc.bairro)
      : null;

    const coordsMissing = nextLat === null || nextLng === null;
    const coordsOutsideNarrativeBairro =
      Boolean(targetCentroid) &&
      nextLat !== null &&
      nextLng !== null &&
      haversineMeters(nextLat, nextLng, targetCentroid!.lat, targetCentroid!.lng) > 2800;

    // Try street-level OSM geocode only when narrative specifies a Logradouro AND existing GPS
    // is missing, outside the narrative's neighborhood, or references a different street
    if (
      narrativeLoc.logradouro &&
      (coordsMissing || coordsOutsideNarrativeBairro || streetDiffersFromAddress)
    ) {
      const cacheKey = `${narrLogNorm}::${normalizeSimple(narrativeLoc.bairro)}`;
      let geo = geocodeCache.get(cacheKey);
      if (geo === undefined && externalGeocodeCount < MAX_EXTERNAL_GEOCODES) {
        externalGeocodeCount += 1;
        geo = await geocodeNarrativeAddressOsm(
          narrativeLoc.logradouro,
          narrativeLoc.bairro
        );
        geocodeCache.set(cacheKey, geo);
      }
      if (geo) {
        nextLat = geo.lat;
        nextLng = geo.lng;
      }
    }

    // Apply deterministic centroid fallback & preferred address formatting via shared resolver
    const resolved = resolveIncidentLocation(
      {
        protocol: inc.protocol,
        address: inc.address,
        narrative: inc.narrative,
        latitude: nextLat,
        longitude: nextLng,
        battalion: inc.battalion,
      },
      statHint
    );

    enriched.push({
      ...inc,
      address: resolved.address ?? inc.address,
      latitude: resolved.latitude,
      longitude: resolved.longitude,
    });
  }

  return enriched;
}
