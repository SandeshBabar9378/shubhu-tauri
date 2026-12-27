"use client";

import { DownloadControlIcon } from "@/components/DownloadIndicator";
import type { useDownload } from "@/hooks/useDownload";
import type { Track } from "@/lib/types";

export function MobilePlayerDownloadButton({ track, download, online, onNotify }: {
  track: Track | null;
  download: ReturnType<typeof useDownload>;
  online: boolean;
  onNotify?: (message: string) => void;
}) {
  const failed = download.publicIncomplete || download.status === "failed" || Boolean(download.error);
  const done = download.offline && !failed && !download.busy;
  const blockedOffline = !online && !done && !download.publicIncomplete && !download.busy && download.status !== "paused";
  const disabled = !track || blockedOffline || download.status === "publishing";
  const label = !track ? "Download unavailable" : blockedOffline ? "Download unavailable while offline" :
    done ? download.completionLabel : download.label;

  return (
    <button type="button" className="shubhu-mp-downloadButton" disabled={disabled}
      data-state={disabled ? "disabled" : done ? "done" : failed ? "failed" : download.busy ? "downloading" : "idle"}
      aria-label={label} title={label} aria-busy={download.busy}
      onClick={() => {
        if (done) onNotify?.(download.completionLabel);
        else void download.toggle().then(message => { if (message) onNotify?.(message); });
      }}>
      <span className="shubhu-mp-downloadIcon">
        <DownloadControlIcon status={download.status} progress={download.progress} complete={done} failed={failed} />
      </span>
    </button>
  );
}
