"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  PubSubClient,
  RealtimeChannel,
  TokenRequest,
} from "@ably/pubsub-device";
import { usePlayer } from "@/context/PlayerContext";
import { getPlaybackClockSnapshot } from "@/context/playbackClock";
import { detachJamBridge, jamBridge } from "@/lib/jamBridge";
import type { JamTransportIntent } from "@/lib/jamBridge";
import {
  jamChannelName,
  playbackTargetSeconds,
  shouldSeek,
  shouldStopForEmptyParty,
  type JamMember,
  type JamMessage,
  type JamReaction,
  type JamSnapshot,
  type JamStatePatch,
} from "@/lib/jam";
import type { Track } from "@/lib/types";

/**
 * Listening parties on the client.
 *
 * The server is the authority. This provider keeps a mirror of the committed
 * state, forwards every local gesture through /actions, and applies the state
 * events the server publishes. It drives the player through the shared
 * `jamBridge` seam, so PlayerContext itself stays unaware of parties.
 */

export type JamStatus = "idle" | "loading" | "connected" | "error";

/** A mutation as the UI expresses it; the version is attached by `act`. */
export type JamIntentInput =
  | { type: "play" | "pause" }
  | { type: "seek"; position: number }
  | { type: "next" | "prev"; expectedTrackId?: string }
  | { type: "trackEnded"; expectedTrackId: string }
  | { type: "playNow"; track: Track }
  | { type: "enqueue"; track: Track }
  | { type: "removeFromQueue"; index: number }
  | { type: "moveQueueItem"; from: number; to: number }
  | { type: "setLocked"; locked: boolean };

export interface JamContextValue {
  status: JamStatus;
  jam: JamSnapshot | null;
  role: "host" | "guest" | null;
  error: string | null;
  onlineIds: Set<string>;
  /** True while the live socket is attached; false means poll-based sync. */
  live: boolean;
  roomCode: string | null;
  codeExpiresAt: number | null;
  createJam: (name?: string) => Promise<boolean>;
  joinJam: (code: string, displayName: string) => Promise<boolean>;
  leaveJam: () => Promise<void>;
  endJam: () => Promise<void>;
  sendMessage: (body: string) => Promise<boolean>;
  /** Quick reactions: the newest few, each shown for a short animation. */
  reactions: JamReaction[];
  sendReaction: (emoji: string) => Promise<void>;
  kick: (userId: string) => Promise<boolean>;
  removeFromQueue: (index: number) => Promise<void>;
  setLocked: (locked: boolean) => Promise<void>;
  rotateCode: () => Promise<void>;
  refresh: () => Promise<void>;
  clearError: () => void;
}

const JamContext = createContext<JamContextValue | null>(null);

const SYNC_INTERVAL_MS = 5000;
const SEEK_COMMIT_MS = 900;
const POLL_INTERVAL_MS = 2500;
// A live socket can still miss a message while its channels attach, or during a
// short blip. A slow snapshot check heals those gaps without the fast poll.
const LIVE_RECONCILE_MS = 15000;

function sameQueueIds(a: Track[], b: Track[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i].id !== b[i].id) return false;
  return true;
}

