import type { RadioFeedbackType, RadioStation, RadioTasteSource } from "./types";
import { foldText, languageLabel } from "./options";
import { dedupeStations, stationLanguageKeys } from "./normalize";

/**
 * Pure similarity ranking for the "Similar to Your Taste" shelf.
 *
 * Signals, in plain terms:
 *  - preferred languages (onboarding / filters) — the only signal a new user has
 *  - song-history languages (from the user's real listening history)
 *  - positive radio seeds: favorites, recently played, last played and stations
 *    rated "more" (weighted strongest)
 *  - negative seeds: stations rated "less" push similar stations down, and a
 *    station rated "less" never appears in this shelf
 * Favorites / recent / last-played stations are excluded so the shelf always
 * offers something new. "less" never removes an explicit favorite server-side;
 * here it only affects recommendations.
 */

export interface RankSimilarInput {
  pool: RadioStation[];
  preferredLanguages: string[];
  state: string | null;
  countryCode: string;
  favorites: RadioStation[];
  recent: RadioStation[];
  lastPlayed: RadioStation | null;
  feedback: Record<string, RadioFeedbackType>;
  /** Station snapshots for feedback keys not present above. */
  feedbackStations?: Record<string, RadioStation>;
  /** Languages inferred from real song history (may be empty). */
  songLanguages?: string[];
  hasSongHistory?: boolean;
  limit?: number;
}

export interface RankSimilarResult {
  stations: RadioStation[];
  reasons: Record<string, string>;
  basis: string;
  tasteSource: RadioTasteSource;
  /** Internal debug/scores, not shown to users. */
  scores: Record<string, number>;
}

const TOKEN_STOPWORDS = new Set([
  "radio", "fm", "live", "online", "the", "of", "in", "and", "a", "to", "on", "for", "music", "station",
  "stream", "hd", "official", "channel", "world", "24", "7", "24x7", "am", "com", "www", "net", "org",
  "india", "indian", "hits", "hit", "song", "songs", "play", "listen", "audio", "feed",
]);

function tokenize(text: string): string[] {
  const folded = foldText(text);
  if (!folded) return [];
  const out: string[] = [];
  for (const word of folded.split(" ")) {
    if (word.length < 3 || TOKEN_STOPWORDS.has(word)) continue;
    if (!out.includes(word)) out.push(word);
    if (out.length >= 16) break;
  }
  return out;
}

function stationTokens(station: RadioStation): Set<string> {
  const out = new Set<string>();
  for (const t of tokenize(station.name)) out.add(t);
  for (const tag of station.tags || []) {
    for (const t of tokenize(tag)) out.add(t);
  }
  return out;
}

function overlapCount(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let count = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (large.has(token)) count++;
  return count;
}

const COUNTRY_NAME: Record<string, string> = {
  IN: "India",
  US: "the United States",
  GB: "the UK",
  AE: "the UAE",
  CA: "Canada",
  AU: "Australia",
  SG: "Singapore",
};

