/**
 * Server-side authority for Connect devices.
 *
 * Every device writes a heartbeat, the same account sees the whole list, and a
 * command is written once to Postgres, then published over Ably so the target
 * reacts instantly. The target also polls, which makes delivery reliable even
 * when a websocket is asleep or the key is missing in a local environment.
 */

import {
  createHttpClient,
  type PubSubHttpClient,
  type TokenRequest,
} from "@ably/pubsub-server";
import { query, queryOne } from "@/lib/db";
import {
  CONNECT_COMMAND_TTL_MS,
  buildConnectCapabilities,
  connectChannelName,
  isConnectAction,
  normaliseDeviceName,
  type ConnectAction,
  type ConnectCommand,
  type ConnectDevice,
} from "@/lib/connect";
import type { Track } from "@/lib/types";

interface DeviceRow {
  user_id: string;
  device_id: string;
  name: string;
  platform: string | null;
  output: string | null;
  is_active: boolean;
  is_playing: boolean;
  track: unknown;
  position: number | string | null;
  duration: number | string | null;
  state_at: number | string | null;
  last_seen: number | string | null;
}

interface CommandRow {
  id: number | string;
  action: string;
  source_device_id: string;
  target_device_id: string;
  track: unknown;
  position: number | string | null;
  is_playing: boolean;
  created_at: number | string;
}

let restClient: PubSubHttpClient | null = null;
let restKey: string | null = null;

export function isConnectRealtimeConfigured(): boolean {
  return Boolean(process.env.ABLY_API_KEY);
}

function ablyRest(): PubSubHttpClient | null {
  const key = process.env.ABLY_API_KEY;
  if (!key) return null;
  if (!restClient || restKey !== key) {
    restClient = createHttpClient({ key, queryTime: false });
    restKey = key;
  }
  return restClient;
}

function toTrack(raw: unknown): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Partial<Track>;
  if (typeof t.id !== "string" || !t.id) return null;
  if (typeof t.title !== "string") return null;
  return {
    id: t.id,
    title: t.title,
    artist: typeof t.artist === "string" ? t.artist : "Unknown artist",
    album: typeof t.album === "string" ? t.album : "",
    coverUrl: typeof t.coverUrl === "string" ? t.coverUrl : "",
    duration: Number.isFinite(Number(t.duration)) ? Number(t.duration) : 0,
    ...(typeof t.youtubeId === "string" ? { youtubeId: t.youtubeId } : {}),
    ...(typeof t.artistId === "string" ? { artistId: t.artistId } : {}),
    ...(t.isPodcast === true ? { isPodcast: true } : {}),
  };
}

