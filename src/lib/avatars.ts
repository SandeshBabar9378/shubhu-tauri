import type { UserAvatar, UserProfile } from "./types";

/**
 * DiceBear Lorelei avatars.
 *
 * An avatar is stored as configuration (style + seed + supported options), not
 * as an SVG, so the same saved avatar can be drawn again on any device. The
 * HTTP API (10.x) is deterministic: the same seed always gives the same face.
 */
export const AVATAR_STYLE = "lorelei";
export const AVATAR_STYLE_VERSION = "10.x";
export const MAX_AVATAR_COLLECTION = 6;

/**
 * Lorelei option keys we accept from a client. Verified against
 * https://api.dicebear.com/10.x/lorelei/options.json — anything else is
 * dropped so a bad client cannot smuggle unknown parameters into a stored URL.
 */
const LORELEI_OPTION_KEYS = new Set([
  "seed",
  "flip",
  "scale",
  "borderRadius",
  "rotate",
  "translateX",
  "translateY",
  "beardProbability",
  "earringsProbability",
  "eyebrowsProbability",
  "eyesProbability",
  "frecklesProbability",
  "glassesProbability",
  "hairProbability",
  "hairAccessoriesProbability",
  "headProbability",
  "mouthProbability",
  "noseProbability",
]);

const SEED_MAX = 64;
const ID_MAX = 80;

function encodeQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join("&");
}

/** Deterministic SVG URL for a saved avatar configuration. */
export function buildAvatarUrl(avatar: Pick<UserAvatar, "style" | "seed" | "options">): string {
  const style = avatar.style === AVATAR_STYLE ? AVATAR_STYLE : AVATAR_STYLE;
  const params: Record<string, string> = { seed: avatar.seed };
  const options = avatar.options ?? {};
  for (const key of Object.keys(options)) {
    if (!LORELEI_OPTION_KEYS.has(key) || key === "seed") continue;
    const value = options[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      params[key] = String(value);
    }
  }
  return `https://api.dicebear.com/${AVATAR_STYLE_VERSION}/${style}/svg?${encodeQuery(params)}`;
}

/** The friendly fallback used when a profile has no saved avatar. */
export function defaultAvatarUrl(seed = "shubhu"): string {
  return buildAvatarUrl({ style: AVATAR_STYLE, seed: seed || "shubhu", options: {} });
}

/** URL for the currently active avatar of a profile. */
export function avatarUrlForUser(user: UserProfile | null | undefined): string {
  if (!user) return defaultAvatarUrl("shubhu");
  if (user.avatar) return user.avatar;
  const first = user.avatarCollection?.[0];
  if (first) return buildAvatarUrl(first);
  return defaultAvatarUrl(user.id || "shubhu");
}

function randomSeed(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** One fresh, random Lorelei avatar. Never saved until the user asks. */
export function createRandomAvatar(): UserAvatar {
  const seed = randomSeed();
  // A rarely flipped face gives extra variety without touching the seed.
  const flip = Math.random() < 0.25 ? "horizontal" : undefined;
  return {
    id: `av_${randomSeed()}`,
    style: AVATAR_STYLE,
    seed,
    options: flip ? { flip } : {},
  };
}

/** Validate one stored/received avatar; return null when unusable. */
export function sanitizeAvatar(input: unknown): UserAvatar | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const seed = typeof raw.seed === "string" ? raw.seed.trim().slice(0, SEED_MAX) : "";
  if (!seed) return null;
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, ID_MAX)
      : `av_${seed}`;
  const options: Record<string, string | number | boolean> = {};
  if (raw.options && typeof raw.options === "object") {
    for (const [key, value] of Object.entries(raw.options as Record<string, unknown>)) {
      if (!LORELEI_OPTION_KEYS.has(key) || key === "seed") continue;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        options[key] = value;
      }
    }
  }
  return { id, style: AVATAR_STYLE, seed, options };
}

/** Read a stored JSON collection, drop bad rows and duplicates, cap at six. */
export function normalizeAvatarCollection(input: unknown): UserAvatar[] {
  const list: unknown[] = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? (() => {
          try {
            const parsed = JSON.parse(input);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })()
      : [];
  const seenSeeds = new Set<string>();
  const result: UserAvatar[] = [];
  for (const item of list) {
    const avatar = sanitizeAvatar(item);
    if (!avatar || seenSeeds.has(avatar.seed)) continue;
    seenSeeds.add(avatar.seed);
    result.push(avatar);
    if (result.length >= MAX_AVATAR_COLLECTION) break;
  }
  return result;
}
