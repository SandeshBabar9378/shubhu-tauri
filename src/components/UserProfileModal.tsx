"use client";

import React, { useState } from "react";
import { X, Check, Sparkles } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { AccountSection } from "@/components/AccountSection";
import { AvatarStudio } from "@/components/avatar/AvatarStudio";

interface UserProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function UserProfileModal({ isOpen, onClose }: UserProfileModalProps) {
  const { user, updateUser } = usePlayer();
  const [username, setUsername] = useState(user?.username || "");
  const [saved, setSaved] = useState(false);

  if (!isOpen) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    await updateUser(username.trim(), user?.avatar || "");
    setSaved(true);
    setTimeout(() => {
      setSaved(false);
      onClose();
    }, 800);
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-black/80 backdrop-blur-sm">
      <div className="flex min-h-full items-start justify-center p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:items-center">
        <div className="relative my-auto w-full max-w-md rounded-2xl border border-neutral-800 bg-neutral-900 p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 text-neutral-400 hover:text-white p-1 rounded-full cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 mb-6">
          <div className="p-2 bg-emerald-500/10 text-emerald-400 rounded-lg">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Your Profile</h2>
            <p className="text-xs text-neutral-400">{user?.email ? "Synced account" : "Guest on this device"}</p>
          </div>
        </div>

        <div className="mb-6">
          <AccountSection />
        </div>

        <form onSubmit={handleSave} className="space-y-6">
          {/* Avatar collection: generate, save and select */}
          <AvatarStudio />

          {/* Username Input */}
          <div>
            <label className="text-xs font-semibold text-neutral-400 uppercase tracking-wider block mb-2">
              Display Name / Username
            </label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. Dilip or BeatMaker"
              required
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-4 py-2.5 text-sm text-white focus:border-emerald-500 transition-colors"
            />
          </div>

          {!user?.email && (
            <div className="p-3 bg-neutral-950/60 rounded-lg border border-neutral-850 text-xs">
              <p className="text-neutral-500 font-mono">
                Device ID: <span className="text-neutral-300 font-semibold">{user?.id}</span>
              </p>
              <p className="text-[11px] text-neutral-500 mt-1">
                As a guest, your library is tied to this device only.
              </p>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-neutral-400 hover:text-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-6 py-2 bg-emerald-500 hover:bg-[var(--theme-accent-strong)] text-black font-semibold text-sm rounded-full transition-all cursor-pointer flex items-center gap-1.5 shadow-lg shadow-emerald-500/20"
            >
              {saved ? (
                <>
                  <Check className="w-4 h-4" /> Saved!
                </>
              ) : (
                "Save Changes"
              )}
            </button>
          </div>
        </form>
        </div>
      </div>
    </div>
  );
}
