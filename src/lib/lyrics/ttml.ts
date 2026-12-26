/**
 * A dependency-free TTML parser for Better Lyrics (Apple Music) lyric files.
 *
 * The parser deliberately keeps the structure the provider gives us instead of
 * flattening everything to text:
 *  - line boundaries and line start/end times
 *  - timed parts (syllables or whole words, depending on the document)
 *  - raw, whitespace-preserving text for every part and line
 *  - translations and transliterations attached to their `itunes:key`
 *  - language, timing mode, lyric offset, duration, agents and songwriters
 *
 * Timing is never invented. A <p> without a usable start time is kept in
 * `untimedLines` so the UI can show plain reading lyrics instead of fake sync.
 */

export interface TtmlPart {
  /** Raw text for this part, including any trailing space the provider sent. */
  text: string;
  /** Start in milliseconds. Null for untimed connective text / spacing. */
  startMs: number | null;
  /** End in milliseconds. Null when the provider did not time this part. */
  endMs: number | null;
  /** True only when the provider supplied a begin time for this part. */
  timed: boolean;
  /** True for `ttm:role="x-bg"` background vocals. */
  isBackground: boolean;
  explicit?: boolean;
}

export interface TtmlLine {
  id: string;
  /** The provider's own line id (`itunes:key`), when present. */
  key: string | null;
  startMs: number;
  endMs: number;
  /** The complete line, whitespace preserved. */
  text: string;
  agent: string | null;
  /** Section label from the surrounding div (`itunes:songPart`). */
  songPart: string | null;
  parts: TtmlPart[];
  /** At least one part has a provider-supplied begin time. */
  hasWordTiming: boolean;
  /** Translations keyed by language code. */
  translations: Record<string, string>;
  /** Provider transliteration (romanization) for the whole line. */
  romanization: string | null;
  /** Language of the transliteration, e.g. `ja-Latn`. */
  romanizationLanguage: string | null;
  /** Timed transliteration parts, when the provider supplied them. */
  timedRomanization: TtmlPart[];
}

export interface TtmlAgent {
  id: string;
  type: string | null;
  name: string | null;
}

export interface ParsedTtmlLyrics {
  language: string;
  /** `word` when at least one line has timed parts, otherwise `line`. */
  timing: "word" | "line";
  isWordSynced: boolean;
  /** `itunes:timing` from the document, when present. */
  timingMode: string | null;
  /** `<body dur>` in milliseconds, 0 when absent. */
  durationMs: number;
  /** `<audio lyricOffset>` in milliseconds, when present. Never applied. */
  lyricOffsetMs: number | null;
  songwriters: string[];
  agents: TtmlAgent[];
  lines: TtmlLine[];
  /** Text of timed-out lines whose <p> had no usable begin time. */
  untimedLines: string[];
}

export class TtmlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TtmlParseError";
  }
}

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

function decodeEntities(text: string): string {
  if (text.indexOf("&") === -1) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        break;
    }
    try {
      if (entity[1] === "x" || entity[1] === "X") {
        return String.fromCodePoint(parseInt(entity.slice(2), 16));
      }
      return String.fromCodePoint(parseInt(entity.slice(1), 10));
    } catch {
      return match;
    }
  });
}

function findTagEnd(source: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return i;
  }
  return -1;
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attribute = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attribute.exec(raw)) !== null) {
    const rawName = match[1];
    if (!rawName || rawName === "/") continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[localName(rawName)] = decodeEntities(value);
  }
  return attrs;
}

