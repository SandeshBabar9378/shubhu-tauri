import { Pool, types, type PoolClient } from "pg";

// Hosted Postgres (Neon, Supabase, or any other). Set DATABASE_URL, e.g.
//   postgresql://user:password@host/dbname?sslmode=require
// BIGINT (int8) comes back from pg as a string by default; every int8 column
// here (ids, epoch-ms timestamps) fits in a JS number.
types.setTypeParser(20, (v) => parseInt(v, 10));

/**
 * Bump this whenever SCHEMA_SQL changes. It is recorded in schema_migrations
 * and is also part of the in-process init cache key, so a hot reload that
 * ships new DDL re-runs the (idempotent) migration instead of trusting the
 * promise a previous module instance left behind.
 */
export const SCHEMA_VERSION = "2026-12-22-saved-albums";

// Arbitrary but stable int32 key: serializes concurrent initializers.
const MIGRATION_LOCK_KEY = 2_026_111_901;

const SCHEMA_MIGRATIONS_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    avatar TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Avatar collection (Lorelei). Additive columns: old rows keep their avatar
  -- URL, get an empty collection and are asked to finish setup once.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_style TEXT NOT NULL DEFAULT 'lorelei';
  ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_seed TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_collection JSONB NOT NULL DEFAULT '[]'::jsonb;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_setup_done BOOLEAN NOT NULL DEFAULT false;

  CREATE TABLE IF NOT EXISTS liked_songs (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    cover_url TEXT,
    duration INTEGER DEFAULT 0,
    youtube_id TEXT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, song_id)
  );
  CREATE INDEX IF NOT EXISTS idx_liked_user ON liked_songs (user_id, id DESC);

  CREATE TABLE IF NOT EXISTS playlists (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    cover_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists (user_id);

  -- Shareable playlist links. The token is created only when the owner opens
  -- the Share dialog, never at playlist creation. share_mode NULL = private.
  ALTER TABLE playlists ADD COLUMN IF NOT EXISTS share_token TEXT;
  ALTER TABLE playlists ADD COLUMN IF NOT EXISTS share_mode TEXT;
  -- Marks a playlist as a saved copy of a shared playlist ("Saved copy" tag).
  ALTER TABLE playlists ADD COLUMN IF NOT EXISTS shared_from_id TEXT;

  ALTER TABLE playlists DROP CONSTRAINT IF EXISTS playlists_share_mode_check;
  ALTER TABLE playlists ADD CONSTRAINT playlists_share_mode_check
    CHECK (share_mode IS NULL OR share_mode IN ('simple', 'one_way', 'two_way'));

  CREATE UNIQUE INDEX IF NOT EXISTS idx_playlists_share_token
    ON playlists (share_token) WHERE share_token IS NOT NULL;

  -- Two-way editors. A row is added when a signed-in user opens the link.
  CREATE TABLE IF NOT EXISTS playlist_collaborators (
    playlist_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (playlist_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_playlist_collaborators_user
    ON playlist_collaborators (user_id, added_at DESC);

  -- One row per viewer per playlist, so the first-open popup shows once.
  CREATE TABLE IF NOT EXISTS playlist_seen (
    user_id TEXT NOT NULL,
    playlist_id TEXT NOT NULL,
    seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, playlist_id)
  );

  CREATE TABLE IF NOT EXISTS playlist_songs (
    id BIGSERIAL PRIMARY KEY,
    playlist_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    cover_url TEXT,
    duration INTEGER DEFAULT 0,
    youtube_id TEXT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (playlist_id, song_id)
  );

  CREATE TABLE IF NOT EXISTS listening_history (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    cover_url TEXT,
    duration INTEGER DEFAULT 0,
    youtube_id TEXT,
    played_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_history_user ON listening_history (user_id, id DESC);

  -- Songs a user has downloaded for offline play. The audio itself lives on
  -- each device; this list is what syncs.
  CREATE TABLE IF NOT EXISTS downloads (
    user_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT,
    cover_url TEXT,
    duration INTEGER DEFAULT 0,
    youtube_id TEXT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, song_id)
  );

  CREATE TABLE IF NOT EXISTS saved_playlists (
    user_id TEXT NOT NULL,
    playlist_id TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT,
    thumbnail TEXT,
    track_count INTEGER DEFAULT 0,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, playlist_id)
  );

  -- Library folders (additive, single level). A folder only *links* to a
  -- playlist or an album; the music rows are never moved or copied, so
  -- deleting a folder can only delete folder rows and links.
  CREATE TABLE IF NOT EXISTS library_folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT lf_name_len CHECK (char_length(name) BETWEEN 1 AND 40)
  );
  CREATE INDEX IF NOT EXISTS idx_library_folders_user ON library_folders (user_id, created_at);

  -- user_id belongs to the key: playlist/album ids from the catalogue are
  -- shared between listeners, and one listener's folder must never block
  -- another's. For a single listener this is still "one item, one folder".
  CREATE TABLE IF NOT EXISTS library_folder_items (
    folder_id TEXT NOT NULL REFERENCES library_folders(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, item_type, item_id),
    CONSTRAINT lfi_type CHECK (item_type IN ('playlist', 'album'))
  );
  CREATE INDEX IF NOT EXISTS idx_library_folder_items_folder ON library_folder_items (folder_id);

  -- Albums saved to the Library, synced across every device of an account.
  CREATE TABLE IF NOT EXISTS saved_albums (
    user_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT,
    thumbnail TEXT,
    track_count INTEGER DEFAULT 0,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, album_id)
  );
  CREATE INDEX IF NOT EXISTS idx_saved_albums_user ON saved_albums (user_id, added_at DESC);

  CREATE TABLE IF NOT EXISTS followed_artists (
    user_id TEXT NOT NULL,
    browse_id TEXT NOT NULL,
    name TEXT NOT NULL,
    thumbnail TEXT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, browse_id)
  );

  -- Public artist page. One row per account (user_id UNIQUE enforces it in the
  -- database, not just in the API). The slug is frozen at creation, so renaming
  -- a profile never breaks a shared /u/<slug> link. Additive only.
  CREATE TABLE IF NOT EXISTS user_artist_pages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    slug TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    bio TEXT,
    cover_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uap_bio_len CHECK (bio IS NULL OR char_length(bio) <= 300),
    CONSTRAINT uap_cover_https CHECK (cover_url IS NULL OR cover_url LIKE 'https://%'),
    CONSTRAINT uap_slug_shape CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,29}$'),
    CONSTRAINT uap_name_len CHECK (char_length(display_name) BETWEEN 2 AND 60)
  );
  CREATE INDEX IF NOT EXISTS idx_user_artist_pages_slug ON user_artist_pages (slug);

  -- Email + PIN accounts. Credentials live apart from "users" (the profile
  -- table) so a profile upsert can never touch a PIN hash.
  CREATE TABLE IF NOT EXISTS accounts (
    user_id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL,
    pin_salt TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Login sessions. Only a hash of the cookie token is stored.
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

  -- Guest identities already folded into an account, so signing in again never
  -- resurrects items the user deleted after the first merge.
  CREATE TABLE IF NOT EXISTS merged_guests (
    guest_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    merged_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Small key/value store (holds the generated PIN-hash secret).
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS yt_cache (
    query TEXT PRIMARY KEY,
    youtube_id TEXT NOT NULL,
    title TEXT,
    duration INTEGER,
    cached_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- ── Recommendation engine ────────────────────────────────────────────────
  -- Raw listening events. Kept for co-listen pairs, the 30-day negative
  -- window and debugging; swept after 180 days. The aggregates below are what
  -- keep long-term taste alive once these are gone.
  CREATE TABLE IF NOT EXISTS listening_events (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    event TEXT NOT NULL,
    position_seconds INTEGER NOT NULL DEFAULT 0,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    completion REAL,
    quality REAL,
    negative BOOLEAN NOT NULL DEFAULT false,
    instance_id TEXT,
    session_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_listening_events_user ON listening_events (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_listening_events_song ON listening_events (user_id, song_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_listening_events_created ON listening_events (created_at);
  -- One row per (user, play instance, kind), so a re-mounted provider or a
  -- retried request can never double count.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_listening_events_instance
    ON listening_events (user_id, instance_id, event) WHERE instance_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS song_stats (
    user_id TEXT NOT NULL,
    song_id TEXT NOT NULL,
    plays INTEGER NOT NULL DEFAULT 0,
    quality_sum DOUBLE PRECISION NOT NULL DEFAULT 0,
    completions INTEGER NOT NULL DEFAULT 0,
    fast_skips INTEGER NOT NULL DEFAULT 0,
    late_skips INTEGER NOT NULL DEFAULT 0,
    replays INTEGER NOT NULL DEFAULT 0,
    likes INTEGER NOT NULL DEFAULT 0,
    playlist_adds INTEGER NOT NULL DEFAULT 0,
    last_played_at BIGINT,
    times_recommended INTEGER NOT NULL DEFAULT 0,
    times_recommended_ignored INTEGER NOT NULL DEFAULT 0,
    last_recommended_at BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, song_id)
  );

  CREATE TABLE IF NOT EXISTS artist_stats (
    user_id TEXT NOT NULL,
    artist_key TEXT NOT NULL,
    plays INTEGER NOT NULL DEFAULT 0,
    quality_sum DOUBLE PRECISION NOT NULL DEFAULT 0,
    completions INTEGER NOT NULL DEFAULT 0,
    fast_skips INTEGER NOT NULL DEFAULT 0,
    late_skips INTEGER NOT NULL DEFAULT 0,
    replays INTEGER NOT NULL DEFAULT 0,
    likes INTEGER NOT NULL DEFAULT 0,
    playlist_adds INTEGER NOT NULL DEFAULT 0,
    last_played_at BIGINT,
    times_recommended INTEGER NOT NULL DEFAULT 0,
    times_recommended_ignored INTEGER NOT NULL DEFAULT 0,
    last_recommended_at BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, artist_key)
  );

  CREATE TABLE IF NOT EXISTS album_stats (
    user_id TEXT NOT NULL,
    album_key TEXT NOT NULL,
    plays INTEGER NOT NULL DEFAULT 0,
    quality_sum DOUBLE PRECISION NOT NULL DEFAULT 0,
    completions INTEGER NOT NULL DEFAULT 0,
    fast_skips INTEGER NOT NULL DEFAULT 0,
    late_skips INTEGER NOT NULL DEFAULT 0,
    replays INTEGER NOT NULL DEFAULT 0,
    likes INTEGER NOT NULL DEFAULT 0,
    playlist_adds INTEGER NOT NULL DEFAULT 0,
    last_played_at BIGINT,
    times_recommended INTEGER NOT NULL DEFAULT 0,
    times_recommended_ignored INTEGER NOT NULL DEFAULT 0,
    last_recommended_at BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, album_key)
  );

  -- Catalog metadata. Global by design: it describes a song, not a listener.
  -- genre/language stay NULL unless a real source provided them, and the
  -- scoring renormalizes the terms it cannot evaluate.
  CREATE TABLE IF NOT EXISTS track_features (
    song_id TEXT PRIMARY KEY,
    youtube_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    artist_key TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    album_key TEXT NOT NULL DEFAULT '',
    cover_url TEXT,
    genre TEXT,
    language TEXT,
    duration INTEGER NOT NULL DEFAULT 0,
    source TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS user_profile (
    user_id TEXT PRIMARY KEY,
    long_term_json TEXT NOT NULL DEFAULT '{}',
    mood_json TEXT NOT NULL DEFAULT '{}',
    long_term_count INTEGER NOT NULL DEFAULT 0,
    signal_version INTEGER NOT NULL DEFAULT 0,
    session_id TEXT,
    session_started_at BIGINT,
    last_rebuild_at BIGINT,
    last_rebuild_day TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  -- Last slate served for each section, so Home stays stable inside a session.
  CREATE TABLE IF NOT EXISTS recommendation_slate (
    user_id TEXT NOT NULL,
    section TEXT NOT NULL,
    payload TEXT NOT NULL,
    signal_version INTEGER NOT NULL DEFAULT 0,
    built_at BIGINT NOT NULL,
    session_id TEXT,
    built_day TEXT,
    PRIMARY KEY (user_id, section)
  );
  -- ── Artist page content ─────────────────────────────────────────────────
  -- Rows the owner deliberately put on their public page. Nothing here is
  -- auto-filled from the library. Snapshot text (title/cover) keeps a shared
  -- page readable if the source changes; deleting the page cascades it all.
  CREATE TABLE IF NOT EXISTS user_artist_page_items (
    id TEXT PRIMARY KEY,
    page_id TEXT NOT NULL REFERENCES user_artist_pages(id) ON DELETE CASCADE,
    section TEXT NOT NULL,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT,
    cover_url TEXT,
    duration INTEGER NOT NULL DEFAULT 0,
    meta TEXT NOT NULL DEFAULT '{}',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uapi_section CHECK (section IN ('picks', 'playlists', 'albums', 'artist')),
    CONSTRAINT uapi_pair CHECK (
      (section = 'picks' AND item_type = 'song') OR
      (section = 'playlists' AND item_type = 'playlist') OR
      (section = 'albums' AND item_type = 'album') OR
      (section = 'artist' AND item_type = 'artist')
    ),
    CONSTRAINT uapi_title CHECK (char_length(title) BETWEEN 1 AND 200),
    CONSTRAINT uapi_cover CHECK (cover_url IS NULL OR cover_url LIKE 'https://%'),
    CONSTRAINT uapi_duration CHECK (duration BETWEEN 0 AND 86400),
    UNIQUE (page_id, section, item_type, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_uap_items_page
    ON user_artist_page_items (page_id, section, position, created_at);

  -- The artist row is a list now (up to ARTIST_SECTION_LIMITS.artist), so the
  -- old "one artist pick per page" index is removed. Additive migration: no
  -- existing row is deleted.
  DROP INDEX IF EXISTS idx_uap_items_single_artist;

  -- Row order (and a title column reserved for a later editing UI). Missing
  -- rows mean "default order", so a page never needs seeding.
  CREATE TABLE IF NOT EXISTS user_artist_page_sections (
    page_id TEXT NOT NULL REFERENCES user_artist_pages(id) ON DELETE CASCADE,
    section TEXT NOT NULL,
    position INTEGER NOT NULL,
    title TEXT,
    PRIMARY KEY (page_id, section),
    CONSTRAINT uaps_section CHECK (section IN ('picks', 'playlists', 'albums', 'artist')),
    CONSTRAINT uaps_position CHECK (position BETWEEN 0 AND 3),
    CONSTRAINT uaps_title CHECK (title IS NULL OR char_length(title) BETWEEN 1 AND 60)
  );

  -- Artists a listener added to the Library "Artists" row. Points at a public
  -- artist page by its frozen slug, so deleting that page removes the cards.
  CREATE TABLE IF NOT EXISTS user_library_artists (
    user_id TEXT NOT NULL,
    slug TEXT NOT NULL REFERENCES user_artist_pages(slug) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    cover_url TEXT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, slug)
  );
  CREATE INDEX IF NOT EXISTS idx_user_library_artists
    ON user_library_artists (user_id, added_at DESC);

  -- Podcasts the listener saved to their Library (YouTube Music shows).
  -- Like saved playlists: a snapshot card, deletable from the same Library
  -- surface. Additive only.
  CREATE TABLE IF NOT EXISTS saved_podcasts (
    user_id TEXT NOT NULL,
    podcast_id TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT,
    thumbnail TEXT,
    episode_count INTEGER DEFAULT 0,
    added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, podcast_id)
  );
  CREATE INDEX IF NOT EXISTS idx_saved_podcasts_user ON saved_podcasts (user_id, added_at DESC);

  -- Folders can hold podcasts too. The CHECK is dropped and re-added so older
  -- databases gain the new value without rewriting rows.
  ALTER TABLE library_folder_items DROP CONSTRAINT IF EXISTS lfi_type;
  ALTER TABLE library_folder_items
    ADD CONSTRAINT lfi_type CHECK (item_type IN ('playlist', 'album', 'podcast'));

  -- ── Listening Parties (Jam) ───────────────────────────────────────────────
  -- One row per party. The host's client is the clock, but this table is the
  -- single authority: every playback/queue mutation is written here (under a
  -- row lock) and only then broadcast over Ably. The version column is the
  -- optimistic concurrency token that keeps simultaneous members in line.
  CREATE TABLE IF NOT EXISTS jams (
    id TEXT PRIMARY KEY,
    host_user_id TEXT NOT NULL,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    settings JSONB NOT NULL DEFAULT '{"locked":false}'::jsonb,
    playback JSONB NOT NULL DEFAULT '{}'::jsonb,
    queue JSONB NOT NULL DEFAULT '[]'::jsonb,
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ,
    CONSTRAINT jam_status CHECK (status IN ('active', 'ended'))
  );
  CREATE INDEX IF NOT EXISTS idx_jams_host ON jams (host_user_id, status);
  CREATE INDEX IF NOT EXISTS idx_jams_active ON jams (status, created_at DESC);

  -- The rotating join code for each party, one row per party. A rotation
  -- overwrites this row in place, so the previous code stops matching at the
  -- exact moment the new one is issued (no grace window).
  CREATE TABLE IF NOT EXISTS jam_codes (
    jam_id TEXT PRIMARY KEY REFERENCES jams(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    display_code TEXT NOT NULL,
    slot BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_jam_codes_expiry ON jam_codes (expires_at);

  -- Membership by stable identity (account id or guest device id). The name a
  -- guest types at join lives here and never overwrites their Shubhu profile.
  CREATE TABLE IF NOT EXISTS jam_members (
    jam_id TEXT NOT NULL REFERENCES jams(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar TEXT,
    role TEXT NOT NULL DEFAULT 'guest',
    status TEXT NOT NULL DEFAULT 'active',
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (jam_id, user_id),
    CONSTRAINT jam_member_role CHECK (role IN ('host', 'guest')),
    CONSTRAINT jam_member_status CHECK (status IN ('active', 'kicked', 'left')),
    CONSTRAINT jam_member_name CHECK (char_length(display_name) BETWEEN 2 AND 24)
  );
  CREATE INDEX IF NOT EXISTS idx_jam_members_jam ON jam_members (jam_id, status, joined_at);

  -- Chat. Server-published so every message is validated, rate-limited and
  -- persisted before anyone sees it.
  CREATE TABLE IF NOT EXISTS jam_messages (
    id BIGSERIAL PRIMARY KEY,
    jam_id TEXT NOT NULL REFERENCES jams(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT jam_message_len CHECK (char_length(body) BETWEEN 1 AND 500)
  );
  CREATE INDEX IF NOT EXISTS idx_jam_messages ON jam_messages (jam_id, id DESC);

  -- Devices signed into one account. This is the Spotify-Connect surface:
  -- the phone/laptop each write a heartbeat here, and a playback command can
  -- move the music from one of them to another.
  CREATE TABLE IF NOT EXISTS listening_devices (
    user_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    name TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT '',
    output TEXT NOT NULL DEFAULT '',
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    is_playing BOOLEAN NOT NULL DEFAULT FALSE,
    track JSONB,
    position DOUBLE PRECISION NOT NULL DEFAULT 0,
    duration DOUBLE PRECISION NOT NULL DEFAULT 0,
    state_at BIGINT NOT NULL DEFAULT 0,
    last_seen BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, device_id)
  );
  CREATE INDEX IF NOT EXISTS idx_listening_devices_seen
    ON listening_devices (user_id, last_seen DESC);

  -- One-shot transfer commands. Ably delivers them instantly; the target also
  -- polls, so a short socket blip can never strand a tap.
  CREATE TABLE IF NOT EXISTS connect_commands (
    id BIGSERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    source_device_id TEXT NOT NULL,
    target_device_id TEXT NOT NULL,
    action TEXT NOT NULL,
    track JSONB,
    position DOUBLE PRECISION NOT NULL DEFAULT 0,
    is_playing BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT NOT NULL,
    delivered_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_connect_commands_target
    ON connect_commands (user_id, target_device_id, delivered_at);

  -- ── Live radio ────────────────────────────────────────────────────────────
  -- Kept completely separate from song history / liked songs / playlists so
  -- radio activity never leaks into song recommendations. Timestamps are
  -- epoch milliseconds written by the app clock.
  CREATE TABLE IF NOT EXISTS radio_preferences (
    user_id TEXT PRIMARY KEY,
    country_code TEXT NOT NULL DEFAULT 'IN',
    state TEXT,
    preferred_languages JSONB NOT NULL DEFAULT '[]'::jsonb,
    onboarding_complete BOOLEAN NOT NULL DEFAULT false,
    updated_at BIGINT NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS radio_favorites (
    user_id TEXT NOT NULL,
    station_id TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    station JSONB NOT NULL,
    PRIMARY KEY (user_id, station_id)
  );
  CREATE INDEX IF NOT EXISTS idx_radio_favorites_user
    ON radio_favorites (user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS radio_recently_played (
    user_id TEXT NOT NULL,
    station_id TEXT NOT NULL,
    last_played_at BIGINT NOT NULL,
    station JSONB NOT NULL,
    PRIMARY KEY (user_id, station_id)
  );
  CREATE INDEX IF NOT EXISTS idx_radio_recently_played_user
    ON radio_recently_played (user_id, last_played_at DESC);

  CREATE TABLE IF NOT EXISTS radio_last_played (
    user_id TEXT PRIMARY KEY,
    station_id TEXT NOT NULL,
    played_at BIGINT NOT NULL,
    station JSONB NOT NULL
  );

  CREATE TABLE IF NOT EXISTS radio_feedback (
    user_id TEXT NOT NULL,
    station_id TEXT NOT NULL,
    feedback TEXT NOT NULL CHECK (feedback IN ('more', 'less')),
    created_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, station_id)
  );

  -- Short-lived cache for Radio Browser responses and stream validation probes.
  CREATE TABLE IF NOT EXISTS radio_cache (
    cache_key TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    expires_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  );

  -- ── Podcast listening state ──────────────────────────────────────────────
  -- Kept separate from song history, radio state and liked songs. The episode
  -- JSON carries the playable track plus its show metadata.
  CREATE TABLE IF NOT EXISTS podcast_last_played (
    user_id TEXT PRIMARY KEY,
    episode_id TEXT NOT NULL,
    episode JSONB NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    updated_at BIGINT NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS podcast_history (
    user_id TEXT NOT NULL,
    episode_id TEXT NOT NULL,
    episode JSONB NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    last_played_at BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, episode_id)
  );
  CREATE INDEX IF NOT EXISTS idx_podcast_history_user
    ON podcast_history (user_id, last_played_at DESC);

`;

interface DbState {
  pool: Pool | null;
  ready: Promise<void> | null;
  /** SCHEMA_VERSION the cached `ready` promise was built for. */
  version: string | null;
}

// Survive Next.js dev hot reloads without leaking connection pools.
const g = globalThis as unknown as { __shubhuDb?: DbState };
const state: DbState = (g.__shubhuDb ??= { pool: null, ready: null, version: null });

function createPool(connection?: string, max?: number): Pool {
  const raw = connection ?? process.env.DATABASE_URL;
  if (!raw) {
    throw new Error(
      "DATABASE_URL is not set. Add your Neon/Supabase Postgres connection string to .env (see README).",
    );
  }
  const url = new URL(raw);
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  // Managed Postgres requires TLS. Some providers' pooler certificates are not
  // in Node's trust store, so for those encryption is on but verification is
  // opt-in (DATABASE_SSL_VERIFY=1).
  // Neon's certificates are publicly trusted, so verify them there.
  const strict = process.env.DATABASE_SSL_VERIFY === "1" || url.hostname.endsWith(".neon.tech");
  url.searchParams.delete("sslmode");
  return new Pool({
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: strict },
    max: max ?? Number(process.env.DATABASE_POOL_MAX || 5),
    idleTimeoutMillis: 20_000,
  });
}

/**
 * Applies the full, idempotent schema on the *same* pool the app queries.
 *
 * Running the DDL here (instead of on DATABASE_URL_UNPOOLED) is deliberate:
 * a pooled/unpooled pair can point at different Neon branches, and a migration
 * that lands on the wrong database is exactly how tables go missing while the
 * app keeps returning HTTP 200 fallbacks.
 *
 * The transaction + advisory lock make concurrent cold starts safe: one
 * initializer runs the DDL, the rest wait, then everyone uses the schema.
 * Failures are re-thrown, never swallowed.
 */
async function migrate(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(SCHEMA_MIGRATIONS_SQL);
    await client.query(SCHEMA_SQL);
    await client.query(
      "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
      [SCHEMA_VERSION],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Explicit entry point for scripts and tests. Runs the idempotent DDL against
 * the configured database even if this process already initialized it.
 */
export async function migrateDatabase(): Promise<void> {
  if (!state.pool) state.pool = createPool();
  await migrate(state.pool);
}

async function ready(): Promise<Pool> {
  if (!state.pool) state.pool = createPool();
  // Re-run when there is no promise yet, or when a hot reload shipped a newer
  // SCHEMA_VERSION. Without the version check, a process that started before a
  // DDL change would keep using the old schema forever.
  if (!state.ready || state.version !== SCHEMA_VERSION) {
    const pool = state.pool;
    state.version = SCHEMA_VERSION;
    state.ready = migrate(pool).then(
      () => undefined,
      (err) => {
        state.ready = null; // retry on the next request
        state.version = null;
        throw err;
      },
    );
  }
  await state.ready;
  return state.pool;
}

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
}

function wrap(runner: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }): Queryable {
  const query = async <T,>(sql: string, params: unknown[] = []) => (await runner.query(sql, params)).rows as T[];
  return {
    query,
    queryOne: async <T,>(sql: string, params: unknown[] = []) => (await query<T>(sql, params))[0],
  };
}

/** Run a statement. Placeholders are $1, $2, ... */
export async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return wrap(await ready()).query<T>(sql, params);
}

export async function queryOne<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  return wrap(await ready()).queryOne<T>(sql, params);
}

/** Run several statements atomically; rolls back if `fn` throws. */
export async function withTransaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const pool = await ready();
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(wrap(client));
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
