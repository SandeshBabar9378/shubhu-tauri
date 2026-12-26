import { query, queryOne } from "@/lib/db";
import type { RadioDiscoveryResponse, RadioState, RadioStation } from "./types";
import { emptyRadioState } from "./types";
import {
  RADIO_ALL_COUNTRIES,
  detectScriptLanguage,
  getRadioCountry,
  isAllCountries,
  normalizeLanguageKey,
  normalizeStateForCountry,
  radioCountryName,
  sanitizeLanguages,
} from "./options";
import {
  AIR_STATIONS,
  CURATED_STATIONS,
  POPULAR_STATIONS,
  TRENDING_FALLBACK_STATIONS,
} from "./catalog";
import { dedupeStations } from "./normalize";
import { rankSimilarStations } from "./recommend";
import { fetchRadioBrowserStations, pickPlayableStations } from "./server";

export interface DiscoveryQuery {
  countryCode?: string | null;
  state?: string | null;
  languages?: string[] | null;
}

interface SongTaste {
  languages: string[];
  hasHistory: boolean;
}

/**
 * Reads the user's real song history to infer taste languages. Purely
 * read-only: radio never writes into song history or song recommendations.
 */
async function loadSongTaste(userId: string): Promise<SongTaste> {
  try {
    const [langRows, titleRows, hasRow] = await Promise.all([
      query<{ language: string | null; n: number }>(
        `SELECT tf.language AS language, COUNT(*)::int AS n
           FROM listening_history lh
           JOIN track_features tf ON tf.song_id = lh.song_id
          WHERE lh.user_id = $1 AND tf.language IS NOT NULL AND tf.language <> ''
          GROUP BY tf.language
          ORDER BY n DESC
          LIMIT 8`,
        [userId],
      ),
      query<{ title: string }>(
        "SELECT title FROM listening_history WHERE user_id = $1 ORDER BY id DESC LIMIT 40",
        [userId],
      ),
      queryOne<{ has: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM listening_history WHERE user_id = $1) AS has",
        [userId],
      ),
    ]);

    const counts = new Map<string, number>();
    for (const row of langRows) {
      const key = normalizeLanguageKey(row.language);
      if (!key || key.length < 3) continue;
      counts.set(key, (counts.get(key) || 0) + Number(row.n || 0));
    }
    for (const row of titleRows) {
      const detected = detectScriptLanguage(row.title || "");
      if (detected) counts.set(detected, (counts.get(detected) || 0) + 1);
    }
    const languages = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([key]) => key);
    return { languages, hasHistory: Boolean(hasRow?.has) };
  } catch {
    return { languages: [], hasHistory: false };
  }
}

/**
 * Builds the whole Radio discovery payload:
 *  - similar: ranked by real signals (preferred languages, song-history
 *    languages, favorites / recent / feedback), then verified playable
 *  - trending: Radio Browser top-voted playable streams for the country, or
 *    our verified fallback when Radio Browser is unreachable / yields nothing
 *  - popular: verified editorial catalog
 *  - air: official Prasar Bharati / All India Radio streams
 */
export async function buildRadioDiscovery(args: {
  userId: string | null;
  state: RadioState | null;
  query?: DiscoveryQuery;
}): Promise<RadioDiscoveryResponse> {
  const radioState = args.state ?? emptyRadioState();
  const prefs = radioState.preferences;
  const query = args.query || {};

  const requestedCountry = query.countryCode ?? prefs.countryCode;
  const allCountries = isAllCountries(requestedCountry);
  const countryCode = allCountries ? RADIO_ALL_COUNTRIES : getRadioCountry(requestedCountry).code;
  const countryName = radioCountryName(countryCode);
  const stateFilter = normalizeStateForCountry(
    countryCode,
    query.state !== undefined ? query.state : prefs.state,
  );
  const languages = sanitizeLanguages(
    query.languages !== undefined ? query.languages : prefs.preferredLanguages,
    countryCode,
  );

  const [rbPool, songTaste] = await Promise.all([
    fetchRadioBrowserStations({ countryCode, limit: 120, ttlMs: 6 * 60 * 60_000 }),
    args.userId ? loadSongTaste(args.userId) : Promise.resolve<SongTaste>({ languages: [], hasHistory: false }),
  ]);

  // Similar pool: curated (already verified) + live Radio Browser stations
  // contributed by the community for this country, deduped by stream URL/name.
  const curatedForCountry: RadioStation[] = allCountries || countryCode === "IN" ? CURATED_STATIONS : [];
  const pool = dedupeStations([...curatedForCountry, ...(rbPool || [])]);

  const ranking = rankSimilarStations({
    pool,
    preferredLanguages: languages,
    state: stateFilter,
    countryCode,
    favorites: radioState.favorites,
    recent: radioState.recentlyPlayed,
    lastPlayed: radioState.lastPlayed,
    feedback: radioState.feedback,
    songLanguages: songTaste.languages,
    hasSongHistory: songTaste.hasHistory,
    limit: 60,
  });

  const rbTrendingCandidates = (rbPool || []).slice(0, 60);
  const trendingFallback =
    allCountries || countryCode === "IN" ? TRENDING_FALLBACK_STATIONS.slice(0, 12) : [];

  const [similarPlayable, trendingPlayable] = await Promise.all([
    pickPlayableStations(ranking.stations, 12, { concurrency: 8, timeoutMs: 3200 }),
    rbTrendingCandidates.length > 0
      ? pickPlayableStations(rbTrendingCandidates, 12, { concurrency: 8, timeoutMs: 3200 })
      : Promise.resolve<RadioStation[]>([]),
  ]);

  const similarReasons: Record<string, string> = {};
  for (const station of similarPlayable) {
    similarReasons[station.id] = ranking.reasons[station.id] || `Popular in ${countryName}`;
  }

  // If curation + RB could not yield enough similar stations (e.g. a brand-new
  // country with very few streams), top up from the verified fallback pool,
  // still respecting excluded favorites/less-rated stations.
  if (similarPlayable.length === 0 && (allCountries || countryCode === "IN")) {
    const excluded = new Set<string>([
      ...radioState.favorites.map((s) => s.id),
      ...radioState.recentlyPlayed.map((s) => s.id),
      ...(radioState.lastPlayed ? [radioState.lastPlayed.id] : []),
      ...Object.entries(radioState.feedback)
        .filter(([, v]) => v === "less")
        .map(([id]) => id),
    ]);
    const topUp = await pickPlayableStations(
      TRENDING_FALLBACK_STATIONS.filter((s) => !excluded.has(s.id)),
      12,
    );
    for (const station of topUp) {
      similarReasons[station.id] = `Popular in ${countryName}`;
      similarPlayable.push(station);
    }
  }

  const trendingStations =
    trendingPlayable.length > 0
      ? trendingPlayable
      : trendingFallback.filter((s) => Boolean(s));

  return {
    sections: {
      similar: {
        stations: similarPlayable,
        basis: ranking.basis,
        tasteSource: ranking.tasteSource,
        reasons: similarReasons,
      },
      trending: {
        stations: trendingStations,
        countryCode,
        source: trendingPlayable.length > 0 ? "radio-browser" : "verified-fallback",
      },
      popular: { stations: POPULAR_STATIONS },
      air: { stations: AIR_STATIONS },
    },
    meta: {
      generatedAt: Date.now(),
      countryCode,
      state: stateFilter,
      languages,
      poolSize: pool.length,
    },
  };
}
