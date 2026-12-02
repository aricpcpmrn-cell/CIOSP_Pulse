import { PRIORITY_CRIME_META, PriorityCrimeType } from './crimeReportUtils.ts';

export type OsmTileProviderId = 'carto_positron' | 'carto_voyager' | 'osm_standard' | 'custom';

export interface OsmTileProviderConfig {
  id: OsmTileProviderId;
  label: string;
  description: string;
  url: string;
  attribution: string;
  subdomains?: string;
  maxZoom: number;
}

const CUSTOM_TILE_URL = (import.meta.env.VITE_OSM_TILE_URL as string | undefined)?.trim() || '';
const CUSTOM_TILE_ATTRIBUTION =
  (import.meta.env.VITE_OSM_TILE_ATTRIBUTION as string | undefined)?.trim() ||
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export const OSM_TILE_PROVIDERS: OsmTileProviderConfig[] = [
  ...(CUSTOM_TILE_URL
    ? [
        {
          id: 'custom' as const,
          label: 'Servidor OSM Institucional',
          description: 'Servidor próprio configurado via VITE_OSM_TILE_URL',
          url: CUSTOM_TILE_URL,
          attribution: CUSTOM_TILE_ATTRIBUTION,
          maxZoom: 19,
        },
      ]
    : []),
  {
    id: 'carto_positron',
    label: 'CARTO Claro (OSM)',
    description: 'Base OpenStreetMap limpa e otimizada para alto volume e manchas de calor',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: 'abcd',
    maxZoom: 20,
  },
  {
    id: 'carto_voyager',
    label: 'CARTO Detalhado (OSM)',
    description: 'Base OpenStreetMap com vias, bairros e referências urbanas em destaque',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: 'abcd',
    maxZoom: 20,
  },
  {
    id: 'osm_standard',
    label: 'OpenStreetMap Padrão',
    description: 'Tiles oficiais do OpenStreetMap (uso moderado conforme política OSMF)',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
];

export function getTileProvider(id: OsmTileProviderId): OsmTileProviderConfig {
  return (
    OSM_TILE_PROVIDERS.find((p) => p.id === id) ||
    OSM_TILE_PROVIDERS[0]
  );
}

// ============================================================================
// Client-side OpenStreetMap / CARTO tile compositor for vector PDF embedding
// Zero external geocoding, zero Google APIs, zero sensitive data transmitted
// ============================================================================

const TILE_SIZE = 256;

function lngToTileX(lng: number, zoom: number): number {
  return ((lng + 180) / 360) * Math.pow(2, zoom);
}

function latToTileY(lat: number, zoom: number): number {
  const rad = (lat * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    Math.pow(2, zoom)
  );
}

function loadCorsImage(url: string, timeoutMs = 4500): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      resolve(null);
    }, timeoutMs);

    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

export interface PdfMapPin {
  lat: number;
  lng: number;
  type: PriorityCrimeType;
}

/**
 * Renders an OpenStreetMap-based basemap (CARTO Positron CDN with CORS) + priority crime markers
 * onto an offscreen canvas so the A4 PDF includes a crisp real street map without paid APIs.
 * Returns null if tiles cannot be fetched so pdfReportGenerator falls back to its vector graticule map.
 */
export async function renderOsmMapToDataUrl(
  pins: PdfMapPin[],
  width = 1280,
  height = 640
): Promise<string | null> {
  if (pins.length === 0 || typeof document === 'undefined') return null;

  let minLat = 90;
  let maxLat = -90;
  let minLng = 180;
  let maxLng = -180;
  for (const p of pins) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }

  const centerLat = (minLat + maxLat) / 2;
  const centerLng = (minLng + maxLng) / 2;

  // Choose highest zoom that comfortably fits all pins with padding
  let zoom = 14;
  for (let z = 15; z >= 9; z--) {
    const xSpan = Math.abs(lngToTileX(maxLng, z) - lngToTileX(minLng, z)) * TILE_SIZE;
    const ySpan = Math.abs(latToTileY(minLat, z) - latToTileY(maxLat, z)) * TILE_SIZE;
    if (xSpan <= width * 0.78 && ySpan <= height * 0.76) {
      zoom = z;
      break;
    }
  }
  if (pins.length === 1) zoom = 14;

  const centerWorldX = lngToTileX(centerLng, zoom) * TILE_SIZE;
  const centerWorldY = latToTileY(centerLat, zoom) * TILE_SIZE;
  const topLeftWorldX = centerWorldX - width / 2;
  const topLeftWorldY = centerWorldY - height / 2;

  const minTileX = Math.floor(topLeftWorldX / TILE_SIZE);
  const maxTileX = Math.floor((topLeftWorldX + width) / TILE_SIZE);
  const minTileY = Math.floor(topLeftWorldY / TILE_SIZE);
  const maxTileY = Math.floor((topLeftWorldY + height) / TILE_SIZE);
  const maxTileIndex = Math.pow(2, zoom);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, width, height);

  const tileTasks: Array<{ tx: number; ty: number; dx: number; dy: number; url: string }> = [];
  const subdomains = ['a', 'b', 'c', 'd'];

  for (let tx = minTileX; tx <= maxTileX; tx++) {
    for (let ty = minTileY; ty <= maxTileY; ty++) {
      if (ty < 0 || ty >= maxTileIndex) continue;
      const wrappedX = ((tx % maxTileIndex) + maxTileIndex) % maxTileIndex;
      const sub = subdomains[Math.abs(tx + ty) % subdomains.length];
      const url = `https://${sub}.basemaps.cartocdn.com/rastertiles/voyager/${zoom}/${wrappedX}/${ty}.png`;
      tileTasks.push({
        tx,
        ty,
        dx: Math.round(tx * TILE_SIZE - topLeftWorldX),
        dy: Math.round(ty * TILE_SIZE - topLeftWorldY),
        url,
      });
    }
  }

  const loadedImages = await Promise.all(tileTasks.map((t) => loadCorsImage(t.url)));
  let loadedCount = 0;
  loadedImages.forEach((img, idx) => {
    if (!img) return;
    loadedCount += 1;
    const t = tileTasks[idx];
    ctx.drawImage(img, t.dx, t.dy, TILE_SIZE, TILE_SIZE);
  });

  if (loadedCount === 0) {
    return null;
  }

  // Draw markers (homicides on top)
  const rank: Record<PriorityCrimeType, number> = {
    furto: 1,
    arrombamento: 2,
    roubo: 3,
    homicidio: 4,
  };
  const orderedPins = [...pins].sort((a, b) => rank[a.type] - rank[b.type]);

  for (const pin of orderedPins) {
    const px = lngToTileX(pin.lng, zoom) * TILE_SIZE - topLeftWorldX;
    const py = latToTileY(pin.lat, zoom) * TILE_SIZE - topLeftWorldY;
    const meta = PRIORITY_CRIME_META[pin.type];
    const radius = pin.type === 'homicidio' ? 15 : 12;

    // Subtle drop shadow
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py + 2, radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.fill();
    ctx.restore();

    // Marker circle
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fillStyle = meta.color;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    // Marker glyph
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${pin.type === 'homicidio' ? 14 : 12}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(meta.glyph, px, py + 0.5);
  }

  // OpenStreetMap / CARTO attribution badge (required by OSMF & CARTO license)
  const attrText = '© OpenStreetMap contributors · © CARTO';
  ctx.font = '600 13px sans-serif';
  const textWidth = ctx.measureText(attrText).width;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillRect(width - textWidth - 20, height - 28, textWidth + 14, 22);
  ctx.fillStyle = '#334155';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(attrText, width - 13, height - 17);

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
