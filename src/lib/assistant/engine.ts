/**
 * Executes validated AI Assistant intents through the existing Shubhu
 * services: catalog search, the recommender API, downloaded songs, Liked Songs
 * and the native playback queue. Personal listening data is used locally and
 * is never sent to Gemini.
 */

import type { Track, Playlist } from "@/lib/types";
import type { DownloadRecordMeta } from "@/lib/downloadManager";
import type {
  AssistantIntent,
  AssistantLanguage,
  AssistantMood,
} from "@/lib/assistant/intent";
import { isValidVideoId } from "@/lib/videoId";

export interface AssistantPlayerServices {
  user: { id?: string } | null;
  currentTrack: Track | null;
  isPlaying: boolean;
  likedSongIds: Set<string>;
  playlists: Playlist[];
  downloadRecords: DownloadRecordMeta[];
  playTrack: (track: Track, queue?: Track[], options?: { appendSimilar?: boolean }) => Promise<void>;
  togglePlay: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  toggleShuffle: () => void;
  toggleLike: (track: Track) => Promise<void>;
  createPlaylist: (name: string, description?: string) => Promise<string | null>;
  addToPlaylist: (playlistId: string, track: Track) => Promise<unknown>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  refreshLibrary: () => Promise<void>;
}

export interface AssistantPlaylistPreview {
  name: string;
  tracks: Track[];
}

export interface AssistantExecutionResult {
  reply: string;
  kind: "text" | "played" | "playlist" | "confirm-delete";
  tracks?: Track[];
  playlist?: AssistantPlaylistPreview;
  deletePlaylistId?: string;
  deletePlaylistName?: string;
}

interface SearchTrack {
  videoId?: string;
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  thumbnail?: string;
  coverUrl?: string;
  duration?: number;
  youtubeId?: string;
}

const DEFAULT_COUNT = 20;

const MOOD_KEYWORDS: Record<AssistantMood, string[]> = {
  chill: ["chill", "lofi", "relax", "calm", "soft", "slow", "peace"],
  romantic: ["romantic", "love", "pyar", "ishq", "dil", "romance"],
  gym: ["gym", "workout", "energetic", "energy", "pump", "bass", "power"],
  sad: ["sad", "heartbreak", "breakup", "alone", "dukhi", "gham"],
  party: ["party", "dance", "club", "beat", "mast", "celebration"],
  focus: ["focus", "study", "instrumental", "ambient", "concentration", "lofi"],
  happy: ["happy", "khush", "upbeat", "joy", "sunny"],
  devotional: ["devotional", "bhakti", "bhajan", "aarti", "shanti", "god"],
};

const MOOD_FALLBACK_QUERY: Record<AssistantMood, string> = {
  chill: "lofi chill songs",
  romantic: "romantic Hindi love songs",
  gym: "gym workout songs",
  sad: "sad Hindi songs",
  party: "party Bollywood songs",
  focus: "focus study music",
  happy: "happy upbeat songs",
  devotional: "devotional Hindi bhajan",
};

const LANGUAGE_KEYWORDS: Record<AssistantLanguage, string[]> = {
  hindi: ["hindi", "bollywood", "filmi"],
  bollywood: ["bollywood", "hindi", "filmi"],
  punjabi: ["punjabi", "punjabi songs"],
  english: ["english", "pop", "hollywood"],
  marathi: ["marathi"],
  tamil: ["tamil"],
  telugu: ["telugu"],
  any: [],
};

const LANGUAGE_SUFFIX: Record<AssistantLanguage, string> = {
  hindi: "Hindi songs",
  bollywood: "Bollywood songs",
  punjabi: "Punjabi songs",
  english: "English songs",
  marathi: "Marathi songs",
  tamil: "Tamil songs",
  telugu: "Telugu songs",
  any: "",
};

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function trackIdentity(track: Track): string {
  return `${normalize(track.title)}|${normalize(track.artist)}`;
}

function isUsableTrack(track: Track): boolean {
  if (!track || !track.id || !track.title?.trim()) return false;
  if (track.isPodcast || track.isTest || track.source === "test") return false;
  return true;
}

