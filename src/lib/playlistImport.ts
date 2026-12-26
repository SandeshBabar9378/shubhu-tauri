/**
 * Playlist import: reads songs from a public Spotify / Apple Music / JioSaavn
 * playlist link, or from a pasted text list ("Song - Artist" per line).
 *
 * Link pages are public, but the HTML shape can change. Every reader is
 * best-effort and throws a plain message the import modal can show.
 */

export type ImportSource = "spotify" | "apple" | "jiosaavn" | "text";

export interface ImportedSong {
  title: string;
  artist: string;
}

export interface ImportResult {
  source: ImportSource;
  title: string;
  songs: ImportedSong[];
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export function detectSource(input: string): ImportSource {
  const text = input.trim();
  if (/open\.spotify\.com\/|spotify\.link\//i.test(text)) return "spotify";
  if (/music\.apple\.com\//i.test(text)) return "apple";
  if (/jiosaavn\.com\/|saavn\.com\//i.test(text)) return "jiosaavn";
  return "text";
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
};

function cleanText(value: string): string {
  return value
    // Invisible direction marks that page titles sometimes start with.
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:amp|quot|#39|apos|lt|gt|nbsp);/g, (entity) => HTML_ENTITIES[entity] ?? " ")
    .replace(/\s+/g, " ")
    .trim();
}

function readPageTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return "";
  return cleanText(match[1])
    .replace(/\s*[|\-–]\s*(spotify|apple music|jiosaavn).*$/i, "")
    .replace(/\s*[|\-–]\s*playlist by .*$/i, "")
    .replace(/\s*[-|–]\s*(playlist|album).*$/i, "")
    .replace(/\s*-\s*song and lyrics.*$/i, "")
    .trim();
}

async function fetchText(url: string): Promise<{ body: string; finalUrl: string }> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9" },
    cache: "no-store",
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Could not open that link (${res.status}).`);
  return { body: await res.text(), finalUrl: res.url };
}

/** Public playlist URL → token for the short Spotify links. */
async function resolveSpotifyId(url: string): Promise<string | null> {
  const direct = url.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?playlist\/([A-Za-z0-9]+)/i);
  if (direct) return direct[1];
  if (!/spotify\.link\//i.test(url)) return null;
  try {
    const { finalUrl } = await fetchText(url);
    const match = finalUrl.match(/playlist\/([A-Za-z0-9]+)/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/** Reads the JSON inside a <script id="..."> tag. */
function readScriptJson(html: string, id: string): unknown {
  const marker = html.indexOf(`id="${id}"`);
  if (marker === -1) return null;
  const start = html.indexOf(">", marker);
  const end = html.indexOf("</script>", start);
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(html.slice(start + 1, end));
  } catch {
    return null;
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null;
}

function songsFromSpotify(html: string): ImportedSong[] {
  const data = readScriptJson(html, "__NEXT_DATA__");
  if (!data) throw new Error("Spotify sent no track data. Is that link public?");

  let trackList: unknown[] | null = null;
  const walk = (node: unknown): void => {
    if (trackList || !isObject(node)) return;
    if (Array.isArray(node.trackList)) {
      trackList = node.trackList;
      return;
    }
    for (const key of Object.keys(node)) walk(node[key]);
  };
  walk(data);

  if (!trackList) throw new Error("Spotify track list not found.");
  const songs: ImportedSong[] = [];
  for (const entry of trackList as Json[]) {
    if (!isObject(entry)) continue;
    const title = typeof entry.title === "string" ? cleanText(entry.title) : "";
    const subtitle = typeof entry.subtitle === "string" ? entry.subtitle : "";
    if (!title) continue;
    songs.push({ title, artist: cleanText(subtitle.split(",")[0] ?? "") });
  }
  return songs;
}

function songsFromApple(html: string): ImportedSong[] {
  const data = readScriptJson(html, "serialized-server-data");
  if (!data) throw new Error("Apple Music sent no track data. Is that link public?");

  const found: ImportedSong[] = [];
  const walk = (node: unknown): void => {
    if (!isObject(node)) return;
    if (
      typeof node.title === "string" &&
      typeof node.artistName === "string" &&
      node.playAction !== undefined
    ) {
      found.push({ title: cleanText(node.title), artist: cleanText(node.artistName) });
    }
    for (const key of Object.keys(node)) walk(node[key]);
  };
  walk(data);

  const seen = new Set<string>();
  return found.filter((song) => {
    const key = `${song.title}|${song.artist}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** JioSaavn pages load songs with JS, so the public API is used instead. */
async function songsFromJioSaavn(url: string): Promise<{ title: string; songs: ImportedSong[] }> {
  const path = url.split("?")[0].replace(/\/+$/, "");
  const token = path.split("/").filter(Boolean).pop() ?? "";
  if (!token) throw new Error("Could not read that JioSaavn link.");

  const api =
    "https://www.jiosaavn.com/api.php?__call=webapi.get&type=playlist" +
    `&token=${encodeURIComponent(token)}&p=1&n=200&_format=json&_marker=0&ctx=web6dot0`;
  const { body } = await fetchText(api);

  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new Error("JioSaavn sent an unreadable reply.");
  }
  if (!isObject(data)) throw new Error("JioSaavn sent an unreadable reply.");
  if (data.error) throw new Error("JioSaavn could not find that playlist.");

  const list = Array.isArray(data.songs) ? data.songs : [];
  const songs: ImportedSong[] = [];
  for (const entry of list) {
    if (!isObject(entry)) continue;
    const title = typeof entry.song === "string" ? cleanText(entry.song) : "";
    if (!title) continue;
    const artists =
      typeof entry.primary_artists === "string"
        ? cleanText(entry.primary_artists)
        : typeof entry.music === "string"
          ? cleanText(entry.music)
          : "";
    songs.push({ title, artist: artists.split(",")[0]?.trim() ?? "" });
  }
  const title = typeof data.listname === "string" ? cleanText(data.listname) : "";
  return { title, songs };
}

/** "Song - Artist", "Song – Artist" or "Song by Artist" per line. */
export function songsFromText(text: string): ImportedSong[] {
  const songs: ImportedSong[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    line = line.replace(/^\d+[.)]\s*/, "");
    let title = line;
    let artist = "";
    const dash = line.split(/\s+[-–—]\s+/);
    if (dash.length >= 2) {
      title = dash[0];
      artist = dash.slice(1).join(" - ");
    } else {
      const by = line.split(/\s+by\s+/i);
      if (by.length >= 2) {
        title = by[0];
        artist = by.slice(1).join(" by ");
      }
    }
    if (title.trim()) songs.push({ title: title.trim(), artist: artist.trim() });
  }
  return songs;
}

export async function readPlaylist(input: string): Promise<ImportResult> {
  const source = detectSource(input);
  if (source === "text") {
    return { source, title: "", songs: songsFromText(input) };
  }

  const url = input.match(/https?:\/\/\S+/i)?.[0] ?? input.trim();

  if (source === "spotify") {
    const id = await resolveSpotifyId(url);
    if (!id) throw new Error("Could not read that Spotify link.");
    // The embed page renders the full track list without a login.
    const { body } = await fetchText(`https://open.spotify.com/embed/playlist/${id}`);
    return { source, title: readPageTitle(body), songs: songsFromSpotify(body) };
  }

  if (source === "jiosaavn") {
    const { title, songs } = await songsFromJioSaavn(url);
    return { source, title, songs };
  }

  const { body } = await fetchText(url);
  return { source, title: readPageTitle(body), songs: songsFromApple(body) };
}