function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: "#document", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let index = 0;

  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt === -1) {
      const text = source.slice(index);
      if (text) stack[stack.length - 1].children.push(decodeEntities(text));
      break;
    }
    if (lt > index) {
      stack[stack.length - 1].children.push(decodeEntities(source.slice(index, lt)));
    }

    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end === -1) throw new TtmlParseError("Unterminated XML comment");
      index = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end === -1) throw new TtmlParseError("Unterminated CDATA section");
      stack[stack.length - 1].children.push(source.slice(lt + 9, end));
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end === -1) throw new TtmlParseError("Unterminated XML processing instruction");
      index = end + 2;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      // Doctype / declaration. TTML normally has none, but skip it safely.
      const end = findTagEnd(source, lt + 2);
      if (end === -1) throw new TtmlParseError("Unterminated XML declaration");
      index = end + 1;
      continue;
    }

    const end = findTagEnd(source, lt + 1);
    if (end === -1) throw new TtmlParseError("Unterminated XML tag");
    const body = source.slice(lt + 1, end);
    index = end + 1;

    if (body.startsWith("/")) {
      const closingName = localName(body.slice(1).trim());
      const open = stack.pop();
      if (!open || open.name !== closingName) {
        throw new TtmlParseError(`Mismatched closing tag </${closingName}>`);
      }
      if (stack.length === 0) throw new TtmlParseError("Unexpected closing tag");
      continue;
    }

    const selfClosing = body.endsWith("/");
    const content = selfClosing ? body.slice(0, -1) : body;
    const nameMatch = content.match(/^([^\s/>]+)/);
    if (!nameMatch) throw new TtmlParseError("Malformed XML tag");
    const name = localName(nameMatch[1]);
    const attrSource = content.slice(nameMatch[0].length);
    const node: XmlNode = { name, attrs: parseAttributes(attrSource), children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  if (stack.length !== 1) {
    throw new TtmlParseError(`Unclosed XML tag <${stack[stack.length - 1].name}>`);
  }
  const document = root.children.find((child): child is XmlNode => typeof child !== "string");
  if (!document) throw new TtmlParseError("Empty XML document");
  return document;
}

function findAll(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.name === name) out.push(child);
    findAll(child, name, out);
  }
  return out;
}

function textOf(node: XmlNode): string {
  let text = "";
  for (const child of node.children) {
    text += typeof child === "string" ? child : textOf(child);
  }
  return text;
}

function attr(node: XmlNode, name: string): string | null {
  const value = node.attrs[name];
  return value === undefined ? null : value;
}

/** Parses TTML time expressions: `HH:MM:SS.mmm`, `MM:SS.mmm`, `SS.mmm`, `1.2s`. */
export function parseTtmlTime(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const raw = value.trim().replace(",", ".");
  if (!raw) return null;

  const unit = raw.match(/^(-?\d+(?:\.\d+)?)(h|m|s|ms)$/i);
  if (unit) {
    const amount = Number.parseFloat(unit[1]);
    if (!Number.isFinite(amount)) return null;
    const suffix = unit[2].toLowerCase();
    const multiplier = suffix === "h" ? 3600000 : suffix === "m" ? 60000 : suffix === "s" ? 1000 : 1;
    return Math.max(0, Math.round(amount * multiplier));
  }

  const parts = raw.split(":");
  if (parts.length > 3 || parts.some((part) => part === "")) return null;
  const numbers = parts.map((part) => Number.parseFloat(part));
  if (numbers.some((part) => !Number.isFinite(part))) return null;

  let seconds = 0;
  if (numbers.length === 3) {
    seconds = numbers[0] * 3600 + numbers[1] * 60 + numbers[2];
  } else if (numbers.length === 2) {
    seconds = numbers[0] * 60 + numbers[1];
  } else {
    seconds = numbers[0];
  }
  if (!Number.isFinite(seconds)) return null;
  return Math.max(0, Math.round(seconds * 1000));
}

function hasTimedDescendant(node: XmlNode): boolean {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.name === "span" && attr(child, "begin")) return true;
    if (hasTimedDescendant(child)) return true;
  }
  return false;
}

interface PartCollection {
  parts: TtmlPart[];
  text: string;
}

