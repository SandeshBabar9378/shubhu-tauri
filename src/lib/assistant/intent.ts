/**
 * Validated structured intents for the AI Assistant.
 *
 * Gemini only maps natural language to one of these allowlisted actions.
 * Every response is validated again on the client before execution. No AI
 * output is ever evaluated as code, and destructive actions require an
 * explicit user confirmation.
 */

export type AssistantMood =
  | "chill"
  | "romantic"
  | "gym"
  | "sad"
  | "party"
  | "focus"
  | "happy"
  | "devotional";

export type AssistantLanguage = "hindi" | "bollywood" | "punjabi" | "english" | "marathi" | "tamil" | "telugu" | "any";

export type AssistantPlaylistSource =
  | "search"
  | "taste"
  | "history"
  | "favorites"
  | "similar"
  | "favorite-similar"
  | "downloaded";

export type AssistantIntent =
  | {
      action: "play_query";
      query: string;
      mood?: AssistantMood;
      language?: AssistantLanguage;
      artist?: string;
      count?: number;
    }
  | {
      action: "play_downloaded";
      query?: string;
      mood?: AssistantMood;
      language?: AssistantLanguage;
      count?: number;
    }
  | {
      action: "create_playlist";
      name: string;
      query?: string;
      mood?: AssistantMood;
      language?: AssistantLanguage;
      artist?: string;
      count?: number;
      source?: AssistantPlaylistSource;
    }
  | { action: "play_taste"; count?: number }
  | { action: "play_unheard"; count?: number }
  | { action: "play_similar"; count?: number }
  | { action: "playback"; command: "next" | "previous" | "pause" | "resume" | "shuffle" }
  | { action: "like_current" }
  | { action: "delete_playlist"; playlistName: string }
  | { action: "unknown"; reply?: string };

export const ASSISTANT_ACTION_ALLOWLIST = [
  "play_query",
  "play_downloaded",
  "create_playlist",
  "play_taste",
  "play_unheard",
  "play_similar",
  "playback",
  "like_current",
  "delete_playlist",
  "unknown",
] as const;

const MOODS: AssistantMood[] = ["chill", "romantic", "gym", "sad", "party", "focus", "happy", "devotional"];
const LANGUAGES: AssistantLanguage[] = ["hindi", "bollywood", "punjabi", "english", "marathi", "tamil", "telugu", "any"];
const SOURCES: AssistantPlaylistSource[] = [
  "search",
  "taste",
  "history",
  "favorites",
  "similar",
  "favorite-similar",
  "downloaded",
];
const PLAYBACK_COMMANDS = ["next", "previous", "pause", "resume", "shuffle"] as const;

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\s+/g, " ").trim().slice(0, maxLength);
  return cleaned || undefined;
}

function cleanCount(value: unknown, fallback?: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(50, Math.max(1, Math.round(value)));
}

/** Validates an untrusted AI response into a safe, allowlisted intent. */
export function validateAssistantIntent(value: unknown): AssistantIntent | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const action = raw.action;
  if (typeof action !== "string" || !ASSISTANT_ACTION_ALLOWLIST.includes(action as (typeof ASSISTANT_ACTION_ALLOWLIST)[number])) {
    return null;
  }
  const mood = typeof raw.mood === "string" && MOODS.includes(raw.mood as AssistantMood) ? (raw.mood as AssistantMood) : undefined;
  const language =
    typeof raw.language === "string" && LANGUAGES.includes(raw.language as AssistantLanguage)
      ? (raw.language as AssistantLanguage)
      : undefined;

  switch (action) {
    case "play_query": {
      const query = cleanText(raw.query, 160);
      if (!query) return null;
      return {
        action: "play_query",
        query,
        ...(mood ? { mood } : {}),
        ...(language ? { language } : {}),
        ...(cleanText(raw.artist, 80) ? { artist: cleanText(raw.artist, 80) } : {}),
        ...(cleanCount(raw.count) ? { count: cleanCount(raw.count) } : {}),
      };
    }
    case "play_downloaded": {
      const query = cleanText(raw.query, 120);
      return {
        action: "play_downloaded",
        ...(query ? { query } : {}),
        ...(mood ? { mood } : {}),
        ...(language ? { language } : {}),
        ...(cleanCount(raw.count) ? { count: cleanCount(raw.count) } : {}),
      };
    }
    case "create_playlist": {
      const name = cleanText(raw.name, 80) || cleanText(raw.query, 80) || "My Playlist";
      const source =
        typeof raw.source === "string" && SOURCES.includes(raw.source as AssistantPlaylistSource)
          ? (raw.source as AssistantPlaylistSource)
          : undefined;
      return {
        action: "create_playlist",
        name,
        ...(cleanText(raw.query, 160) ? { query: cleanText(raw.query, 160) } : {}),
        ...(mood ? { mood } : {}),
        ...(language ? { language } : {}),
        ...(cleanText(raw.artist, 80) ? { artist: cleanText(raw.artist, 80) } : {}),
        ...(cleanCount(raw.count) ? { count: cleanCount(raw.count) } : {}),
        ...(source ? { source } : {}),
      };
    }
    case "play_taste":
      return { action: "play_taste", ...(cleanCount(raw.count) ? { count: cleanCount(raw.count) } : {}) };
    case "play_unheard":
      return { action: "play_unheard", ...(cleanCount(raw.count) ? { count: cleanCount(raw.count) } : {}) };
    case "play_similar":
      return { action: "play_similar", ...(cleanCount(raw.count) ? { count: cleanCount(raw.count) } : {}) };
    case "playback": {
      const command = raw.command;
      if (typeof command !== "string" || !PLAYBACK_COMMANDS.includes(command as (typeof PLAYBACK_COMMANDS)[number])) {
        return null;
      }
      return { action: "playback", command: command as (typeof PLAYBACK_COMMANDS)[number] };
    }
    case "like_current":
      return { action: "like_current" };
    case "delete_playlist": {
      const playlistName = cleanText(raw.playlistName, 80);
      if (!playlistName) return null;
      return { action: "delete_playlist", playlistName };
    }
    case "unknown":
    default:
      return { action: "unknown", ...(cleanText(raw.reply, 240) ? { reply: cleanText(raw.reply, 240) } : {}) };
  }
}

