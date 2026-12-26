import type { Track } from "@/lib/types";

/**
 * Device-to-device playback ("Connect"), Spotify-style.
 *
 * Shared, dependency-free types and small helpers so both the browser and the
 * API routes agree on one shape. Nothing here touches the database.
 */

export const CONNECT_DEVICE_ID_KEY = "shubhu_connect_device_id";
export const CONNECT_DEVICE_NAME_KEY = "shubhu_connect_device_name";
export const CONNECT_OUTPUT_KEY = "shubhu_connect_output_id";

/** A device counts as online while it has sent a heartbeat this recently. */
export const CONNECT_ONLINE_MS = 120_000;
/** Commands older than this are never delivered, so a sleeping phone cannot
 *  wake up and start playing a song from twenty minutes ago. */
export const CONNECT_COMMAND_TTL_MS = 120_000;

export const CONNECT_ACTIONS = [
  "transfer",
  "play",
  "pause",
  "seek",
  "next",
  "prev",
] as const;

export type ConnectAction = (typeof CONNECT_ACTIONS)[number];

export interface ConnectCommand {
  id: number;
  action: ConnectAction;
  sourceDeviceId: string;
  targetDeviceId: string;
  track: Track | null;
  position: number;
  isPlaying: boolean;
  createdAt: number;
}

export interface ConnectDevice {
  deviceId: string;
  name: string;
  platform: string;
  /** The physical output the device is using, when the browser exposes it. */
  output: string;
  isActive: boolean;
  isPlaying: boolean;
  track: Track | null;
  position: number;
  duration: number;
  stateAt: number;
  lastSeen: number;
  isOnline: boolean;
}

export type DeviceKind =
  | "phone"
  | "tablet"
  | "laptop"
  | "desktop"
  | "tv"
  | "speaker"
  | "headphones"
  | "default";

export function connectChannelName(userId: string): string {
  return `connect:${userId}`;
}

export function buildConnectCapabilities(userId: string): Record<string, string[]> {
  return { [connectChannelName(userId)]: ["subscribe"] };
}

export function isConnectAction(raw: unknown): raw is ConnectAction {
  return typeof raw === "string" && (CONNECT_ACTIONS as readonly string[]).includes(raw);
}

/** A name that is safe to store and show, or null. */
export function normaliseDeviceName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 40) return null;
  return name;
}

export function normaliseDeviceId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(raw)) return null;
  return raw;
}

export function createDeviceId(): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "")
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  return `dev_${random.slice(0, 24)}`;
}

/** "Windows", "iOS", "Android", "macOS", "Linux" or a quiet fallback. */
export function detectPlatform(): string {
  if (typeof navigator === "undefined") return "Web";
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return /iPad/i.test(ua) ? "iPadOS" : "iOS";
  if (/Android/i.test(ua)) return "Android";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macOS";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "Web";
}

/** The most specific human name we can get without asking for permission. */
export function detectDeviceName(): string {
  const platform = detectPlatform();
  if (platform === "iOS") return "iPhone";
  if (platform === "iPadOS") return "iPad";
  if (platform === "Android") return "Android phone";
  if (platform === "Windows") return "Windows laptop";
  if (platform === "macOS") return "MacBook";
  if (platform === "ChromeOS") return "Chromebook";
  if (platform === "Linux") return "Linux computer";
  return "This device";
}

/**
 * Chromium exposes the model (for example "Pixel 8" or "SM-S918B") through
 * User-Agent Client Hints. Safari and Firefox do not, and desktop hints are
 * usually empty, which is why the name is editable in the app.
 */
export async function refineDeviceName(fallback: string): Promise<string> {
  const data = (navigator as Navigator & {
    userAgentData?: {
      getHighEntropyValues?: (hints: string[]) => Promise<{ model?: string; platform?: string }>;
    };
  }).userAgentData;
  if (!data?.getHighEntropyValues) return fallback;
  try {
    const values = await data.getHighEntropyValues(["model", "platform"]);
    const model = values.model?.trim();
    if (!model) return fallback;
    if (model.toLowerCase() === "windows" || model.toLowerCase() === "macos") return fallback;
    return model;
  } catch {
    return fallback;
  }
}

export function deviceKindFromName(name: string, platform = ""): DeviceKind {
  const lower = `${name} ${platform}`.toLowerCase();
  if (/ipad|tablet/.test(lower)) return "tablet";
  if (/iphone|android|pixel|sm-|moto|oneplus|redmi|realme|phone|mobile/.test(lower)) return "phone";
  if (/macbook|laptop|notebook|chromebook|thinkpad|ideapad|legion|victus|pavilion|inspiron|xps|zenbook|vivobook|nitro|predator|aspire|surface/.test(lower)) return "laptop";
  if (/imac|desktop|pc|windows/.test(lower)) return "desktop";
  if (/tv|television/.test(lower)) return "tv";
  if (/speaker|homepod|echo|alexa/.test(lower)) return "speaker";
  if (/airpods|buds|headphone|earphone|earbud|beats|boat|sony wh|jbl/.test(lower)) {
    return "headphones";
  }
  return "default";
}

/** Guess the icon family of a physical output from its (real) label. */
export function outputKind(label: string): DeviceKind {
  const lower = label.toLowerCase();
  if (/airpods|buds|headphone|earphone|earbud|beats|boat|headset/.test(lower)) {
    return "headphones";
  }
  if (/speaker|macbook|imac|laptop|pc|desktop|monitor|tv/.test(lower)) return "speaker";
  if (/iphone|ipad|phone|android|pixel/.test(lower)) return "phone";
  return "default";
}

export function isDeviceOnline(device: Pick<ConnectDevice, "lastSeen">, now = Date.now()): boolean {
  return now - device.lastSeen <= CONNECT_ONLINE_MS;
}

export function deviceSubtitle(device: ConnectDevice): string {
  if (device.isPlaying && device.track) return `Playing • ${device.track.title}`;
  if (device.isPlaying) return "Playing";
  const details = [device.platform, device.output].filter(Boolean);
  return details.length > 0 ? details.join(" • ") : "Online";
}

/** "2m", "14s" — quiet presence hint without a wall of text. */
export function relativeAge(timestamp: number, now = Date.now()): string {
  const diff = Math.max(0, now - timestamp);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}