export function rankSimilarStations(input: RankSimilarInput): RankSimilarResult {
  const limit = Math.max(1, input.limit ?? 12);
  const prefLangs = input.preferredLanguages.map((l) => l.toLowerCase()).filter(Boolean);
  const songLangs = (input.songLanguages || []).map((l) => l.toLowerCase()).filter(Boolean);
  const prefSet = new Set(prefLangs);
  const songSet = new Set(songLangs);
  const selState = input.state || null;

  // Station lookup for feedback ratings whose snapshots were not passed in.
  const byId = new Map<string, RadioStation>();
  for (const s of input.pool) byId.set(s.id, s);
  for (const s of input.favorites) if (!byId.has(s.id)) byId.set(s.id, s);
  for (const s of input.recent) if (!byId.has(s.id)) byId.set(s.id, s);
  if (input.lastPlayed && !byId.has(input.lastPlayed.id)) byId.set(input.lastPlayed.id, input.lastPlayed);
  for (const [id, s] of Object.entries(input.feedbackStations || {})) if (!byId.has(id)) byId.set(id, s);

  const excluded = new Set<string>();
  for (const s of input.favorites) excluded.add(s.id);
  for (const s of input.recent) excluded.add(s.id);
  if (input.lastPlayed) excluded.add(input.lastPlayed.id);

  interface Seed {
    station: RadioStation;
    weight: number;
    tokens: Set<string>;
    langs: Set<string>;
  }
  const positiveSeeds: Seed[] = [];
  const negativeSeeds: Seed[] = [];

  for (const [stationId, verdict] of Object.entries(input.feedback)) {
    if (verdict !== "more" && verdict !== "less") continue;
    const station = byId.get(stationId);
    if (!station) continue;
    if (verdict === "less") {
      excluded.add(stationId);
      negativeSeeds.push({
        station,
        weight: 2.2,
        tokens: stationTokens(station),
        langs: new Set(stationLanguageKeys(station)),
      });
    } else {
      positiveSeeds.push({
        station,
        weight: 2.0,
        tokens: stationTokens(station),
        langs: new Set(stationLanguageKeys(station)),
      });
    }
  }
  if (input.lastPlayed) {
    positiveSeeds.push({
      station: input.lastPlayed,
      weight: 0.8,
      tokens: stationTokens(input.lastPlayed),
      langs: new Set(stationLanguageKeys(input.lastPlayed)),
    });
  }
  for (const station of input.recent.slice(0, 8)) {
    positiveSeeds.push({
      station,
      weight: 1.0,
      tokens: stationTokens(station),
      langs: new Set(stationLanguageKeys(station)),
    });
  }
  for (const station of input.favorites.slice(0, 12)) {
    positiveSeeds.push({
      station,
      weight: 1.3,
      tokens: stationTokens(station),
      langs: new Set(stationLanguageKeys(station)),
    });
  }

  const moreLangs = new Set<string>();
  for (const seed of positiveSeeds) for (const l of seed.langs) moreLangs.add(l);
  const lessOnlyLangs = new Set<string>();
  for (const seed of negativeSeeds) {
    for (const l of seed.langs) {
      if (!moreLangs.has(l) && !prefSet.has(l) && !songSet.has(l)) lessOnlyLangs.add(l);
    }
  }

  const hasSongHistory = Boolean(input.hasSongHistory);
  const hasRadioSeeds =
    input.favorites.length > 0 ||
    input.recent.length > 0 ||
    Boolean(input.lastPlayed) ||
    Object.values(input.feedback).some((v) => v === "more" || v === "less");
  const hasPersonalSignals = prefLangs.length > 0 || songLangs.length > 0 || hasRadioSeeds;

  const countryName = COUNTRY_NAME[input.countryCode] || input.countryCode;

  const ranked: { station: RadioStation; score: number; reason: string }[] = [];

  for (const station of dedupeStations(input.pool)) {
    if (excluded.has(station.id)) continue;
    if (input.countryCode && station.countryCode && station.countryCode !== input.countryCode) continue;

    const langs = stationLanguageKeys(station);
    const tokens = stationTokens(station);
    let score = 0;
    let bestReason = "";
    let bestFactor = 0;

    // 1. Language affinity
    let langScore = 0;
    let matchedPrefLang = "";
    let matchedSongLang = "";
    for (const lang of prefLangs) {
      if (langs.includes(lang)) {
        langScore += 4;
        if (!matchedPrefLang) matchedPrefLang = lang;
      }
    }
    for (const lang of songLangs) {
      if (langs.includes(lang)) {
        langScore += 2.5;
        if (!matchedSongLang) matchedSongLang = lang;
      }
    }
    if (langScore > 0) {
      score += langScore;
      if (langScore > bestFactor) {
        bestFactor = langScore;
        const langKey = matchedPrefLang || matchedSongLang;
        bestReason = `${languageLabel(langKey)} · matches your language pick`;
        if (matchedPrefLang && matchedSongLang && matchedPrefLang !== matchedSongLang) {
          bestReason = `${languageLabel(matchedPrefLang)} & ${languageLabel(matchedSongLang)} · your languages`;
        } else if (matchedSongLang && !matchedPrefLang) {
          bestReason = `${languageLabel(matchedSongLang)} · from your listening history`;
        }
      }
    } else if (langs.length > 0 && (prefLangs.length > 0 || songLangs.length > 0)) {
      // Station declares languages and none match: small nudge down so a
      // language match always outranks a non-match with the same popularity.
      score -= 0.5;
    }

    // 2. State affinity
    if (selState && station.state && station.state.toLowerCase() === selState.toLowerCase()) {
      score += 2;
      if (2 > bestFactor) {
        bestFactor = 2;
        bestReason = `From ${station.state}`;
      }
    }

    // 3. Positive seeds: tag / name overlap with what they already play / like
    let bestSeed: { name: string; contribution: number; verdict: "more" } | null = null;
    for (const seed of positiveSeeds) {
      const shared = overlapCount(tokens, seed.tokens);
      if (shared === 0) continue;
      const contribution = Math.min(4, shared) * seed.weight;
      score += contribution;
      if (!bestSeed || contribution > bestSeed.contribution) {
        bestSeed = { name: seed.station.name, contribution, verdict: "more" };
      }
    }
    if (bestSeed && bestSeed.contribution > bestFactor) {
      bestFactor = bestSeed.contribution;
      bestReason = `Similar to ${bestSeed.name}`;
    }

    // 4. Negative seeds: overlap with stations rated "less" pushes down & can disqualify
    let negative = 0;
    for (const seed of negativeSeeds) {
      const shared = overlapCount(tokens, seed.tokens);
      if (shared > 0) negative += Math.min(3, shared) * seed.weight;
      if (langs.some((l) => seed.langs.has(l))) negative += 1.2;
    }
    if (langs.some((l) => lessOnlyLangs.has(l))) negative += 2.5;
    score -= negative;

    // 5. Tiny tiebreakers: real Radio Browser votes (never displayed as a
    // ranking here) and official/curated status.
    if (station.votes && station.votes > 0) score += Math.min(1.5, Math.log10(1 + station.votes) * 0.35);
    if (station.curated) score += 0.35;

    // If everything personal pushed this below zero (e.g. it matches a "less"
    // cluster), keep it out of the taste shelf.
    if (hasPersonalSignals && score < -0.5) continue;

    if (!bestReason) {
      if (prefLangs.length > 0 && langs.length > 0) {
        bestReason = `${languageLabel(langs[0])} station in ${countryName}`;
      } else {
        bestReason = `Popular in ${countryName}`;
      }
    }

    ranked.push({ station, score: Math.round(score * 100) / 100, reason: bestReason });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const votesA = a.station.votes || 0;
    const votesB = b.station.votes || 0;
    if (votesB !== votesA) return votesB - votesA;
    return a.station.name.localeCompare(b.station.name);
  });

  const picked = ranked.slice(0, limit);
  const reasons: Record<string, string> = {};
  const scores: Record<string, number> = {};
  for (const row of picked) {
    reasons[row.station.id] = row.reason;
    scores[row.station.id] = row.score;
  }

  // Honest copy about what the shelf is actually built from.
  const langNames = prefLangs.map((l) => languageLabel(l));
  const songLangNames = songLangs.map((l) => languageLabel(l));
  let basis: string;
  let tasteSource: RadioTasteSource;
  if (hasSongHistory) {
    tasteSource = "history";
    const parts: string[] = ["your listening history"];
    if (langNames.length) parts.push(`your languages (${langNames.slice(0, 3).join(", ")})`);
    else if (songLangNames.length) parts.push(songLangNames.slice(0, 2).join(", "));
    if (hasRadioSeeds) parts.push("the stations you play and rate");
    basis = `Based on ${parts.join(", ")}`;
  } else if (langNames.length > 0) {
    tasteSource = "languages";
    if (hasRadioSeeds) {
      basis = `Based on your languages (${langNames.slice(0, 3).join(", ")}) and the stations you play and rate`;
    } else {
      basis = `Based on your preferred languages: ${langNames.slice(0, 4).join(", ")}`;
    }
  } else if (hasRadioSeeds) {
    tasteSource = "languages";
    basis = "Based on the stations you play and rate";
  } else {
    tasteSource = "languages";
    basis = `Popular stations in ${countryName} to get you started`;
  }

  return {
    stations: picked.map((p) => p.station),
    reasons,
    basis,
    tasteSource,
    scores,
  };
}