export function parseAssistantIntentJson(raw: string): AssistantIntent | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  try {
    return validateAssistantIntent(JSON.parse(cleaned));
  } catch {
    return null;
  }
}

export const ASSISTANT_SYSTEM_PROMPT = `You are the intent parser for Shubhu Music's AI assistant.
The user writes in English, Hindi (Roman/Hinglish or Devanagari), or a mix.
Return ONLY one JSON object for one of these allowed actions:
- {"action":"play_query","query":"search phrase","mood":"chill|romantic|gym|sad|party|focus|happy|devotional","language":"hindi|bollywood|punjabi|english|marathi|tamil|telugu|any","artist":"name","count":number}
- {"action":"play_downloaded","query":"optional phrase","mood":"...","language":"...","count":number}
- {"action":"create_playlist","name":"playlist name","query":"optional search phrase","mood":"...","language":"...","artist":"...","count":number,"source":"search|taste|history|favorites|similar|favorite-similar|downloaded"}
- {"action":"play_taste","count":number}
- {"action":"play_unheard","count":number}
- {"action":"play_similar","count":number}
- {"action":"playback","command":"next|previous|pause|resume|shuffle"}
- {"action":"like_current"}
- {"action":"delete_playlist","playlistName":"existing playlist name"}
- {"action":"unknown","reply":"short helpful reply in the user's language"}
Rules:
- "Kuch Bollywood chill songs lagao" -> play_query with query "Bollywood chill songs", mood "chill", language "bollywood".
- "Arijit Singh ke sad songs play karo" -> play_query with query "Arijit Singh sad songs", artist "Arijit Singh", mood "sad".
- "Make a romantic playlist" -> create_playlist with a sensible name and query "romantic songs", mood "romantic".
- "Play songs similar to this one" -> play_similar.
- "Play songs according to my listening taste" -> play_taste.
- "Play something I haven't heard recently" -> play_unheard.
- "Play downloaded chill songs" -> play_downloaded with mood "chill".
- "Next song", "Previous song", "Pause music", "Resume music", "Shuffle my playlist" -> playback with the matching command.
- "Like this song" -> like_current.
- Do not invent song IDs, URLs or fake tracks.
- Never include extra text outside the JSON object.`;

/** Deterministic local parser for basic playback/like commands (works offline). */
export function parseLocalAssistantCommand(message: string): AssistantIntent | null {
  const text = message
    .toLowerCase()
    .replace(/[.,!?;:"'()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > 80) return null;

  if (/^(next|next song|next track|skip|skip song|agla|agla gaana|agli song|next karo|agla lagao)$/.test(text)) {
    return { action: "playback", command: "next" };
  }
  if (/^(previous|previous song|prev|prev song|last song|pichla|pichla gaana|pichhla|pechla gaana|previous karo)$/.test(text)) {
    return { action: "playback", command: "previous" };
  }
  if (/^(pause|pause music|pause song|pause karo|music pause karo|roko|sangeet roko|band karo|stop music|stop)$/.test(text)) {
    return { action: "playback", command: "pause" };
  }
  if (/^(resume|resume music|resume song|resume karo|continue|continue music|play|chalu karo|wapis chalao)$/.test(text)) {
    return { action: "playback", command: "resume" };
  }
  if (/^(shuffle|shuffle my playlist|shuffle playlist|shuffle karo|random|random play|shuffle songs)$/.test(text)) {
    return { action: "playback", command: "shuffle" };
  }
  if (/^(like|like this song|like this|like karo|song like karo|is song ko like karo|pasand karo|is gaane ko pasand karo)$/.test(text)) {
    return { action: "like_current" };
  }
  return null;
}