function number(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function toDevice(row: DeviceRow, now: number): ConnectDevice {
  const lastSeen = number(row.last_seen);
  return {
    deviceId: row.device_id,
    name: row.name,
    platform: row.platform ?? "",
    output: row.output ?? "",
    isActive: row.is_active === true,
    isPlaying: row.is_playing === true,
    track: toTrack(row.track),
    position: number(row.position),
    duration: number(row.duration),
    stateAt: number(row.state_at),
    lastSeen,
    isOnline: now - lastSeen <= 120_000,
  };
}

function toCommand(row: CommandRow): ConnectCommand | null {
  if (!isConnectAction(row.action)) return null;
  return {
    id: number(row.id),
    action: row.action,
    sourceDeviceId: row.source_device_id,
    targetDeviceId: row.target_device_id,
    track: toTrack(row.track),
    position: number(row.position),
    isPlaying: row.is_playing === true,
    createdAt: number(row.created_at),
  };
}

export interface HeartbeatInput {
  userId: string;
  deviceId: string;
  name: string;
  platform: string;
  output: string;
  isActive: boolean;
  isPlaying: boolean;
  track: Track | null;
  position: number;
  duration: number;
}

function clipped(value: string, max: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Upsert this device, then (only when it claims playback) make it the single
 * active device for the account. A paused device must never steal the active
 * flag from a laptop that is still playing, which is why the second statement
 * only runs for `isActive`.
 */
export async function saveHeartbeat(input: HeartbeatInput): Promise<ConnectDevice[]> {
  const now = Date.now();
  const name = normaliseDeviceName(input.name) ?? "This device";
  const position = Math.max(0, number(input.position));
  const duration = Math.max(0, number(input.duration));
  const track = input.track ? JSON.stringify(input.track) : null;

  await query(
    `INSERT INTO listening_devices
       (user_id, device_id, name, platform, output, is_active, is_playing, track,
        position, duration, state_at, last_seen)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $11)
     ON CONFLICT (user_id, device_id) DO UPDATE SET
       name = EXCLUDED.name,
       platform = EXCLUDED.platform,
       output = EXCLUDED.output,
       is_active = CASE
         WHEN EXCLUDED.is_active THEN TRUE
         ELSE listening_devices.is_active
       END,
       is_playing = EXCLUDED.is_playing,
       track = EXCLUDED.track,
       position = EXCLUDED.position,
       duration = EXCLUDED.duration,
       state_at = EXCLUDED.state_at,
       last_seen = EXCLUDED.last_seen`,
    [
      input.userId,
      input.deviceId,
      name,
      clipped(input.platform, 40),
      clipped(input.output, 80),
      input.isActive === true,
      input.isPlaying === true,
      track,
      position,
      duration,
      now,
    ],
  );

  if (input.isActive) {
    await query(
      `UPDATE listening_devices SET is_active = (device_id = $2) WHERE user_id = $1`,
      [input.userId, input.deviceId],
    );
  }

  // Devices that have not been seen for a week are not "your devices" any more.
  await query("DELETE FROM listening_devices WHERE user_id = $1 AND last_seen < $2", [
    input.userId,
    now - 7 * 24 * 60 * 60 * 1000,
  ]);

  return listDevices(input.userId);
}

export async function listDevices(userId: string): Promise<ConnectDevice[]> {
  const rows = await query<DeviceRow>(
    `SELECT * FROM listening_devices
      WHERE user_id = $1 AND last_seen > $2
      ORDER BY is_active DESC, last_seen DESC`,
    [userId, Date.now() - 7 * 24 * 60 * 60 * 1000],
  );
  const now = Date.now();
  return rows.map((row) => toDevice(row, now));
}

export async function getDevice(
  userId: string,
  deviceId: string,
): Promise<ConnectDevice | null> {
  const row = await queryOne<DeviceRow>(
    "SELECT * FROM listening_devices WHERE user_id = $1 AND device_id = $2",
    [userId, deviceId],
  );
  return row ? toDevice(row, Date.now()) : null;
}

/**
 * Sends one command. Only a device that belongs to the same account can be a
 * target, which is what stops a leaked device id from controlling strangers.
 */
export async function enqueueCommand(input: {
  userId: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  action: ConnectAction;
  track: Track | null;
  position: number;
  isPlaying: boolean;
}): Promise<ConnectCommand | null> {
  const target = await getDevice(input.userId, input.targetDeviceId);
  if (!target) return null;
  if (!target.isOnline) return null;

  const now = Date.now();
  const row = await queryOne<CommandRow>(
    `INSERT INTO connect_commands
       (user_id, source_device_id, target_device_id, action, track, position,
        is_playing, created_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
     RETURNING id, action, source_device_id, target_device_id, track, position,
               is_playing, created_at`,
    [
      input.userId,
      input.sourceDeviceId,
      input.targetDeviceId,
      input.action,
      input.track ? JSON.stringify(input.track) : null,
      Math.max(0, number(input.position)),
      input.isPlaying === true,
      now,
    ],
  );
  const command = row ? toCommand(row) : null;
  if (!command) return null;

  if (input.action === "transfer" || input.action === "play") {
    await query(
      `UPDATE listening_devices SET is_active = (device_id = $2) WHERE user_id = $1`,
      [input.userId, input.targetDeviceId],
    );
  }

  await publishCommand(input.userId, command);
  return command;
}

async function publishCommand(userId: string, command: ConnectCommand): Promise<void> {
  const rest = ablyRest();
  if (!rest) return;
  try {
    await rest.channels.get(connectChannelName(userId)).publish("command", {
      ...command,
      track: command.track ?? null,
    });
  } catch (err) {
    // The row is already committed; the target's poll picks it up.
    console.error("[connect] Ably publish failed:", err);
  }
}

/** Undelivered commands for one device. They are marked delivered atomically. */
export async function takePendingCommands(
  userId: string,
  deviceId: string,
): Promise<ConnectCommand[]> {
  const cutoff = Date.now() - CONNECT_COMMAND_TTL_MS;
  const rows = await query<CommandRow>(
    `UPDATE connect_commands
        SET delivered_at = $4
      WHERE id IN (
        SELECT id FROM connect_commands
         WHERE user_id = $1 AND target_device_id = $2
           AND delivered_at IS NULL AND created_at > $3
         ORDER BY id ASC
         LIMIT 20
      )
      RETURNING id, action, source_device_id, target_device_id, track, position,
                is_playing, created_at`,
    [userId, deviceId, cutoff, Date.now()],
  );
  return rows.map(toCommand).filter((cmd): cmd is ConnectCommand => Boolean(cmd));
}

export async function createConnectToken(userId: string): Promise<TokenRequest | null> {
  const rest = ablyRest();
  if (!rest) return null;
  return rest.auth.createTokenRequest({
    clientId: userId,
    capability: JSON.stringify(buildConnectCapabilities(userId)),
    ttl: 60 * 60 * 1000,
  });
}

/** Called on sign-out so the account's other devices stop listing this one. */
export async function removeDevice(userId: string, deviceId: string): Promise<void> {
  await query("DELETE FROM listening_devices WHERE user_id = $1 AND device_id = $2", [
    userId,
    deviceId,
  ]);
}