function dedupeTracks(tracks: Track[], limit: number): Track[] {
  const seenIds = new Set<string>();
  const seenIdentity = new Set<string>();
  const out: Track[] = [];
  for (const track of tracks) {
    if (!isUsableTrack(track)) continue;
    const idKeys = [track.id, track.youtubeId].filter((value): value is string => Boolean(value));
    if (idKeys.some((id) => seenIds.has(id))) continue;
    const identity = trackIdentity(track);
    if (seenIdentity.has(identity)) continue;
    idKeys.forEach((id) => seenIds.add(id));
    seenIdentity.add(identity);
    out.push(track);
    if (out.length >= limit) break;
  }
  return out;
}

function fromSearchResult(item: SearchTrack): Track | null {
  const videoId = item.videoId || item.youtubeId || (item.id && isValidVideoId(item.id) ? item.id : undefined);
  if (!videoId || !item.title) return null;
  return {
    id: videoId,
    title: item.title,
    artist: item.artist || "Unknown Artist",
    album: item.album || "",
    coverUrl: item.thumbnail || item.coverUrl || "",
    duration: item.duration || 180,
    youtubeId: videoId,
  };
}

async function searchCatalog(query: string, limit: number): Promise<Track[]> {
  if (!query.trim()) return [];
  try {
    const params = new URLSearchParams({
      q: query.trim(),
      tracksOnly: "1",
      limit: String(Math.min(50, Math.max(limit, 10))),
    });
    const res = await fetch(`/api/search?${params.toString()}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { tracks?: SearchTrack[] };
    if (!Array.isArray(data?.tracks)) return [];
    return data.tracks.map(fromSearchResult).filter((track): track is Track => track !== null);
  } catch {
    return [];
  }
}

function matchesMood(track: Track, mood?: AssistantMood): boolean {
  if (!mood) return true;
  const haystack = normalize(`${track.title} ${track.artist} ${track.genre ?? ""}`);
  return MOOD_KEYWORDS[mood].some((keyword) => haystack.includes(keyword));
}

function matchesLanguage(track: Track, language?: AssistantLanguage): boolean {
  if (!language || language === "any") return true;
  const declared = normalize(track.language ?? "");
  if (declared) {
    if (language === "bollywood" && (declared.includes("hindi") || declared.includes("bollywood"))) return true;
    if (declared.includes(language)) return true;
  }
  const haystack = normalize(`${track.title} ${track.artist} ${track.album}`);
  return LANGUAGE_KEYWORDS[language].some((keyword) => haystack.includes(keyword));
}

function buildSearchQueries(input: {
  query?: string;
  artist?: string;
  mood?: AssistantMood;
  language?: AssistantLanguage;
}): string[] {
  const base = (input.query || "").trim();
  const queries: string[] = [];
  const add = (value: string) => {
    const cleaned = value.replace(/\s+/g, " ").trim();
    if (cleaned && !queries.some((q) => normalize(q) === normalize(cleaned))) queries.push(cleaned);
  };
  const suffix = input.language && input.language !== "any" ? LANGUAGE_SUFFIX[input.language] : "";
  if (base) {
    add(base);
    if (input.artist && !normalize(base).includes(normalize(input.artist))) add(`${input.artist} ${base}`);
    if (suffix && !normalize(base).includes("songs")) add(`${base} ${suffix}`);
  } else {
    add([input.artist, input.mood ? MOOD_FALLBACK_QUERY[input.mood] : "Hindi songs", suffix].filter(Boolean).join(" "));
  }
  if (input.mood) add([input.artist, MOOD_FALLBACK_QUERY[input.mood]].filter(Boolean).join(" "));
  if (suffix) add(`${input.artist ?? ""} ${suffix}`.trim());
  add([input.artist, base || "Bollywood hits"].filter(Boolean).join(" "));
  return queries;
}

async function searchForRequest(input: {
  query?: string;
  artist?: string;
  mood?: AssistantMood;
  language?: AssistantLanguage;
  count: number;
}): Promise<Track[]> {
  const queries = buildSearchQueries(input);
  const collected: Track[] = [];
  for (const query of queries.slice(0, 4)) {
    const found = await searchCatalog(query, Math.max(input.count, 10));
    collected.push(...found);
    const deduped = dedupeTracks(collected, input.count);
    // Good enough once we have enough results that match requested filters.
    const filtered = deduped.filter((track) => {
      const moodOk = !input.mood || matchesMood(track, input.mood);
      const langOk = !input.language || input.language === "any" || matchesLanguage(track, input.language);
      return moodOk && langOk;
    });
    if (filtered.length >= input.count) break;
  }
  let pool = dedupeTracks(collected, 60);
  const moodFiltered = input.mood ? pool.filter((track) => matchesMood(track, input.mood)) : pool;
  if (moodFiltered.length >= Math.min(input.count, 8)) pool = moodFiltered;
  const languageFiltered = input.language && input.language !== "any"
    ? pool.filter((track) => matchesLanguage(track, input.language))
    : pool;
  if (languageFiltered.length >= Math.min(input.count, 5)) pool = languageFiltered;
  return dedupeTracks(pool, input.count);
}

async function fetchRecommendations(
  userId: string | undefined,
  section: "for-you" | "recommended" | "queue",
  limit: number,
  seed?: Track,
): Promise<Track[]> {
  if (!userId) return [];
  try {
    const params = new URLSearchParams({
      userId,
      section,
      limit: String(Math.min(50, Math.max(limit, 10))),
    });
    if (section === "queue" && seed) {
      const seedId = seed.youtubeId || (isValidVideoId(seed.id) ? seed.id : "");
      if (seedId) params.set("seedVideoId", seedId);
      if (seed.title) params.set("seedTitle", seed.title);
      if (seed.artist) params.set("seedArtist", seed.artist);
      if (seed.album) params.set("seedAlbum", seed.album);
    }
    const res = await fetch(`/api/recommend?${params.toString()}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { recommended?: Track[]; queueSeeds?: Track[] };
    const list = section === "queue" ? data.queueSeeds ?? [] : data.recommended ?? data.queueSeeds ?? [];
    return list.filter(isUsableTrack);
  } catch {
    return [];
  }
}

function readRecentlyPlayed(): Track[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem("recentlyPlayed");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as Track[]).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function downloadedAsTracks(records: DownloadRecordMeta[]): Track[] {
  return records
    .filter((record) => !record.isPodcast && record.title)
    .map((record) => ({
      id: record.id,
      title: record.title || record.id,
      artist: record.artist || "Unknown Artist",
      album: record.album || "",
      coverUrl: record.coverUrl || "",
      duration: record.duration || 0,
      youtubeId: record.youtubeId,
    }));
}

function filterDownloaded(
  records: DownloadRecordMeta[],
  input: { query?: string; mood?: AssistantMood; language?: AssistantLanguage; count: number },
): Track[] {
  const tracks = downloadedAsTracks(records);
  const terms = normalize(input.query || "")
    .split(" ")
    .filter((term) =>
      term.length > 2 &&
      !["play", "songs", "song", "downloaded", "karo", "lagao", "music", "something", "from"].includes(term),
    );
  let pool = tracks;
  if (terms.length > 0) {
    const textMatches = pool.filter((track) => {
      const haystack = normalize(`${track.title} ${track.artist} ${track.album}`);
      return terms.some((term) => haystack.includes(term));
    });
    if (textMatches.length > 0) pool = textMatches;
  }
  const moodFiltered = input.mood ? pool.filter((track) => matchesMood(track, input.mood)) : pool;
  if (moodFiltered.length > 0) pool = moodFiltered;
  if (input.language && input.language !== "any") {
    const langFiltered = pool.filter((track) => matchesLanguage(track, input.language));
    if (langFiltered.length > 0) pool = langFiltered;
  }
  return dedupeTracks(pool, input.count);
}

async function likedTracksFromIds(ids: Set<string>): Promise<Track[]> {
  // Liked Songs are stored locally and synced; read the same localStorage list
  // the app uses, falling back to an empty pool.
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem("likedSongs") || window.localStorage.getItem("shubhu_liked_songs");
    const parsed = raw ? (JSON.parse(raw) as Track[]) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((track) => track && ids.has(track.id));
  } catch {
    return [];
  }
}

