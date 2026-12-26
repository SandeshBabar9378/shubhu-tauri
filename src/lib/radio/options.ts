/**
 * Radio filter vocabulary: countries, states (only where a country supports
 * them, e.g. India) and language keys. Pure data + tiny normalisers so the
 * same lists are used by the UI, the API validators and the recommender.
 */

export interface RadioCountry {
  code: string;
  name: string;
  supportsState: boolean;
}

export const RADIO_COUNTRIES: RadioCountry[] = [
  { code: "IN", name: "India", supportsState: true },
  { code: "US", name: "United States", supportsState: false },
  { code: "GB", name: "United Kingdom", supportsState: false },
  { code: "AE", name: "United Arab Emirates", supportsState: false },
  { code: "CA", name: "Canada", supportsState: false },
  { code: "AU", name: "Australia", supportsState: false },
  { code: "SG", name: "Singapore", supportsState: false },
];

export const RADIO_COUNTRY_CODES = new Set(RADIO_COUNTRIES.map((c) => c.code));
/** Sentinel used by the page filter and discovery for "no country filter". */
export const RADIO_ALL_COUNTRIES = "ALL";

export function isAllCountries(code: string | null | undefined): boolean {
  return (code || "").toUpperCase() === RADIO_ALL_COUNTRIES;
}

/** True for a real country code or the "all countries" sentinel. */
export function isValidRadioCountry(code: string | null | undefined): boolean {
  const upper = (code || "").toUpperCase();
  return upper === RADIO_ALL_COUNTRIES || RADIO_COUNTRY_CODES.has(upper);
}

export function getRadioCountry(code: string | null | undefined): RadioCountry {
  const upper = (code || "").toUpperCase();
  return RADIO_COUNTRIES.find((c) => c.code === upper) || RADIO_COUNTRIES[0];
}

/** Display name that also understands the "all countries" sentinel. */
export function radioCountryName(code: string | null | undefined): string {
  return isAllCountries(code) ? "All countries" : getRadioCountry(code).name;
}

export function countrySupportsState(code: string | null | undefined): boolean {
  if (isAllCountries(code)) return false;
  return getRadioCountry(code).supportsState;
}

/** Canonical Indian states and union territories. */
export const INDIA_STATES: string[] = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
];

