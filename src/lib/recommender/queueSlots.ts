import { QUEUE_SLOTS, REFILL } from "./config";
import type { TrackFeature } from "./types";

export type QueueSlotSource = "seed" | "bridge" | "profile";

export interface QueueSlotPick {
  feature: TrackFeature;
  source: QueueSlotSource;
}

export interface QueueSlotInput {
  /** The current song; slot 1-5 are built around it. */
  seed: TrackFeature | null;
  /** Radio of the current song, then live artist search, then live genre search. */
  seedCandidates: TrackFeature[];
  /** Same genre/language as the seed, different artist; no curated tracks. */
  bridgeCandidates: TrackFeature[];
  /** Already ranked by queueScore; only the remaining tail is taken. */
  profileCandidates: TrackFeature[];
  /** Artists the listener already plays a lot; never used to bridge. */
  topTasteArtistKeys?: Set<string>;
  seedSlots?: number;
  bridgeSlots?: number;
  totalLimit?: number;
}

function normalizeTag(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function featureKeys(feature: TrackFeature): string[] {
  const keys = [feature.songId];
  if (feature.youtubeId) keys.push(feature.youtubeId);
  return keys.filter(Boolean);
}

function isSameTrack(a: TrackFeature, b: TrackFeature): boolean {
  if (a.songId && b.songId && a.songId === b.songId) return true;
  if (a.youtubeId && b.youtubeId && a.youtubeId === b.youtubeId) return true;
  return false;
}

/**
 * Bridge eligibility: the candidate must have a KNOWN genre equal to the
 * seed's genre. An unknown genre can never bridge on its own; the API tags
 * live genre-search results with the queried genre so they can still fill it.
 */
export function isBridgeMatch(seed: TrackFeature | null, candidate: TrackFeature): boolean {
  if (!seed) return false;
  const seedGenre = normalizeTag(seed.genre);
  const candidateGenre = normalizeTag(candidate.genre);
  if (!seedGenre || !candidateGenre) return false;
  if (seedGenre !== candidateGenre) return false;

  const seedLanguage = normalizeTag(seed.language);
  const candidateLanguage = normalizeTag(candidate.language);
  // Language only narrows the match when both sides actually know it.
  if (seedLanguage && candidateLanguage && seedLanguage !== candidateLanguage) return false;
  return true;
}

/**
 * Builds the ordered Smart Queue: seed slots first, then bridge, then profile.
 * Order is preserved exactly (the client must not reorder it) and duplicates,
 * the seed itself, and same-artist bridges are rejected.
 */
export function selectQueueSlots(input: QueueSlotInput): QueueSlotPick[] {
  const seedSlots = Math.max(0, Math.floor(input.seedSlots ?? QUEUE_SLOTS.SEED_SLOTS));
  const bridgeSlots = Math.max(0, Math.floor(input.bridgeSlots ?? QUEUE_SLOTS.BRIDGE_SLOTS));
  const totalLimit = Math.max(0, Math.floor(input.totalLimit ?? seedSlots + bridgeSlots));
  const picks: QueueSlotPick[] = [];
  const used = new Set<string>();

  const canTake = (feature: TrackFeature | null | undefined): feature is TrackFeature => {
    if (!feature) return false;
    if (input.seed && isSameTrack(input.seed, feature)) return false;
    return !featureKeys(feature).some((key) => used.has(key));
  };

  const take = (feature: TrackFeature, source: QueueSlotSource) => {
    for (const key of featureKeys(feature)) used.add(key);
    picks.push({ feature, source });
  };

  for (const feature of input.seedCandidates) {
    if (picks.length >= seedSlots) break;
    if (!canTake(feature)) continue;
    take(feature, "seed");
  }

  const bridgeStart = picks.length;
  for (const feature of input.bridgeCandidates) {
    if (picks.length - bridgeStart >= bridgeSlots) break;
    if (!canTake(feature)) continue;
    if (!isBridgeMatch(input.seed, feature)) continue;
    if (input.seed?.artistKey && feature.artistKey === input.seed.artistKey) continue;
    if (feature.artistKey && input.topTasteArtistKeys?.has(feature.artistKey)) continue;
    take(feature, "bridge");
  }

  for (const feature of input.profileCandidates) {
    if (picks.length >= totalLimit) break;
    if (!canTake(feature)) continue;
    take(feature, "profile");
  }

  return picks.slice(0, totalLimit);
}

/**
 * Weight of the recent plays that fall OUTSIDE the seed's cluster. Plays that
 * belong to the seed context contribute nothing, so a run of seed-cluster
 * skips can never unlock a profile shift.
 */
export function shiftWeight(recentIds: readonly string[], seedCluster: Set<string>): number {
  let weight = 0;
  const limit = Math.min(REFILL.weights.length, recentIds.length);
  for (let index = 0; index < limit; index += 1) {
    const id = recentIds[index];
    if (!id || seedCluster.has(id)) continue;
    weight += REFILL.weights[index];
  }
  return weight;
}

export function shouldShiftProfile(
  recentIds: readonly string[],
  seedCluster: Set<string>,
): boolean {
  return shiftWeight(recentIds, seedCluster) >= REFILL.shiftMin;
}
