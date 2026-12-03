import { ReportIncident } from '../types.ts';

export type PriorityCrimeType = 'roubo' | 'furto' | 'arrombamento' | 'homicidio';

export interface PriorityCrimeMeta {
  id: PriorityCrimeType;
  label: string;
  pluralLabel: string;
  glyph: string;
  color: string;
  bgClass: string;
  textClass: string;
}

export const PRIORITY_CRIME_ORDER: PriorityCrimeType[] = [
  'roubo',
  'furto',
  'arrombamento',
  'homicidio',
];

export const PRIORITY_CRIME_META: Record<PriorityCrimeType, PriorityCrimeMeta> = {
  roubo: {
    id: 'roubo',
    label: 'Roubo',
    pluralLabel: 'Roubos',
    glyph: 'R',
    color: '#EF4444',
    bgClass: 'bg-red-50',
    textClass: 'text-red-700',
  },
  furto: {
    id: 'furto',
    label: 'Furto',
    pluralLabel: 'Furtos',
    glyph: 'F',
    color: '#F59E0B',
    bgClass: 'bg-amber-50',
    textClass: 'text-amber-700',
  },
  arrombamento: {
    id: 'arrombamento',
    label: 'Arrombamento',
    pluralLabel: 'Arrombamentos',
    glyph: 'A',
    color: '#8B5CF6',
    bgClass: 'bg-violet-50',
    textClass: 'text-violet-700',
  },
  homicidio: {
    id: 'homicidio',
    label: 'Homicídio',
    pluralLabel: 'Homicídios',
    glyph: 'H',
    color: '#991B1B',
    bgClass: 'bg-rose-100',
    textClass: 'text-rose-900',
  },
};

function normalizeText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function matchCrimeText(text: string): PriorityCrimeType | null {
  if (!text) return null;
  // Exclude vehicle recovery / Córtex alert hits that aren't active robbery/theft occurrences
  if (
    text.includes('localizacao de veiculo') ||
    text.includes('alerta cortex') ||
    text.includes('recuperacao de veiculo')
  ) {
    return null;
  }
  if (/homicid|latrocin|feminicid/.test(text)) return 'homicidio';
  if (/arrombament/.test(text)) return 'arrombamento';
  if (/\broub|\bassalt/.test(text)) return 'roubo';
  if (/\bfurt/.test(text)) return 'furto';
  return null;
}

/**
 * Classifies an incident strictly into one of the 4 priority crime types:
 * ROUBO, FURTO, ARROMBAMENTO, or HOMICÍDIO.
 * Evaluates EXCLUSIVELY Naturezas Finais (finalNature / finalGroup), never initialNature.
 */
export function classifyPriorityCrime(incident: ReportIncident): PriorityCrimeType | null {
  const fin = normalizeText(incident.finalNature);
  const finMatch = matchCrimeText(fin);
  if (finMatch) return finMatch;

  const grp = normalizeText(incident.finalGroup);
  return matchCrimeText(grp);
}