export function JamProvider({ children }: { children: React.ReactNode }) {
  const player = usePlayer();
  const playerRef = useRef(player);
  playerRef.current = player;

  const userId = player.user?.id ?? null;

  const [status, setStatus] = useState<JamStatus>("idle");
  const [jam, setJam] = useState<JamSnapshot | null>(null);
  const [role, setRole] = useState<"host" | "guest" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set());
  const [reactions, setReactions] = useState<JamReaction[]>([]);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [codeExpiresAt, setCodeExpiresAt] = useState<number | null>(null);
  const [live, setLive] = useState(false);

  const jamRef = useRef<JamSnapshot | null>(null);
  jamRef.current = jam;
  const versionRef = useRef(0);
  const roleRef = useRef<"host" | "guest" | null>(null);
  roleRef.current = role;
  const userIdRef = useRef<string | null>(null);
  userIdRef.current = userId;
  const stateRef = useRef<JamStatePatch | null>(null);
  const lastSeekRef = useRef<{ at: number; position: number } | null>(null);
  /** The last version whose transport side effects ran on this device. */
  const appliedVersionRef = useRef(-1);
  /** The track the party last committed, used when the queue is cleared. */
  const lastJamTrackRef = useRef<string | null>(null);

  const clientRef = useRef<PubSubClient | null>(null);
  const channelsRef = useRef<RealtimeChannel[]>([]);

  const clearError = useCallback(() => setError(null), []);

  /** Adds a reaction once and removes it when its animation is over. */
  const addReaction = useCallback((reaction: JamReaction) => {
    setReactions((prev) =>
      prev.some((item) => item.id === reaction.id) ? prev : [...prev.slice(-15), reaction],
    );
    window.setTimeout(() => {
      setReactions((prev) => prev.filter((item) => item.id !== reaction.id));
    }, 3200);
  }, []);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { res, data };
  }, []);

  /** Wraps a player call that came from the party, not from this device. */
  const remote = useCallback(<T,>(fn: () => T): T => {
    jamBridge.applyingRemote = true;
    try {
      return fn();
    } finally {
      jamBridge.applyingRemote = false;
    }
  }, []);

  const detachClient = useCallback(async () => {
    for (const channel of channelsRef.current) {
      try {
        channel.unsubscribe();
        await channel.detach();
      } catch {
        /* already gone */
      }
    }
    channelsRef.current = [];
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try {
        client.close();
      } catch {
        /* already closed */
      }
    }
    setOnlineIds(new Set());
    setReactions([]);
    setLive(false);
  }, []);

  const teardown = useCallback(async () => {
    detachJamBridge();
    await detachClient();
    setStatus("idle");
    setJam(null);
    setRole(null);
    setRoomCode(null);
    setCodeExpiresAt(null);
    versionRef.current = 0;
    stateRef.current = null;
    appliedVersionRef.current = -1;
    lastJamTrackRef.current = null;
  }, [detachClient]);

  // ── Applying committed state ───────────────────────────────────────────────

  const applyPatch = useCallback(
    (patch: JamStatePatch, force = false) => {
      if (!patch || typeof patch.version !== "number") return;
      if (patch.version < versionRef.current) return; // out-of-order delivery
      versionRef.current = patch.version;
      stateRef.current = patch;

      setJam((prev) =>
        prev
          ? {
              ...prev,
              version: patch.version,
              playback: patch.playback,
              queue: patch.queue,
              settings: patch.settings,
            }
          : prev,
      );

      // The action response and the Ably event carry the same committed
      // state. Run the transport side effects once per version, so a duplicate
      // can never toggle playback a second time.
      if (!force && patch.version === appliedVersionRef.current) return;
      appliedVersionRef.current = patch.version;

      const p = playerRef.current;
      if (!p) return;
      const playback = patch.playback;
      const queue = patch.queue;

      if (!playback.trackId) {
        // The party has no committed track. Never pause this device's own
        // song just because the mirror is empty; only stop when the party
        // cleared the track it was controlling.
        if (
          shouldStopForEmptyParty({
            ownedTrackId: lastJamTrackRef.current,
            localTrackId: p.currentTrack?.id,
            localIsPlaying: p.isPlaying,
          })
        ) {
          remote(() => p.togglePlay());
        }
        lastJamTrackRef.current = null;
        return;
      }
      lastJamTrackRef.current = playback.trackId;

      const target = queue.find((track) => track.id === playback.trackId);
      if (!target) return; // queue omitted from the message; a snapshot follows

      const wantPosition = () =>
        playbackTargetSeconds(
          playback.positionSeconds,
          playback.updatedAt,
          playback.isPlaying,
          Date.now(),
        );

      if (p.currentTrack?.id !== playback.trackId) {
        const startAt = wantPosition();
        // The whole call is wrapped: playTrack can touch the transport itself,
        // and none of that may bounce back out as a member intent.
        void remote(() =>
          p.playTrack(target, queue, { appendSimilar: false, remote: true }),
        )
          .then(() => {
            if (startAt > 1) remote(() => playerRef.current.seek(startAt));
            if (!playback.isPlaying) remote(() => playerRef.current.togglePlay());
          })
          .catch(() => {});
        return;
      }

      if (!sameQueueIds(p.queue, queue)) p.setAppQueue(queue);

      const want = wantPosition();
      const local = getPlaybackClockSnapshot().currentTime;
      if (shouldSeek(local, want)) remote(() => p.seek(want));
      if (playback.isPlaying !== playerRef.current.isPlaying) {
        remote(() => playerRef.current.togglePlay());
      }
    },
    [remote],
  );

  const adoptSnapshot = useCallback((snapshot: JamSnapshot) => {
    // A refresh started before a newer action can resolve after it. Never let
    // an older snapshot move the committed version backwards or overwrite the
    // playback that is already running.
    if (snapshot.version < versionRef.current) return;
    if (jamRef.current?.id !== snapshot.id) {
      appliedVersionRef.current = -1;
      lastJamTrackRef.current = null;
    }
    versionRef.current = snapshot.version;
    stateRef.current = {
      version: snapshot.version,
      playback: snapshot.playback,
      queue: snapshot.queue,
      settings: snapshot.settings,
    };
    setJam(snapshot);
    if (snapshot.roomCode) {
      setRoomCode(snapshot.roomCode);
      setCodeExpiresAt(snapshot.roomCodeExpiresAt ?? null);
    }
  }, []);

  const refresh = useCallback(async () => {
    const current = jamRef.current;
    const id = userIdRef.current;
    if (!current || !id) return;
    const { res, data } = await api(`/api/jam/${current.id}?id=${encodeURIComponent(id)}`);
    if (res.status === 403 || res.status === 404) {
      setError(res.status === 403 ? "You were removed from this party." : "This party has ended.");
      await teardown();
      return;
    }
    const snapshot = data.jam as JamSnapshot | undefined;
    if (!snapshot) return;
    adoptSnapshot(snapshot);
    applyPatch({
      version: snapshot.version,
      playback: snapshot.playback,
      queue: snapshot.queue,
      settings: snapshot.settings,
    });
  }, [api, adoptSnapshot, applyPatch, teardown]);

  /** Forces the committed state back onto this device after a refused action. */
  const resync = useCallback(async () => {
    const current = jamRef.current;
    const id = userIdRef.current;
    if (!current || !id) return;
    try {
      const { res, data } = await api(`/api/jam/${current.id}?id=${encodeURIComponent(id)}`);
      if (!res.ok) return;
      const snapshot = data.jam as JamSnapshot | undefined;
      if (!snapshot) return;
      adoptSnapshot(snapshot);
      applyPatch(
        {
          version: snapshot.version,
          playback: snapshot.playback,
          queue: snapshot.queue,
          settings: snapshot.settings,
        },
        true,
      );
    } catch {
      // The next reconcile will try again.
    }
  }, [api, adoptSnapshot, applyPatch]);

  // ── Actions ────────────────────────────────────────────────────────────────

  const act = useCallback(
    async (input: JamIntentInput) => {
      const current = jamRef.current;
      const id = userIdRef.current;
      if (!current || !id) return false;
      const payload = { ...input, id, expectedVersion: versionRef.current };
      try {
        const { res, data } = await api(`/api/jam/${current.id}/actions`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const state = data.state as JamStatePatch | undefined;
        const conflict = res.status === 409;
        // On a conflict the returned state is authoritative: re-apply it with
        // force so audio that moved locally snaps back to the party.
        if (state) applyPatch(state, conflict);
        if (!res.ok && !conflict) {
          setError(typeof data.error === "string" ? data.error : "That did not work.");
          void resync();
        }
        return res.ok || conflict;
      } catch {
        setError("Could not reach the party. Check your connection.");
        return false;
      }
    },
    [api, applyPatch, resync],
  );

  // ── Realtime ───────────────────────────────────────────────────────────────

  const connect = useCallback(
    async (jamId: string) => {
      await detachClient();
      const id = userIdRef.current;
      if (!id) return;

      try {
        // The device package declares this connection as an end user's device,
        // which is what MAU accounts require.
        const { createClient } = await import("@ably/pubsub-device");
        const client = createClient({
          clientId: id,
          authCallback: (_params, callback) => {
            void api(`/api/jam/${jamId}/token`, {
              method: "POST",
              body: JSON.stringify({ id }),
            })
              .then(({ res, data }) => {
                if (!res.ok) {
                  callback(String(data.error ?? "Could not join the party stream."), null);
                  return;
                }
                callback(null, data.tokenRequest as TokenRequest);
              })
              .catch((err) => callback(String(err), null));
          },
        });
        clientRef.current = client;

        // `live` means "events are arriving", not "a party exists": if the
        // socket never attaches the polling loop below keeps everyone converged.
        client.connection.on("connected", () => setLive(true));
        for (const state of ["disconnected", "suspended", "failed", "closed"] as const) {
          client.connection.on(state, () => setLive(false));
        }

        const playback = client.channels.get(jamChannelName(jamId, "playback"));
        const control = client.channels.get(jamChannelName(jamId, "control"));
        const chat = client.channels.get(jamChannelName(jamId, "chat"));
        const presence = client.channels.get(jamChannelName(jamId, "presence"));
        channelsRef.current = [playback, control, chat, presence];

        await playback.subscribe("state", (message) => {
          const data = message.data as Partial<JamStatePatch> & { queueOmitted?: boolean };
          if (!data || typeof data.version !== "number") return;
          if (data.queueOmitted || !Array.isArray(data.queue)) {
            void refresh();
            return;
          }
          applyPatch({
            version: data.version,
            playback: data.playback as JamStatePatch["playback"],
            queue: data.queue,
            settings: data.settings as JamStatePatch["settings"],
          });
        });

        await control.subscribe("reaction", (message) => {
          const data = message.data as { reaction?: JamReaction };
          if (data.reaction?.id && data.reaction.emoji) addReaction(data.reaction);
        });

        await chat.subscribe("message", (message) => {
          const data = message.data as { message?: JamMessage };
          const incoming = data.message;
          if (!incoming) return;
          setJam((prev) =>
            prev && !prev.messages.some((m) => m.id === incoming.id)
              ? { ...prev, messages: [...prev.messages, incoming].slice(-80) }
              : prev,
          );
        });

        await control.subscribe("members", (message) => {
          const data = message.data as { members?: JamMember[] };
          if (data.members) setJam((prev) => (prev ? { ...prev, members: data.members! } : prev));
        });

        await control.subscribe("kick", (message) => {
          const data = message.data as { userId?: string };
          if (data.userId && data.userId === userIdRef.current) {
            setError("The host removed you from this party.");
            void teardown();
          }
        });

        await control.subscribe("ended", () => {
          setError("The host ended this party.");
          void teardown();
        });

        await presence.subscribe(() => {
          void presence.presence
            .get()
            .then((members) => {
              const ids = new Set(members.map((m) => String(m.clientId)));
              setOnlineIds(ids);
              setJam((prev) =>
                prev
                  ? { ...prev, members: prev.members.map((m) => ({ ...m, online: ids.has(m.userId) })) }
                  : prev,
              );
            })
            .catch(() => {});
        });

        await presence.presence.enter({ name: playerRef.current.user?.username ?? "Listener" });
        const members = await presence.presence.get().catch(() => []);
        setOnlineIds(new Set(members.map((m) => String(m.clientId))));
        // Anything published while the channels were attaching is not
        // replayed. Reconcile once now that every subscription is live.
        void refresh();
        setLive(true);
        setStatus("connected");
      } catch {
        // Realtime is an optimisation: the party still converges by polling.
        setLive(false);
        setStatus("connected");
      }
    },
    [addReaction, api, applyPatch, detachClient, refresh, teardown],
  );

  // ── Entry points ───────────────────────────────────────────────────────────

  const createJam = useCallback(
    async (name?: string) => {
      const id = userIdRef.current;
      if (!id) return false;
      setStatus("loading");
      setError(null);
      try {
        const { res, data } = await api("/api/jam", {
          method: "POST",
          body: JSON.stringify({ id, name }),
        });
        if (!res.ok) {
          const existing = data.jam as { snapshot?: JamSnapshot } | undefined;
          if (existing?.snapshot) {
            adoptSnapshot(existing.snapshot);
            setError("You are already in a listening party.");
            setStatus("idle");
            return false;
          }
          setError(typeof data.error === "string" ? data.error : "Could not start the party.");
          setStatus("idle");
          return false;
        }
        const jamId = String(data.jamId);
        setRoomCode((data.roomCode as string) ?? null);
        setCodeExpiresAt((data.roomCodeExpiresAt as number) ?? null);
        const snapshot = await api(`/api/jam/${jamId}?id=${encodeURIComponent(id)}`);
        const value = snapshot.data.jam as JamSnapshot | undefined;
        if (value) adoptSnapshot(value);
        setRole("host");
        jamBridge.suppressAutoAdvance = true;
        await connect(jamId);
        return true;
      } catch {
        setError("Could not start the party. Check your connection.");
        setStatus("idle");
        return false;
      }
    },
    [api, adoptSnapshot, connect],
  );

  const joinJam = useCallback(
    async (code: string, displayName: string) => {
      const id = userIdRef.current;
      if (!id) return false;
      setStatus("loading");
      setError(null);
      try {
        // The room id is unknown until the code resolves; /api/jam/join is the
        // locator that turns a code into a party and a membership.
        const { res, data } = await api("/api/jam/join", {
          method: "POST",
          body: JSON.stringify({ id, code, displayName }),
        });
        if (!res.ok) {
          setError(
            typeof data.error === "string"
              ? data.error
              : "That room code is wrong or has expired.",
          );
          setStatus("idle");
          return false;
        }
        const snapshot = data.jam as JamSnapshot | undefined;
        if (!snapshot) {
          setError("That room code is wrong or has expired.");
          setStatus("idle");
          return false;
        }
        adoptSnapshot(snapshot);
        setRole(snapshot.hostUserId === id ? "host" : "guest");
        jamBridge.suppressAutoAdvance = true;
        await connect(snapshot.id);
        return true;
      } catch {
        setError("Could not join the party. Check your connection.");
        setStatus("idle");
        return false;
      }
    },
    [api, adoptSnapshot, connect],
  );

  const leaveJam = useCallback(async () => {
    const current = jamRef.current;
    const id = userIdRef.current;
    if (current && id) {
      if (roleRef.current === "host") {
        await api(`/api/jam/${current.id}`, {
          method: "DELETE",
          body: JSON.stringify({ id }),
        }).catch(() => {});
      } else {
        await api(`/api/jam/${current.id}/members`, {
          method: "PATCH",
          body: JSON.stringify({ id }),
        }).catch(() => {});
      }
    }
    await teardown();
  }, [api, teardown]);

  const endJam = useCallback(async () => {
    const current = jamRef.current;
    const id = userIdRef.current;
    if (!current || !id) return;
    await api(`/api/jam/${current.id}`, {
      method: "DELETE",
      body: JSON.stringify({ id }),
    }).catch(() => {});
    await teardown();
  }, [api, teardown]);

  const sendMessage = useCallback(
    async (body: string) => {
      const current = jamRef.current;
      const id = userIdRef.current;
      if (!current || !id || !body.trim()) return false;
      try {
        const { res, data } = await api(`/api/jam/${current.id}/messages`, {
          method: "POST",
          body: JSON.stringify({ id, body }),
        });
        if (!res.ok) {
          setError(typeof data.error === "string" ? data.error : "Message was not sent.");
          return false;
        }
        const message = data.message as JamMessage | undefined;
        if (message) {
          setJam((prev) =>
            prev && !prev.messages.some((m) => m.id === message.id)
              ? { ...prev, messages: [...prev.messages, message].slice(-80) }
              : prev,
          );
        }
        return true;
      } catch {
        setError("Message was not sent.");
        return false;
      }
    },
    [api],
  );

  const sendReaction = useCallback(
    async (emoji: string) => {
      const current = jamRef.current;
      const id = userIdRef.current;
      if (!current || !id) return;
      try {
        const { res, data } = await api(`/api/jam/${current.id}/reactions`, {
          method: "POST",
          body: JSON.stringify({ id, emoji }),
        });
        // The server publishes to everyone, this device included. Showing it
        // from the response too makes it instant and dedupes by id.
        const reaction = data.reaction as JamReaction | undefined;
        if (res.ok && reaction) addReaction(reaction);
      } catch {
        // A failed reaction is not worth an error banner.
      }
    },
    [addReaction, api],
  );

  const kick = useCallback(
    async (target: string) => {
      const current = jamRef.current;
      const id = userIdRef.current;
      if (!current || !id) return false;
      const { res, data } = await api(
        `/api/jam/${current.id}/members?userId=${encodeURIComponent(target)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not remove that member.");
        return false;
      }
      setJam((prev) =>
        prev ? { ...prev, members: prev.members.filter((m) => m.userId !== target) } : prev,
      );
      return true;
    },
    [api],
  );

  const setLocked = useCallback(
    async (locked: boolean) => {
      await act({ type: "setLocked", locked });
    },
    [act],
  );

  const removeFromQueue = useCallback(
    async (index: number) => {
      await act({ type: "removeFromQueue", index });
    },
    [act],
  );

  const rotateCode = useCallback(async () => {
    const current = jamRef.current;
    const id = userIdRef.current;
    if (!current || !id) return;
    const { res, data } = await api(`/api/jam/${current.id}/code`, {
      method: "POST",
      body: JSON.stringify({ id }),
    });
    if (res.ok) {
      setRoomCode((data.roomCode as string) ?? null);
      setCodeExpiresAt((data.roomCodeExpiresAt as number) ?? null);
    } else {
      setError(typeof data.error === "string" ? data.error : "Could not rotate the code.");
    }
  }, [api]);

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  // Discover an existing party once the identity is known.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      setStatus((prev) => (prev === "idle" ? "loading" : prev));
      try {
        const { data } = await api(`/api/jam?id=${encodeURIComponent(userId)}`);
        if (cancelled) return;
        const active = data.jam as
          | { jamId: string; role: "host" | "guest"; snapshot: JamSnapshot }
          | null;
        if (!active) {
          setStatus("idle");
          return;
        }
        adoptSnapshot(active.snapshot);
        setRole(active.role);
        jamBridge.suppressAutoAdvance = true;
        await connect(active.jamId);
        applyPatch({
          version: active.snapshot.version,
          playback: active.snapshot.playback,
          queue: active.snapshot.queue,
          settings: active.snapshot.settings,
        });
      } catch {
        if (!cancelled) setStatus("idle");
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const jamId = jam?.id ?? null;

  // Install the player seam while a party is active.
  useEffect(() => {
    if (!jamId) {
      detachJamBridge();
      return;
    }
    jamBridge.suppressAutoAdvance = true;

    jamBridge.intent = (intent: JamTransportIntent) => {
      const current = jamRef.current;
      if (!current) return;
      if (intent.type === "play" || intent.type === "pause") {
        void act({ type: intent.type });
        return;
      }
      if (intent.type === "seek") {
        const now = Date.now();
        const last = lastSeekRef.current;
        // Scrubbing stays local; only a settled playhead is committed.
        if (last && now - last.at < SEEK_COMMIT_MS) return;
        lastSeekRef.current = { at: now, position: intent.position };
        void act({ type: "seek", position: intent.position });
        return;
      }
      void act({ type: intent.type, expectedTrackId: current.playback.trackId ?? undefined });
    };
    jamBridge.ended = (trackId: string) => {
      void act({ type: "trackEnded", expectedTrackId: trackId });
    };
    jamBridge.selectTrack = (track: Track) => {
      void act({ type: "playNow", track });
    };
    jamBridge.enqueue = (track: Track) => {
      void act({ type: "enqueue", track });
    };
    jamBridge.moveQueue = (from: number, to: number) => {
      void act({ type: "moveQueueItem", from, to });
    };

    return () => {
      detachJamBridge();
    };
  }, [jamId, act]);

  // Drift correction while connected: nudge only audible offsets.
  useEffect(() => {
    if (!jamId) return;
    const timer = window.setInterval(() => {
      const p = playerRef.current;
      const current = stateRef.current;
      if (!p || !current || !current.playback.trackId) return;
      if (p.currentTrack?.id !== current.playback.trackId) return;
      const target = playbackTargetSeconds(
        current.playback.positionSeconds,
        current.playback.updatedAt,
        current.playback.isPlaying,
        Date.now(),
      );
      const local = getPlaybackClockSnapshot().currentTime;
      if (shouldSeek(local, target)) remote(() => p.seek(target));
      if (current.playback.isPlaying && !p.isPlaying) remote(() => p.togglePlay());
    }, SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [jamId, remote]);

  // Reconcile loop: a short poll without a live socket (no Ably key, blocked
  // network, or a dropped connection) and a slow one while live, so a message
  // lost during attach or a reconnect cannot leave this device stale.
  useEffect(() => {
    if (!jamId) return;
    const timer = window.setInterval(
      () => void refresh(),
      live ? LIVE_RECONCILE_MS : POLL_INTERVAL_MS,
    );
    const kick = window.setTimeout(() => void refresh(), 400);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(kick);
    };
  }, [jamId, live, refresh]);

  // Every member sees the code; keep it and its countdown honest.
  useEffect(() => {
    if (!jamId) return;
    const tick = () => {
      const current = jamRef.current;
      const id = userIdRef.current;
      if (!current || !id) return;
      void api(`/api/jam/${current.id}/code?id=${encodeURIComponent(id)}`)
        .then(({ res, data }) => {
          if (!res.ok) return;
          setRoomCode((data.roomCode as string) ?? null);
          setCodeExpiresAt((data.roomCodeExpiresAt as number) ?? null);
        })
        .catch(() => {});
    };
    const timer = window.setInterval(tick, 20_000);
    return () => window.clearInterval(timer);
  }, [api, jamId]);

  // Close the socket when the page is put away.
  useEffect(() => {
    const onHide = () => {
      try {
        clientRef.current?.close();
      } catch {
        /* nothing to do */
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  // A background tab can miss events or lose its socket. When it comes back,
  // fetch the committed state once so the host and every guest agree again.
  useEffect(() => {
    if (!jamId) return;
    const sync = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [jamId, refresh]);

  const value = useMemo<JamContextValue>(
    () => ({
      status,
      jam,
      role,
      error,
      onlineIds,
      live,
      roomCode,
      codeExpiresAt,
      createJam,
      joinJam,
      leaveJam,
      endJam,
      sendMessage,
      reactions,
      sendReaction,
      kick,
      removeFromQueue,
      setLocked,
      rotateCode,
      refresh,
      clearError,
    }),
    [
      status,
      jam,
      role,
      error,
      onlineIds,
      live,
      roomCode,
      codeExpiresAt,
      createJam,
      joinJam,
      leaveJam,
      endJam,
      sendMessage,
      reactions,
      sendReaction,
      kick,
      removeFromQueue,
      setLocked,
      rotateCode,
      refresh,
      clearError,
    ],
  );

  return <JamContext.Provider value={value}>{children}</JamContext.Provider>;
}

export function useJam(): JamContextValue {
  const context = useContext(JamContext);
  if (!context) throw new Error("useJam must be used inside a JamProvider");
  return context;
}