async function resolvePlayTracks(
  intent:
    | Extract<AssistantIntent, { action: "play_query" }>
    | Extract<AssistantIntent, { action: "play_downloaded" }>
    | Extract<AssistantIntent, { action: "play_taste" }>
    | Extract<AssistantIntent, { action: "play_unheard" }>
    | Extract<AssistantIntent, { action: "play_similar" }>,
  services: AssistantPlayerServices,
): Promise<Track[]> {
  switch (intent.action) {
    case "play_query":
      return searchForRequest({
        query: intent.query,
        artist: intent.artist,
        mood: intent.mood,
        language: intent.language,
        count: intent.count ?? DEFAULT_COUNT,
      });
    case "play_downloaded":
      return filterDownloaded(services.downloadRecords, {
        query: intent.query,
        mood: intent.mood,
        language: intent.language,
        count: intent.count ?? DEFAULT_COUNT,
      });
    case "play_taste": {
      const count = intent.count ?? DEFAULT_COUNT;
      let picks = await fetchRecommendations(services.user?.id, "for-you", count);
      if (picks.length < Math.min(count, 6)) {
        picks = [...picks, ...(await fetchRecommendations(services.user?.id, "recommended", count))];
      }
      if (picks.length === 0) {
        const liked = await likedTracksFromIds(services.likedSongIds);
        picks = [...liked, ...downloadedAsTracks(services.downloadRecords), ...readRecentlyPlayed()];
      }
      if (picks.length === 0) picks = await searchCatalog("Bollywood hits", count);
      return dedupeTracks(picks, count);
    }
    case "play_unheard": {
      const count = intent.count ?? DEFAULT_COUNT;
      const recent = readRecentlyPlayed();
      const recentIds = new Set(recent.flatMap((track) => [track.id, track.youtubeId].filter(Boolean) as string[]));
      let pool = await fetchRecommendations(services.user?.id, "for-you", count * 2);
      if (pool.length < count) {
        pool = [...pool, ...(await fetchRecommendations(services.user?.id, "recommended", count * 2))];
      }
      let fresh = dedupeTracks(pool.filter((track) => !recentIds.has(track.id) && !(track.youtubeId && recentIds.has(track.youtubeId))), count);
      if (fresh.length < Math.min(count, 5)) {
        const searched = await searchCatalog("new Hindi songs", count);
        fresh = dedupeTracks([...fresh, ...searched], count);
      }
      if (fresh.length === 0) fresh = dedupeTracks(pool, count);
      return fresh;
    }
    case "play_similar": {
      const count = intent.count ?? DEFAULT_COUNT;
      const seed = services.currentTrack;
      if (!seed) return [];
      let picks = await fetchRecommendations(services.user?.id, "queue", count, seed);
      if (picks.length === 0) {
        picks = await searchCatalog(`${seed.title} ${seed.artist} songs`, count);
      }
      const seedKeys = new Set([seed.id, seed.youtubeId].filter(Boolean) as string[]);
      return dedupeTracks(picks.filter((track) => !seedKeys.has(track.id)), count);
    }
    default:
      return [];
  }
}