/** Collects timed spans while preserving every raw text node between them. */
function collectParts(node: XmlNode, isBackground = false): PartCollection {
  const parts: TtmlPart[] = [];
  let text = "";

  const walk = (element: XmlNode, background: boolean) => {
    for (const child of element.children) {
      if (typeof child === "string") {
        if (child.length === 0) continue;
        text += child;
        parts.push({
          text: child,
          startMs: null,
          endMs: null,
          timed: false,
          isBackground: background,
        });
        continue;
      }

      if (child.name === "br") {
        text += "\n";
        parts.push({
          text: "\n",
          startMs: null,
          endMs: null,
          timed: false,
          isBackground: background,
        });
        continue;
      }

      const nextBackground = background || attr(child, "role") === "x-bg";

      if (child.name === "span" && attr(child, "begin") && !hasTimedDescendant(child)) {
        const startMs = parseTtmlTime(attr(child, "begin"));
        const endMs = parseTtmlTime(attr(child, "end"));
        if (startMs === null) {
          walk(child, nextBackground);
          continue;
        }
        const partText = textOf(child);
        text += partText;
        parts.push({
          text: partText,
          startMs,
          endMs: endMs !== null && endMs >= startMs ? endMs : startMs,
          timed: true,
          isBackground: nextBackground,
          explicit:
            attr(child, "explicit") === "true" || attr(child, "obscene") === "true"
              ? true
              : undefined,
        });
        continue;
      }

      // Wrapper spans (background vocals, ruby, etc.) and other containers.
      walk(child, nextBackground);
    }
  };

  walk(node, isBackground);
  return { parts, text };
}

interface BuiltLine {
  line: TtmlLine;
  key: string | null;
}

/**
 * Parses a Better Lyrics TTML document.
 * Throws `TtmlParseError` when the document is structurally invalid.
 */