/** Strip diacritics + punctuation so "Tamil Nādu" === "Tamil Nadu". */
export function foldText(value: string): string {
  return (value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const STATE_ALIASES: Record<string, string> = {
  orissa: "Odisha",
  pondicherry: "Puducherry",
  uttaranchal: "Uttarakhand",
  "nct of delhi": "Delhi",
  "new delhi": "Delhi",
  "delhi ncr": "Delhi",
  "jammu kashmir": "Jammu and Kashmir",
  "jammu and kashmir": "Jammu and Kashmir",
  "andaman nicobar": "Andaman and Nicobar Islands",
  "andaman and nicobar": "Andaman and Nicobar Islands",
  "andaman and nicobar islands": "Andaman and Nicobar Islands",
  "dadra and nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
  "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
  "karnatak": "Karnataka",
  "telengana": "Telangana",
  "chattisgarh": "Chhattisgarh",
  "maharasthra": "Maharashtra",
  "rajashtan": "Rajasthan",
  "uttarpradesh": "Uttar Pradesh",
  "madhyapradesh": "Madhya Pradesh",
  "westbengal": "West Bengal",
  "tamilnadu": "Tamil Nadu",
  "andhrapradesh": "Andhra Pradesh",
  "arunachalpradesh": "Arunachal Pradesh",
  "himachalpradesh": "Himachal Pradesh",
  "madhya pradesh": "Madhya Pradesh",
  "haryana": "Haryana",
};

const CANONICAL_BY_FOLD = new Map<string, string>(
  INDIA_STATES.flatMap((state) => {
    const key = foldText(state);
    const pairs: [string, string][] = [[key, state]];
    if (key === "jammu and kashmir") pairs.push(["jammu kashmir", state]);
    if (key === "andaman and nicobar islands") pairs.push(["andaman nicobar", state]);
    if (key === "odisha") pairs.push(["orissa", state]);
    if (key === "puducherry") pairs.push(["pondicherry", state]);
    if (key === "uttarakhand") pairs.push(["uttaranchal", state]);
    if (key === "delhi") pairs.push(["new delhi", "Delhi"], ["nct of delhi", "Delhi"]);
    return pairs;
  }),
);

// Longer aliases first so "andaman and nicobar islands" wins over substrings.
const ALIAS_ENTRIES = Object.entries(STATE_ALIASES).sort((a, b) => b[0].length - a[0].length);

/**
 * Maps a state string from Radio Browser (frequently accented or abbreviated)
 * or AIR onto our canonical Indian state name. Returns null for blank input
 * and the trimmed input for anything we don't recognise.
 */
export function canonicalizeState(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const folded = foldText(raw);
  if (!folded) return null;
  if (folded === "national" || folded === "india" || folded === "all india") return null;
  const direct = CANONICAL_BY_FOLD.get(folded);
  if (direct) return direct;
  for (const [alias, state] of ALIAS_ENTRIES) {
    if (folded === alias) return state;
  }
  // Containment fallback, e.g. "Mumbai, Maharashtra".
  for (const [alias, state] of ALIAS_ENTRIES) {
    if (alias.length >= 5 && folded.includes(alias)) return state;
  }
  for (const [key, state] of CANONICAL_BY_FOLD) {
    if (key.length >= 5 && folded.includes(key)) return state;
  }
  return raw.trim().slice(0, 60);
}

export function getStatesForCountry(countryCode: string | null | undefined): string[] {
  if (isAllCountries(countryCode)) return [];
  return getRadioCountry(countryCode).code === "IN" ? INDIA_STATES : [];
}

export function normalizeStateForCountry(
  countryCode: string | null | undefined,
  raw: string | null | undefined,
): string | null {
  if (!countrySupportsState(countryCode)) return null;
  const canonical = canonicalizeState(raw);
  if (!canonical) return null;
  return INDIA_STATES.includes(canonical) ? canonical : null;
}

// ─── Languages ────────────────────────────────────────────────────────────────

export interface RadioLanguage {
  key: string;
  label: string;
}

const LANG_LABELS: Record<string, string> = {
  hindi: "Hindi",
  english: "English",
  tamil: "Tamil",
  telugu: "Telugu",
  malayalam: "Malayalam",
  kannada: "Kannada",
  marathi: "Marathi",
  bengali: "Bengali",
  gujarati: "Gujarati",
  punjabi: "Punjabi",
  odia: "Odia",
  assamese: "Assamese",
  urdu: "Urdu",
  rajasthani: "Rajasthani",
  bhojpuri: "Bhojpuri",
  dogri: "Dogri",
  nepali: "Nepali",
  spanish: "Spanish",
  arabic: "Arabic",
  chinese: "Chinese",
  french: "French",
  korean: "Korean",
  vietnamese: "Vietnamese",
  portuguese: "Portuguese",
  polish: "Polish",
  tagalog: "Tagalog",
  greek: "Greek",
  italian: "Italian",
  malay: "Malay",
  mandarin: "Mandarin",
  farsi: "Persian",
  persian: "Persian",
  german: "German",
  turkish: "Turkish",
  russian: "Russian",
  japanese: "Japanese",
  garhwali: "Garhwali",
  pahari: "Pahari",
  khasi: "Khasi",
  manipuri: "Manipuri",
  mizo: "Mizo",
  nagamese: "Nagamese",
  kokborok: "Kokborok",
  nicobarese: "Nicobarese",
  nagpuri: "Nagpuri",
  konkani: "Konkani",
  sindhi: "Sindhi",
  sanskrit: "Sanskrit",
  maithili: "Maithili",
  tulu: "Tulu",
  "hindi bollywood": "Hindi",
  bangla: "Bengali",
  oriya: "Odia",
  panjabi: "Punjabi",
};

const LANG_ALIASES: Record<string, string> = {
  bangla: "bengali",
  bengali: "bengali",
  oriya: "odia",
  odia: "odia",
  panjabi: "punjabi",
  punjabi: "punjabi",
  nepalese: "nepali",
  "castilian": "spanish",
  castellano: "spanish",
  español: "spanish",
  espanol: "spanish",
  "mandarin chinese": "mandarin",
  "chinese": "chinese",
  "farsi": "persian",
  "filipino": "tagalog",
  "hindi bollywood": "hindi",
  "urdu": "urdu",
  "tamil": "tamil",
  "telugu": "telugu",
  "malayalam": "malayalam",
  "kannada": "kannada",
  "marathi": "marathi",
  "gujarati": "gujarati",
  "assamese": "assamese",
  "rajasthani": "rajasthani",
};

/** Normalises one raw language token to a stable key, or "" when unusable. */
export function normalizeLanguageKey(raw: string | null | undefined): string {
  if (!raw) return "";
  // Some RB/AIR entries list "Hindi, English" or "hindi;english".
  const first = raw.split(/[,;/|]/)[0] || "";
  const folded = foldText(first);
  if (!folded) return "";
  if (LANG_ALIASES[folded]) return LANG_ALIASES[folded];
  const firstWord = folded.split(" ")[0];
  if (LANG_ALIASES[firstWord]) return LANG_ALIASES[firstWord];
  if (LANG_LABELS[folded]) return folded;
  return firstWord.slice(0, 24);
}

export function parseLanguages(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of String(raw).split(/[,;/|]/)) {
    const key = normalizeLanguageKey(part);
    if (key && !out.includes(key)) out.push(key);
  }
  return out.slice(0, 6);
}

export function languageLabel(key: string): string {
  return LANG_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

const INDIA_LANGUAGE_KEYS = [
  "hindi",
  "english",
  "tamil",
  "telugu",
  "malayalam",
  "kannada",
  "marathi",
  "bengali",
  "gujarati",
  "punjabi",
  "odia",
  "assamese",
  "urdu",
  "rajasthani",
  "bhojpuri",
  "dogri",
  "nepali",
];

const COUNTRY_LANGUAGE_KEYS: Record<string, string[]> = {
  IN: INDIA_LANGUAGE_KEYS,
  US: ["english", "spanish", "hindi", "punjabi", "arabic", "chinese", "french", "korean", "vietnamese", "portuguese"],
  GB: ["english", "hindi", "punjabi", "urdu", "bengali", "gujarati", "tamil", "polish", "arabic", "french"],
  AE: ["arabic", "english", "hindi", "urdu", "malayalam", "tamil", "tagalog", "punjabi"],
  CA: ["english", "french", "hindi", "punjabi", "tamil", "urdu", "chinese", "spanish"],
  AU: ["english", "hindi", "punjabi", "mandarin", "arabic", "vietnamese", "greek", "italian", "tamil"],
  SG: ["english", "mandarin", "malay", "tamil", "hindi"],
};

const ALL_LANGUAGE_KEYS = new Set<string>([
  ...INDIA_LANGUAGE_KEYS,
  ...Object.values(COUNTRY_LANGUAGE_KEYS).flat(),
]);

export function getLanguagesForCountry(countryCode: string | null | undefined): RadioLanguage[] {
  if (isAllCountries(countryCode)) {
    return [...ALL_LANGUAGE_KEYS].map((key) => ({ key, label: languageLabel(key) }));
  }
  const code = getRadioCountry(countryCode).code;
  return (COUNTRY_LANGUAGE_KEYS[code] || INDIA_LANGUAGE_KEYS).map((key) => ({
    key,
    label: languageLabel(key),
  }));
}

/** Accepted languages for a country, unioned with whatever was already saved. */
export function sanitizeLanguages(raw: unknown, countryCode: string): string[] {
  const allowed = isAllCountries(countryCode)
    ? ALL_LANGUAGE_KEYS
    : new Set(COUNTRY_LANGUAGE_KEYS[getRadioCountry(countryCode).code] || INDIA_LANGUAGE_KEYS);
  const list = Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  for (const item of list) {
    const key = normalizeLanguageKey(typeof item === "string" ? item : "");
    if (key && allowed.has(key) && !out.includes(key)) out.push(key);
  }
  return out.slice(0, 12);
}

/** Languages to echo back from a query string (may include non-India keys). */
export function parseLanguageQuery(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const key = normalizeLanguageKey(part);
    if (key && ALL_LANGUAGE_KEYS.has(key) && !out.includes(key)) out.push(key);
  }
  return out.slice(0, 12);
}

/** Detects a language from native script, used for taste inference on songs. */
export function detectScriptLanguage(text: string): string | null {
  if (!text) return null;
  if (/[\u0900-\u097F]/.test(text)) return "hindi";
  if (/[\u0B80-\u0BFF]/.test(text)) return "tamil";
  if (/[\u0C00-\u0C7F]/.test(text)) return "telugu";
  if (/[\u0C80-\u0CFF]/.test(text)) return "kannada";
  if (/[\u0D00-\u0D7F]/.test(text)) return "malayalam";
  if (/[\u0980-\u09FF]/.test(text)) return "bengali";
  if (/[\u0A00-\u0A7F]/.test(text)) return "punjabi";
  if (/[\u0A80-\u0AFF]/.test(text)) return "gujarati";
  if (/[\u0B00-\u0B7F]/.test(text)) return "odia";
  if (/[\u0600-\u06FF]/.test(text)) return "urdu";
  return null;
}