async function buildPlaylistTracks(
  intent: Extract<AssistantIntent, { action: "create_playlist" }>,
  services: AssistantPlayerServices,
): Promise<Track[]> {
  const count = Math.min(intent.count ?? DEFAULT_COUNT, 50);
  switch (intent.source) {
    case "taste": {
      const picks = await resolvePlayTracks({ action: "play_taste", count }, services);
      return picks;
    }
    case "history": {
      const recent = readRecentlyPlayed();
      const liked = await likedTracksFromIds(services.likedSongIds);
      const pool = dedupeTracks([...recent, ...liked], count * 2);
      const usable = pool.filter((track) => matchesLanguage(track, intent.language) && matchesMood(track, intent.mood));
      if (usable.length > 0) return dedupeTracks(usable, count);
      return resolvePlayTracks({ action: "play_taste", count }, services);
    }
    case "favorites": {
      const liked = dedupeTracks(await likedTracksFromIds(services.likedSongIds), count * 2);
      const filtered = liked.filter((track) => matchesMood(track, intent.mood) && matchesLanguage(track, intent.language));
      if (filtered.length > 0) return dedupeTracks(filtered, count);
      return searchForRequest({ query: intent.query, artist: intent.artist, mood: intent.mood, language: intent.language, count });
    }
    case "similar":
      return resolvePlayTracks({ action: "play_similar", count }, services);
    case "favorite-similar": {
      const liked = dedupeTracks(await likedTracksFromIds(services.likedSongIds), 6);
      const collected: Track[] = [];
      for (const seed of liked.slice(0, 3)) {
        const picks = await fetchRecommendations(services.user?.id, "queue", 10, seed);
        collected.push(...picks);
        if (collected.length >= count) break;
      }
      if (collected.length > 0) return dedupeTracks(collected, count);
      const recent = readRecentlyPlayed()[0];
      if (recent) return resolvePlayTracks({ action: "play_similar", count }, { ...services, currentTrack: recent });
      return resolvePlayTracks({ action: "play_taste", count }, services);
    }
    case "downloaded":
      return filterDownloaded(services.downloadRecords, {
        query: intent.query,
        mood: intent.mood,
        language: intent.language,
        count,
      });
    case "search":
    default:
      if (!intent.query && !intent.artist && !intent.mood && !intent.language) {
        return resolvePlayTracks({ action: "play_taste", count }, services);
      }
      return searchForRequest({
        query: intent.query,
        artist: intent.artist,
        mood: intent.mood,
        language: intent.language,
        count,
      });
  }
}

