"use client";

import React, { useRef } from "react";
import { AudioLines, Disc3, CircleOff } from "lucide-react";
import { useCrossfade, CROSSFADE_DURATIONS, type CrossfadeDuration, type TransitionMode } from "@/hooks/useCrossfade";

const CROSSFADE_DESCRIPTIONS: Record<CrossfadeDuration, string> = {
  6: "A light blend — a gentle handoff that keeps the energy up.",
  8: "Balanced and smooth. Closest to the Apple Music crossfade feel.",
  10: "Long and flowing. The next song eases in well before the end.",
  12: "Very long overlap. Lovely for live albums, mixes and DJ sets.",
  14: "Maximum melt. Songs pour into each other with no break at all.",
};

const MODES: { id: TransitionMode; label: string; icon: typeof AudioLines; hint: string }[] = [
  { id: "off", label: "Off", icon: CircleOff, hint: "Normal playback — gaane jaise hain waise hi bajte hain, koi transition nahi." },
  { id: "crossfade", label: "Crossfade", icon: AudioLines, hint: "Gaane ek dusre mein smoothly blend hote hain." },
  { id: "dj", label: "DJ Mode", icon: Disc3, hint: "Auto-DJ: matching gaane, DJ-style cuts aur seamless party flow." },
];

export function TransitionControls({ onAnnounce }: { onAnnounce: (message: string) => void }) {
  const {
    mode, setMode,
    seconds, setSeconds,
  } = useCrossfade();
  const activeMode = MODES.find((m) => m.id === mode) ?? MODES[0];
  const announcedRef = useRef<number | null>(null);
  const index = Math.max(0, CROSSFADE_DURATIONS.indexOf(seconds));
  const fill = `${(index / (CROSSFADE_DURATIONS.length - 1)) * 100}%`;

  const announceSeconds = (value: CrossfadeDuration) => {
    if (announcedRef.current === value) return;
    announcedRef.current = value;
    onAnnounce(`Crossfade ${value} seconds`);
  };

  const chooseMode = (next: TransitionMode) => {
    setMode(next);
    onAnnounce(
      next === "off"
        ? "Transitions off — normal playback"
        : next === "dj"
          ? "DJ Mode on — party set chal raha hai"
          : `Crossfade on · ${seconds} sec`,
    );
  };

  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">
        Song transitions — ek time par sirf ek
      </p>

      {/* Mode picker: Off / Crossfade / DJ Mix (mutually exclusive) */}
      <div className="mt-2.5 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Song transition mode">
        {MODES.map(({ id, label, icon: Icon }) => {
          const selected = mode === id;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => chooseMode(id)}
              className={`flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3.5 text-center transition-all active:scale-[0.98] cursor-pointer ${
                selected
                  ? id === "dj"
                    ? "border-fuchsia-400/70 bg-fuchsia-500/[0.12] ring-1 ring-fuchsia-400/40"
                    : "border-emerald-400/70 bg-emerald-500/[0.12] ring-1 ring-emerald-400/40"
                  : "border-neutral-800/80 bg-neutral-950/40 hover:border-neutral-700"
              }`}
            >
              <Icon className={`h-5 w-5 ${selected ? (id === "dj" ? "text-fuchsia-300" : "text-emerald-300") : "text-neutral-500"}`} />
              <span className={`text-[13px] font-semibold ${selected ? "text-white" : "text-neutral-300"}`}>{label}</span>
              <span className="text-[10px] leading-tight text-neutral-500">
                {selected ? "ON hai" : "tap karke ON karo"}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-neutral-400">{activeMode.hint}</p>

      {/* ─── Crossfade settings ─── */}
      {mode === "crossfade" ? (
        <div className="mt-5">
          <div className="flex items-end justify-between gap-3">
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">Crossfade time</span>
            <span className="text-2xl font-bold leading-none tabular-nums text-white">
              {seconds}<span className="ml-1 text-sm font-medium text-neutral-400">sec</span>
            </span>
          </div>
          <div aria-hidden="true" className="mt-3 flex items-center gap-1.5">
            <span className="h-2.5 flex-1 rounded-full bg-gradient-to-r from-emerald-500/70 to-emerald-500/10" />
            <span className="h-2.5 rounded-full bg-emerald-400/80 transition-all duration-300" style={{ width: `${(seconds / 14) * 52 + 8}%` }} />
            <span className="h-2.5 flex-1 rounded-full bg-gradient-to-r from-white/25 to-white/5" />
          </div>
          <div className="mt-1.5 flex justify-between text-[10px] text-neutral-500">
            <span>fades out</span><span>overlap</span><span>fades in</span>
          </div>
          <input
            type="range"
            min={0}
            max={CROSSFADE_DURATIONS.length - 1}
            step={1}
            value={index}
            aria-label="Crossfade time"
            aria-valuetext={`${seconds} seconds`}
            onChange={(event) => {
              const next = CROSSFADE_DURATIONS[Number(event.target.value)];
              if (next) setSeconds(next);
            }}
            onPointerUp={() => announceSeconds(seconds)}
            onBlur={() => announceSeconds(seconds)}
            className="shubhu-crossfade-range mt-4 w-full"
            style={{ "--cf-fill": fill } as React.CSSProperties}
          />
          <div className="mt-1 flex">
            {CROSSFADE_DURATIONS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={option === seconds}
                onClick={() => { setSeconds(option); announceSeconds(option); }}
                className={`flex-1 py-1 text-center text-[11px] tabular-nums transition-colors cursor-pointer ${option === seconds ? "font-bold text-emerald-300" : "text-neutral-500 hover:text-neutral-300"}`}
              >
                {option}s
              </button>
            ))}
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-neutral-400">{CROSSFADE_DESCRIPTIONS[seconds]}</p>
        </div>
      ) : null}

      {/* ─── DJ Mode settings: one toggle, no styles to pick ─── */}
      {mode === "dj" ? (
        <div className="mt-5 rounded-2xl border border-fuchsia-400/40 bg-fuchsia-500/[0.08] p-4">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-fuchsia-400/40 bg-fuchsia-500/15 text-fuchsia-300">
              <Disc3 className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-white">DJ Mode ON hai — party set chal raha hai</p>
              <p className="mt-0.5 text-[12px] leading-snug text-neutral-400">
                Haath lagaye bina: har gaane ka famous part (hook) bajega, end mein 3 sec fade-out,
                phir agla gaana 3 sec fade-in ke saath apne hook se. Queue khatam ho toh matching
                gaane auto aate rahenge.
              </p>
            </div>
          </div>
          <ul className="mt-3 space-y-1.5 text-[12px] leading-relaxed text-neutral-400">
            <li>• Famous part ≈ har gaane ke ~60 second, seedha hook se shuru</li>
            <li>• 3 sec fade-out → 3 sec fade-in → firse party, koi gap nahi</li>
            <li>• Matching gaane (same artist/album/vibe) agle number par — DJ operator wala flow</li>
            <li>• Manual Next = turant cut; Pause/Seek par fade cancel</li>
          </ul>
          <div className="mt-3.5 rounded-xl border border-amber-400/30 bg-amber-500/[0.08] p-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-amber-300">
              Beta feature — testing mein hai
            </p>
            <p className="mt-1 text-[12px] leading-relaxed text-neutral-300">
              Ye DJ Mode abhi beta testing mein hai, isliye proper work karne ki guarantee nahi hai.
              Famous part (hook) ka point ek andaze se dhundha jata hai — kuch gaano mein hook sahi
              jagah se bajega, kuch mein thoda intro zyada sun sakta hai ya hook thoda miss ho sakta
              hai. Agar kabhi transition ajeeb lage toh DJ Mode OFF karke normal playback use karo.
            </p>
          </div>
        </div>
      ) : null}

      {mode === "off" ? (
        <p className="mt-4 text-[12px] leading-relaxed text-neutral-500">
          Dono OFF hain — gaane normal bajenge, khatam hone par agla gaana seedha shuru hoga. Jab chaho, upar se Crossfade ya DJ Mix ON kar lo.
        </p>
      ) : null}
    </div>
  );
}
