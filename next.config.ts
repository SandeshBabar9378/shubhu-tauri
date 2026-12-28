import type { NextConfig } from "next";

/**
 * OFFLINE_BUILD=1 produces the static bundle embedded in the Android app (Tauri)
 * through `scripts/build-offline.mjs`. Vercel keeps using the standard server
 * build with cacheComponents, image optimisation and API routes enabled.
 */
const offlineExport = process.env.OFFLINE_BUILD === "1";

const nextConfig: NextConfig = offlineExport
  ? {
      output: "export",
      images: { unoptimized: true },
      cacheComponents: false,
      partialPrefetching: false,
      experimental: {
        agentUpgrade: "security",
      },
      turbopack: {
        rules: {
          "*.css": {
            loaders: ["@tailwindcss/turbopack"],
            as: "*.css",
          },
        },
      },
    }
  : {
      allowedDevOrigins: ["192.168.0.106"], //remove this after testing mobile thing
      images: {
        // Next 16 only allows q=75 by default; the coverflow asks for q=90.
        qualities: [75, 90],
        // Allow local /api/image resize proxy with query params and other local assets.
        localPatterns: [
          { pathname: "/api/image" },
          { pathname: "/**" },
        ],
        // Needed now that the coverflow no longer uses `unoptimized`.
        remotePatterns: [
          { protocol: "https", hostname: "i.ytimg.com", pathname: "/**" },
          { protocol: "https", hostname: "yt3.ggpht.com", pathname: "/**" },
          { protocol: "https", hostname: "**.googleusercontent.com", pathname: "/**" },
          { protocol: "https", hostname: "**.mzstatic.com", pathname: "/**" },
          { protocol: "https", hostname: "images.unsplash.com", pathname: "/**" },
        ],
      },
      /* config options here */
      cacheComponents: true,
      partialPrefetching: true,
      experimental: {
        agentUpgrade: "security",
      },
      async headers() {
        return [
          {
            // The service worker must always be re-fetched so updates roll out.
            source: "/sw.js",
            headers: [
              { key: "Content-Type", value: "application/javascript; charset=utf-8" },
              { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
            ],
          },
        ];
      },
      turbopack: {
        rules: {
          "*.css": {
            loaders: ["@tailwindcss/turbopack"],
            as: "*.css",
          },
        },
      },
    };

// Keep Next's built-in CSS pipeline. Only extend its nested CSS rules when
// using the Windows Webpack fallback; a top-level CSS rule disables it.
if (process.env.SHUBHU_WEBPACK_BUILD === "1") {
  nextConfig.webpack = (config) => {
    const patch = (rules: any[]) => {
      for (const rule of rules ?? []) {
        if (!rule || typeof rule !== "object") continue;
        if (Array.isArray(rule.oneOf)) patch(rule.oneOf);
        if (Array.isArray(rule.rules)) patch(rule.rules);
        if (Array.isArray(rule.use) && rule.use.some((entry: any) =>
          typeof entry?.loader === "string" && entry.loader.includes("postcss-loader"))) {
          rule.use.push({ loader: require.resolve("@tailwindcss/turbopack") });
        }
      }
    };
    patch(config.module.rules);
    return config;
  };
}
export default nextConfig;
