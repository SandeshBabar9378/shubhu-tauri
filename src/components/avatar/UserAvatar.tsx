"use client";

import React, { useState } from "react";
import { avatarUrlForUser, defaultAvatarUrl } from "@/lib/avatars";
import type { UserProfile } from "@/lib/types";

/**
 * The single source for a user's avatar image. Every surface (sidebar, navbar,
 * settings, profile, Jam) uses this instead of hardcoded seed URLs, so the
 * active saved avatar shows everywhere and a broken URL falls back gracefully.
 */
export function UserAvatar({
  user,
  alt = "",
  className = "",
  fallbackSeed,
}: {
  user: UserProfile | null | undefined;
  alt?: string;
  className?: string;
  /** Seed for the fallback face when even the profile URL fails. */
  fallbackSeed?: string;
}) {
  const src = avatarUrlForUser(user);
  const fallback = defaultAvatarUrl(fallbackSeed || user?.id || "shubhu");
  // Remember which URL failed instead of a boolean, so a new avatar URL is
  // tried again without a state-resetting effect.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={failedSrc === src ? fallback : src}
      alt={alt}
      referrerPolicy="no-referrer"
      className={className}
      style={{ transform: "scaleX(-1)" }}
      onError={() => setFailedSrc(src)}
    />
  );
}
