/**
 * Podcast personalization — pure helpers, no I/O.
 *
 * The Podcasts hub re-orders itself from what the user already did on this
 * device: recent search queries, saved shows, followed artists, liked
 * songs and recent plays. Indian podcasters are promoted first (the app's
 * audience is Indian), then personal matches, then the default shelves.
 *
 * Kept free of React/fetch so it can be unit-tested with node --test the
 * same way as the other `src/lib` modules.
 */

export interface PodcastRankSignals {
  /** Recent search/submitted queries, newest first. */
  queries?: string[];
  /** Saved podcast titles + authors. */
  savedShows?: { title: string; author: string }[];
  /** Followed artist names. */
  followedArtists?: string[];
  /** Liked/recents track artists + titles (taste hints only). */
  tasteHints?: string[];
  /** Language preference, e.g. "Hindi" / "English" / "Marathi". */
  language?: string;
}

/** Indian podcasters/apps whose shows should surface ahead of global ones. */
const INDIAN_PODCASTER_HINTS = [
  "raj shamani",
  "figuring out",
  "ranveer",
  "beer biceps",
  "trsin",
  "dostcast",
  "prakhar",
  "kunal shah",
  "cred",
  "zerodha",
  "nithin kamath",
  "wint wealth",
  "sadak chap",
  "kaaspar",
  "kahaaniya",
  "bharat",
  "indic",
  "hindu",
  "sanatan",
  "dhruv",
  "purser",
  "uncovered",
  "radio",
  "mirchi",
  "aawaz",
  "podcast adda",
  "pyaar mohabbat",
  "khoobsurat",
  "true crime india",
  "navbharat",
  "aaj tak",
  "abp",
  "ndtv",
  "the wire",
  "scroll",
  "the print",
  "takshashila",
  "grand tamasha",
  "policyofindia",
  "bhartiya",
  "swarajya",
];

const HINDI_SIGNALS = [
  "hindi",
  "hindustan",
  "kahaniyan",
  "kahaaniya",
  "katha",
  "bharat",
  "desi",
  "bolti",
  "suno",
  "raaz",
  "dar",
  "bhoot",
  "pretaatm",
  "chudail",
  "murder",
  "khooni",
  "ghatna",
  "aakraman",
  "yudh",
];

const INDIAN_CONTEXT_SIGNALS = [
  "india",
  "indian",
  "bharat",
  "desi",
  "bollywood",
  "mumbai",
  "delhi",
  "bangalore",
  "bengaluru",
  "hyderabad",
  "chennai",
  "kolkata",
  "pune",
  "jaipur",
  "startup india",
  "make in india",
  "jugaadu",
  "cricket",
  "ipl",
  "bollywood",
];

function norm(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
}

function includesAny(haystack: string, needles: string[]): boolean {
  return needles.some((needle) => needle && haystack.includes(norm(needle)));
}

/** True when the show/podcaster reads as Indian (used for promotion). */
export function isIndianPodcastShow(show: { title: string; author: string }): boolean {
  const haystack = norm(`${show.author} ${show.title}`);
  if (!haystack) return false;
  if (includesAny(haystack, INDIAN_PODCASTER_HINTS)) return true;
  if (includesAny(haystack, HINDI_SIGNALS)) return true;
  if (includesAny(haystack, INDIAN_CONTEXT_SIGNALS)) return true;
  // Devanagari in title/author is a strong India signal.
  return /[ऀ-ॿ]/.test(`${show.author} ${show.title}`);
}

export function indianRankBonus(show: { title: string; author: string }): number {
  return isIndianPodcastShow(show) ? 1000 : 0;
}

/** Score one show against the user's device signals. Higher = shown earlier. */
export function scorePodcastShow(
  show: { title: string; author: string },
  signals: PodcastRankSignals,
): number {
  let score = indianRankBonus(show);
  const title = norm(show.title);
  const author = norm(show.author);
  const haystack = `${author} ${title}`;

  const queries = (signals.queries ?? []).map(norm).filter(Boolean);
  for (const [index, query] of queries.entries()) {
    const weight = Math.max(1, 8 - index);
    if (author === query || title === query) score += 120 * weight;
    else if (author.includes(query) || title.includes(query)) score += 80 * weight;
    else if (query.split(" ").some((word) => word.length > 2 && haystack.includes(word))) score += 40 * weight;
  }

  for (const saved of signals.savedShows ?? []) {
    if (norm(saved.author) && author === norm(saved.author)) score += 200;
    if (norm(saved.title) && title === norm(saved.title)) score += 90;
    const savedWords = `${norm(saved.title)} ${norm(saved.author)}`.split(" ").filter((w) => w.length > 3);
    if (savedWords.some((word) => haystack.includes(word))) score += 30;
  }

  for (const followed of signals.followedArtists ?? []) {
    const name = norm(followed);
    if (name && (author.includes(name) || title.includes(name))) score += 60;
  }

  for (const hint of signals.tasteHints ?? []) {
    const text = norm(hint);
    if (text && text.split(" ").some((word) => word.length > 3 && haystack.includes(word))) score += 12;
  }

  const language = norm(signals.language ?? "");
  if (language.includes("hindi") && includesAny(haystack, HINDI_SIGNALS)) score += 50;
  if (language.includes("marathi") && haystack.includes("marathi")) score += 50;
  if (language.includes("english") && !isIndianPodcastShow(show)) score += 10;

  return score;
}

/** Stable sort: Indian shows first, then personal score, then original order. */
export function rankPodcastShows<T extends { title: string; author: string }>(
  shows: T[],
  signals: PodcastRankSignals,
): T[] {
  return shows
    .map((show, index) => ({ show, index, score: scorePodcastShow(show, signals) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.show);
}

/**
 * Re-order hub shelves for this user:
 *  1. "Made for you" — built from search/saved/followed signals (may be empty).
 *  2. Indian shelves first (Hindi + Indian-context shelves float up).
 *  3. Everything else keeps catalogue order.
 */
export function orderPodcastShelves<
  T extends { key: string; title: string; shows: { title: string; author: string }[] },
>(shelves: T[], signals: PodcastRankSignals): T[] {
  const ranked = shelves.map((shelf) => ({
    ...shelf,
    shows: rankPodcastShows(shelf.shows as never[], signals) as T["shows"],
  }));
  const indianCount = (shelf: T) =>
    shelf.shows.reduce((acc, show) => acc + (isIndianPodcastShow(show) ? 1 : 0), 0);
  const queryBoost = (shelf: T) => {
    const text = norm(`${shelf.key} ${shelf.title}`);
    const queries = (signals.queries ?? []).map(norm);
    return queries.some((q) => q && text.includes(q)) ? 1 : 0;
  };
  return ranked
    .map((shelf, index) => ({ shelf: shelf as T, index }))
    .sort((a, b) => {
      const indianDiff = indianCount(b.shelf) - indianCount(a.shelf);
      if (indianDiff !== 0) return indianDiff;
      const boostDiff = queryBoost(b.shelf) - queryBoost(a.shelf);
      if (boostDiff !== 0) return boostDiff;
      return a.index - b.index;
    })
    .map((entry) => entry.shelf);
}

/** "Made for you" shelf from device signals; empty for a brand-new user. */
export function buildMadeForYouShelf<T extends { title: string; author: string }>(
  allShows: T[],
  signals: PodcastRankSignals,
  limit = 12,
): T[] {
  const scored = allShows
    .map((show, index) => ({ show, index, score: scorePodcastShow(show, signals) }))
    .filter((entry) => entry.score > indianRankBonus(entry.show))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, limit).map((entry) => entry.show);
}
