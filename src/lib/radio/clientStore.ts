"use client";

import { useSyncExternalStore } from "react";
import {
  emptyRadioState,
  type RadioFeedbackType,
  type RadioPreferences,
  type RadioState,
  type RadioStation,
} from "./types";
import {
  getRadioCountry,
  isValidRadioCountry,
  normalizeStateForCountry,
  parseLanguages,
  sanitizeLanguages,
} from "./options";

/**
 * Client-side Radio store (external store, hydration-safe).
 *
 * - Local mirror in localStorage is the source of truth for guests, so
 *   favorites / history / feedback survive refreshes and work offline.
 * - Signed-in users read from /api/radio/state (session cookie decides the
 *   account; the guest device id is only a claim). Every mutation is posted to
 *   the same backend slice, which is kept completely separate from song data.
 * - Mutations update the mirror optimistically; account mutations revert on a
 *   server error, guest mutations stay local and are pushed on next sync.
 */

const MIRROR_KEY = "shubhu_radio_v1";
const DEVICE_KEY = "shubhu_device_id";
const USER_KEY = "shubhu_user";
const DEVICE_RE = /^(device|user)_[A-Za-z0-9]{3,32}$/;
const CODECS = new Set(["mp3", "aac", "aac+", "ogg", "opus", "hls"]);

export interface RadioStoreSnapshot {
  state: RadioState;
  /** True once the local mirror and/or server state has been examined. */
  hydrated: boolean;
  loading: boolean;
}

const EMPTY_SNAPSHOT: RadioStoreSnapshot = {
  state: emptyRadioState(),
  hydrated: false,
  loading: false,
};

let snapshot: RadioStoreSnapshot = EMPTY_SNAPSHOT;
let started = false;
let currentViewer: string | null = null;
let currentOwner = "";
let loadSeq = 0;
const lastRecordedAt = new Map<string, number>();
const listeners = new Set<() => void>();
// Preference saves are serialised so rapid filter taps land on the server in
// the same order they were made (the last tap always wins).
let prefsSaveChain: Promise<boolean> = Promise.resolve(true);

function notify(): void {
  for (const listener of listeners) listener();
}

function setSnapshot(next: RadioStoreSnapshot): void {
  snapshot = next;
  notify();
}

function applyLocalState(state: RadioState): void {
  currentOwner = currentOwner || ensureDeviceId();
  persistMirror(currentOwner, state);
  setSnapshot({ state, hydrated: true, loading: snapshot.loading });
}

function ensureDeviceId(): string {
  if (typeof window === "undefined") return "";
  try {
    let id = window.localStorage.getItem(DEVICE_KEY);
    if (!id || !DEVICE_RE.test(id)) {
      id = "device_" + Math.random().toString(36).slice(2, 10);
      window.localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "device_local000";
  }
}

function getViewerFromStorage(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown } | null;
    return typeof parsed?.id === "string" && parsed.id ? parsed.id : null;
  } catch {
    return null;
  }
}

function persistMirror(owner: string, state: RadioState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MIRROR_KEY, JSON.stringify({ owner, state }));
  } catch {
    /* storage full / disabled: keep in-memory */
  }
}

