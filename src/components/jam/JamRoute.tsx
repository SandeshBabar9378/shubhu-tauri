"use client";

import React from "react";
import Link from "@/lib/appRouter";
import { ArrowLeft } from "lucide-react";
import { useJam } from "@/context/JamContext";
import { JamLobby } from "@/components/jam/JamLobby";
import { JamConsole } from "@/components/jam/JamConsole";

/**
 * /jam — the hidden entry point.
 *
 * With no party it is the create/join card. With a party it is the console,
 * which is also reachable at any time from the floating party dock.
 */

export function JamRoute() {
  const { jam, status } = useJam();

  return (
    <div className="h-full overflow-y-auto overscroll-y-contain">
      {/* On a phone the mini player and the bottom nav float over the page, so
          the last control keeps clear of both. */}
      <div className="app-scroll-pad mx-auto w-full max-w-5xl px-4 pt-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-400 transition-colors hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Shubhu
        </Link>

        {jam ? (
          <div className="mt-6">
            <JamConsole />
          </div>
        ) : status === "loading" ? (
          <div className="mt-16 text-center text-sm text-neutral-500">Checking for a party…</div>
        ) : (
          <JamLobby />
        )}
      </div>
    </div>
  );
}
