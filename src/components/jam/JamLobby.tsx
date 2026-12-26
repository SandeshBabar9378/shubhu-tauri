"use client";

import React, { useEffect, useState } from "react";
import { KeyRound, Radio, Users, ArrowRight, Loader2 } from "lucide-react";
import { useJam } from "@/context/JamContext";
import { usePlayer } from "@/context/PlayerContext";

/**
 * The hidden entry surface at /jam. Creating and joining are the only two
 * things a person can do before a party exists, so they live on one card each.
 */

function formatCodeInput(value: string): string {
  // Digits only, cap at 6.
  return value.replace(/[^0-9]/g, "").slice(0, 6);
}

export function JamLobby() {
  const { createJam, joinJam, status, error, clearError } = useJam();
  const { user } = usePlayer();
  const [mode, setMode] = useState<"join" | "create">("join");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [partyName, setPartyName] = useState("");
  const [busy, setBusy] = useState(false);

  const displayName = name || user?.username || "";

  // An invite link (/jam?code=123456) fills the code in and opens the join tab,
  // so the guest only types a name. Read from the URL after mount so the page
  // stays statically renderable.
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("code") || "";
    const cleaned = formatCodeInput(fromLink);
    if (cleaned) {
      setCode(cleaned);
      setMode("join");
    }
  }, []);

  const submitJoin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || code.length !== 6 || displayName.trim().length < 2) return;
    setBusy(true);
    await joinJam(code, displayName.trim());
    setBusy(false);
  };

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    await createJam(partyName.trim() || undefined);
    setBusy(false);
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-14">
      <header className="mb-8">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-neutral-800 bg-neutral-900/60 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-neutral-400">
          <Radio className="h-3.5 w-3.5" />
          Listening party
        </div>
        <h1 className="font-display text-3xl font-semibold text-white sm:text-4xl">
          Listen together, in time.
        </h1>
        <p className="mt-2 max-w-xl text-sm text-neutral-400">
          Everyone hears the same song at the same moment, from their own device.
          Share the party code or invite link and press play.
        </p>
      </header>

      <div className="mb-6 inline-flex rounded-full border border-neutral-800 bg-neutral-950/70 p-1">
        {(["join", "create"] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setMode(value);
              clearError();
            }}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
              mode === value
                ? "bg-emerald-500 text-black"
                : "text-neutral-400 hover:text-white"
            }`}
          >
            {value === "join" ? "Join a party" : "Start a party"}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {mode === "join" ? (
        <form
          onSubmit={submitJoin}
          className="rounded-2xl border border-neutral-800 bg-neutral-900/80 p-6 sm:p-8"
        >
          <div className="mb-6 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <KeyRound className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-semibold text-white">Enter the party code</h2>
              <p className="text-xs text-neutral-400">Six digits, from the host.</p>
            </div>
          </div>

          <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Party code
          </label>
          <input
            value={code}
            onChange={(event) => setCode(formatCodeInput(event.target.value))}
            placeholder="123456"
            autoComplete="off"
            spellCheck={false}
            inputMode="numeric"
            className="mb-5 w-full rounded-lg border border-neutral-800 bg-neutral-950 px-4 py-3 font-mono text-2xl tracking-[0.35em] text-white placeholder:text-neutral-700 focus:border-emerald-500 focus:outline-none"
          />

          <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Your name in the party
          </label>
          <input
            value={displayName}
            onChange={(event) => setName(event.target.value.slice(0, 24))}
            placeholder="How others will see you"
            className="mb-6 w-full rounded-lg border border-neutral-800 bg-neutral-950 px-4 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:border-emerald-500 focus:outline-none"
          />

          <button
            type="submit"
            disabled={busy || code.length !== 6 || displayName.trim().length < 2}
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-emerald-500 px-6 py-3 text-sm font-semibold text-black transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy || status === "loading" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
            Join the party
          </button>
        </form>
      ) : (
        <form
          onSubmit={submitCreate}
          className="rounded-2xl border border-neutral-800 bg-neutral-900/80 p-6 sm:p-8"
        >
          <div className="mb-6 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <Users className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-lg font-semibold text-white">Start a listening party</h2>
              <p className="text-xs text-neutral-400">
                You get a code that changes every ten minutes.
              </p>
            </div>
          </div>

          <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Party name <span className="font-normal normal-case text-neutral-600">(optional)</span>
          </label>
          <input
            value={partyName}
            onChange={(event) => setPartyName(event.target.value.slice(0, 60))}
            placeholder="Sunday night listening"
            className="mb-6 w-full rounded-lg border border-neutral-800 bg-neutral-950 px-4 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:border-emerald-500 focus:outline-none"
          />

          <button
            type="submit"
            disabled={busy || status === "loading"}
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-emerald-500 px-6 py-3 text-sm font-semibold text-black transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy || status === "loading" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Radio className="h-4 w-4" />
            )}
            Create the party
          </button>
        </form>
      )}
    </div>
  );
}