export function parseTtml(input: string): ParsedTtmlLyrics {
  if (typeof input !== "string" || !input.trim()) {
    throw new TtmlParseError("Empty TTML document");
  }

  const root = parseXml(input.trim());
  if (root.name !== "tt") {
    throw new TtmlParseError(`Expected <tt> root, received <${root.name}>`);
  }

  const body = findAll(root, "body")[0];
  if (!body) throw new TtmlParseError("TTML document has no <body>");

  const language = attr(root, "lang") || "und";
  const timingMode = attr(root, "timing");
  const metadata = findAll(root, "metadata")[0] ?? null;

  let durationMs = 0;
  const bodyDur = attr(body, "dur");
  if (bodyDur) durationMs = parseTtmlTime(bodyDur) ?? 0;

  let lyricOffsetMs: number | null = null;
  let songwriters: string[] = [];
  let agents: TtmlAgent[] = [];

  if (metadata) {
    const audio = findAll(metadata, "audio").find((node) => attr(node, "lyricOffset") !== null);
    if (audio) {
      const offset = Number.parseFloat(attr(audio, "lyricOffset") || "");
      if (Number.isFinite(offset)) lyricOffsetMs = Math.round(offset * 1000);
    }

    songwriters = findAll(metadata, "songwriter")
      .map((node) => textOf(node).trim())
      .filter(Boolean);

    agents = findAll(metadata, "agent").map((node) => {
      const nameNode = findAll(node, "name")[0];
      return {
        id: attr(node, "id") || "",
        type: attr(node, "type"),
        name: nameNode ? textOf(nameNode).trim() || null : null,
      };
    });

  }

  const built: BuiltLine[] = [];
  const untimedLines: string[] = [];

  const walkBody = (node: XmlNode, songPart: string | null) => {
    for (const child of node.children) {
      if (typeof child === "string") continue;

      if (child.name === "p") {
        const collected = collectParts(child);
        const firstTimed = collected.parts.find(
          (part) => part.timed && part.startMs !== null,
        );
        const pBegin = parseTtmlTime(attr(child, "begin"));
        const startMs = pBegin ?? firstTimed?.startMs ?? null;

        if (startMs === null) {
          if (collected.text.trim()) untimedLines.push(collected.text);
          continue;
        }

        const pEnd = parseTtmlTime(attr(child, "end"));
        let endMs = pEnd ?? 0;
        if (endMs < startMs) {
          let lastEnd = startMs;
          for (const part of collected.parts) {
            if (part.timed && part.endMs !== null && part.endMs > lastEnd) lastEnd = part.endMs;
          }
          endMs = lastEnd;
        }

        const key = attr(child, "key");
        built.push({
          key,
          line: {
            id: key || `L${built.length + 1}`,
            key,
            startMs,
            endMs,
            text: collected.text,
            agent: attr(child, "agent"),
            songPart,
            parts: collected.parts,
            hasWordTiming: collected.parts.some((part) => part.timed),
            translations: {},
            romanization: null,
            romanizationLanguage: null,
            timedRomanization: [],
          },
        });
        continue;
      }

      if (child.name === "div") {
        walkBody(child, attr(child, "songPart") ?? songPart);
        continue;
      }

      if (child.name === "body") {
        walkBody(child, songPart);
      }
    }
  };

  walkBody(body, null);

  // Stable sort by start time; documents are normally already ordered.
  built.sort((a, b) => a.line.startMs - b.line.startMs);

  const byKey = new Map<string, TtmlLine[]>();
  for (const entry of built) {
    if (!entry.key) continue;
    const list = byKey.get(entry.key) ?? [];
    list.push(entry.line);
    byKey.set(entry.key, list);
  }

  // Translations are applied by `itunes:key`, so a repeated chorus line
  // receives the translation too.
  if (metadata) {
    const applyTranslation = (forKey: string | null, lang: string, text: string) => {
      if (!forKey || !text.trim()) return;
      const targets = byKey.get(forKey);
      if (!targets) return;
      for (const line of targets) {
        if (!line.translations[lang]) line.translations[lang] = text.trim();
      }
    };

    for (const wrapper of findAll(metadata, "translations")) {
      const wrapperLang = attr(wrapper, "lang") || "und";
      for (const child of wrapper.children) {
        if (typeof child === "string") continue;
        if (child.name === "translation") {
          const lang = attr(child, "lang") || wrapperLang;
          applyTranslation(attr(child, "for"), lang, textOf(child));
          for (const textNode of findAll(child, "text")) {
            applyTranslation(attr(textNode, "for"), lang, textOf(textNode));
          }
        } else if (child.name === "text") {
          applyTranslation(attr(child, "for"), wrapperLang, textOf(child));
        }
      }
    }
    for (const translation of findAll(metadata, "translation")) {
      const lang = attr(translation, "lang") || "und";
      applyTranslation(attr(translation, "for"), lang, textOf(translation));
      for (const textNode of findAll(translation, "text")) {
        applyTranslation(attr(textNode, "for"), lang, textOf(textNode));
      }
    }
  }

  if (metadata) {
    const applyTransliteration = (
      forKey: string | null,
      lang: string,
      text: string,
      parts: TtmlPart[],
    ) => {
      if (!forKey || !text.trim()) return;
      const targets = byKey.get(forKey);
      if (!targets) return;
      for (const line of targets) {
        if (!line.romanization) {
          line.romanization = text.trim();
          line.romanizationLanguage = lang;
          line.timedRomanization = parts;
        }
      }
    };

    for (const wrapper of findAll(metadata, "transliterations")) {
      const wrapperLang = attr(wrapper, "lang") || "und";
      for (const child of wrapper.children) {
        if (typeof child === "string" || child.name !== "transliteration") continue;
        const lang = attr(child, "lang") || wrapperLang;
        for (const textNode of findAll(child, "text")) {
          const collected = collectParts(textNode);
          applyTransliteration(attr(textNode, "for"), lang, collected.text, collected.parts);
        }
      }
    }
    for (const transliteration of findAll(metadata, "transliteration")) {
      const lang = attr(transliteration, "lang") || "und";
      const collected = collectParts(transliteration);
      applyTransliteration(attr(transliteration, "for"), lang, collected.text, collected.parts);
    }
  }

  const lines = built.map((entry) => entry.line);
  const isWordSynced = lines.some((line) => line.hasWordTiming);

  return {
    language,
    timing: isWordSynced ? "word" : "line",
    isWordSynced,
    timingMode,
    durationMs,
    lyricOffsetMs,
    songwriters,
    agents,
    lines,
    untimedLines,
  };
}

/** Returns true for language codes whose lyric text flows right-to-left. */
export function isRtlLanguage(language: string | null | undefined): boolean {
  if (!language) return false;
  const base = language.toLowerCase().split("-")[0];
  return base === "ar" || base === "he" || base === "fa" || base === "ur" || base === "yi";
}