function readMirror(owner: string): RadioState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MIRROR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { owner?: unknown; state?: unknown };
    if (!parsed || parsed.owner !== owner) return null;
    return sanitizeRadioState(parsed.state);
  } catch {
    return null;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Defensive normaliser for any RadioState-shaped value (local or server). */
export function sanitizeRadioState(raw: unknown): RadioState {
  const base = emptyRadioState();
  if (!isObject(raw)) return base;

  const p = isObject(raw.preferences) ? raw.preferences : {};
  const rawCountry = typeof p.countryCode === "string" ? p.countryCode.toUpperCase() : "IN";
  const countryCode = isValidRadioCountry(rawCountry) ? rawCountry : "IN";
  const preferences: RadioPreferences = {
    countryCode,
    state: normalizeStateForCountry(countryCode, typeof p.state === "string" ? p.state : null),
    preferredLanguages: sanitizeLanguages(p.preferredLanguages, countryCode),
    onboardingComplete: Boolean(p.onboardingComplete),
  };

  const cleanStation = (value: unknown): RadioStation | null => {
    if (!isObject(value)) return null;
    const id = typeof value.id === "string" ? value.id : "";
    const name = typeof value.name === "string" ? value.name : "";
    const streamUrl = typeof value.streamUrl === "string" ? value.streamUrl : "";
    const codec = typeof value.codec === "string" ? value.codec : "";
    if (!id || !name || !streamUrl.startsWith("https://") || !CODECS.has(codec)) return null;
    const bitrate = Number(value.bitrate);
    return {
      id,
      name,
      countryCode: typeof value.countryCode === "string" ? value.countryCode.toUpperCase().slice(0, 2) : "",
      state: typeof value.state === "string" ? value.state : null,
      languages: Array.isArray(value.languages)
        ? value.languages.filter((l): l is string => typeof l === "string").slice(0, 8)
        : [],
      tags: Array.isArray(value.tags)
        ? value.tags.filter((t): t is string => typeof t === "string").slice(0, 14)
        : [],
      streamUrl,
      codec: codec as RadioStation["codec"],
      bitrate: Number.isFinite(bitrate) && bitrate > 0 ? Math.round(bitrate) : 0,
      favicon: typeof value.favicon === "string" && value.favicon.startsWith("https://") ? value.favicon : null,
      homepage: typeof value.homepage === "string" && value.homepage.startsWith("https://") ? value.homepage : null,
      source: value.source === "curated" ? "curated" : "radio-browser",
      curated: Boolean(value.curated),
      official: Boolean(value.official),
      isAir: Boolean(value.isAir),
      description: typeof value.description === "string" ? value.description : undefined,
      votes: Number.isFinite(Number(value.votes)) && Number(value.votes) > 0 ? Math.round(Number(value.votes)) : undefined,
      clickCount:
        Number.isFinite(Number(value.clickCount)) && Number(value.clickCount) > 0
          ? Math.round(Number(value.clickCount))
          : undefined,
    };
  };

  const dedupe = (list: RadioStation[]): RadioStation[] => {
    const seen = new Set<string>();
    const out: RadioStation[] = [];
    for (const s of list) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  };

  const favorites = Array.isArray(raw.favorites)
    ? dedupe(raw.favorites.map(cleanStation).filter((s): s is RadioStation => Boolean(s)))
    : [];
  const recentlyPlayed = Array.isArray(raw.recentlyPlayed)
    ? dedupe(raw.recentlyPlayed.map(cleanStation).filter((s): s is RadioStation => Boolean(s))).slice(0, 20)
    : [];
  const lastPlayed = cleanStation(raw.lastPlayed);

  const feedback: Record<string, RadioFeedbackType> = {};
  if (isObject(raw.feedback)) {
    for (const [id, verdict] of Object.entries(raw.feedback)) {
      if ((verdict === "more" || verdict === "less") && id.length <= 100) feedback[id] = verdict;
    }
  }

  return { preferences, favorites, recentlyPlayed, lastPlayed, feedback };
}

function hasMeaningfulData(state: RadioState): boolean {
  return (
    state.preferences.onboardingComplete ||
    state.preferences.preferredLanguages.length > 0 ||
    state.favorites.length > 0 ||
    state.recentlyPlayed.length > 0 ||
    Boolean(state.lastPlayed) ||
    Object.keys(state.feedback).length > 0
  );
}

async function apiGetState(deviceId: string): Promise<RadioState | null> {
  try {
    const res = await fetch(`/api/radio/state?userId=${encodeURIComponent(deviceId)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; state?: unknown };
    if (!data?.ok || !data.state) return null;
    return sanitizeRadioState(data.state);
  } catch {
    return null;
  }
}

async function apiPost(deviceId: string, body: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetch("/api/radio/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: deviceId, ...body }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

/** Best-effort upload of guest-local data that the server hasn't seen yet. */
async function pushLocalToServer(local: RadioState, deviceId: string): Promise<void> {
  await apiPost(deviceId, {
    action: "save_preferences",
    preferences: local.preferences,
  });
  for (const station of local.favorites) {
    await apiPost(deviceId, { action: "add_favorite", station });
  }
  for (const [stationId, verdict] of Object.entries(local.feedback)) {
    await apiPost(deviceId, { action: "set_feedback", stationId, verdict });
  }
  if (local.lastPlayed) {
    await apiPost(deviceId, { action: "record_played", station: local.lastPlayed, at: Date.now() });
  }
}

async function hydrateForViewer(viewerId: string | null): Promise<void> {
  const deviceId = ensureDeviceId();
  const owner = viewerId || deviceId;
  currentViewer = viewerId;
  currentOwner = owner;
  const seq = ++loadSeq;
  const local = readMirror(owner);

  // Show the local mirror immediately (no blank flash); otherwise hydrate.
  setSnapshot({
    state: local ?? emptyRadioState(),
    hydrated: Boolean(local),
    loading: true,
  });

  const server = await apiGetState(deviceId);
  if (seq !== loadSeq) return;

  if (viewerId) {
    // Signed in: the account's server state is authoritative (guest data was
    // merged into it at sign-in/sign-up time).
    const next = server ?? local ?? emptyRadioState();
    applyLocalState(next);
    setSnapshot({ state: next, hydrated: true, loading: false });
    return;
  }

  // Guest: local mirror wins when it has data; otherwise adopt the server copy.
  if (local && hasMeaningfulData(local)) {
    setSnapshot({ state: local, hydrated: true, loading: false });
    persistMirror(owner, local);
    if (server) void pushLocalToServer(local, deviceId);
    return;
  }
  if (server && hasMeaningfulData(server)) {
    applyLocalState(server);
    setSnapshot({ state: server, hydrated: true, loading: false });
    return;
  }
  const empty = local ?? emptyRadioState();
  applyLocalState(empty);
  setSnapshot({ state: empty, hydrated: true, loading: false });
}

/** Loads the store for whoever is currently signed in (localStorage user). */
export function startRadioStore(): void {
  if (started) return;
  started = true;
  void hydrateForViewer(getViewerFromStorage());
}

/**
 * Called from PlayerContext when the resolved user changes. Re-hydrates for
 * the new identity so account state replaces guest state and vice versa.
 */
export function setRadioStoreViewer(viewerId: string | null): void {
  const first = !started;
  if (!first && viewerId === currentViewer && (snapshot.hydrated || snapshot.loading)) return;
  started = true;
  void hydrateForViewer(viewerId);
}

function setState(updater: (current: RadioState) => RadioState): void {
  const next = updater(snapshot.state);
  if (next === snapshot.state) return;
  applyLocalState(next);
  setSnapshot({ ...snapshot, state: next, hydrated: true });
}

function isSignedIn(): boolean {
  return Boolean(currentViewer);
}

function deviceId(): string {
  return ensureDeviceId();
}

/** The signed-in viewer, or null for guests (also used to pick local vs DB copy). */
export function getRadioViewer(): string | null {
  return currentViewer;
}

/** Stable guest/device id claimed on API calls (ignored when signed in). */
export function getRadioDeviceId(): string {
  return ensureDeviceId();
}

// ─── Actions ─────────────────────────────────────────────────────────────────

export interface RadioActionResult {
  ok: boolean;
  synced: boolean;
  error?: string;
}

/**
 * Saves preferences (onboarding or top filters). Switching country resets the
 * state and languages when they aren't provided, because they belong to the
 * previous country's vocabulary. Favorites / history / favorites untouched.
 */
export async function saveRadioPreferences(
  partial: Partial<RadioPreferences>,
): Promise<RadioActionResult> {
  const prevPrefs = snapshot.state.preferences;
  const rawCountry = (partial.countryCode ?? prevPrefs.countryCode).toUpperCase();
  const countryCode = isValidRadioCountry(rawCountry) ? rawCountry : getRadioCountry(rawCountry).code;
  const countryChanged = countryCode !== prevPrefs.countryCode;
  const next: RadioPreferences = {
    countryCode,
    state: normalizeStateForCountry(
      countryCode,
      partial.state !== undefined ? partial.state : countryChanged ? null : prevPrefs.state,
    ),
    preferredLanguages: sanitizeLanguages(
      partial.preferredLanguages !== undefined
        ? partial.preferredLanguages
        : countryChanged
          ? []
          : prevPrefs.preferredLanguages,
      countryCode,
    ),
    onboardingComplete:
      partial.onboardingComplete !== undefined ? Boolean(partial.onboardingComplete) : true,
  };

  setState((s) => ({ ...s, preferences: next }));
  const run = prefsSaveChain.then(() =>
    apiPost(deviceId(), { action: "save_preferences", preferences: next }),
  );
  prefsSaveChain = run.catch(() => false);
  const ok = await run;
  if (!ok && isSignedIn()) {
    // Revert only if nothing newer replaced it meanwhile.
    if (snapshot.state.preferences === next) {
      setState((s) => ({ ...s, preferences: prevPrefs }));
    }
    return { ok: false, synced: false, error: "Couldn't save your radio preferences. Please try again." };
  }
  return { ok: true, synced: ok };
}

export async function toggleRadioFavorite(
  station: RadioStation,
): Promise<{ ok: boolean; favorite: boolean; synced: boolean; error?: string }> {
  const existing = snapshot.state.favorites.some((s) => s.id === station.id);
  const nextFavorites = existing
    ? snapshot.state.favorites.filter((s) => s.id !== station.id)
    : [station, ...snapshot.state.favorites.filter((s) => s.id !== station.id)];
  const wantedFavorite = !existing;

  setState((s) => ({ ...s, favorites: nextFavorites }));
  const ok = await apiPost(deviceId(), {
    action: wantedFavorite ? "add_favorite" : "remove_favorite",
    station,
    stationId: station.id,
  });

  if (!ok && isSignedIn()) {
    const stillWanted = snapshot.state.favorites.some((s) => s.id === station.id) === wantedFavorite;
    if (stillWanted) {
      setState((s) => ({
        ...s,
        favorites: wantedFavorite
          ? s.favorites.filter((x) => x.id !== station.id)
          : [station, ...s.favorites.filter((x) => x.id !== station.id)],
      }));
    }
    return {
      ok: false,
      favorite: existing,
      synced: false,
      error: wantedFavorite ? "Couldn't add that station to Favorites." : "Couldn't remove that station from Favorites.",
    };
  }
  return { ok: true, favorite: wantedFavorite, synced: ok };
}

/**
 * Records that a station really started (called from the audio engine's
 * `playing` hook, never on a failed connect). Deduped per station within a
 * short window so reconnects/rapid taps can't flood Recently Played.
 */
export async function recordRadioPlayed(station: RadioStation, at = Date.now()): Promise<void> {
  const last = lastRecordedAt.get(station.id) ?? 0;
  if (at - last < 2500) return;
  lastRecordedAt.set(station.id, at);

  setState((s) => ({
    ...s,
    recentlyPlayed: [station, ...s.recentlyPlayed.filter((x) => x.id !== station.id)].slice(0, 20),
    lastPlayed: station,
  }));
  void apiPost(deviceId(), { action: "record_played", station, at });
}

/**
 * Saves "more" / "less" for a station. Repeating the same verdict is a no-op
 * server-side; switching updates the existing record. Never touches Favorites.
 */
export async function setRadioFeedback(
  stationId: string,
  verdict: RadioFeedbackType,
): Promise<{ ok: boolean; previous: RadioFeedbackType | null; synced: boolean; error?: string }> {
  const previous = snapshot.state.feedback[stationId] ?? null;
  if (previous === verdict) {
    // Idempotent: still make sure the server knows (e.g. retry after offline).
    const ok = await apiPost(deviceId(), { action: "set_feedback", stationId, verdict });
    return { ok: true, previous, synced: ok };
  }

  setState((s) => ({ ...s, feedback: { ...s.feedback, [stationId]: verdict } }));
  const ok = await apiPost(deviceId(), { action: "set_feedback", stationId, verdict });
  if (!ok && isSignedIn()) {
    if (snapshot.state.feedback[stationId] === verdict) {
      setState((s) => {
        const next = { ...s.feedback };
        if (previous) next[stationId] = previous;
        else delete next[stationId];
        return { ...s, feedback: next };
      });
    }
    return { ok: false, previous, synced: false, error: "Couldn't save that feedback. Please try again." };
  }
  return { ok: true, previous, synced: ok };
}

/** Re-pulls server state for the current identity (e.g. after sign-in). */
export async function refreshRadioState(): Promise<void> {
  const viewerId = currentViewer ?? getViewerFromStorage();
  await hydrateForViewer(viewerId);
}

// ─── React binding ───────────────────────────────────────────────────────────

export function subscribeRadioStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getRadioStoreSnapshot(): RadioStoreSnapshot {
  return snapshot;
}

export function getRadioStoreServerSnapshot(): RadioStoreSnapshot {
  return EMPTY_SNAPSHOT;
}

export function useRadioStore(): RadioStoreSnapshot {
  return useSyncExternalStore(subscribeRadioStore, getRadioStoreSnapshot, getRadioStoreServerSnapshot);
}

/** Parsing helper re-exported for discover query strings. */
export function radioLanguagesQueryParam(languages: string[]): string {
  return parseLanguages(languages.join(",")).join(",");
}
