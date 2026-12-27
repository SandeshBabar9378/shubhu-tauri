import { NextRequest, NextResponse } from "next/server";
import { rethrowPrerenderSignal, resolveUserId } from "@/lib/auth";
import { getDefaultArtworkFallbackUrl } from "@/lib/artwork";
import { CURATED_TRACKS } from "@/lib/musicProvider";
import type { Track } from "@/lib/types";
import { isValidVideoId } from "@/lib/videoId";
import { isDownloadTestTrackId } from "@/lib/testDownloadProvider";
import { LIMITS, QUEUE_SLOTS, REFILL, REFRESH, SELECTION } from "@/lib/recommender/config";
import { buildProfile } from "@/lib/recommender/profile";
import { affinityLong, queueScore } from "@/lib/recommender/score";
import { isPlayableFeature } from "@/lib/recommender/similar";
import { rankCandidates } from "@/lib/recommender/diversity";
import { fetchRadioTracks } from "@/lib/recommender/radio";
import { filterJunk, isJunkItem } from "@/lib/recommender/junkFilter";
import { selectQueueSlots, shiftWeight } from "@/lib/recommender/queueSlots";
import { searchSeedTracks, type SeedSearchTrack } from "@/lib/recommender/seedSearch";
import {
  coListenLookup,
  countSignalsSince,
  ensureUserProfile,
  loadAlbumStats,
  loadArtistStats,
  loadCoListenMap,
  loadFeatures,
  loadLikedFeatures,
  loadMostPlayed,
  loadNegativeEvidence,
  loadPlayedInLast,
  loadSlate,
  loadSongStats,
  markRecommended,
  parseLongTerm,
  parseMood,
  saveSlate,
  saveUserProfile,
  toFeature,
  upsertFeatures,
} from "@/lib/recommender/store";
import type { BuiltProfile } from "@/lib/recommender/profile";
import type { TrackFeature } from "@/lib/recommender/types";

const DAY_MS = 86_400_000;
const QUEUE_SEED_COUNT = 3;
const RADIO_LIMIT = 25;

type Section = "recommended" | "queue" | "most" | "for-you";

/** Bundled download-test fixtures never appear in recommendations. */
function isTestFeature(feature: TrackFeature | null | undefined): boolean {
  if (!feature) return false;
  return isDownloadTestTrackId(feature.songId) || isDownloadTestTrackId(feature.youtubeId);
}

function isTestTrack(track: Track | null | undefined): boolean {
  if (!track) return false;
  return isDownloadTestTrackId(track.id) || isDownloadTestTrackId(track.youtubeId);
}

function featureToTrack(feature: TrackFeature): Track {
  const youtubeId = isValidVideoId(feature.youtubeId) ? feature.youtubeId : undefined;
  const track: Track = {
    id: feature.songId,
    title: feature.title || "Unknown track",
    artist: feature.artist || "Unknown Artist",
    album: feature.album || "",
    coverUrl: feature.coverUrl || getDefaultArtworkFallbackUrl(),
    duration: feature.duration > 0 ? feature.duration : 180,
    youtubeId,
  };
  if (feature.genre) track.genre = feature.genre;
  if (feature.language) track.language = feature.language;
  return track;
}

function curatedFeatures(): TrackFeature[] {
  return CURATED_TRACKS.map(toFeature).filter(isPlayableFeature);
}

