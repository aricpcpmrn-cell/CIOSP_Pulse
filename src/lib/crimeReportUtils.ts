import { ReportIncident } from '../types.ts';

export type PriorityCrimeType =
  | 'roubo'
  | 'furto'
  | 'arrombamento'
  | 'homicidio'
  | 'tentativa_homicidio';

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
  'tentativa_homicidio',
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
  tentativa_homicidio: {
    id: 'tentativa_homicidio',
    label: 'Tent. de Homicídio',
    pluralLabel: 'Tent. de Homicídio',
    glyph: 'T',
    color: '#EA580C',
    bgClass: 'bg-orange-50',
    textClass: 'text-orange-700',
  },
};

function normalizeText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAttemptedHomicideSegment(text: string): boolean {
  if (!text) return false;
  const hasHomicideRoot = /(homicid|latrocin|feminicid)/.test(text);
  if (!hasHomicideRoot) return false;
  return /\btentativ[ao]?\b|\btentad[ao]\b/.test(text);
}

function isConsummatedHomicideSegment(text: string): boolean {
  if (!text) return false;
  const hasHomicideRoot = /(homicid|latrocin|feminicid)/.test(text);
  if (!hasHomicideRoot) return false;
  if (/\btentativ[ao]?\b|\btentad[ao]\b/.test(text)) return false;
  return true;
}

function matchSingleNatureSegment(text: string): PriorityCrimeType | null {
  if (!text) return null;
  // Exclude vehicle recovery / Córtex alert hits that aren't active robbery/theft occurrences
  if (
    text.includes('localizacao de veiculo') ||
    text.includes('alerta cortex') ||
    text.includes('recuperacao de veiculo')
  ) {
    return null;
  }
  if (isAttemptedHomicideSegment(text)) return 'tentativa_homicidio';
  if (isConsummatedHomicideSegment(text)) return 'homicidio';
  if (/arrombament/.test(text)) return 'arrombamento';
  if (/\broub|\bassalt/.test(text)) return 'roubo';
  if (/\bfurt/.test(text)) return 'furto';
  return null;
}

/**
 * Classifies an incident strictly into one of the 5 distinct priority crime natures:
 * ROUBO, FURTO, ARROMBAMENTO, HOMICÍDIO, or TENTATIVA DE HOMICÍDIO.
 * - Evaluates EXCLUSIVELY Naturezas Finais (never initialNature).
 * - NEVER counts "Tentativa de Homicídio" (or "Homicídio Tentado") as "Homicídio".
 * - Does NOT allow finalGroup ("Homicídio") to override a non-homicide or attempted-homicide finalNature.
 */
export function classifyPriorityCrime(
  incident: Pick<ReportIncident, 'finalNature' | 'finalGroup'>
): PriorityCrimeType | null {
  const rawFinal = (incident.finalNature || '').trim();
  if (rawFinal) {
    const segments = rawFinal
      .split(/\s*\/\s*|\s*;\s*/)
      .map((s) => normalizeText(s))
      .filter(Boolean);

    const normalizedGroup = normalizeText(incident.finalGroup);
    const matchedEntries = segments
      .map((seg) => ({ seg, type: matchSingleNatureSegment(seg) }))
      .filter((entry): entry is { seg: string; type: PriorityCrimeType } => entry.type !== null);

    if (matchedEntries.length > 0) {
      const hasAttemptedHomicide = matchedEntries.some(
        (e) => e.type === 'tentativa_homicidio'
      );
      // In CIOSP exports, "Homicídio / Tentativa de Homicídio" represents "Grupo / Natureza".
      // Ignore a bare group-label prefix ("homicidio" / "feminicidio" / "latrocinio" or matching finalGroup)
      // whenever an explicit attempted homicide nature is present.
      const hasExplicitConsummatedHomicide = matchedEntries.some(
        (e) =>
          e.type === 'homicidio' &&
          (!hasAttemptedHomicide ||
            (e.seg !== 'homicidio' &&
              e.seg !== 'feminicidio' &&
              e.seg !== 'latrocinio' &&
              e.seg !== normalizedGroup))
      );

      if (hasExplicitConsummatedHomicide) return 'homicidio';
      if (hasAttemptedHomicide) return 'tentativa_homicidio';
      if (matchedEntries.some((e) => e.type === 'arrombamento')) return 'arrombamento';
      if (matchedEntries.some((e) => e.type === 'roubo')) return 'roubo';
      if (matchedEntries.some((e) => e.type === 'furto')) return 'furto';
    }
    // Never fall back to finalGroup when finalNature was explicitly provided
    return null;
  }

  const grp = normalizeText(incident.finalGroup);
  return matchSingleNatureSegment(grp);
}

