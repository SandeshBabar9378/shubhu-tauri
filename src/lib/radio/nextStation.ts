"use client";

import { getRadioDeviceId, getRadioStoreSnapshot } from "./clientStore";
import type { RadioDiscoveryResponse, RadioStation } from "./types";

/**
 * Picks the next live radio station "near" the one that is playing.
 *
 * Radio only: candidates come from the radio discovery pool (similar, trending,
 * popular, AIR) for the same country and, when the current station has them,
 * the same languages. Songs are never involved.
 */

interface NextPoolCache {
  key: string;
  stations: RadioStation[];
  at: number;
}

const POOL_TTL_MS = 60_000;
let cache: NextPoolCache | null = null;
const cursors = new Map<string, number>();

function languageOverlap(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const set = new Set(a);
  let score = 0;
  for (const lang of b) if (set.has(lang)) score += 1;
  return score;
}

function orderNearby(current: RadioStation, pool: RadioStation[]): RadioStation[] {
  const seen = new Set<string>();
  const unique: { station: RadioStation; index: number; score: number }[] = [];
  for (const station of pool) {
    if (!station || !station.id || !station.streamUrl) continue;
    if (station.id === current.id || seen.has(station.id)) continue;
    if (current.countryCode && station.countryCode && station.countryCode !== current.countryCode) {
      continue;
    }
    seen.add(station.id);
    const sameState = Boolean(current.state && station.state && station.state === current.state);
    unique.push({
      station,
      index: unique.length,
      score: languageOverlap(current.languages, station.languages) + (sameState ? 0.5 : 0),
    });
  }
  unique.sort((a, b) => b.score - a.score || a.index - b.index);
  return unique.map((entry) => entry.station);
}

function fallbackPool(current: RadioStation): RadioStation[] {
  const state = getRadioStoreSnapshot().state;
  const pool = [
    ...state.recentlyPlayed,
    ...state.favorites,
    ...(state.lastPlayed ? [state.lastPlayed] : []),
  ].filter((station) => station.id !== current.id && state.feedback[station.id] !== "less");
  return orderNearby(current, pool);
}

export async function findNextRadioStation(current: RadioStation): Promise<RadioStation | null> {
  const state = getRadioStoreSnapshot().state;
  const prefs = state.preferences;
  const lessIds = Object.entries(state.feedback)
    .filter(([, verdict]) => verdict === "less")
    .map(([id]) => id)
    .sort()
    .join(",");
  const key = `${current.id}|${current.countryCode}|${current.state ?? ""}|${current.languages.join(",")}|${lessIds}`;

  let pool: RadioStation[] = [];
  if (cache && cache.key === key && Date.now() - cache.at < POOL_TTL_MS) {
    pool = cache.stations;
  } else {
    try {
      const params = new URLSearchParams();
      params.set("userId", getRadioDeviceId());
      params.set("country", current.countryCode || prefs.countryCode);
      params.set(
        "langs",
        current.languages.length > 0
          ? current.languages.join(",")
          : prefs.preferredLanguages.join(","),
      );
      params.set("state", current.state ?? "");

      const res = await fetch(`/api/radio/discover?${params.toString()}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = (await res.json()) as RadioDiscoveryResponse;
        const sections = data?.sections;
        const all = [
          ...(sections?.similar?.stations ?? []),
          ...(sections?.trending?.stations ?? []),
          ...(sections?.popular?.stations ?? []),
          ...(sections?.air?.stations ?? []),
        ].filter((station) => station && !lessIds.split(",").includes(station.id));
        pool = orderNearby(current, all);
        cache = { key, stations: pool, at: Date.now() };
      }
    } catch {
      // Network / timeout: fall back to saved radio stations below.
    }
  }

  if (pool.length === 0) pool = fallbackPool(current);
  if (pool.length === 0) return null;

  const cursor = cursors.get(current.id) ?? 0;
  cursors.set(current.id, (cursor + 1) % pool.length);
  return pool[cursor % pool.length];
}