export async function executeAssistantIntent(
  intent: AssistantIntent,
  services: AssistantPlayerServices,
): Promise<AssistantExecutionResult> {
  switch (intent.action) {
    case "playback": {
      switch (intent.command) {
        case "next":
          services.nextTrack();
          return { reply: "Playing the next song.", kind: "text" };
        case "previous":
          services.prevTrack();
          return { reply: "Playing the previous song.", kind: "text" };
        case "pause":
          if (services.isPlaying) {
            services.togglePlay();
            return { reply: "Music paused.", kind: "text" };
          }
          return { reply: "Music is already paused.", kind: "text" };
        case "resume":
          if (!services.currentTrack) return { reply: "Nothing is loaded. Ask me to play a song first.", kind: "text" };
          if (!services.isPlaying) services.togglePlay();
          return { reply: "Music resumed.", kind: "text" };
        case "shuffle":
          services.toggleShuffle();
          return { reply: "Shuffle toggled.", kind: "text" };
        default:
          return { reply: "I could not understand that playback command.", kind: "text" };
      }
    }
    case "like_current": {
      if (!services.currentTrack) return { reply: "No song is playing right now.", kind: "text" };
      if (services.likedSongIds.has(services.currentTrack.id)) {
        return { reply: `"${services.currentTrack.title}" is already in Liked Songs.`, kind: "text" };
      }
      await services.toggleLike(services.currentTrack);
      return { reply: `Liked "${services.currentTrack.title}".`, kind: "text" };
    }
    case "delete_playlist": {
      const target = services.playlists.find(
        (playlist) => normalize(playlist.name) === normalize(intent.playlistName),
      ) ?? services.playlists.find((playlist) => normalize(playlist.name).includes(normalize(intent.playlistName)));
      if (!target) return { reply: `I could not find a playlist named "${intent.playlistName}".`, kind: "text" };
      return {
        reply: `Delete playlist "${target.name}"? This cannot be undone.`,
        kind: "confirm-delete",
        deletePlaylistId: target.id,
        deletePlaylistName: target.name,
      };
    }
    case "create_playlist": {
      const tracks = await buildPlaylistTracks(intent, services);
      if (tracks.length === 0) {
        return { reply: "I could not find tracks for that playlist.", kind: "text" };
      }
      return {
        reply: `I made "${intent.name}" with ${tracks.length} songs. Play it now or save it to your Library.`,
        kind: "playlist",
        playlist: { name: intent.name, tracks },
        tracks,
      };
    }
    case "play_query":
    case "play_downloaded":
    case "play_taste":
    case "play_unheard":
    case "play_similar": {
      const tracks = await resolvePlayTracks(intent, services);
      if (tracks.length === 0) {
        const reply =
          intent.action === "play_downloaded"
            ? "No downloaded songs match that request."
            : intent.action === "play_similar"
              ? "Start a song first, then ask for similar songs."
              : "I could not find songs for that request.";
        return { reply, kind: "text" };
      }
      await services.playTrack(tracks[0], tracks, { appendSimilar: false });
      const label =
        intent.action === "play_query" ? intent.query :
        intent.action === "play_downloaded" ? "downloaded songs" :
        intent.action === "play_similar" ? "songs similar to this one" :
        intent.action === "play_taste" ? "your listening taste" : "songs you haven't heard recently";
      return {
        reply: `Playing ${tracks.length} song${tracks.length === 1 ? "" : "s"} for ${label}.`,
        kind: "played",
        tracks,
      };
    }
    case "unknown":
    default:
      return {
        reply: intent.reply || "I can play songs, make playlists and control playback. Try: \"Play downloaded chill songs\".",
        kind: "text",
      };
  }
}