function normalizeTag(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** Drops junk and duplicate identities (catalog id or YouTube id). */
function dedupeFeatures(features: (TrackFeature | null | undefined)[]): TrackFeature[] {
  const seen = new Set<string>();
  const out: TrackFeature[] = [];
  for (const feature of features) {
    if (!isPlayableFeature(feature) || isTestFeature(feature)) continue;
    if (seen.has(feature.songId)) continue;
    if (feature.youtubeId && seen.has(feature.youtubeId)) continue;
    seen.add(feature.songId);
    if (feature.youtubeId) seen.add(feature.youtubeId);
    out.push(feature);
  }
  return out;
}

/**
 * The seed's cluster = the seed itself plus anything sharing its artist or
 * genre. Recent plays inside this cluster do not count toward a profile shift.
 */
function seedClusterIds(seed: TrackFeature | null, pool: Iterable<TrackFeature>): Set<string> {
  const ids = new Set<string>();
  if (!seed) return ids;
  const seedArtist = seed.artistKey;
  const seedGenre = normalizeTag(seed.genre);

  const add = (feature: TrackFeature) => {
    ids.add(feature.songId);
    if (feature.youtubeId) ids.add(feature.youtubeId);
  };
  add(seed);
  for (const feature of pool) {
    const sameArtist = Boolean(seedArtist && feature.artistKey === seedArtist);
    const sameGenre = Boolean(seedGenre && normalizeTag(feature.genre) === seedGenre);
    if (sameArtist || sameGenre) add(feature);
  }
  return ids;
}

/** The listener's strongest long-term artists; never used to bridge. */
function topArtistKeys(profile: BuiltProfile, count = 5): Set<string> {
  return new Set(
    [...profile.longTermArtists.entries()]
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, count)
      .map(([key]) => key),
  );
}

function staticPayload(section: Section, limit: number, seedVideoId: string) {
  const pool = curatedFeatures();
  if (section === "queue") {
    const queueSeeds = filterJunk(pool)
      .filter((feature) => feature.songId !== seedVideoId && feature.youtubeId !== seedVideoId)
      .slice(0, limit)
      .map((feature) => ({ ...featureToTrack(feature), queueSource: "fallback" as const }));
    return { recommended: [] as Track[], queueSeeds, tracks: [] as Track[] };
  }
  return {
    recommended: pool.slice(0, limit).map(featureToTrack),
    queueSeeds: [] as Track[],
    tracks: pool.slice(0, limit).map(featureToTrack),
  };
}

function debugPayload(value: Record<string, unknown>): Record<string, unknown> | undefined {
  if (process.env.NODE_ENV === "production") return undefined;
  return value;
}

/** Keeps the richest metadata when the same song arrives from several sources. */
function mergeFeature(existing: TrackFeature, incoming: TrackFeature): TrackFeature {
  return {
    ...existing,
    youtubeId: existing.youtubeId ?? incoming.youtubeId,
    title: existing.title || incoming.title,
    artist: existing.artist || incoming.artist,
    artistKey: existing.artistKey || incoming.artistKey,
    album: existing.album || incoming.album,
    albumKey: existing.albumKey || incoming.albumKey,
    coverUrl: existing.coverUrl || incoming.coverUrl,
    genre: existing.genre ?? incoming.genre,
    language: existing.language ?? incoming.language,
    duration: existing.duration > 0 ? existing.duration : incoming.duration,
  };
}

/** True for failures that mean the database itself is unavailable/broken. */
function isDatabaseError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return false;
  return code.startsWith("42") || code.startsWith("57") || ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EPIPE"].includes(code);
}

/** Filters a scored list down to diverse, playable queue additions. */
function pickDiverse<T extends { feature: TrackFeature }>(rows: T[], limit: number): T[] {
  const picked: T[] = [];
  const perArtist = new Map<string, number>();
  for (const row of rows) {
    if (picked.length >= limit) break;
    const artist = row.feature.artistKey;
    if (artist) {
      const used = perArtist.get(artist) ?? 0;
      if (used >= LIMITS.queuePerArtist) continue;
      perArtist.set(artist, used + 1);
    }
    picked.push(row);
  }
  return picked;
}

