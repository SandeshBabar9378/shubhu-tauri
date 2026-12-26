import type { RadioStation } from "./types";
import {
  AIR_STATIONS,
  CURATED_STATIONS,
  POPULAR_STATIONS,
  TRENDING_FALLBACK_STATIONS,
} from "./catalog";
import { dedupeStations } from "./normalize";
import { foldText } from "./options";
import { pickPlayableStations, searchRadioBrowserStations } from "./server";

function matchesTokens(station: RadioStation, tokens: string[]): boolean {
  const hay = foldText(
    [
      station.name,
      station.state ?? "",
      station.countryCode,
      ...station.languages,
      ...station.tags,
      station.description ?? "",
    ].join(" "),
  );
  return tokens.every((token) => hay.includes(token));
}

function scoreStation(station: RadioStation, foldedTerm: string): number {
  const name = foldText(station.name);
  let score = 0;
  if (name === foldedTerm) score += 100;
  else if (name.startsWith(foldedTerm)) score += 60;
  else if (name.includes(foldedTerm)) score += 40;
  if (station.curated) score += 8;
  if (station.official || station.isAir) score += 4;
  score += Math.min(20, Math.log10((station.votes ?? 0) + 1) * 6);
  return score;
}

/**
 * Global station search: curated catalog + live Radio Browser results from
 * every country. It deliberately ignores the user's saved country / state /
 * language filters, so searching always covers the whole directory.
 */
export async function searchRadioStations(rawTerm: string): Promise<RadioStation[]> {
  const term = rawTerm.trim().slice(0, 80);
  if (!term) return [];
  const foldedTerm = foldText(term);
  const tokens = foldedTerm.split(" ").filter(Boolean);
  if (tokens.length === 0) return [];

  const catalog = dedupeStations([
    ...CURATED_STATIONS,
    ...POPULAR_STATIONS,
    ...AIR_STATIONS,
    ...TRENDING_FALLBACK_STATIONS,
  ]);
  const rb = (await searchRadioBrowserStations(term, 80)) ?? [];
  const pool = dedupeStations([...catalog, ...rb]);

  const matches = pool
    .filter((station) => matchesTokens(station, tokens))
    .sort((a, b) => scoreStation(b, foldedTerm) - scoreStation(a, foldedTerm));

  return pickPlayableStations(matches.slice(0, 48), 24, { concurrency: 8, timeoutMs: 2800 });
}