// Official 36 Natal-RN neighborhood centroids (SEMURB / IBGE approximate WGS84 centers)
const NATAL_NEIGHBORHOOD_CENTROIDS: Array<{ name: string; lat: number; lng: number }> = [
  { name: 'Lagoa Azul', lat: -5.7345, lng: -35.2685 },
  { name: 'Pajuçara', lat: -5.7395, lng: -35.2455 },
  { name: 'Redinha', lat: -5.7445, lng: -35.2125 },
  { name: 'Nossa Senhora da Apresentação', lat: -5.7545, lng: -35.2765 },
  { name: 'Potengi', lat: -5.7548, lng: -35.2528 },
  { name: 'Igapó', lat: -5.7685, lng: -35.2495 },
  { name: 'Salinas', lat: -5.7688, lng: -35.2265 },
  { name: 'Santos Reis', lat: -5.7645, lng: -35.1995 },
  { name: 'Rocas', lat: -5.7745, lng: -35.2028 },
  { name: 'Praia do Meio', lat: -5.7775, lng: -35.1945 },
  { name: 'Ribeira', lat: -5.7795, lng: -35.2055 },
  { name: 'Cidade Alta', lat: -5.7865, lng: -35.2065 },
  { name: 'Petrópolis', lat: -5.7855, lng: -35.1955 },
  { name: 'Areia Preta', lat: -5.7895, lng: -35.1885 },
  { name: 'Mãe Luíza', lat: -5.7965, lng: -35.1845 },
  { name: 'Tirol', lat: -5.7985, lng: -35.1995 },
  { name: 'Barro Vermelho', lat: -5.7965, lng: -35.2125 },
  { name: 'Alecrim', lat: -5.7985, lng: -35.2195 },
  { name: 'Quintas', lat: -5.7945, lng: -35.2295 },
  { name: 'Nordeste', lat: -5.7895, lng: -35.2395 },
  { name: 'Bom Pastor', lat: -5.8045, lng: -35.2385 },
  { name: 'Dix-Sept Rosado', lat: -5.8075, lng: -35.2265 },
  { name: 'Nossa Senhora de Nazaré', lat: -5.8145, lng: -35.2275 },
  { name: 'Lagoa Seca', lat: -5.8095, lng: -35.2135 },
  { name: 'Lagoa Nova', lat: -5.8225, lng: -35.2095 },
  { name: 'Nova Descoberta', lat: -5.8225, lng: -35.1985 },
  { name: 'Cidade da Esperança', lat: -5.8225, lng: -35.2365 },
  { name: 'Felipe Camarão', lat: -5.8215, lng: -35.2525 },
  { name: 'Cidade Nova', lat: -5.8345, lng: -35.2435 },
  { name: 'Guarapes', lat: -5.8415, lng: -35.2765 },
  { name: 'Planalto', lat: -5.8495, lng: -35.2575 },
  { name: 'Candelária', lat: -5.8415, lng: -35.2195 },
  { name: 'Capim Macio', lat: -5.8545, lng: -35.1995 },
  { name: 'Neópolis', lat: -5.8645, lng: -35.2165 },
  { name: 'Pitimbu', lat: -5.8625, lng: -35.2345 },
  { name: 'Ponta Negra', lat: -5.8815, lng: -35.1765 },
];

export function resolveIncidentNeighborhood(
  incident: {
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    battalion: string | null;
  },
  statistics: Array<{ dimension: string; label: string }>
): string {
  const addrNorm = normalizeText(incident.address);

  // 1. Direct match against neighborhoods officially present in the PDF summary table
  const knownBairros = statistics
    .filter((s) => s.dimension === 'bairro' && s.label.trim().length > 2)
    .map((s) => s.label.trim());

  if (addrNorm) {
    for (const bairro of knownBairros) {
      const bNorm = normalizeText(bairro);
      if (bNorm.length > 3 && addrNorm.includes(bNorm)) {
        return bairro;
      }
    }
    // Check common landmark references in Natal-RN addresses
    if (addrNorm.includes('midway')) return 'Tirol';
    if (addrNorm.includes('nort shopping') || addrNorm.includes('norte shopping')) return 'Potengi';
    if (addrNorm.includes('panatis')) return 'Potengi';
    if (addrNorm.includes('satelite') || addrNorm.includes('satelete')) return 'Pitimbu';
    if (addrNorm.includes('roberto freire')) return 'Ponta Negra';
    if (addrNorm.includes('ponte newton navarro')) return 'Redinha';
  }

  // 2. Nearest official Natal-RN neighborhood centroid for coordinates within Natal
  if (
    incident.latitude !== null &&
    incident.longitude !== null &&
    incident.latitude >= -5.93 &&
    incident.latitude <= -5.67 &&
    incident.longitude >= -35.34 &&
    incident.longitude <= -35.13
  ) {
    let bestName = 'Natal (Centro)';
    let bestDist = Number.POSITIVE_INFINITY;
    for (const c of NATAL_NEIGHBORHOOD_CENTROIDS) {
      const dLat = incident.latitude - c.lat;
      const dLng = incident.longitude - c.lng;
      const distSq = dLat * dLat + dLng * dLng;
      if (distSq < bestDist) {
        bestDist = distSq;
        bestName = c.name;
      }
    }
    return bestName;
  }

  // 3. Fallback to structured address segment for reports outside Natal-RN
  if (incident.address) {
    const parts = incident.address
      .split(' - ')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 3) {
      return parts[parts.length - 3];
    }
  }

  return incident.battalion ?? 'Não identificado';
}
