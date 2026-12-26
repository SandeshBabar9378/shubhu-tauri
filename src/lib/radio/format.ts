import type { RadioStation } from "./types";
import { languageLabel } from "./options";

/** "Tamil · Tamil Nadu" / "Hindi" / "English · National" style short meta. */
export function stationSubtitle(station: Pick<RadioStation, "languages" | "state" | "countryCode">): string {
  const langs = (station.languages || []).slice(0, 2).map((l) => languageLabel(l.toLowerCase()));
  const parts = [...langs];
  if (station.state) parts.push(station.state);
  if (parts.length === 0) return COUNTRY_LABEL[station.countryCode] || "Live radio";
  return parts.join(" · ");
}

export const COUNTRY_LABEL: Record<string, string> = {
  IN: "India",
  US: "United States",
  GB: "United Kingdom",
  AE: "United Arab Emirates",
  CA: "Canada",
  AU: "Australia",
  SG: "Singapore",
};

export function stationQuality(station: Pick<RadioStation, "codec" | "bitrate">): string {
  const codec = station.codec === "hls" ? "HLS" : station.codec.toUpperCase();
  return station.bitrate > 0 ? `${codec} · ${station.bitrate} kbps` : codec;
}

export function radioStatusLine(
  status: string,
  elapsedLabel: string,
): string {
  if (status === "playing") return `LIVE  ${elapsedLabel}`;
  if (status === "connecting") return "Connecting…";
  if (status === "reconnecting") return "Reconnecting…";
  if (status === "paused") return "Paused";
  if (status === "error") return "Couldn't connect";
  return "Live radio";
}
