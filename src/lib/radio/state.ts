import { query, queryOne } from "@/lib/db";
import type { RadioFeedbackType, RadioPreferences, RadioState, RadioStation } from "./types";
import { DEFAULT_RADIO_PREFERENCES } from "./types";
import {
  isValidRadioCountry,
  normalizeStateForCountry,
  sanitizeLanguages,
} from "./options";
import { getCuratedStation } from "./catalog";
import { parseLanguages } from "./options";
import { normalizeFaviconUrl } from "./normalize";

const CODECS = new Set(["mp3", "aac", "aac+", "ogg", "opus", "hls"]);

function safeHttps(value: unknown, max = 1200): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > max) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function stringList(value: unknown, max: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const clean = item.replace(/\s+/g, " ").trim().toLowerCase().slice(0, maxLen);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Validates and normalises a station object coming from the client or from a
 * stored JSONB snapshot. Curated ids always resolve to the server catalog so a
 * client can never substitute a different stream under a curated id.
 */
export function sanitizeStationSnapshot(input: unknown): RadioStation | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  if (!id) return null;

  if (id.startsWith("curated:")) {
    return getCuratedStation(id);
  }
  if (!/^rb:[A-Za-z0-9-]{6,64}$/.test(id)) return null;

  const name = typeof o.name === "string" ? o.name.replace(/\s+/g, " ").trim().slice(0, 100) : "";
  if (name.length < 2) return null;
  const streamUrl = safeHttps(o.streamUrl);
  if (!streamUrl) return null;
  const codec = typeof o.codec === "string" ? o.codec.toLowerCase() : "";
  if (!CODECS.has(codec)) return null;
  const countryCode = typeof o.countryCode === "string" ? o.countryCode.toUpperCase().slice(0, 2) : "";
  const stateRaw = typeof o.state === "string" ? o.state : null;
  const state = countryCode ? normalizeStateForCountry(countryCode, stateRaw) : stateRaw ? stateRaw.slice(0, 60) : null;
  const bitrate = Number(o.bitrate);
  const votes = Number(o.votes);
  const clicks = Number(o.clickCount);
  const source = o.source === "curated" ? "curated" : "radio-browser";

  return {
    id,
    name,
    countryCode,
    state,
    languages: parseLanguages(Array.isArray(o.languages) ? o.languages.join(",") : ""),
    tags: stringList(o.tags, 14, 32),
    streamUrl,
    codec: codec as RadioStation["codec"],
    bitrate: Number.isFinite(bitrate) && bitrate > 0 ? Math.min(1024, Math.round(bitrate)) : 0,
    favicon: normalizeFaviconUrl(o.favicon),
    homepage: safeHttps(o.homepage),
    source,
    curated: Boolean(o.curated) && source === "curated",
    official: Boolean(o.official),
    description: typeof o.description === "string" ? o.description.slice(0, 160) : undefined,
    votes: Number.isFinite(votes) && votes > 0 ? Math.round(votes) : undefined,
    clickCount: Number.isFinite(clicks) && clicks > 0 ? Math.round(clicks) : undefined,
  };
}

