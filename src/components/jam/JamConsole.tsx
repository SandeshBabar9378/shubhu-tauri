"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  Check,
  Link2,
  RefreshCw,
  Crown,
  UserMinus,
  Lock,
  Unlock,
  LogOut,
  Power,
  Play,
  SkipBack,
  SkipForward,
  Trash2,
  GripVertical,
  Send,
  Loader2,
  Clock,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useJam } from "@/context/JamContext";
import { usePlayer } from "@/context/PlayerContext";
import { JAM_MAX_MESSAGE_LENGTH, JAM_REACTIONS } from "@/lib/jam";

/**
 * The party console. Everything here is available while a party is active:
 * the rotating code, who is here, the shared queue and the chat.
 */

function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function JamConsole({ compact = false }: { compact?: boolean }) {
  const {
    jam,
    role,
    status,
    live,
    onlineIds,
    roomCode,
    codeExpiresAt,
    leaveJam,
    endJam,
    sendMessage,
    sendReaction,
    kick,
    removeFromQueue,
    setLocked,
    rotateCode,
    error,
    clearError,
  } = useJam();
  const player = usePlayer();

  const [copied, setCopied] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  // Queue reordering: hold the grip, then drag the row up or down.
  const dragFromRef = useRef<number | null>(null);
  const dropAtRef = useRef<number | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const messages = jam?.messages ?? [];
  useEffect(() => {
    // Scroll only the chat box. scrollIntoView would also scroll the whole
    // page or the floating dock, hiding its top and leaving blank space.
    const box = chatScrollRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages.length]);

  const remaining = codeExpiresAt ? codeExpiresAt - now : 0;
  const myId = player.user?.id;
  const isHost = role === "host";
  // A locked party takes no new people. Playback stays open to every member.
  const locked = jam?.settings.locked === true;
  // With no committed jam track, report this device's own playback instead of
  // a pause that the party did not command.
  const jamTrackId = jam?.playback.trackId ?? null;
  const isPlaying =
    player.isPlaying && (!jamTrackId || player.currentTrack?.id === jamTrackId);
  const isMine = (userId: string) => userId === myId;

  const members = useMemo(() => {
    const list = jam?.members ?? [];
    return [...list].sort((a, b) => {
      if (a.role !== b.role) return a.role === "host" ? -1 : 1;
      return a.joinedAt - b.joinedAt;
    });
  }, [jam?.members]);

  if (!jam) {
    return (
      <div className="rounded-2xl border border-neutral-800 bg-neutral-900/70 p-6 text-sm text-neutral-400">
        {status === "loading" ? "Loading the party…" : "You are not in a listening party."}
      </div>
    );
  }

  const copyCode = async () => {
    if (!roomCode) return;
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked; the code is on screen anyway */
    }
  };

  const copyInvite = async () => {
    if (!roomCode || typeof window === "undefined") return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/jam?code=${roomCode}`);
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 1800);
    } catch {
      /* clipboard blocked; the code is on screen anyway */
    }
  };

  const rotate = async () => {
    setRotating(true);
    await rotateCode();
    setRotating(false);
  };

  const submitMessage = async (event: React.FormEvent) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    const sent = await sendMessage(body);
    if (sent) setDraft("");
    setSending(false);
  };

  const act = (type: "next" | "prev" | "play") => {
    if (type === "play") player.togglePlay();
    else if (type === "next") player.nextTrack();
    else player.prevTrack();
  };

  const startReorder = (event: React.PointerEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is best effort */
    }
    dragFromRef.current = index;
    dropAtRef.current = index;
    setDraggingIndex(index);
    setDropIndex(index);
  };

  const moveReorder = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (dragFromRef.current === null) return;
    const row = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest("[data-queue-index]");
    const next = row ? Number(row.getAttribute("data-queue-index")) : NaN;
    if (Number.isInteger(next) && next !== dropAtRef.current) {
      dropAtRef.current = next;
      setDropIndex(next);
    }
  };

  const finishReorder = () => {
    const from = dragFromRef.current;
    const to = dropAtRef.current;
    dragFromRef.current = null;
    dropAtRef.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
    if (from !== null && to !== null && from !== to) player.moveQueueItem(from, to);
  };

  return (
    <div className={`flex flex-col gap-5 ${compact ? "" : "lg:flex-row lg:items-start"}`}>
      {/* ── Left: code, transport, queue ─────────────────────────────────── */}
      <div className="flex-1 space-y-5">
        {error && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
            <span>{error}</span>
            <button
              type="button"
              onClick={clearError}
              className="shrink-0 cursor-pointer text-amber-300/70 transition-colors hover:text-amber-100"
              aria-label="Dismiss message"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <section className="rounded-2xl border border-neutral-800 bg-neutral-900/80 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-neutral-500">
                Party code · rotates every 10 minutes
              </p>
              <h2 className="mt-1 font-display text-xl font-semibold text-white">
                {jam.name || "Untitled party"}
              </h2>
              <p className="mt-1 text-xs text-neutral-400">
                {members.length} {members.length === 1 ? "listener" : "listeners"} ·{" "}
                {isHost ? "You are the host" : "Anyone can change the music"}
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                live
                  ? "bg-emerald-500/10 text-emerald-300"
                  : "bg-neutral-800 text-neutral-400"
              }`}
              title={
                live
                  ? "Everyone's changes arrive instantly."
                  : "Realtime is unavailable, so the party syncs every couple of seconds."
              }
            >
              {live ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              {live ? "Live" : "Syncing"}
            </span>
          </div>

          {roomCode && (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={copyCode}
                title="Copy party code"
                className="group flex items-center gap-3 rounded-xl border border-neutral-800 bg-neutral-950 px-4 py-3 transition-colors hover:border-emerald-500/50"
              >
                <span className="font-mono text-2xl tracking-[0.3em] text-white">
                  {roomCode}
                </span>
                {copied ? (
                  <Check className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Copy className="h-4 w-4 text-neutral-500 group-hover:text-neutral-300" />
                )}
              </button>
              <div className="flex items-center gap-2 text-xs text-neutral-400">
                <Clock className="h-3.5 w-3.5" />
                New code in{" "}
                <span className="font-mono text-neutral-200">{formatCountdown(remaining)}</span>
              </div>
              <button
                type="button"
                onClick={copyInvite}
                title="Copy an invite link that fills in the code"
                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors hover:border-emerald-500/50 hover:text-white"
              >
                {inviteCopied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                {inviteCopied ? "Link copied" : "Invite link"}
              </button>
              {isHost && (
                <button
                  type="button"
                  onClick={rotate}
                  disabled={rotating}
                  className="inline-flex items-center gap-1.5 rounded-full border border-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors hover:border-neutral-700 hover:text-white disabled:opacity-50"
                >
                  {rotating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  New code
                </button>
              )}
            </div>
          )}

          <p
            className={`mt-4 rounded-xl border px-3 py-2 text-xs ${
              locked
                ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                : "border-neutral-800 bg-neutral-950/60 text-neutral-400"
            }`}
          >
            {locked
              ? "Party is locked. The code cannot let anyone new in. People already here stay."
              : "Share this code or the invite link. Anyone with it can join. The code changes every ten minutes."}
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-neutral-800 pt-4">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => act("prev")}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-neutral-800 bg-neutral-950 text-neutral-200 transition-colors hover:border-violet-500/50 hover:text-white"
                aria-label="Previous song"
                title="Previous song"
              >
                <SkipBack className="h-4 w-4 fill-current" />
              </button>
              <button
                type="button"
                onClick={() => act("play")}
                className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-violet-600 text-white shadow-lg shadow-violet-900/40 transition-transform hover:scale-105 hover:bg-violet-500"
                aria-label={isPlaying ? "Pause" : "Play"}
                title={isPlaying ? "Pause" : "Play"}
              >
                {isPlaying ? (
                  <span className="flex gap-[3px]">
                    <span className="h-4 w-[3px] rounded-sm bg-white" />
                    <span className="h-4 w-[3px] rounded-sm bg-white" />
                  </span>
                ) : (
                  <Play className="h-5 w-5 translate-x-[1px] fill-current" />
                )}
              </button>
              <button
                type="button"
                onClick={() => act("next")}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-neutral-800 bg-neutral-950 text-neutral-200 transition-colors hover:border-violet-500/50 hover:text-white"
                aria-label="Next song"
                title="Next song"
              >
                <SkipForward className="h-4 w-4 fill-current" />
              </button>
            </div>
            <span className="ml-1 min-w-0 flex-1 truncate text-sm text-neutral-400">
              {player.currentTrack
                ? `${player.currentTrack.title} · ${player.currentTrack.artist}`
                : "Nothing playing yet"}
            </span>
          </div>

          <div className="mt-4 flex flex-nowrap items-center gap-1 border-t border-neutral-800 pt-3.5">
            <span className="mr-1 hidden text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500 sm:inline">
              React
            </span>
            {JAM_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => void sendReaction(emoji)}
                className="cursor-pointer rounded-full border border-neutral-800 bg-neutral-950 px-2 py-1.5 text-[15px] leading-none transition-transform hover:scale-110 hover:border-emerald-500/40 active:scale-95"
                title={`Send ${emoji} to everyone`}
                aria-label={`Send ${emoji} to everyone`}
              >
                {emoji}
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-neutral-800 bg-neutral-900/80 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Up next</h3>
            <span className="text-[11px] uppercase tracking-wider text-neutral-500">
              {jam.queue.length} {jam.queue.length === 1 ? "song" : "songs"}
            </span>
          </div>

          {jam.queue.length === 0 ? (
            <p className="rounded-xl border border-dashed border-neutral-800 px-4 py-6 text-center text-xs text-neutral-500">
              Nothing queued. Play anything and it lands here for everyone.
            </p>
          ) : (
            <ul className="max-h-72 space-y-1 overflow-y-auto pr-1">
              {jam.queue.map((track, index) => {
                const current = track.id === jam.playback.trackId;
                return (
                  <li
                    key={`${track.id}-${index}`}
                    data-queue-index={index}
                    className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors ${
                      current ? "bg-emerald-500/10" : "hover:bg-neutral-800/60"
                    } ${draggingIndex === index ? "opacity-50" : ""} ${
                      draggingIndex !== null &&
                      draggingIndex !== index &&
                      dropIndex === index
                        ? "ring-1 ring-violet-500/70"
                        : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => player.playTrack(track, jam.queue, { appendSimilar: false })}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      title="Play for everyone"
                    >
                      <span className="w-5 shrink-0 text-center font-mono text-[11px] text-neutral-500">
                        {current ? <Play className="mx-auto h-3 w-3 fill-current text-emerald-400" /> : index + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-xs ${current ? "text-emerald-300" : "text-neutral-200"}`}>
                          {track.title}
                        </span>
                        <span className="block truncate text-[11px] text-neutral-500">{track.artist}</span>
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onPointerDown={(event) => startReorder(event, index)}
                        onPointerMove={moveReorder}
                        onPointerUp={finishReorder}
                        onPointerCancel={finishReorder}
                        style={{ touchAction: "none" }}
                        className="cursor-grab touch-none rounded p-1 text-neutral-500 opacity-70 transition-opacity hover:text-white active:cursor-grabbing group-hover:opacity-100"
                        aria-label={`Reorder ${track.title}`}
                        title="Tap and hold, then drag to reorder"
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeFromQueue(index)}
                        className="rounded p-1 text-neutral-400 opacity-0 transition-opacity hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100"
                        aria-label="Remove from queue"
                        title="Remove from queue"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* ── Right: members + chat ────────────────────────────────────────── */}
      <div className="w-full space-y-5 lg:w-80">
        <section className="rounded-2xl border border-neutral-800 bg-neutral-900/80 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Listeners</h3>
            {isHost ? (
              <button
                type="button"
                onClick={() => void setLocked(!locked)}
                title={
                  locked
                    ? "No one new can join. Tap to open the party again."
                    : "Stop new people from joining with the code"
                }
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  locked
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-neutral-800 text-neutral-300 hover:text-white"
                }`}
              >
                {locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                {locked ? "Party locked" : "Lock party"}
              </button>
            ) : locked ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300"
                title="The code cannot let anyone new in"
              >
                <Lock className="h-3 w-3" />
                Party locked
              </span>
            ) : null}
          </div>

          <ul className="space-y-1.5">
            {members.map((member) => {
              const online = onlineIds.has(member.userId) || member.online === true;
              return (
                <li key={member.userId} className="flex items-center gap-2.5 rounded-lg px-1 py-1">
                  <span className="relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-neutral-800 text-[11px] font-semibold text-neutral-300">
                    {member.avatar ? (
                      // Avatars are generated by the app, not user uploads.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={member.avatar} alt="" className="h-full w-full object-cover" />
                    ) : (
                      initials(member.displayName)
                    )}
                    <span
                      className={`absolute bottom-0 right-0 h-2 w-2 rounded-full border border-neutral-900 ${
                        online ? "bg-emerald-400" : "bg-neutral-600"
                      }`}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs text-neutral-200">
                        {member.displayName}
                        {isMine(member.userId) && <span className="text-neutral-500"> (you)</span>}
                      </span>
                      {member.role === "host" && (
                        <Crown className="h-3 w-3 shrink-0 text-amber-400" />
                      )}
                    </span>
                    <span className="block text-[11px] text-neutral-500">
                      {online ? "Listening" : "Away"}
                    </span>
                  </span>
                  {isHost && member.role !== "host" && (
                    <button
                      type="button"
                      onClick={() => void kick(member.userId)}
                      className="rounded p-1 text-neutral-500 transition-colors hover:text-red-400"
                      aria-label={`Remove ${member.displayName}`}
                      title="Remove from party"
                    >
                      <UserMinus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="mt-4 border-t border-neutral-800 pt-4">
            {isHost ? (
              <button
                type="button"
                onClick={() => void endJam()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-red-500/30 px-3 py-2 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/10"
              >
                <Power className="h-3.5 w-3.5" />
                End party for everyone
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void leaveJam()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-neutral-800 px-3 py-2 text-xs font-medium text-neutral-300 transition-colors hover:border-neutral-700 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                Leave party
              </button>
            )}
          </div>
        </section>

        <section className="flex flex-col rounded-2xl border border-neutral-800 bg-neutral-900/80 p-5">
          <h3 className="mb-3 text-sm font-semibold text-white">Party chat</h3>

          <div
            ref={chatScrollRef}
            className={`space-y-2 overflow-y-auto pr-1 ${compact ? "max-h-48" : "max-h-64"}`}
          >
            {messages.length === 0 && (
              <p className="py-6 text-center text-xs text-neutral-500">
                Say hello. Only people in the party can read this.
              </p>
            )}
            {messages.map((message) => (
              <div key={message.id} className="text-xs">
                <span className={`mr-1.5 font-semibold ${isMine(message.userId) ? "text-emerald-300" : "text-neutral-300"}`}>
                  {message.displayName}
                </span>
                <span className="break-words text-neutral-400">{message.body}</span>
              </div>
            ))}
          </div>

          <form onSubmit={submitMessage} className="mt-3 flex items-center gap-2">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value.slice(0, JAM_MAX_MESSAGE_LENGTH))}
              placeholder="Message the party"
              className="min-w-0 flex-1 rounded-full border border-neutral-800 bg-neutral-950 px-3.5 py-2 text-xs text-white placeholder:text-neutral-600 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-black transition-colors hover:bg-emerald-400 disabled:opacity-40"
              aria-label="Send message"
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
