import type { Metadata, Viewport } from "next";
import { Outfit, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { PlayerProvider } from "@/context/PlayerContext";
import { JamProvider } from "@/context/JamContext";
import { ConnectProvider } from "@/context/ConnectContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { OgAccentSync } from "@/components/theme/OgAccentSync";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { InstallPrompt } from "@/components/InstallPrompt";
import { SettingsToast } from "@/components/SettingsToast";
import { ReloadSparkle } from "@/components/ReloadSparkle";
import {
  DEFAULT_PHONE_LAYOUT_THEME,
  DEFAULT_PHONE_THEME,
  DEFAULT_THEME,
  OG_PREV_THEME_KEY,
  THEME_IDS,
  THEME_STORAGE_KEY,
} from "@/lib/theme";
import { DATA_MODE_STORAGE_KEY } from "@/lib/dataMode";
import { AUDIO_QUALITY_STORAGE_KEY } from "@/lib/audioQuality";
import { IMAGE_QUALITY_STORAGE_KEY } from "@/lib/imageQuality";
import { HOME_MODE_STORAGE_KEY } from "@/lib/homeMode";
import {
  DEFAULT_OG_ACCENT,
  OG_ACCENT_IDS,
  OG_ACCENT_STORAGE_KEY,
} from "@/lib/ogAccent";

// Shubhu's two voices: Plus Jakarta Sans carries the interface, Outfit carries
// the display headlines (greeting, shelf titles, page titles). Both are exposed
// as CSS variables so every component reads one type system.
const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-jakarta",
  display: "swap",
});

