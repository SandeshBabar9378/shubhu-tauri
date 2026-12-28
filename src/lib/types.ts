/**
 * Why a track is in the queue. Only the Smart Queue path sets this; manual
 * additions are tagged at their entry point and legacy (pre-migration) queue
 * items default to "legacy".
 */
export type QueueSource =
  | "seed"
  | "bridge"
  | "profile"
  | "fallback"
  | "manual"
  | "legacy";

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  localArtwork?: string;
  duration: number; // in seconds
  youtubeId?: string;
  artistId?: string;
  previewUrl?: string;
  genre?: string;
  language?: string;
  /** Provenance of the queue slot; used by refill and for debugging. */
  queueSource?: QueueSource;
  /**
   * A direct, legally downloadable audio URL. Only providers that own or are
   * licensed to distribute the audio may set this (never YouTube).
   */
  downloadUrl?: string;
  downloadMimeType?: string;
  /** Expected byte size, when the provider knows it. */
  fileSize?: number;
  /** "test" marks the isolated temporary provider; "mediastore" for Android native music. */
  source?: "test" | "youtube" | "external" | "mediastore";
  /** Android MediaStore URI used only by the native audio transport. */
  contentUri?: string;
  isTest?: boolean;
  /** True for a podcast episode, so the player can show episode controls. */
  isPodcast?: boolean;
  /** Podcast show metadata, saved so Continue Listening can link back. */
  podcastShowId?: string;
  podcastShowTitle?: string;
  podcastShowThumbnail?: string;
  podcastAuthor?: string;
  podcastMeta?: string;
}

export type ShareMode = "one_way" | "two_way";

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  coverUrl?: string;
  trackCount?: number;
  tracks?: Track[];
  userId?: string;
  /** Share mode of this playlist; null/undefined means private. */
  shareMode?: ShareMode | null;
  /** Share token, present only after the owner opened the Share dialog. */
  shareToken?: string | null;
  /** Set when this playlist is a saved copy of a shared playlist. */
  sharedFromId?: string | null;
}

/** A playlist that appears under Library → Shared with me. */
export interface SharedWithMePlaylist {
  /** "reference" = live two-way playlist; "copy" = saved one-way copy. */
  kind: "reference" | "copy";
  id: string;
  name: string;
  ownerName: string;
  /** Null for a saved copy (it is private and has no live mode). */
  shareMode: ShareMode | null;
  shareToken: string | null;
  trackCount: number;
  tracks: Track[];
  coverUrl?: string;
}

export interface SavedPlaylist {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  trackCount: number;
}

/** An album the listener saved to their Library (local-only, like followed artists). */
export interface SavedAlbum {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  trackCount: number;
}

export interface FollowedArtist {
  browseId: string;
  name: string;
  thumbnail: string;
}

/**
 * One saved avatar. Only the configuration is stored; the SVG is rebuilt from
 * the style, seed and options, so saved avatars stay identical on every device.
 */
export interface UserAvatar {
  id: string;
  style: string;
  seed: string;
  options?: Record<string, string | number | boolean>;
}

export interface UserProfile {
  id: string;
  username: string;
  avatar: string;
  /** Present only for signed-in accounts; guests have none. */
  email?: string;
  /** Avatar style of the active avatar (currently always "lorelei"). */
  avatarStyle?: string;
  /** Seed of the active avatar; absent when the profile uses the default. */
  avatarSeed?: string;
  /** Up to six saved avatars, newest last. */
  avatarCollection?: UserAvatar[];
  /** True once the first-time avatar setup has been finished. */
  avatarSetupDone?: boolean;
}

/** A podcast show saved to the Library (keyed by the YouTube Music browseId). */
export interface SavedPodcast {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  episodeCount: number;
}

/** One podcast episode as returned by the catalogue browse endpoint. */
export interface PodcastEpisode {
  videoId: string;
  title: string;
  /** Show name / channel that published the episode. */
  show: string;
  thumbnail: string;
  duration: number;
  /** Human-readable date or "• 12K views" style suffix, shown as-is. */
  meta?: string;
  description?: string;
}