// Official 36 Natal-RN neighborhood centroids (SEMURB / IBGE approximate WGS84 centers)
export const NATAL_NEIGHBORHOOD_CENTROIDS: Array<{
  name: string;
  lat: number;
  lng: number;
}> = [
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

// Well-known Natal-RN sub-areas / conjuntos / landmarks mapped to their official neighborhood
const NATAL_SUBAREA_ALIASES: Array<{ alias: string; bairro: string }> = [
  { alias: 'nova natal', bairro: 'Lagoa Azul' },
  { alias: 'gramore', bairro: 'Lagoa Azul' },
  { alias: 'parque das dunas', bairro: 'Pajuçara' },
  { alias: 'loteamento dom pedro', bairro: 'Pajuçara' },
  { alias: 'parque dos coqueiros', bairro: 'Nossa Senhora da Apresentação' },
  { alias: 'vale dourado', bairro: 'Nossa Senhora da Apresentação' },
  { alias: 'n. s. da apresentacao', bairro: 'Nossa Senhora da Apresentação' },
  { alias: 'ns da apresentacao', bairro: 'Nossa Senhora da Apresentação' },
  { alias: 'nossa sra da apresentacao', bairro: 'Nossa Senhora da Apresentação' },
  { alias: 'panatis', bairro: 'Potengi' },
  { alias: 'soledade', bairro: 'Potengi' },
  { alias: 'santarem', bairro: 'Potengi' },
  { alias: 'norte shopping', bairro: 'Potengi' },
  { alias: 'nort shopping', bairro: 'Potengi' },
  { alias: 'n. s. de nazare', bairro: 'Nossa Senhora de Nazaré' },
  { alias: 'ns de nazare', bairro: 'Nossa Senhora de Nazaré' },
  { alias: 'nossa sra de nazare', bairro: 'Nossa Senhora de Nazaré' },
  { alias: 'cidade satelite', bairro: 'Pitimbu' },
  { alias: 'satelite', bairro: 'Pitimbu' },
  { alias: 'satelete', bairro: 'Pitimbu' },
  { alias: 'conjunto pirangi', bairro: 'Neópolis' },
  { alias: 'conjunto jiqui', bairro: 'Neópolis' },
  { alias: 'conjunto mirassol', bairro: 'Capim Macio' },
  { alias: 'mirassol', bairro: 'Capim Macio' },
  { alias: 'vila de ponta negra', bairro: 'Ponta Negra' },
  { alias: 'conjunto ponta negra', bairro: 'Ponta Negra' },
  { alias: 'roberto freire', bairro: 'Ponta Negra' },
  { alias: 'midway', bairro: 'Tirol' },
  { alias: 'ponte newton navarro', bairro: 'Redinha' },
];

const NEIGHBORHOOD_BY_NORM = new Map<string, { name: string; lat: number; lng: number }>(
  NATAL_NEIGHBORHOOD_CENTROIDS.map((c) => [normalizeText(c.name), c])
);

export function getNeighborhoodCentroid(
  bairro: string | null | undefined
): { name: string; lat: number; lng: number } | null {
  const norm = normalizeText(bairro);
  if (!norm) return null;
  const direct = NEIGHBORHOOD_BY_NORM.get(norm);
  if (direct) return direct;
  for (const item of NATAL_SUBAREA_ALIASES) {
    if (norm === item.alias || norm.includes(item.alias)) {
      return NEIGHBORHOOD_BY_NORM.get(normalizeText(item.bairro)) ?? null;
    }
  }
  return null;
}

function haversineMetersSimple(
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

function isValidCoordinatePair(
  lat: number | null | undefined,
  lng: number | null | undefined
): lat is number {
  return (
    lat !== null &&
    lat !== undefined &&
    lng !== null &&
    lng !== undefined &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) > 0.1 &&
    Math.abs(lng) > 0.1 &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Deterministic micro-offset (~40m–110m) based on protocol string so multiple incidents
 * georeferenced to a neighborhood centroid remain visually distinguishable on maps.
 */
function deterministicCentroidOffset(
  baseLat: number,
  baseLng: number,
  seed: string
): { lat: number; lng: number } {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const angle = ((hash >>> 0) % 360) * (Math.PI / 180);
  const radiusDeg = 0.0004 + (((hash >>> 8) & 0xff) / 255) * 0.0007;
  return {
    lat: Number((baseLat + Math.sin(angle) * radiusDeg).toFixed(6)),
    lng: Number((baseLng + Math.cos(angle) * radiusDeg).toFixed(6)),
  };
}

function toTitleCasePt(raw: string): string {
  const lowerWords = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'em']);
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (idx > 0 && lowerWords.has(lower)) return lower;
      if (/^(br|rn)-?\d+$/i.test(word)) return word.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function isPrecededByDirectionOrNonAddress(textNorm: string, matchIndex: number): boolean {
  const prefix = textNorm.slice(Math.max(0, matchIndex - 48), matchIndex);
  // Only inspect text since the last sentence/clause boundary
  const clausePrefix = prefix.split(/[.;!?\n]/).pop() ?? prefix;
  // Flight/direction phrases like "fugiu sentido estrada da redinha" or "fugiram sentido redinha"
  if (
    /\b(?:fugiu|fugiram|evadiu(?:-se)?|evadiram(?:-se)?|correu|correram|seguiu|seguiram|indo|ia|iam|saiu|sairam|deslocando(?:-se)?)\s+(?:em\s+)?(?:sentido|direcao|rumo)\b[^,.;]{0,24}$/.test(
      clausePrefix
    ) ||
    /\b(?:sentido|em direcao a|rumo a)\b[^,.;]{0,20}$/.test(clausePrefix)
  ) {
    return true;
  }
  // Social phrases like "morador de rua", "em situação de rua"
  if (/\b(?:morador(?:es)?\s+de|situacao\s+de|pessoas?\s+de|criancas?\s+de)\s*$/.test(clausePrefix)) {
    return true;
  }
  return false;
}

const INVALID_STREET_STARTERS = new Set([
  'pois',
  'mas',
  'que',
  'esta',
  'estao',
  'estava',
  'estavam',
  'com',
  'para',
  'sem',
  'agora',
  'passando',
  'jogando',
  'gritando',
  'caixa',
  'solicita',
  'informa',
  'relata',
  'nao',
  'onde',
  'quando',
  'pela',
  'pelo',
  'toda',
  'todo',
  'muito',
  'muita',
  'homem',
  'mulher',
  'individuo',
  'suspeito',
  'acusado',
  'vitima',
  'vtr',
  'viatura',
  'carro',
  'moto',
  'aqui',
  'ali',
  'la',
  'cima',
  'baixo',
  'frente',
  'atras',
  'dentro',
  'fora',
  'meio',
  'lado',
  'e',
  'ou',
  'a',
  'o',
  'um',
  'uma',
  'na',
  'no',
  'em',
  'por',
  'ate',
  'sob',
  'sobre',
  'parado',
  'parada',
  'caido',
  'caida',
  'deitado',
  'deitada',
  'armado',
  'armada',
  'ferido',
  'ferida',
  'morto',
  'morta',
  'baleado',
  'baleada',
  'esfaqueado',
  'desacordado',
  'desmaiado',
  'ligado',
  'ligada',
  'aberta',
  'aberto',
  'fechada',
  'fechado',
  'escura',
  'vazia',
  'deserta',
  'alagada',
  'interditada',
  'bloqueada',
  'principal',
  'vizinha',
  'vizinho',
  'inteira',
  'som',
  'barulho',
  'fogo',
  'lixo',
  'agua',
  'esgoto',
  'tiros',
  'disparos',
  'briga',
  'confusao',
]);

const VALID_ANDO_PROPER_NAMES = new Set([
  'fernando',
  'armando',
  'orlando',
  'rolando',
  'leandro',
  'evandro',
  'hernando',
]);

const STREET_CLAUSE_STOP_REGEX =
  /\b(?:bairro|no\s+bairro|em\s+frente|pr[oó]ximo|prox\.?|perto|esquina\s+com|onde|pois|solicita|informa|relata|homem|mulher|indiv[ií]duo|elemento|acusado|suspeito|v[ií]tima|vtr|viatura|som\s+alto|fogo|fuma[cç]a|disparo|tiros?|roubo|furto|arrombamento|homic[ií]dio|tentativa|agress[aã]o|amea[cç]a|est[aá]\s+|est[aã]o\s+|foi\s+|foram\s+|h[aá]\s+|tem\s+|possui|seguiu|fugiu|evadiu|chegou|caiu|deitou|ficou|pedindo|pede|narrativa)\b/i;

function cleanExtractedStreet(raw: string): string | null {
  let s = raw.replace(/\s+/g, ' ').trim();
  // Stop at sentence/clause delimiters
  s = s.split(/[;\n|]/)[0].trim();
  // Remove trailing period unless abbreviation like Av. or R.
  s = s.replace(/[.,:\-\s]+$/, '').trim();

  const stopMatch = s.match(STREET_CLAUSE_STOP_REGEX);
  if (stopMatch && stopMatch.index !== undefined && stopMatch.index > 3) {
    s = s.slice(0, stopMatch.index).replace(/[.,:\-\s]+$/, '').trim();
  }

  // Strip prefix type to validate the actual street name part
  const namePart = s
    .replace(
      /^(?:\d+[ªº°]?\s+)?(?:rua|r\.|avenida|av\.|travessa|tv\.|alameda|al\.|estrada|rodovia|pra[cç]a|loteamento|conjunto|conj\.?|vila|beco|viela)\s+/i,
      ''
    )
    .trim();

  if (namePart.length < 3) return null;

  const firstTokenNorm = normalizeText(namePart.split(/[\s,]+/)[0] || '');
  if (!firstTokenNorm || INVALID_STREET_STARTERS.has(firstTokenNorm)) {
    return null;
  }

  // Reject Portuguese gerunds (e.g. "na rua incomodando vizinhos", "na rua vendendo drogas")
  if (
    firstTokenNorm.length >= 6 &&
    /(?:ando|endo|indo)$/.test(firstTokenNorm) &&
    !VALID_ANDO_PROPER_NAMES.has(firstTokenNorm)
  ) {
    return null;
  }

  // Reject if street name is just digits or generic single 2-char preposition
  if (/^\d+$/.test(namePart)) return null;

  return s.slice(0, 100);
}

function canonicalizeBairro(
  raw: string,
  knownBairros: string[]
): string | null {
  const norm = normalizeText(raw);
  if (!norm || norm.length < 3) return null;

  const direct = NEIGHBORHOOD_BY_NORM.get(norm);
  if (direct) return direct.name;

  for (const item of NATAL_SUBAREA_ALIASES) {
    if (norm === item.alias) return item.bairro;
  }

  for (const kb of knownBairros) {
    if (normalizeText(kb) === norm) return kb.trim();
  }

  return toTitleCasePt(raw);
}

export interface NarrativeLocationInfo {
  hasLocation: boolean;
  logradouro: string | null;
  bairro: string | null;
  formattedAddress: string | null;
}

/**
 * Extracts explicit address information (Logradouro and/or Bairro) from the
 * "Narrativa principal" text, ignoring generic non-address mentions (e.g. "som alto na rua",
 * "morador de rua", or suspect flight directions like "fugiu sentido Estrada da Redinha").
 */
export function extractAddressFromNarrative(
  narrative: string | null | undefined,
  knownBairros: string[] = []
): NarrativeLocationInfo {
  if (!narrative || narrative.trim().length < 5) {
    return { hasLocation: false, logradouro: null, bairro: null, formattedAddress: null };
  }

  // Focus strictly on "Narrativa principal" (before any "Narrativa complementar")
  const mainNarrative = narrative.split(/\bNarrativa complementar\b/i)[0].trim();
  if (!mainNarrative) {
    return { hasLocation: false, logradouro: null, bairro: null, formattedAddress: null };
  }

  const mainNorm = normalizeText(mainNarrative);
  let logradouro: string | null = null;
  let bairro: string | null = null;

  // 1. Explicit "Logradouro:" or "Endereço:" label inside Narrativa principal
  const explicitStreetMatch = mainNarrative.match(
    /\b(?:logradouro|endere[cç]o)\s*[:\-]\s*([^\n;]{4,120})/i
  );
  if (explicitStreetMatch) {
    const rawSegment = explicitStreetMatch[1].trim();
    // Check if explicit label also contains "Bairro: ..."
    const inlineBairro = rawSegment.match(
      /(?:,|\s-\s|\s+)\bbairro\s*[:\-]?\s*([A-Za-zÀ-ÿ0-9\s'-]{3,50})/i
    );
    if (inlineBairro) {
      const cleanedB = inlineBairro[1]
        .split(/[.,;\n]/)[0]
        .replace(STREET_CLAUSE_STOP_REGEX, '')
        .trim();
      if (cleanedB.length >= 3) {
        bairro = canonicalizeBairro(cleanedB, knownBairros);
      }
    }
    const streetOnly = inlineBairro
      ? rawSegment.slice(0, inlineBairro.index).trim()
      : rawSegment;
    const cleaned = cleanExtractedStreet(streetOnly) || (streetOnly.length >= 4 ? streetOnly.split(/[.;\n]/)[0].trim().slice(0, 100) : null);
    if (cleaned) {
      logradouro = cleaned;
    }
  }

  // 2. Explicit "Bairro:" or "Bairro <Nome>" inside Narrativa principal
  if (!bairro) {
    const explicitBairroMatch = mainNarrative.match(
      /\bbairro(?:\s+(?:do|da|de))?\s*[:\-]?\s*([A-Za-zÀ-ÿ0-9]+(?:\s+(?:da|de|do|dos|das)?\s*[A-Za-zÀ-ÿ0-9]+){0,4})/i
    );
    if (explicitBairroMatch && explicitBairroMatch.index !== undefined) {
      if (!isPrecededByDirectionOrNonAddress(mainNorm, explicitBairroMatch.index)) {
        let candidate = explicitBairroMatch[1].trim();
        const stopM = candidate.match(
          /\b(?:rua|r\.|av\.?|avenida|travessa|tv\.|estrada|logradouro|endere[cç]o|n[º°]|numero|pr[oó]ximo|prox\.?|perto|onde|que|pois|com|em|na|no|solicita|informa|relata|homem|mulher|individuo|suspeito|vtr|viatura|est[aá]|est[aã]o|foi|tem|sem|natal|rn)\b/i
        );
        if (stopM && stopM.index !== undefined && stopM.index > 2) {
          candidate = candidate.slice(0, stopM.index).trim();
        }
        candidate = candidate.replace(/[.,:\-\s]+$/, '').trim();
        if (candidate.length >= 3 && !INVALID_STREET_STARTERS.has(normalizeText(candidate))) {
          bairro = canonicalizeBairro(candidate, knownBairros);
        }
      }
    }
  }

  // 3. Explicit street type + proper street name in Narrativa principal
  if (!logradouro) {
    const streetRegex =
      /(?:^|[\s,;:(\-])((?:\d+[ªº°]?\s+)?(?:Rua|R\.|Avenida|Av\.|Travessa|Tv\.|Alameda|Al\.|Estrada|Rodovia|Pra[cç]a|Loteamento|Conjunto|Conj\.|Vila|Beco|Viela|BR[-\s]?\d{2,3}|RN[-\s]?\d{2,3})\s+[A-Za-zÀ-ÿ0-9º°ª'.-]+(?:\s+[A-Za-zÀ-ÿ0-9º°ª'.-]+){0,6}(?:,\s*(?:n[º°.]?\s*)?\d+[A-Za-z]?)?)/gi;
    let m: RegExpExecArray | null;
    while ((m = streetRegex.exec(mainNarrative)) !== null) {
      const candidateRaw = m[1];
      const matchStart = m.index + (m[0].length - candidateRaw.length);
      const normPrefixPos = normalizeText(mainNarrative.slice(0, matchStart)).length;
      if (isPrecededByDirectionOrNonAddress(mainNorm, normPrefixPos)) {
        continue;
      }
      const cleaned = cleanExtractedStreet(candidateRaw);
      if (cleaned) {
        logradouro = cleaned;
        break;
      }
    }
  }

  // 4. Direct match of official Natal-RN bairros, known sub-areas, or report-known bairros in Narrativa principal
  if (!bairro) {
    // Check official centroids + sub-area aliases + knownBairros (longest first to prefer specific names)
    const candidates: Array<{ needle: string; canonical: string; strictContext: boolean }> = [];
    for (const c of NATAL_NEIGHBORHOOD_CENTROIDS) {
      const norm = normalizeText(c.name);
      candidates.push({
        needle: norm,
        canonical: c.name,
        strictContext: norm === 'nordeste' || norm === 'salinas' || norm === 'quintas',
      });
    }
    for (const a of NATAL_SUBAREA_ALIASES) {
      candidates.push({
        needle: a.alias,
        canonical: a.bairro,
        strictContext: false,
      });
    }
    for (const kb of knownBairros) {
      const norm = normalizeText(kb);
      if (norm.length > 3 && !candidates.some((c) => c.needle === norm)) {
        candidates.push({
          needle: norm,
          canonical: kb.trim(),
          strictContext: norm === 'nordeste' || norm === 'centro',
        });
      }
    }
    candidates.sort((a, b) => b.needle.length - a.needle.length);

    for (const cand of candidates) {
      const rx = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(cand.needle)}(?:$|[^a-z0-9])`, 'g');
      let match: RegExpExecArray | null;
      while ((match = rx.exec(mainNorm)) !== null) {
        const startIdx = match.index + (match[0].startsWith(cand.needle) ? 0 : 1);
        if (isPrecededByDirectionOrNonAddress(mainNorm, startIdx)) continue;

        const before = mainNorm.slice(Math.max(0, startIdx - 24), startIdx);
        if (cand.needle === 'nordeste' && /\b(?:banco\s+do|regiao|regi[aã]o)\s*$/.test(before)) {
          continue;
        }
        if (cand.needle === 'planalto' && /\bpalacio\s+do\s*$/.test(before)) {
          continue;
        }
        if (cand.strictContext) {
          if (!/\b(?:bairro|no|na|em|,|-)\s*$/.test(before)) {
            continue;
          }
        }
        bairro = cand.canonical;
        break;
      }
      if (bairro) break;
    }
  }

  // If logradouro mentions a known sub-area / bairro, strip duplicated bairro suffix or infer bairro
  if (logradouro && !bairro) {
    const logNorm = normalizeText(logradouro);
    for (const a of NATAL_SUBAREA_ALIASES) {
      if (logNorm.includes(a.alias)) {
        bairro = a.bairro;
        break;
      }
    }
  }

  const hasLocation = Boolean(logradouro || bairro);
  let formattedAddress: string | null = null;
  if (logradouro && bairro) {
    const logNorm = normalizeText(logradouro);
    const bairroNorm = normalizeText(bairro);
    formattedAddress = logNorm.includes(bairroNorm)
      ? logradouro
      : `${logradouro} - ${bairro}`;
  } else if (logradouro) {
    formattedAddress = logradouro;
  } else if (bairro) {
    formattedAddress = `Bairro ${bairro}`;
  }

  return {
    hasLocation,
    logradouro,
    bairro,
    formattedAddress,
  };
}

export interface IncidentLocationInput {
  protocol?: string | null;
  address: string | null;
  narrative?: string | null;
  latitude: number | null;
  longitude: number | null;
  battalion: string | null;
}

export interface ResolvedIncidentLocation {
  source: 'narrativa' | 'coordenadas' | 'endereco' | 'indefinido';
  address: string | null;
  logradouro: string | null;
  neighborhood: string;
  latitude: number | null;
  longitude: number | null;
}

function resolveNeighborhoodFromCoords(
  lat: number,
  lng: number
): string | null {
  if (lat >= -5.93 && lat <= -5.67 && lng >= -35.34 && lng <= -35.13) {
    let bestName = 'Natal (Centro)';
    let bestDist = Number.POSITIVE_INFINITY;
    for (const c of NATAL_NEIGHBORHOOD_CENTROIDS) {
      const dLat = lat - c.lat;
      const dLng = lng - c.lng;
      const distSq = dLat * dLat + dLng * dLng;
      if (distSq < bestDist) {
        bestDist = distSq;
        bestName = c.name;
      }
    }
    return bestName;
  }
  return null;
}

function resolveNeighborhoodFromAddressField(
  address: string | null | undefined,
  knownBairros: string[]
): string | null {
  const addrNorm = normalizeText(address);
  if (!addrNorm) return null;

  for (const bairro of knownBairros) {
    const bNorm = normalizeText(bairro);
    if (bNorm.length > 3 && addrNorm.includes(bNorm)) {
      return bairro;
    }
  }
  for (const c of NATAL_NEIGHBORHOOD_CENTROIDS) {
    const bNorm = normalizeText(c.name);
    if (bNorm.length > 3 && addrNorm.includes(bNorm)) {
      return c.name;
    }
  }
  for (const a of NATAL_SUBAREA_ALIASES) {
    if (addrNorm.includes(a.alias)) {
      return a.bairro;
    }
  }

  if (address) {
    const parts = address
      .split(' - ')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 3) {
      return parts[parts.length - 3];
    }
  }

  return null;
}

/**
 * Resolves the authoritative location (address, neighborhood, and georeferenced coordinates)
 * of an incident following strict operational precedence:
 * 1. If "Narrativa principal" describes the address (Logradouro and/or Bairro), give preference
 *    to the location described in "Narrativa principal".
 * 2. Otherwise, georeference strictly by latitude and longitude.
 * 3. Only if neither narrative address nor coordinates are available, fall back to address text / battalion.
 */
export function resolveIncidentLocation(
  incident: IncidentLocationInput,
  statistics: Array<{ dimension: string; label: string }> = []
): ResolvedIncidentLocation {
  const knownBairros = statistics
    .filter((s) => s.dimension === 'bairro' && s.label.trim().length > 2)
    .map((s) => s.label.trim());

  const hasValidCoords = isValidCoordinatePair(incident.latitude, incident.longitude);
  const narrativeLoc = extractAddressFromNarrative(incident.narrative, knownBairros);

  // PRIORITY 1: Location explicitly described in "Narrativa principal" (Logradouro / Bairro)
  if (narrativeLoc.hasLocation) {
    let neighborhood = narrativeLoc.bairro;
    if (!neighborhood && hasValidCoords) {
      neighborhood = resolveNeighborhoodFromCoords(incident.latitude!, incident.longitude!);
    }
    if (!neighborhood) {
      neighborhood =
        resolveNeighborhoodFromAddressField(incident.address, knownBairros) ??
        incident.battalion ??
        'Não identificado';
    }

    let latitude = hasValidCoords ? incident.latitude! : null;
    let longitude = hasValidCoords ? incident.longitude! : null;

    // If Narrativa principal names a Bairro whose centroid we know, ensure coordinates match it
    // (if GPS is missing or points to a different neighborhood > 2.8 km away, place in narrative's Bairro)
    const targetCentroid = narrativeLoc.bairro
      ? getNeighborhoodCentroid(narrativeLoc.bairro)
      : null;

    if (targetCentroid) {
      if (latitude === null || longitude === null) {
        const pt = deterministicCentroidOffset(
          targetCentroid.lat,
          targetCentroid.lng,
          `${incident.protocol || ''}:${narrativeLoc.formattedAddress || targetCentroid.name}`
        );
        latitude = pt.lat;
        longitude = pt.lng;
      } else {
        const coordBairro = resolveNeighborhoodFromCoords(latitude, longitude);
        const coordPointsElsewhere =
          coordBairro !== null &&
          normalizeText(coordBairro) !== normalizeText(targetCentroid.name);
        const distFromTargetBairro = haversineMetersSimple(
          latitude,
          longitude,
          targetCentroid.lat,
          targetCentroid.lng
        );
        if (
          distFromTargetBairro > 2800 ||
          (coordPointsElsewhere && distFromTargetBairro > 900)
        ) {
          const pt = deterministicCentroidOffset(
            targetCentroid.lat,
            targetCentroid.lng,
            `${incident.protocol || ''}:${narrativeLoc.formattedAddress || targetCentroid.name}`
          );
          latitude = pt.lat;
          longitude = pt.lng;
        }
      }
    }

    let preferredAddress = narrativeLoc.formattedAddress;
    if (narrativeLoc.logradouro && !narrativeLoc.bairro && neighborhood !== 'Não identificado') {
      preferredAddress = `${narrativeLoc.logradouro} - ${neighborhood}`;
    } else if (!narrativeLoc.logradouro && narrativeLoc.bairro && incident.address) {
      // Keep street from address only if it's already in the same bairro; otherwise show narrative's bairro
      const addrNorm = normalizeText(incident.address);
      const bNorm = normalizeText(narrativeLoc.bairro);
      if (addrNorm.includes(bNorm)) {
        preferredAddress = incident.address;
      }
    }

    return {
      source: 'narrativa',
      address: preferredAddress,
      logradouro: narrativeLoc.logradouro,
      neighborhood,
      latitude,
      longitude,
    };
  }

  // PRIORITY 2: No Logradouro/Bairro in Narrativa principal -> Georeference strictly by Latitude & Longitude
  if (hasValidCoords) {
    const coordNeighborhood =
      resolveNeighborhoodFromCoords(incident.latitude!, incident.longitude!) ??
      resolveNeighborhoodFromAddressField(incident.address, knownBairros) ??
      incident.battalion ??
      'Não identificado';

    return {
      source: 'coordenadas',
      address:
        incident.address ??
        `${incident.latitude!.toFixed(5)}, ${incident.longitude!.toFixed(5)}`,
      logradouro: null,
      neighborhood: coordNeighborhood,
      latitude: incident.latitude!,
      longitude: incident.longitude!,
    };
  }

  // PRIORITY 3: Fallback when neither narrative address nor coordinates exist
  const addrNeighborhood =
    resolveNeighborhoodFromAddressField(incident.address, knownBairros) ??
    incident.battalion ??
    'Não identificado';

  return {
    source: incident.address ? 'endereco' : 'indefinido',
    address: incident.address,
    logradouro: null,
    neighborhood: addrNeighborhood,
    latitude: null,
    longitude: null,
  };
}

export function resolveIncidentNeighborhood(
  incident: IncidentLocationInput,
  statistics: Array<{ dimension: string; label: string }> = []
): string {
  return resolveIncidentLocation(incident, statistics).neighborhood;
}
