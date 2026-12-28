"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  Loader2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  GEMINI_KEY_HEADER,
  GEMINI_PROVIDER_HEADER,
  geminiErrorMessage,
  getCachedCustomKey,
  getGeminiProvider,
  hasSecureGeminiStorage,
  loadStoredCustomKey,
  removeCustomGeminiKey,
  saveCustomGeminiKey,
  setGeminiProvider,
  type GeminiProviderId,
} from "@/lib/gemini/geminiClient";

type BusyAction = "save" | "test" | "remove" | null;
type StatusTone = "ok" | "error" | "info";

const AI_STUDIO_URL = "https://aistudio.google.com/app/apikey";

export function AiAssistantSettings() {
  const [provider, setProviderState] = useState<GeminiProviderId>("default");
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [secureAvailable, setSecureAvailable] = useState(false);
  const [sessionOnly, setSessionOnly] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [status, setStatus] = useState<{ tone: StatusTone; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadStoredCustomKey();
      if (cancelled) return;
      const secure = hasSecureGeminiStorage();
      setProviderState(getGeminiProvider());
      setSecureAvailable(secure);
      setHasKey(Boolean(stored));
      setSessionOnly(Boolean(stored) && !secure);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const chooseProvider = (next: GeminiProviderId) => {
    setGeminiProvider(next);
    setProviderState(next);
    setStatus(null);
  };

  const handleSave = async () => {
    if (busy) return;
    const key = keyInput.trim();
    if (!key) {
      setStatus({ tone: "error", text: "Enter your Gemini API key first." });
      return;
    }
    setBusy("save");
    setStatus(null);
    try {
      const result = await saveCustomGeminiKey(key);
      if (!result.ok) {
        setStatus({ tone: "error", text: result.error || "Could not save the API key." });
        return;
      }
      setHasKey(true);
      setKeyInput("");
      setShowKey(false);
      setGeminiProvider("custom");
      setProviderState("custom");
      if (result.persisted) {
        setSessionOnly(false);
        setStatus({
          tone: "ok",
          text: "API key saved in secure storage. All Gemini features now use your key.",
        });
      } else {
        setSessionOnly(true);
        setStatus({
          tone: "info",
          text:
            "Secure storage is unavailable on this platform, so the key is kept only in memory for this session. It will clear when the app closes and is never written to localStorage.",
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const handleTest = async () => {
    if (busy) return;
    const candidate = keyInput.trim() || getCachedCustomKey() || "";
    if (provider === "custom" && !candidate) {
      setStatus({ tone: "error", text: "Enter or save your Gemini API key before testing." });
      return;
    }
    setBusy("test");
    setStatus(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (provider === "custom") {
        headers[GEMINI_PROVIDER_HEADER] = "custom";
        headers[GEMINI_KEY_HEADER] = candidate;
      }
      const res = await fetch("/api/gemini/test", {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        code?: string;
        error?: string;
      } | null;
      if (res.ok && data?.ok) {
        setStatus({
          tone: "ok",
          text:
            data.message ||
            (provider === "custom" ? "Your Gemini API key works." : "Shubhu's default Gemini API works."),
        });
      } else {
        setStatus({
          tone: "error",
          text: geminiErrorMessage(data?.code || data?.error, data?.message),
        });
      }
    } catch {
      setStatus({ tone: "error", text: "Could not reach the server to test the key. Check your connection." });
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async () => {
    if (busy) return;
    setBusy("remove");
    setStatus(null);
    try {
      const result = await removeCustomGeminiKey();
      if (!result.ok) {
        setStatus({ tone: "error", text: result.error || "Could not remove the API key." });
        return;
      }
      setHasKey(false);
      setSessionOnly(false);
      setKeyInput("");
      setShowKey(false);
      setGeminiProvider("default");
      setProviderState("default");
      setStatus({ tone: "ok", text: "API key removed. Shubhu's default Gemini API is selected." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4 p-3 text-sm">
      <div>
        <div className="font-medium">Gemini API provider</div>
        <p className="mt-1 text-xs text-neutral-400">
          Choose which Gemini API powers the AI Assistant, lyric transcription, translation and other AI features.
        </p>
      </div>

      <div role="radiogroup" aria-label="Gemini API provider" className="grid gap-2">
        <button
          type="button"
          role="radio"
          aria-checked={provider === "default"}
          onClick={() => chooseProvider("default")}
          className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
            provider === "default"
              ? "border-emerald-400/60 bg-emerald-500/10"
              : "border-white/10 bg-neutral-900/60 hover:border-white/20"
          }`}
        >
          <span
            className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border ${
              provider === "default" ? "border-emerald-400 bg-emerald-400 text-black" : "border-neutral-600"
            }`}
          >
            {provider === "default" && <Check className="h-3 w-3" />}
          </span>
          <span className="min-w-0">
            <span className="block font-medium text-white">Use Shubhu&apos;s default API</span>
            <span className="mt-0.5 block text-xs text-neutral-400">
              Uses the app&apos;s shared server-side Gemini configuration. The shared key never reaches this device.
              Shared usage is rate limited and has limited quota.
            </span>
          </span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={provider === "custom"}
          onClick={() => chooseProvider("custom")}
          className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
            provider === "custom"
              ? "border-emerald-400/60 bg-emerald-500/10"
              : "border-white/10 bg-neutral-900/60 hover:border-white/20"
          }`}
        >
          <span
            className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border ${
              provider === "custom" ? "border-emerald-400 bg-emerald-400 text-black" : "border-neutral-600"
            }`}
          >
            {provider === "custom" && <Check className="h-3 w-3" />}
          </span>
          <span className="min-w-0">
            <span className="block font-medium text-white">Use my own Gemini API key</span>
            <span className="mt-0.5 block text-xs text-neutral-400">
              Uses your Google AI Studio key and your own quota. If your key fails, requests show an error and never
              fall back to Shubhu&apos;s shared API.
            </span>
          </span>
        </button>
      </div>

      {provider === "custom" && (
        <div className="space-y-3 rounded-xl border border-white/10 bg-neutral-900/50 p-3">
          <label htmlFor="gemini-api-key" className="flex items-center gap-2 font-medium text-white">
            <KeyRound className="h-4 w-4 text-emerald-400" />
            Gemini API key
          </label>
          <div className="relative">
            <input
              id="gemini-api-key"
              type={showKey ? "text" : "password"}
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value.trim())}
              placeholder={hasKey ? "Key saved — enter a new key to replace it" : "AIza…"}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="w-full rounded-lg border border-white/10 bg-neutral-950/70 py-2.5 pl-3 pr-11 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400/60 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowKey((value) => !value)}
              aria-label={showKey ? "Hide API key" : "Show API key"}
              title={showKey ? "Hide key" : "Show key"}
              className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-neutral-400 hover:bg-white/5 hover:text-white"
            >
              {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>

          <div className="flex items-start gap-2 text-xs text-neutral-400">
            {secureAvailable ? (
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            )}
            <span>
              {secureAvailable
                ? "Your key is stored with Android Keystore-backed secure storage and is only sent with the current Gemini request."
                : "Secure storage is unavailable on this platform. Your key is kept in memory for this session only and is never written to localStorage."}
            </span>
          </div>
          {hasKey && (
            <p className={`text-xs ${sessionOnly ? "text-amber-300" : "text-emerald-300"}`}>
              {sessionOnly
                ? "Custom key active for this session only (not persisted)."
                : "Custom key saved in secure storage."}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={busy !== null || !keyInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-black transition-colors hover:bg-emerald-400 disabled:cursor-default disabled:opacity-50 cursor-pointer"
            >
              {busy === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Save key
            </button>
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={busy !== null || (!keyInput.trim() && !hasKey)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-50 cursor-pointer"
            >
              {busy === "test" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              Test connection
            </button>
            {hasKey && (
              <button
                type="button"
                onClick={() => void handleRemove()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/20 disabled:cursor-default disabled:opacity-50 cursor-pointer"
              >
                {busy === "remove" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                Remove key
              </button>
            )}
          </div>
        </div>
      )}

      {provider === "default" && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-50 cursor-pointer"
          >
            {busy === "test" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            Test connection
          </button>
        </div>
      )}

      {status && (
        <div
          role="status"
          className={`rounded-lg border p-2.5 text-xs ${
            status.tone === "ok"
              ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-200"
              : status.tone === "error"
                ? "border-red-400/25 bg-red-500/10 text-red-200"
                : "border-amber-400/25 bg-amber-500/10 text-amber-200"
          }`}
        >
          {status.text}
        </div>
      )}

      <div className="space-y-2 rounded-xl border border-white/10 bg-neutral-900/40 p-3 text-xs text-neutral-400">
        <p className="font-medium text-neutral-200">API key and quota information</p>
        <p>
          Get a free Gemini API key from Google AI Studio. Free-tier quotas and rate limits depend on the model and
          region, and Google can change them at any time.
        </p>
        <p>
          Shubhu&apos;s default API is shared, rate limited and may hit its quota. A custom key uses your own Google
          quota and is never stored in plaintext localStorage, logs, URLs, analytics or the shared account database.
        </p>
        <a
          href={AI_STUDIO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 font-medium text-emerald-300 hover:text-emerald-200"
        >
          Get a Gemini API key from Google AI Studio
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </div>
  );
}

export default AiAssistantSettings;