const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://shubhu-version3.vercel.app"),
  title: "Shubhu — Music Web App for Beautiful People",
  description: "Shubhu — Apni library, apna mood, bina ruke. Smooth playback, clean design, aur sab kuch ek jagah.",
  applicationName: "Shubhu",
  alternates: {
    canonical: "https://shubhu-version3.vercel.app",
  },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: "/icons/apple-touch-icon.png",
  },

  openGraph: {
    title: "Shubhu — Music Web App for Beautiful People",
    description: "Shubhu — Apni library, apna mood, bina ruke. Smooth playback, clean design, aur sab kuch ek jagah.",
    url: "https://shubhu-version3.vercel.app",
    siteName: "Shubhu",
    locale: "en_US",
    images: [{ url: "/og-image.jpg", width: 1200, height: 630, alt: "Shubhu music web app" }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Shubhu — Music Web App for Beautiful People",
    description: "Shubhu — Apni library, apna mood, bina ruke. Smooth playback, clean design, aur sab kuch ek jagah.",
    images: ["/og-image.jpg"],
  },
  // iOS home-screen app: full-screen, opaque status bar so content never
  // slides under the clock/notch.
  appleWebApp: {
    capable: true,
    title: "Shubhu",
    statusBarStyle: "black",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0812",
};

// Applies the saved theme before first paint, then removes the attribute so
// React hydrates the exact server markup. The temporary <style> is filled from
// the theme rules already defined in globals.css, so colours live in one place.
const themeBootstrap = `
(function () {
  var key = ${JSON.stringify(THEME_STORAGE_KEY)};
  var ids = ${JSON.stringify(THEME_IDS)};
  var desktop = false;
  try { desktop = window.matchMedia('(min-width: 1024px)').matches; } catch (e) {}
  // Fresh phones open on OG; desktops keep Aurora (OG is phone-only).
  var fallback = desktop ? ${JSON.stringify(DEFAULT_THEME)} : ${JSON.stringify(DEFAULT_PHONE_THEME)};
  var stored = null;
  try { stored = localStorage.getItem(key); } catch (e) {}
  var theme = ids.indexOf(stored) !== -1 ? stored : fallback;
  // Graphite Ivory is desktop-only; a leftover phone value falls back to Aurora.
  if (!desktop && theme === 'graphite') theme = ${JSON.stringify(DEFAULT_PHONE_LAYOUT_THEME)};
  if (theme === 'og' && desktop) {
    var prev = null;
    try { prev = localStorage.getItem(${JSON.stringify(OG_PREV_THEME_KEY)}); } catch (e) {}
    theme = prev === 'ocean' || prev === 'aurora' || prev === 'graphite' ? prev : fallback;
  }
  var token = '[data-theme="' + theme + '"]';

  document.documentElement.setAttribute('data-theme', theme);

  var css = '';
  try {
    for (var i = 0; i < document.styleSheets.length; i++) {
      var sheet = document.styleSheets[i];
      var rules;
      try { rules = sheet.cssRules; } catch (e) { continue; }
      if (!rules) continue;
      for (var j = 0; j < rules.length; j++) {
        var rule = rules[j];
        var selector = rule.selectorText;
        var declarations = rule.style && rule.style.cssText;
        if (!selector || !declarations || selector.indexOf(token) === -1) continue;
        css += selector.split(token).join(':root') + '{' + declarations + '}';
      }
    }
  } catch (e) {}

  if (css) {
    var old = document.getElementById('shubhu-theme-prepaint');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var style = document.createElement('style');
    style.id = 'shubhu-theme-prepaint';
    style.textContent = css;
    document.head.appendChild(style);
  }

  var removeAttributeBeforeHydration = function () {
    document.documentElement.removeAttribute('data-theme');
  };
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(removeAttributeBeforeHydration);
  } else {
    Promise.resolve().then(removeAttributeBeforeHydration);
  }
})();
`;

// The data-saver preference must be available before React effects run so the
// first search/recommend request and every non-React downloader agree on it.
// This pre-paint script mutates <html> after the server HTML is parsed and
// before React hydrates, so <html> carries suppressHydrationWarning: React
// must keep the DOM value instead of treating the extra attribute as a mismatch.
const dataModeBootstrap = `
(function () {
  var stored = null;
  try { stored = localStorage.getItem(${JSON.stringify(DATA_MODE_STORAGE_KEY)}); } catch (e) {}
  document.documentElement.setAttribute('data-data-mode', stored === 'low' ? 'low' : 'high');
})();
`;

// The audio-quality preference is read by the player and the downloader, so it
// also needs to exist before React effects run.
const audioQualityBootstrap = `
(function () {
  var stored = null;
  try { stored = localStorage.getItem(${JSON.stringify(AUDIO_QUALITY_STORAGE_KEY)}); } catch (e) {}
  document.documentElement.setAttribute(
    'data-audio-quality',
    stored === 'high' ? 'high' : stored === 'low' ? 'low' : 'medium'
  );
})();
`;

// Artwork size is baked into <img src>, so the saved choice must be on <html>
// before React renders; the artwork helpers read this attribute directly.
const imageQualityBootstrap = `
(function () {
  var stored = null;
  try { stored = localStorage.getItem(${JSON.stringify(IMAGE_QUALITY_STORAGE_KEY)}); } catch (e) {}
  document.documentElement.setAttribute(
    'data-image-quality',
    stored === 'data-saver' ? 'data-saver' : stored === 'high' ? 'high' : 'balanced'
  );
})();
`;

// OG accent colour (Red / Black / Ocean / Aurora / Dynamic) must be on <html>
// before first paint so the OG palette never flashes the wrong accent.
const ogAccentBootstrap = `
(function () {
  var stored = null;
  try { stored = localStorage.getItem(${JSON.stringify(OG_ACCENT_STORAGE_KEY)}); } catch (e) {}
  var ids = ${JSON.stringify(OG_ACCENT_IDS)};
  var accent = ids.indexOf(stored) !== -1 ? stored : ${JSON.stringify(DEFAULT_OG_ACCENT)};
  document.documentElement.setAttribute('data-og-accent', accent);
})();
`;

// Same pre-paint treatment for the Old / New / Apple phone-Home preference.
const homeModeBootstrap = `
(function () {
  var stored = null;
  try { stored = localStorage.getItem(${JSON.stringify(HOME_MODE_STORAGE_KEY)}); } catch (e) {}
  document.documentElement.setAttribute(
    'data-home-mode',
    stored === 'old' ? 'old' : stored === 'apple' ? 'apple' : 'new'
  );
})();
`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`dark h-full bg-[var(--background)] text-[var(--foreground)] antialiased ${jakarta.variable} ${outfit.variable}`}
    >
      <head>
        {/* YouTube thumbnails are requested as soon as the first card paints;
            warm the connection once so they do not open TLS on demand. */}
        <link rel="preconnect" href="https://i.ytimg.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://i.ytimg.com" />
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: dataModeBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: audioQualityBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: imageQualityBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: homeModeBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: ogAccentBootstrap }} />
      </head>
      <body className="h-full overflow-hidden bg-[var(--background)] text-[var(--foreground)] font-sans">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebSite",
              name: "Shubhu",
              url: "https://shubhu-version3.vercel.app",
            }),
          }}
        />
        <ThemeProvider>
          <ReloadSparkle />
          <PlayerProvider>
            <ConnectProvider>
              <JamProvider>{children}</JamProvider>
            </ConnectProvider>
            <OgAccentSync />
          </PlayerProvider>
          <ServiceWorkerRegister />
          <InstallPrompt />
          <SettingsToast />
        </ThemeProvider>
      </body>
    </html>
  );
}