function storedStation(value: unknown): RadioStation | null {
  if (typeof value === "string") {
    try {
      return sanitizeStationSnapshot(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return sanitizeStationSnapshot(value);
}

function sanitizePreferencesRow(row: {
  country_code: string;
  state: string | null;
  preferred_languages: unknown;
  onboarding_complete: boolean;
}): RadioPreferences {
  const countryCode = isValidRadioCountry(String(row.country_code || ""))
    ? String(row.country_code).toUpperCase()
    : DEFAULT_RADIO_PREFERENCES.countryCode;
  return {
    countryCode,
    state: normalizeStateForCountry(countryCode, row.state),
    preferredLanguages: sanitizeLanguages(row.preferred_languages, countryCode),
    onboardingComplete: Boolean(row.onboarding_complete),
  };
}

/** Loads the whole persisted radio slice for one identity (account or device). */
export async function getRadioState(userId: string): Promise<RadioState> {
  const [prefRow, favRows, recentRows, lastRow, feedbackRows] = await Promise.all([
    queryOne<{
      country_code: string;
      state: string | null;
      preferred_languages: unknown;
      onboarding_complete: boolean;
    }>("SELECT country_code, state, preferred_languages, onboarding_complete FROM radio_preferences WHERE user_id = $1", [
      userId,
    ]),
    query<{ station: unknown }>(
      "SELECT station FROM radio_favorites WHERE user_id = $1 ORDER BY created_at DESC, station_id ASC",
      [userId],
    ),
    query<{ station: unknown }>(
      `SELECT station FROM radio_recently_played
        WHERE user_id = $1 ORDER BY last_played_at DESC, station_id ASC LIMIT 20`,
      [userId],
    ),
    queryOne<{ station: unknown }>("SELECT station FROM radio_last_played WHERE user_id = $1", [userId]),
    query<{ station_id: string; feedback: string }>(
      "SELECT station_id, feedback FROM radio_feedback WHERE user_id = $1",
      [userId],
    ),
  ]);

  const feedback: Record<string, RadioFeedbackType> = {};
  for (const row of feedbackRows) {
    if (row.feedback === "more" || row.feedback === "less") feedback[row.station_id] = row.feedback;
  }

  return {
    preferences: prefRow
      ? sanitizePreferencesRow({
          country_code: prefRow.country_code,
          state: prefRow.state,
          preferred_languages: prefRow.preferred_languages,
          onboarding_complete: prefRow.onboarding_complete,
        })
      : { ...DEFAULT_RADIO_PREFERENCES, preferredLanguages: [] },
    favorites: favRows.map((r) => storedStation(r.station)).filter((s): s is RadioStation => Boolean(s)),
    recentlyPlayed: recentRows.map((r) => storedStation(r.station)).filter((s): s is RadioStation => Boolean(s)),
    lastPlayed: lastRow ? storedStation(lastRow.station) : null,
    feedback,
  };
}

export interface PreferencesInput {
  countryCode?: unknown;
  state?: unknown;
  preferredLanguages?: unknown;
  onboardingComplete?: unknown;
}

/** Persists radio preferences. Country drives which states/languages are valid. */
export async function saveRadioPreferences(
  userId: string,
  input: PreferencesInput,
): Promise<RadioPreferences> {
  const existing = await queryOne<{
    country_code: string;
    state: string | null;
    preferred_languages: unknown;
    onboarding_complete: boolean;
  }>("SELECT country_code, state, preferred_languages, onboarding_complete FROM radio_preferences WHERE user_id = $1", [
    userId,
  ]);
  const prev: RadioPreferences = existing
    ? sanitizePreferencesRow({
        country_code: existing.country_code,
        state: existing.state,
        preferred_languages: existing.preferred_languages,
        onboarding_complete: existing.onboarding_complete,
      })
    : { ...DEFAULT_RADIO_PREFERENCES, preferredLanguages: [] };

  const rawCountry =
    typeof input.countryCode === "string" ? input.countryCode.trim().toUpperCase() : prev.countryCode;
  const countryCode = isValidRadioCountry(rawCountry) ? rawCountry : prev.countryCode;
  const countryChanged = countryCode !== prev.countryCode || !existing;
  const rawState =
    input.state !== undefined
      ? typeof input.state === "string"
        ? input.state
        : null
      : countryChanged
        ? null
        : prev.state;
  const state = normalizeStateForCountry(countryCode, rawState);
  const preferredLanguages = sanitizeLanguages(
    input.preferredLanguages !== undefined ? input.preferredLanguages : countryChanged ? [] : prev.preferredLanguages,
    countryCode,
  );
  const onboardingComplete =
    input.onboardingComplete !== undefined ? Boolean(input.onboardingComplete) : true;

  await query(
    `INSERT INTO radio_preferences (user_id, country_code, state, preferred_languages, onboarding_complete, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (user_id) DO UPDATE SET
       country_code = EXCLUDED.country_code,
       state = EXCLUDED.state,
       preferred_languages = EXCLUDED.preferred_languages,
       onboarding_complete = EXCLUDED.onboarding_complete,
       updated_at = EXCLUDED.updated_at`,
    [userId, countryCode, state, JSON.stringify(preferredLanguages), onboardingComplete, Date.now()],
  );

  return { countryCode, state, preferredLanguages, onboardingComplete };
}

/** Adds a station to Favorites. Repeated adds are a no-op (row stays first). */
export async function addRadioFavorite(userId: string, stationInput: unknown): Promise<boolean> {
  const station = sanitizeStationSnapshot(stationInput);
  if (!station) return false;
  await query(
    `INSERT INTO radio_favorites (user_id, station_id, created_at, station)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (user_id, station_id) DO NOTHING`,
    [userId, station.id, Date.now(), JSON.stringify(station)],
  );
  return true;
}

export async function removeRadioFavorite(userId: string, stationId: string): Promise<void> {
  if (!stationId || stationId.length > 100) return;
  await query("DELETE FROM radio_favorites WHERE user_id = $1 AND station_id = $2", [userId, stationId]);
}

/**
 * Records a real station start: bumps Recently Played (deduped, newest first,
 * capped at 20) and updates Last Played Radio. Only called after the audio
 * element fires `playing`, never on a failed connect.
 */
export async function recordRadioPlayed(
  userId: string,
  stationInput: unknown,
  atInput?: unknown,
): Promise<boolean> {
  const station = sanitizeStationSnapshot(stationInput);
  if (!station) return false;
  const now = Date.now();
  const atRaw = Number(atInput);
  // Accept close client timestamps, but never far-future ones.
  const at = Number.isFinite(atRaw) && atRaw > 0 && atRaw <= now + 60_000 ? Math.round(atRaw) : now;
  const stationJson = JSON.stringify(station);

  await query(
    `INSERT INTO radio_recently_played (user_id, station_id, last_played_at, station)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (user_id, station_id) DO UPDATE SET
       last_played_at = GREATEST(radio_recently_played.last_played_at, EXCLUDED.last_played_at),
       station = CASE
         WHEN EXCLUDED.last_played_at >= radio_recently_played.last_played_at THEN EXCLUDED.station
         ELSE radio_recently_played.station
       END`,
    [userId, station.id, at, stationJson],
  );
  await query(
    `DELETE FROM radio_recently_played
      WHERE user_id = $1 AND station_id IN (
        SELECT station_id FROM radio_recently_played
         WHERE user_id = $1 ORDER BY last_played_at DESC, station_id ASC OFFSET 20
      )`,
    [userId],
  );
  await query(
    `INSERT INTO radio_last_played (user_id, station_id, played_at, station)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET
       station_id = EXCLUDED.station_id,
       played_at = EXCLUDED.played_at,
       station = EXCLUDED.station
     WHERE EXCLUDED.played_at >= radio_last_played.played_at`,
    [userId, station.id, at, stationJson],
  );
  return true;
}

/**
 * Saves one "more" / "less" verdict for a station. One row per user+station:
 * repeating the same verdict is a no-op, changing it updates the row in place.
 * `null` clears it. Feedback never touches Favorites.
 */
export async function setRadioFeedback(
  userId: string,
  stationId: string,
  verdict: unknown,
): Promise<RadioFeedbackType | null | "invalid"> {
  if (typeof stationId !== "string" || stationId.length < 4 || stationId.length > 100) return "invalid";
  if (verdict === null || verdict === "" || verdict === "none") {
    await query("DELETE FROM radio_feedback WHERE user_id = $1 AND station_id = $2", [userId, stationId]);
    return null;
  }
  if (verdict !== "more" && verdict !== "less") return "invalid";
  await query(
    `INSERT INTO radio_feedback (user_id, station_id, feedback, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, station_id) DO UPDATE SET
       feedback = EXCLUDED.feedback,
       created_at = EXCLUDED.created_at
     WHERE radio_feedback.feedback IS DISTINCT FROM EXCLUDED.feedback`,
    [userId, stationId, verdict, Date.now()],
  );
  return verdict;
}
