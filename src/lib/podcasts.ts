import type { Track } from "@/lib/types";

export interface PodcastShow {
  browseId: string;
  title: string;
  author: string;
  thumbnail: string;
}

export interface PodcastEpisodeItem {
  videoId: string;
  title: string;
  show: string;
  thumbnail: string;
  duration: number;
  meta?: string;
  description?: string;
  showId?: string;
  showTitle?: string;
  author?: string;
  showThumbnail?: string;
  episodeNumber?: number | null;
}

export interface PodcasterSummary {
  name: string;
  thumbnail: string;
  note: string;
  showTitle: string;
  showCount: number;
  shows: PodcastShow[];
  description?: string;
}

export type PodcastCategoryIcon =
  | "news"
  | "comedy"
  | "education"
  | "spirituality"
  | "stories"
  | "history"
  | "technology"
  | "business"
  | "health"
  | "entertainment"
  | "religion"
  | "motivation";

export interface PodcastCategory {
  slug: string;
  title: string;
  subtitle: string;
  query: string;
  from: string;
  to: string;
  icon: PodcastCategoryIcon;
}

export const PODCAST_CATEGORIES: PodcastCategory[] = [
  {
    slug: "news",
    title: "News",
    subtitle: "Daily headlines and deep dives",
    query: "indian news podcast hindi",
    from: "#0ea5e9",
    to: "#1d4ed8",
    icon: "news",
  },
  {
    slug: "comedy",
    title: "Comedy",
    subtitle: "Laughs, banter and desi humour",
    query: "indian comedy podcast hindi",
    from: "#f59e0b",
    to: "#dc2626",
    icon: "comedy",
  },
  {
    slug: "education",
    title: "Education",
    subtitle: "Learn something new every day",
    query: "educational podcast hindi",
    from: "#10b981",
    to: "#0f766e",
    icon: "education",
  },
  {
    slug: "spirituality",
    title: "Spirituality",
    subtitle: "Gita, Sadhguru, Osho and more",
    query: "spiritual podcast hindi",
    from: "#8b5cf6",
    to: "#5b21b6",
    icon: "spirituality",
  },
  {
    slug: "stories",
    title: "Stories",
    subtitle: "Kahaniyan, dramas and storytelling",
    query: "hindi kahani stories podcast",
    from: "#ec4899",
    to: "#9d174d",
    icon: "stories",
  },
  {
    slug: "history",
    title: "History",
    subtitle: "India's past, retold",
    query: "indian history podcast",
    from: "#d97706",
    to: "#78350f",
    icon: "history",
  },
  {
    slug: "technology",
    title: "Technology",
    subtitle: "Tech, startups and the future",
    query: "technology podcast hindi",
    from: "#06b6d4",
    to: "#0e7490",
    icon: "technology",
  },
  {
    slug: "business",
    title: "Business",
    subtitle: "Money, markets and builders",
    query: "indian business podcast",
    from: "#64748b",
    to: "#0f172a",
    icon: "business",
  },
  {
    slug: "health",
    title: "Health and Wellness",
    subtitle: "Fitness, mind and better living",
    query: "health wellness podcast hindi",
    from: "#22c55e",
    to: "#15803d",
    icon: "health",
  },
  {
    slug: "entertainment",
    title: "Entertainment",
    subtitle: "Bollywood, cinema and pop culture",
    query: "bollywood entertainment podcast",
    from: "#f43f5e",
    to: "#be123c",
    icon: "entertainment",
  },
  {
    slug: "religion",
    title: "Religion",
    subtitle: "Bhakti, katha and devotional talks",
    query: "bhakti devotional podcast hindi",
    from: "#eab308",
    to: "#a16207",
    icon: "religion",
  },
  {
    slug: "motivation",
    title: "Motivation",
    subtitle: "Mindset, habits and self-growth",
    query: "motivation podcast hindi",
    from: "#fb7185",
    to: "#7c3aed",
    icon: "motivation",
  },
];

export interface PodcastDiscoveryResponse {
  trending: PodcastShow[];
  popularIndia: PodcastShow[];
  recommended: PodcastShow[];
  recommendedBasis: "personal" | "popular";
  podcasters: PodcasterSummary[];
  generatedAt: number;
}

export interface PodcastEpisodePage {
  items: PodcastEpisodeItem[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PodcasterResponse {
  name: string;
  thumbnail: string;
  description?: string;
  podcasts: PodcastShow[];
  episodes: PodcastEpisodeItem[];
}

export interface PodcastCategoryResponse {
  category: PodcastCategory;
  shows: PodcastShow[];
}

/** Find a supported category by its URL slug. */
export function getPodcastCategory(slug: string): PodcastCategory | null {
  return PODCAST_CATEGORIES.find((category) => category.slug === slug) ?? null;
}

/** Episode number only when the title actually includes one. */
export function episodeNumberFrom(title: string): number | null {
  const match = /\b(?:episode|ep\.?|#)\s*(\d{1,4})\b/i.exec(title);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function formatEpisodeDuration(seconds: number): string {
  const value = Math.max(0, Math.round(seconds || 0));
  if (value <= 0) return "";
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;
  if (hours > 0) return `${hours} hr ${minutes} min`;
  if (minutes > 0) return `${minutes} min`;
  return `${secs} sec`;
}

/** Builds a playable Track that is explicitly marked as a podcast episode. */
export function podcastEpisodeToTrack(episode: PodcastEpisodeItem): Track {
  const showId = episode.showId || "";
  const showTitle = episode.showTitle || episode.show || "Podcast";
  return {
    id: episode.videoId,
    title: episode.title,
    artist: episode.author || showTitle,
    album: showTitle,
    coverUrl: episode.thumbnail || episode.showThumbnail || "",
    duration: episode.duration || 0,
    youtubeId: episode.videoId,
    isPodcast: true,
    podcastShowId: showId || undefined,
    podcastShowTitle: showTitle,
    podcastShowThumbnail: episode.showThumbnail || episode.thumbnail || undefined,
    podcastAuthor: episode.author || undefined,
    podcastMeta: episode.meta,
  };
}

/** The podcast show page for a saved episode or episode card. */
export function podcastShowHrefForEpisode(episode: { showId?: string; podcastShowId?: string }): string | null {
  const id = episode.showId || episode.podcastShowId;
  return id ? `/podcast/${id}` : null;
}

export function progressRatio(position: number, duration: number): number {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, Math.min(1, position / duration));
}

export function progressLabel(position: number, duration: number): string {
  const safePos = Math.max(0, Math.round(position || 0));
  const safeDur = Math.max(0, Math.round(duration || 0));
  if (safeDur <= 0) return "";
  const pct = Math.round(progressRatio(safePos, safeDur) * 100);
  return `${pct}% listened`;
}