/** Saves a generated playlist preview through the existing Library system. */
export async function saveGeneratedPlaylist(
  preview: AssistantPlaylistPreview,
  services: Pick<AssistantPlayerServices, "createPlaylist" | "addToPlaylist" | "refreshLibrary">,
): Promise<{ ok: boolean; playlistId?: string; added: number; error?: string }> {
  try {
    const playlistId = await services.createPlaylist(preview.name, "Made with Shubhu AI Assistant");
    if (!playlistId) return { ok: false, added: 0, error: "Could not create the playlist. Sign in or try again." };
    let added = 0;
    for (const track of preview.tracks) {
      try {
        await services.addToPlaylist(playlistId, track);
        added += 1;
      } catch {
        // A failed single track must not lose the rest of the playlist.
      }
    }
    try {
      await services.refreshLibrary();
    } catch {
      // Library refresh will catch up later.
    }
    return { ok: true, playlistId, added };
  } catch {
    return { ok: false, added: 0, error: "Could not save the playlist." };
  }
}

export async function confirmDeleteAssistantPlaylist(
  playlistId: string,
  services: Pick<AssistantPlayerServices, "deletePlaylist" | "refreshLibrary">,
): Promise<boolean> {
  try {
    await services.deletePlaylist(playlistId);
    await services.refreshLibrary().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Local-only intent guess used offline for downloaded-song requests. */
export function parseOfflineIntent(message: string): AssistantIntent | null {
  const text = normalize(message);
  const hasDownloaded = /\b(downloaded|download|offline)\b/.test(text);
  if (!hasDownloaded) return null;
  const mood: AssistantMood | undefined =
    /chill|lofi|relax/.test(text) ? "chill" :
    /romantic|love|pyar/.test(text) ? "romantic" :
    /gym|workout|energy|energetic/.test(text) ? "gym" :
    /sad|dukhi/.test(text) ? "sad" :
    /party|dance/.test(text) ? "party" :
    /focus|study/.test(text) ? "focus" : undefined;
  const language: AssistantLanguage | undefined =
    /bollywood|hindi/.test(text) ? "bollywood" :
    /punjabi/.test(text) ? "punjabi" :
    /english/.test(text) ? "english" : undefined;
  return {
    action: "play_downloaded",
    ...(mood ? { mood } : {}),
    ...(language ? { language } : {}),
  };
}