export async function GET(req: NextRequest) {
  // Touch request data before any try block (see rethrowPrerenderSignal).
  const params = new URL(req.url).searchParams;
  const claimedId = params.get("userId");
  const rawSection = params.get("section");
  const section: Section =
    rawSection === "queue" ? "queue" : rawSection === "most" ? "most" : rawSection === "for-you" ? "for-you" : "recommended";
  const rawLimit = Number(params.get("limit"));
  const mode = params.get("mode") === "low" ? "low" : "high";
  const maxLimit = mode === "low" ? Math.min(12, LIMITS.max) : LIMITS.max;
  const defaultLimit = section === "queue" ? LIMITS.queueDefault : LIMITS.default;
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : defaultLimit),
  );
  const seedVideoId = (params.get("seedVideoId") ?? "").trim();
  const sessionId = (params.get("session") ?? "").slice(0, 64) || null;
  const queueIds = (params.get("queueIds") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(isValidVideoId)
    .slice(0, 50);

  const fallback = () => NextResponse.json(staticPayload(section, limit, seedVideoId));

  try {
    const userId = await resolveUserId(req, claimedId);
    if (!userId) return fallback();

    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const profileRow = await ensureUserProfile(userId);

    // ── "Your Most Played" is real play counts, never localStorage ──────────
    if (section === "most") {
      const featureList = await loadMostPlayed(userId, limit);
      const tracks = featureList
        .filter((feature) => isPlayableFeature(feature) && !isTestFeature(feature))
        .map(featureToTrack);
      // No invented "most played": an empty list lets Home use its recents
      // fallback instead of presenting curated songs as personal history.
      return NextResponse.json({
        recommended: [] as Track[],
        queueSeeds: [] as Track[],
        tracks,
      });
    }

    // Home's "for-you" slate is cached per account per day, so all devices
    // and every refresh show the same picks.
    if (section === "for-you") {
      try {
        const slate = await loadSlate(userId, "for-you");
        if (slate && slate.built_day === today) {
          const cached = JSON.parse(slate.payload) as { tracks?: Track[] };
          const cachedTracks = (Array.isArray(cached.tracks) ? cached.tracks : []).filter(
            (track) => !isTestTrack(track),
          );
          if (cachedTracks.length > 0) {
            return NextResponse.json({
              recommended: [] as Track[],
              queueSeeds: [] as Track[],
              tracks: cachedTracks,
            });
          }
        }
      } catch {
        /* corrupt or unavailable cache falls through to a rebuild */
      }
    }

    const [stats, artistStats, albumStats, likedFeatures] = await Promise.all([
      loadSongStats(userId),
      loadArtistStats(userId),
      loadAlbumStats(userId),
      loadLikedFeatures(userId),
    ]);
    const mood = parseMood(profileRow.mood_json);
    const longTerm = parseLongTerm(profileRow.long_term_json);
    const profile = buildProfile({
      songs: stats,
      artists: artistStats,
      albums: albumStats,
      mood,
      longTerm,
      longTermCount: profileRow.long_term_count ?? 0,
      now,
    });
    const statsMap = new Map(stats.map((row) => [row.songId, row]));

    // ── Section cache: Home must not reshuffle on every render ──────────────
    if (section === "recommended") {
      const slate = await loadSlate(userId, section);
      let sessionStartedAt = profileRow.session_started_at;
      if (profileRow.session_id !== sessionId || sessionStartedAt === null) {
        sessionStartedAt = now;
        await saveUserProfile(userId, { sessionId, sessionStartedAt: now });
      }

      if (slate && sessionId !== null) {
        const sameSession = slate.session_id === sessionId;
        const sessionExpired = now - sessionStartedAt > REFRESH.sessionMinutes * 60_000;
        const dayChanged = slate.built_day !== today;
        // Qualified signals = closed plays / explicit feedback, and they must
        // span at least two distinct tracks. Three events from one song cannot
        // reshuffle the whole Home page.
        const signals = await countSignalsSince(userId, slate.built_at);
        const signalsMoved =
          signals.count >= REFRESH.signalDelta && signals.tracks >= REFRESH.signalDistinctTracks;
        if (sameSession && !sessionExpired && !dayChanged && !signalsMoved) {
          try {
            const cached = JSON.parse(slate.payload) as { recommended?: Track[] };
            const cachedTracks = (Array.isArray(cached.recommended) ? cached.recommended : []).filter(
              (track) => !isTestTrack(track),
            );
            if (cachedTracks.length > 0) {
              const cachedDebug = debugPayload({ cached: true, stage: profile.stage });
              return NextResponse.json({
                recommended: cachedTracks,
                queueSeeds: [],
                ...(cachedDebug ? { debug: cachedDebug } : {}),
              });
            }
          } catch {
            /* corrupt cache falls through to a rebuild */
          }
        }
      }
    }

    // ── Candidate pool ─────────────────────────────────────────────────────
    const [negatives, coListenMap, playedInLast3] = await Promise.all([
      loadNegativeEvidence(userId, REFRESH.negativeWindowDays),
      loadCoListenMap(userId, 60),
      loadPlayedInLast(userId, 3),
    ]);
    const coListen = coListenLookup(coListenMap);

    const featureMap = new Map<string, TrackFeature>();
    const videoOwner = new Map<string, string>();
    const addFeature = (feature: TrackFeature | null | undefined) => {
      if (!isPlayableFeature(feature) || isTestFeature(feature)) return;
      const videoId = feature.youtubeId;
      const ownerId = videoId ? videoOwner.get(videoId) : undefined;
      if (videoId && ownerId && ownerId !== feature.songId) {
        // Same recording, different catalog id. Prefer the identity that has
        // real stats so personalisation is not split in two.
        const owner = featureMap.get(ownerId);
        const incomingHasStats = statsMap.has(feature.songId);
        const ownerHasStats = statsMap.has(ownerId);
        if (incomingHasStats && !ownerHasStats) {
          featureMap.delete(ownerId);
          featureMap.set(feature.songId, mergeFeature(feature, owner ?? feature));
          videoOwner.set(videoId, feature.songId);
        } else if (owner) {
          featureMap.set(ownerId, mergeFeature(owner, feature));
        }
        return;
      }
      const existing = featureMap.get(feature.songId);
      featureMap.set(feature.songId, existing ? mergeFeature(existing, feature) : feature);
      if (videoId) videoOwner.set(videoId, feature.songId);
    };

    for (const feature of curatedFeatures()) addFeature(feature);
    for (const feature of likedFeatures) {
      if (!isTestFeature(feature)) addFeature(feature);
    }

    const knownIds = [...new Set([...stats.map((row) => row.songId), ...likedFeatures.map((f) => f.songId)])]
      .slice(0, SELECTION.candidateCap);
    if (knownIds.length > 0) {
      const stored = await loadFeatures(knownIds);
      for (const feature of stored.values()) addFeature(feature);
    }

    // ── Smart Queue: seed-first slots (1-5 seed, 6-10 bridge, 11+ profile) ──
    if (section === "queue") {
      const seedTitle = (params.get("seedTitle") ?? "").trim();
      const seedArtist = (params.get("seedArtist") ?? "").trim();
      const seedGenre = (params.get("seedGenre") ?? "").trim();
      const seedLanguage = (params.get("seedLanguage") ?? "").trim();

      const seedHint = toFeature({
        id: seedVideoId || "seed",
        youtubeId: isValidVideoId(seedVideoId) ? seedVideoId : undefined,
        title: seedTitle,
        artist: seedArtist,
        album: "",
        coverUrl: "",
        duration: 0,
        genre: seedGenre || undefined,
        language: seedLanguage || undefined,
      });

      let seedFeature: TrackFeature | null = null;
      if (seedVideoId) {
        const owned = featureMap.get(videoOwner.get(seedVideoId) ?? "");
        const found =
          owned ??
          [...featureMap.values()].find((feature) => feature.youtubeId === seedVideoId) ??
          null;
        seedFeature = found ? mergeFeature(seedHint, found) : seedHint;
      }

      const curatedKeys = new Set<string>();
      for (const feature of curatedFeatures()) {
        curatedKeys.add(feature.songId);
        if (feature.youtubeId) curatedKeys.add(feature.youtubeId);
      }
      const isCurated = (feature: TrackFeature): boolean =>
        curatedKeys.has(feature.songId) ||
        Boolean(feature.youtubeId && curatedKeys.has(feature.youtubeId));

      const queueSet = new Set(queueIds);
      const isQueued = (feature: TrackFeature): boolean =>
        queueSet.has(feature.songId) ||
        Boolean(feature.youtubeId && queueSet.has(feature.youtubeId));
      const isSeedFeature = (feature: TrackFeature): boolean => {
        if (feature.songId === seedVideoId) return true;
        if (feature.youtubeId && feature.youtubeId === seedVideoId) return true;
        if (!seedFeature) return false;
        if (feature.songId === seedFeature.songId) return true;
        return Boolean(seedFeature.youtubeId && feature.youtubeId === seedFeature.youtubeId);
      };

      const lastThree = new Set(playedInLast3);
      const seedVideo = isValidVideoId(seedVideoId) ? seedVideoId : null;

      // Profile tail re-rank only. Seed (1-5) and bridge (6-10) are never
      // rebuilt here; the gate counts only plays outside the seed cluster.
      if (params.get("refill") === "1") {
        const recentIds = (params.get("recent") ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean)
          .slice(0, REFILL.weights.length);
        const cluster = seedClusterIds(seedFeature, featureMap.values());
        const weight = shiftWeight(recentIds, cluster);
        if (weight < REFILL.shiftMin) {
          const debug = debugPayload({ refill: true, weight, shifted: false, stage: profile.stage });
          return NextResponse.json({
            recommended: [] as Track[],
            queueSeeds: [] as Track[],
            refreshProfile: false,
            ...(debug ? { debug } : {}),
          });
        }

        const scored = [...featureMap.values()]
          .filter(
            (feature) =>
              !isCurated(feature) &&
              !isSeedFeature(feature) &&
              !isQueued(feature) &&
              !isJunkItem(feature),
          )
          .map((feature) => ({
            feature,
            score: queueScore({
              stats: statsMap.get(feature.songId) ?? null,
              feature,
              profile,
              seed: seedFeature,
              coListen: coListen(seedFeature?.songId ?? "", feature.songId),
              inQueue: false,
              playedInLast3: lastThree.has(feature.songId),
              now,
            }),
          }))
          .filter((row) => row.score > 0)
          .sort((a, b) => b.score - a.score || a.feature.songId.localeCompare(b.feature.songId));

        const profilePicks = pickDiverse(scored, limit);
        const queueSeeds = profilePicks.map((row) => ({
          ...featureToTrack(row.feature),
          queueSource: "profile" as const,
        }));
        const debug = debugPayload({
          refill: true,
          weight,
          shifted: true,
          stage: profile.stage,
          profile: queueSeeds.length,
        });
        return NextResponse.json({
          recommended: [] as Track[],
          queueSeeds,
          refreshProfile: true,
          ...(debug ? { debug } : {}),
        });
      }

      // Initial build: live InnerTube search (artist + genre) fills slots 1-5.
      // The song radio is only needed here, after the refill gate has returned.
      const radioFeatures = seedVideo
        ? filterJunk(await fetchRadioTracks(seedVideo, RADIO_LIMIT).catch(() => []))
            .filter((track) => track.videoId !== seedVideo)
            .map((track) =>
              toFeature({
                id: track.videoId,
                youtubeId: track.videoId,
                title: track.title,
                artist: track.artist,
                album: track.album,
                coverUrl: track.thumbnail,
                duration: track.duration,
              }),
            )
            .filter(isPlayableFeature)
        : [];
      for (const feature of radioFeatures) addFeature(feature);

      const search = await searchSeedTracks(
        { artist: seedFeature?.artist ?? seedArtist, genre: seedFeature?.genre ?? seedGenre },
        12,
      ).catch(() => ({
        artistTracks: [] as SeedSearchTrack[],
        genreTracks: [] as SeedSearchTrack[],
      }));

      const genreTag = seedFeature?.genre ?? (seedGenre || null);
      const toSearchFeature = (track: SeedSearchTrack, fallbackGenre: string | null): TrackFeature =>
        toFeature({
          id: track.videoId,
          youtubeId: track.videoId,
          title: track.title,
          artist: track.artist,
          album: track.album,
          coverUrl: track.thumbnail,
          duration: track.duration,
          genre: (track.genre ?? fallbackGenre) || undefined,
        });

      const artistFeatures = search.artistTracks.map((track) => toSearchFeature(track, null));
      const genreFeatures = search.genreTracks.map((track) => toSearchFeature(track, genreTag));
      const searchFeatures = dedupeFeatures([...artistFeatures, ...genreFeatures]);
      for (const feature of searchFeatures) addFeature(feature);
      if (searchFeatures.length > 0) {
        await upsertFeatures(searchFeatures, "search").catch((err) => {
          console.error("[api/recommend] seed feature upsert failed:", err);
        });
      }

      // Seed slots: radio of the current song, then artist, then genre search.
      const seedCandidates = dedupeFeatures([...radioFeatures, ...artistFeatures, ...genreFeatures]);
      // Bridge: genre-tagged search results first (so an unknown genre can still
      // fill), then other non-curated candidates. Curated is last fallback only.
      const bridgeCandidates = dedupeFeatures([
        ...genreFeatures,
        ...artistFeatures,
        ...radioFeatures,
        ...[...featureMap.values()].filter((feature) => !isCurated(feature)),
      ]);

      const profileScored = [...featureMap.values()]
        .filter(
          (feature) =>
            !isCurated(feature) &&
            !isSeedFeature(feature) &&
            !isQueued(feature) &&
            !isJunkItem(feature),
        )
        .map((feature) => ({
          feature,
          score: queueScore({
            stats: statsMap.get(feature.songId) ?? null,
            feature,
            profile,
            seed: seedFeature,
            coListen: coListen(seedFeature?.songId ?? "", feature.songId),
            inQueue: false,
            playedInLast3: lastThree.has(feature.songId),
            now,
          }),
        }))
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score || a.feature.songId.localeCompare(b.feature.songId));
      const profileCandidates = profileScored.map((row) => row.feature);

      const picks = selectQueueSlots({
        seed: seedFeature,
        seedCandidates,
        bridgeCandidates,
        profileCandidates,
        topTasteArtistKeys: topArtistKeys(profile),
        seedSlots: QUEUE_SLOTS.SEED_SLOTS,
        bridgeSlots: QUEUE_SLOTS.BRIDGE_SLOTS,
        totalLimit: limit,
      });
      const queueSeeds = picks.map((pick) => ({
        ...featureToTrack(pick.feature),
        queueSource: pick.source,
      }));

      if (queueSeeds.length === 0) return fallback();

      const debug = debugPayload({
        refill: false,
        stage: profile.stage,
        seed: seedFeature?.songId ?? null,
        slots: {
          seed: picks.filter((pick) => pick.source === "seed").length,
          bridge: picks.filter((pick) => pick.source === "bridge").length,
          profile: picks.filter((pick) => pick.source === "profile").length,
        },
      });
      return NextResponse.json({
        recommended: [] as Track[],
        queueSeeds,
        ...(debug ? { debug } : {}),
      });
    }

    // Seeds use the catalog identity but must resolve to a playable video id.
    const seeds = [...stats]
      .filter((row) => row.plays > 0 && !isDownloadTestTrackId(row.songId))
      .map((row) => {
        const videoId =
          featureMap.get(row.songId)?.youtubeId ??
          (isValidVideoId(row.songId) ? row.songId : null);
        return {
          videoId,
          songId: row.songId,
          weight: affinityLong(row, now) + (profile.mood.get(row.songId) ?? 0),
        };
      })
      .filter((row): row is { videoId: string; songId: string; weight: number } =>
        Boolean(row.videoId && isValidVideoId(row.videoId)),
      )
      .sort((a, b) => b.weight - a.weight)
      .slice(0, QUEUE_SEED_COUNT);

    // No play history yet? Likes are still a real, personal signal and make a
    // far better radio seed than a generic chart track.
    if (seeds.length < QUEUE_SEED_COUNT) {
      for (const feature of likedFeatures) {
        if (seeds.length >= QUEUE_SEED_COUNT) break;
        if (isTestFeature(feature)) continue;
        if (!feature.youtubeId || !isValidVideoId(feature.youtubeId)) continue;
        if (seeds.some((seed) => seed.videoId === feature.youtubeId)) continue;
        seeds.push({ videoId: feature.youtubeId, songId: feature.songId, weight: 0 });
      }
    }

    const radioSeed = isValidVideoId(seedVideoId) ? seedVideoId : seeds[0]?.videoId;
    const radioSeeds = [...new Set([radioSeed, ...seeds.map((row) => row.videoId)].filter((id): id is string => Boolean(id)))]
      .slice(0, QUEUE_SEED_COUNT);

    const radioPages = await Promise.all(radioSeeds.map((id) => fetchRadioTracks(id, RADIO_LIMIT)));
    const radioFeatures = radioPages.flat().map((track) =>
      toFeature({
        id: track.videoId,
        title: track.title,
        artist: track.artist,
        album: track.album,
        coverUrl: track.thumbnail,
        duration: track.duration,
        youtubeId: track.videoId,
      }),
    );
    for (const feature of radioFeatures) addFeature(feature);

    if (radioFeatures.length > 0) {
      await upsertFeatures(radioFeatures, "radio").catch((err) => {
        console.error("[api/recommend] feature upsert failed:", err);
      });
    }

    const candidates = [...featureMap.values()].slice(0, SELECTION.candidateCap);
    const seedFeature =
      (radioSeed ? featureMap.get(videoOwner.get(radioSeed) ?? "") ?? null : null) ??
      (radioSeed
        ? {
            songId: videoOwner.get(radioSeed) ?? radioSeed,
            youtubeId: radioSeed,
            title: "",
            artist: "",
            artistKey: "",
            album: "",
            albumKey: "",
            coverUrl: "",
            genre: null,
            language: null,
            duration: 0,
          }
        : null);

    // ── Recommended / for-you slate ────────────────────────────────────────
    const excluded = (songId: string): boolean => {
      if (isDownloadTestTrackId(songId)) return true;
      const row = statsMap.get(songId);
      if (!row || row.plays > 0) return false;
      if (row.timesRecommended < REFRESH.exclusionRecommendations) return false;
      if (row.lastRecommendedAt === null) return false;
      return now - row.lastRecommendedAt < REFRESH.exclusionDays * DAY_MS;
    };

    // "for-you" deliberately ignores the current seed so it reflects overall
    // taste; "recommended" leans on the strongest recent track.
    const rankSeed: TrackFeature | null = section === "for-you" ? null : seedFeature;
    const rankLimit = section === "for-you" ? Math.min(limit, 12) : limit;

    const { picks, buckets } = rankCandidates({
      candidates: candidates.map((feature) => ({
        feature,
        stats: statsMap.get(feature.songId) ?? null,
        negative: negatives.get(feature.songId) ?? { fastSkips: 0, completions: 0 },
      })),
      profile: profile as BuiltProfile,
      seed: rankSeed,
      now,
      limit: rankLimit,
      coListen,
      exclude: excluded,
    });

    const tracks = picks.map((pick) => featureToTrack(pick.feature));
    if (tracks.length === 0) return fallback();

    if (section === "for-you") {
      await saveSlate(
        userId,
        "for-you",
        JSON.stringify({ tracks }),
        profileRow.signal_version ?? 0,
        now,
        null,
        today,
      ).catch((err) => {
        console.error("[api/recommend] for-you slate save failed:", err);
      });
      const debug = debugPayload({
        stage: profile.stage,
        plays: profile.plays,
        candidates: candidates.length,
        buckets,
      });
      return NextResponse.json({
        recommended: [] as Track[],
        queueSeeds: [] as Track[],
        tracks,
        ...(debug ? { debug } : {}),
      });
    }

    await markRecommended(userId, picks.map((pick) => pick.feature.songId), now).catch((err) => {
      console.error("[api/recommend] markRecommended failed:", err);
    });
    await saveSlate(
      userId,
      "recommended",
      JSON.stringify({ recommended: tracks }),
      profileRow.signal_version ?? 0,
      now,
      sessionId,
      today,
    ).catch((err) => {
      console.error("[api/recommend] slate save failed:", err);
    });

    const debug = debugPayload({
      stage: profile.stage,
      plays: profile.plays,
      candidates: candidates.length,
      radioSeeds,
      buckets,
      cached: false,
    });

    return NextResponse.json({
      recommended: tracks,
      queueSeeds: [] as Track[],
      ...(debug ? { debug } : {}),
    });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("[api/recommend] error:", err);
    // A degraded recommendation is acceptable; pretending the database is
    // healthy when it is not is not. Home falls back locally on a non-2xx.
    if (isDatabaseError(err)) {
      return NextResponse.json({ error: "database_unavailable" }, { status: 503 });
    }
    return fallback();
  }
}
