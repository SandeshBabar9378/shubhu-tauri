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
import type { PubSubClient, RealtimeChannel, TokenRequest } from "@ably/pubsub-device";
import { usePlayer } from "@/context/PlayerContext";
import { isLocalTrack } from "@/lib/localMusic";
import {
  CONNECT_DEVICE_ID_KEY,
  CONNECT_DEVICE_NAME_KEY,
  CONNECT_OUTPUT_KEY,
  createDeviceId,
  connectChannelName,
  detectDeviceName,
  detectPlatform,
  deviceKindFromName,
  outputKind,
  refineDeviceName,
  type ConnectCommand,
  type ConnectDevice,
  type DeviceKind,
} from "@/lib/connect";

/**
 * Connect: real device presence and playback transfer for one account.
 *
 * What is genuinely real here:
 *  - the device list comes from the server, one row per open tab/device;
 *  - a phone and a laptop signed into the same account see each other;
 *  - tapping a device really moves playback, using that device's own player.
 *
 * What the browser cannot do: force audio out of a specific physical speaker
 * inside a page. Output labels are read from `enumerateDevices()` (they appear
 * once the browser exposes them, usually after a mic permission) and the
 * phone/OS still owns the final routing. The list never invents a device.
 */

export interface LocalOutput {
  id: string;
  label: string;
  kind: DeviceKind;
  real: boolean;
}

export interface ConnectContextValue {
  deviceId: string;
  deviceName: string;
  platform: string;
  signedIn: boolean;
  live: boolean;
  outputs: LocalOutput[];
  outputId: string;
  labelsExposed: boolean;
  devices: ConnectDevice[];
  selfDevice: ConnectDevice | null;
  activeDeviceId: string;
  activeDeviceName: string;
  activeIsSelf: boolean;
  refresh: () => Promise<void>;
  refreshOutputs: () => Promise<LocalOutput[]>;
  enableDeviceLabels: () => Promise<boolean>;
  selectOutput: (outputId: string) => void;
  renameDevice: (name: string) => boolean;
  transferTo: (targetDeviceId: string) => Promise<boolean>;
}

const ConnectContext = createContext<ConnectContextValue | null>(null);

const HEARTBEAT_MS = 5000;
const COMMAND_POLL_MS = 5000;

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: the id simply won't survive a reload */
  }
}

function labelForSelf(kind: DeviceKind): string {
  if (kind === "phone") return "This phone";
  if (kind === "tablet") return "This tablet";
  if (kind === "laptop") return "This laptop";
  if (kind === "desktop") return "This computer";
  if (kind === "tv") return "This TV";
  return "This device";
}

export function ConnectProvider({ children }: { children: React.ReactNode }) {
  const player = usePlayer();
  const playerRef = useRef(player);
  playerRef.current = player;
  const userId = player.user?.id ?? null;

  const [deviceId, setDeviceId] = useState("");
  const [deviceName, setDeviceName] = useState("This device");
  const [platform, setPlatform] = useState("Web");
  const [signedIn, setSignedIn] = useState(false);
  const [live, setLive] = useState(false);
  const [devices, setDevices] = useState<ConnectDevice[]>([]);
  const [outputs, setOutputs] = useState<LocalOutput[]>([]);
  const [outputId, setOutputId] = useState("this-device");
  const [activeDeviceId, setActiveDeviceId] = useState("");

  const deviceIdRef = useRef("");
  deviceIdRef.current = deviceId;
  const activeRef = useRef("");
  activeRef.current = activeDeviceId;
  const outputIdRef = useRef("this-device");
  outputIdRef.current = outputId;
  const outputsRef = useRef<LocalOutput[]>([]);
  outputsRef.current = outputs;
  const nameRef = useRef("This device");
  nameRef.current = deviceName;
  const platformRef = useRef("Web");
  platformRef.current = platform;
  const appliedCommands = useRef<Set<number>>(new Set());
  /** Suppresses server-state overrides for a moment after a local transfer, so
   *  an in-flight heartbeat cannot snap the checkmark back to the old device. */
  const transferAtRef = useRef(0);

  // ── identity (does not exist during the server render) ────────────────────
  useEffect(() => {
    const storedId = readStorage(CONNECT_DEVICE_ID_KEY);
    const id = storedId || createDeviceId();
    if (!storedId) writeStorage(CONNECT_DEVICE_ID_KEY, id);
    const detectedPlatform = detectPlatform();
    const storedName = readStorage(CONNECT_DEVICE_NAME_KEY);
    const detectedName = detectDeviceName();

    const storedOutput = readStorage(CONNECT_OUTPUT_KEY);
    queueMicrotask(() => {
      setDeviceId(id);
      setActiveDeviceId((prev) => prev || id);
      setPlatform(detectedPlatform);
      setDeviceName(storedName || detectedName);
      if (storedOutput) setOutputId(storedOutput);
    });

    if (!storedName) {
      void refineDeviceName(detectedName).then((refined) => {
        if (refined && refined !== detectedName) {
          setDeviceName((current) => (current === detectedName ? refined : current));
        }
      });
    }
  }, []);

  // ── physical outputs the browser exposes ──────────────────────────────────
  const refreshOutputs = useCallback(async (): Promise<LocalOutput[]> => {
    const kind = deviceKindFromName(nameRef.current, platformRef.current);
    const self: LocalOutput = {
      id: "this-device",
      label: labelForSelf(kind),
      kind,
      real: true,
    };
    let real: LocalOutput[] = [];
    try {
      if (typeof navigator !== "undefined" && navigator.mediaDevices?.enumerateDevices) {
        const found = await navigator.mediaDevices.enumerateDevices();
        const seen = new Set<string>();
        real = found
          .filter((device) => device.kind === "audiooutput")
          .filter((device) => {
            const label = (device.label || "").trim();
            if (!label) return false;
            const lower = label.toLowerCase();
            if (lower === "default" || lower === "default output") return false;
            if (/^audio output \d+$/i.test(label)) return false;
            if (seen.has(lower)) return false;
            seen.add(lower);
            return true;
          })
          .map((device, index) => ({
            id: `output:${device.deviceId || index}`,
            label: device.label.trim().slice(0, 70),
            kind: outputKind(device.label),
            real: true,
          }))
          .slice(0, 6);
      }
    } catch {
      real = [];
    }
    const list = [self, ...real];
    setOutputs(list);
    return list;
  }, []);

  useEffect(() => {
    void refreshOutputs();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) return;
    const onChange = () => void refreshOutputs();
    navigator.mediaDevices.addEventListener("devicechange", onChange);
    return () => navigator.mediaDevices.removeEventListener("devicechange", onChange);
  }, [refreshOutputs]);

  // If the chosen output disappears (earphones unplugged), fall back quietly.
  useEffect(() => {
    if (outputs.length === 0) return;
    if (!outputs.some((output) => output.id === outputId)) {
      queueMicrotask(() => setOutputId("this-device"));
    }
  }, [outputs, outputId]);

  /**
   * Asking for microphone access is the only portable way to unlock real
   * output labels (AirPods, "boat earbuds", a Bluetooth speaker…). The stream
   * is stopped immediately and never stored or sent anywhere.
   */
  const enableDeviceLabels = useCallback(async (): Promise<boolean> => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      const list = await refreshOutputs();
      return list.some((output) => output.id !== "this-device");
    } catch {
      return false;
    }
  }, [refreshOutputs]);

  // ── account presence ──────────────────────────────────────────────────────
  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/connect", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        signedIn?: boolean;
        devices?: ConnectDevice[];
      };
      setSignedIn(data.signedIn === true);
      if (Array.isArray(data.devices)) setDevices(data.devices);
    } catch {
      // Offline: keep showing what we know, the next heartbeat heals it.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, userId]);

  const applyDevices = useCallback((list: ConnectDevice[]) => {
    setDevices(list);
    if (Date.now() - transferAtRef.current < 8000) return;
    const serverActive = list.find((device) => device.isActive && device.isOnline);
    if (serverActive && serverActive.deviceId !== deviceIdRef.current) {
      setActiveDeviceId(serverActive.deviceId);
    } else if (serverActive && serverActive.deviceId === deviceIdRef.current) {
      setActiveDeviceId(deviceIdRef.current);
    }
  }, []);

  // A local press of play means "play here": the device you touch becomes the
  // active one, exactly as Spotify behaves when you unlock a phone and press
  // play while a laptop was selected.
  useEffect(() => {
    if (!deviceId || !player.isPlaying) return;
    if (activeDeviceId === deviceId) return;
    setActiveDeviceId(deviceId);
  }, [activeDeviceId, deviceId, player.isPlaying]);

  // ── heartbeat ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!signedIn || !deviceId) return;
    let cancelled = false;

    const beat = async () => {
      const p = playerRef.current;
      const track = isLocalTrack(p.currentTrack) ? null : p.currentTrack;
      const selfOutput =
        outputsRef.current.find((output) => output.id === outputIdRef.current)?.label ??
        "This device";
      try {
        const res = await fetch("/api/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            deviceId,
            name: nameRef.current,
            platform: platformRef.current,
            output: selfOutput,
            isActive: activeRef.current === deviceId,
            isPlaying: Boolean(track && p.isPlaying),
            track,
            position: track ? p.currentTime : 0,
            duration: track ? p.duration : 0,
          }),
        });
        if (cancelled) return;
        const data = (await res.json().catch(() => ({}))) as {
          signedIn?: boolean;
          devices?: ConnectDevice[];
          error?: string;
        };
        if (data.signedIn === false) {
          setSignedIn(false);
          return;
        }
        if (Array.isArray(data.devices)) applyDevices(data.devices);
      } catch {
        // Keep the previous list; the next beat retries.
      }
    };

    void beat();
    const interval = window.setInterval(() => void beat(), HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void beat();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [applyDevices, deviceId, signedIn]);

  // ── incoming commands ─────────────────────────────────────────────────────
  const applyCommand = useCallback(async (command: ConnectCommand) => {
    if (!command || command.targetDeviceId !== deviceIdRef.current) return;
    if (appliedCommands.current.has(command.id)) return;
    appliedCommands.current.add(command.id);
    if (appliedCommands.current.size > 200) appliedCommands.current.clear();

    transferAtRef.current = Date.now();
    setActiveDeviceId(deviceIdRef.current);
    const p = playerRef.current;

    try {
      if (command.action === "transfer" || command.action === "play") {
        if (command.track) {
          const same = p.currentTrack?.id === command.track.id;
          if (same) {
            if (Math.abs(p.currentTime - command.position) > 2) p.seek(command.position);
            if (command.isPlaying !== p.isPlaying) p.togglePlay();
          } else {
            await p.playTrack(command.track, undefined, {
              startSeconds: command.position,
              remote: true,
              context: "continue",
            });
            if (!command.isPlaying) {
              window.setTimeout(() => {
                if (playerRef.current.isPlaying) playerRef.current.togglePlay();
              }, 900);
            }
          }
        } else if (command.position > 0) {
          p.seek(command.position);
        }
        if (command.action === "play" && !p.isPlaying) p.togglePlay();
        return;
      }

      if (command.action === "pause") {
        if (p.isPlaying) p.togglePlay();
        return;
      }
      if (command.action === "seek") {
        p.seek(Math.max(0, command.position));
        return;
      }
      if (command.action === "next") {
        p.nextTrack();
        return;
      }
      if (command.action === "prev") {
        p.prevTrack();
      }
    } catch {
      // A rejected play (blocked autoplay, missing source) must not crash the
      // app; the next user gesture or command can try again.
    }
  }, []);

  const pollCommands = useCallback(async () => {
    const id = deviceIdRef.current;
    if (!id || !signedIn) return;
    try {
      const res = await fetch(`/api/connect/commands?deviceId=${encodeURIComponent(id)}`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as { commands?: ConnectCommand[] };
      for (const command of data.commands ?? []) void applyCommand(command);
    } catch {
      /* offline */
    }
  }, [applyCommand, signedIn]);

  useEffect(() => {
    if (!signedIn || !deviceId) return;
    void pollCommands();
    const interval = window.setInterval(() => void pollCommands(), COMMAND_POLL_MS);
    return () => window.clearInterval(interval);
  }, [deviceId, pollCommands, signedIn]);

  // Realtime is an optimisation on top of polling: when Ably is configured the
  // target reacts in well under a second instead of on the next poll.
  useEffect(() => {
    if (!signedIn || !deviceId || !userId) return;
    let closed = false;
    let client: PubSubClient | null = null;
    let channel: RealtimeChannel | null = null;

    const connect = async () => {
      const { createClient } = await import("@ably/pubsub-device");
      if (closed) return;
      client = createClient({
        clientId: userId,
        authCallback: (_params, callback) => {
          void fetch("/api/connect/token", { method: "POST" })
            .then(async (res) => {
              const data = (await res.json().catch(() => ({}))) as {
                tokenRequest?: TokenRequest | null;
                error?: string;
              };
              if (!res.ok || !data.tokenRequest) {
                callback("Realtime is unavailable", null);
                return;
              }
              callback(null, data.tokenRequest);
            })
            .catch((err) => callback(String(err), null));
        },
      });

      client.connection.on("connected", () => setLive(true));
      for (const state of ["disconnected", "suspended", "failed", "closed"] as const) {
        client.connection.on(state, () => setLive(false));
      }

      channel = client.channels.get(connectChannelName(userId));
      await channel.subscribe("command", (message) => {
        const data = message.data as ConnectCommand;
        if (data && typeof data.id === "number") void applyCommand(data);
      });
      // A message sent between the socket opening and the subscription can be
      // missed, so reconcile once the channel is live.
      void pollCommands();
    };

    void connect().catch(() => setLive(false));
    return () => {
      closed = true;
      try {
        channel?.unsubscribe();
        channel?.detach();
      } catch {
        /* already detached */
      }
      try {
        client?.close();
      } catch {
        /* already closed */
      }
      setLive(false);
    };
  }, [applyCommand, deviceId, pollCommands, signedIn, userId]);

  // ── actions ───────────────────────────────────────────────────────────────
  const transferTo = useCallback(async (targetDeviceId: string): Promise<boolean> => {
    const self = deviceIdRef.current;
    if (!self || !targetDeviceId) return false;
    const p = playerRef.current;

    if (targetDeviceId === self) {
      const wasRemote = activeRef.current !== self;
      transferAtRef.current = Date.now();
      setActiveDeviceId(self);
      if (wasRemote && p.currentTrack) {
        await p.playTrack(p.currentTrack, undefined, {
          startSeconds: p.currentTime,
          remote: true,
          context: "continue",
        });
      }
      return true;
    }

    if (isLocalTrack(p.currentTrack)) return false;
    try {
      const res = await fetch("/api/connect/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          sourceDeviceId: self,
          targetDeviceId,
          action: "transfer",
          track: p.currentTrack,
          position: p.currentTime,
          isPlaying: p.isPlaying,
        }),
      });
      if (!res.ok) return false;
      transferAtRef.current = Date.now();
      setActiveDeviceId(targetDeviceId);
      if (p.isPlaying) p.togglePlay();
      return true;
    } catch {
      return false;
    }
  }, []);

  const selectOutput = useCallback(
    (nextId: string) => {
      setOutputId(nextId);
      writeStorage(CONNECT_OUTPUT_KEY, nextId);
      if (activeRef.current !== deviceIdRef.current) void transferTo(deviceIdRef.current);
    },
    [transferTo],
  );

  const renameDevice = useCallback(
    (raw: string): boolean => {
      const name = raw.replace(/\s+/g, " ").trim().slice(0, 40);
      if (name.length < 2) return false;
      setDeviceName(name);
      writeStorage(CONNECT_DEVICE_NAME_KEY, name);
      const p = playerRef.current;
      const track = isLocalTrack(p.currentTrack) ? null : p.currentTrack;
      void fetch("/api/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          deviceId: deviceIdRef.current,
          name,
          platform: platformRef.current,
          output: outputsRef.current.find((o) => o.id === outputIdRef.current)?.label ?? "",
          isActive: activeRef.current === deviceIdRef.current,
          isPlaying: Boolean(track && p.isPlaying),
          track,
          position: track ? p.currentTime : 0,
          duration: track ? p.duration : 0,
        }),
      }).catch(() => {});
      return true;
    },
    [],
  );

  const value = useMemo<ConnectContextValue>(() => {
    const others = devices
      .filter((device) => device.deviceId !== deviceId)
      .sort((a, b) => Number(b.isPlaying) - Number(a.isPlaying) || b.lastSeen - a.lastSeen);
    const selfDevice = devices.find((device) => device.deviceId === deviceId) ?? null;
    const selfOutput =
      outputs.find((output) => output.id === outputId)?.label ?? "This device";
    const activeIsSelf = activeDeviceId === deviceId;
    const remoteActive = others.find((device) => device.deviceId === activeDeviceId);
    return {
      deviceId,
      deviceName,
      platform,
      signedIn,
      live,
      outputs,
      outputId,
      labelsExposed: outputs.some((output) => output.id !== "this-device"),
      devices: others,
      selfDevice,
      activeDeviceId,
      activeDeviceName: activeIsSelf ? selfOutput : remoteActive?.name ?? "This device",
      activeIsSelf,
      refresh,
      refreshOutputs,
      enableDeviceLabels,
      selectOutput,
      renameDevice,
      transferTo,
    };
  }, [
    activeDeviceId,
    deviceId,
    deviceName,
    devices,
    enableDeviceLabels,
    live,
    outputId,
    outputs,
    platform,
    refresh,
    refreshOutputs,
    renameDevice,
    selectOutput,
    signedIn,
    transferTo,
  ]);

  return <ConnectContext.Provider value={value}>{children}</ConnectContext.Provider>;
}

export function useConnect() {
  const context = useContext(ConnectContext);
  if (!context) throw new Error("useConnect must be used within ConnectProvider");
  return context;
}
