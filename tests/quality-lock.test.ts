import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as nodeModule from "node:module";

const rootDir = process.cwd();

type RegisterHooksFn = (hooks: {
  resolve: (
    specifier: string,
    context: unknown,
    nextResolve: (specifier: string, context: unknown) => unknown,
  ) => unknown;
}) => void;

const registerHooks = (nodeModule as unknown as { registerHooks: RegisterHooksFn }).registerHooks;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const rel = specifier.slice(2);
      const resolvedUrl = pathToFileURL(path.join(rootDir, "src", `${rel}.ts`)).href;
      return { url: resolvedUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const modulePath = pathToFileURL(path.join(rootDir, "src", "lib", "imageQuality.ts")).href;
const imageQuality = (await import(modulePath)) as typeof import("../src/lib/imageQuality");

test("data-saver thumbnail size is locked between 120 and 150px, player cover 240px", () => {
  const thumbWidth = imageQuality.IMAGE_QUALITY_TARGET_WIDTH["data-saver"].list;
  const coverWidth = imageQuality.IMAGE_QUALITY_TARGET_WIDTH["data-saver"].large;

  assert.ok(
    thumbWidth >= 120 && thumbWidth <= 150,
    `Expected data-saver thumbnail width in [120, 150], got ${thumbWidth}`,
  );
  assert.equal(coverWidth, 240);
});

test("balanced thumbnail size is locked at 320px and player cover at 512px", () => {
  assert.equal(imageQuality.IMAGE_QUALITY_TARGET_WIDTH.balanced.list, 320);
  assert.equal(imageQuality.IMAGE_QUALITY_TARGET_WIDTH.balanced.large, 512);
});

test("high thumbnail size is locked at 640px and player cover at 1280px", () => {
  assert.equal(imageQuality.IMAGE_QUALITY_TARGET_WIDTH.high.list, 640);
  assert.equal(imageQuality.IMAGE_QUALITY_TARGET_WIDTH.high.large, 1280);
});

test("fitArtworkUrlToQuality produces distinct sizes for data-saver, balanced, and high", () => {
  const sampleYt = "https://i.ytimg.com/vi/34Na4j8AVgA/hqdefault.jpg";

  imageQuality.setActiveImageQuality("data-saver");
  const saverListUrl = imageQuality.fitArtworkUrlToQuality(sampleYt, "list");
  const saverLargeUrl = imageQuality.fitArtworkUrlToQuality(sampleYt, "large");
  assert.match(saverListUrl, /^\/api\/image\?.*size=120/);
  assert.match(saverLargeUrl, /^\/api\/image\?.*size=240/);

  imageQuality.setActiveImageQuality("balanced");
  const balancedListUrl = imageQuality.fitArtworkUrlToQuality(sampleYt, "list");
  const balancedLargeUrl = imageQuality.fitArtworkUrlToQuality(sampleYt, "large");
  assert.equal(balancedListUrl, "https://i.ytimg.com/vi/34Na4j8AVgA/mqdefault.jpg");
  assert.match(balancedLargeUrl, /^\/api\/image\?.*size=512/);

  imageQuality.setActiveImageQuality("high");
  const highListUrl = imageQuality.fitArtworkUrlToQuality(sampleYt, "list");
  const highLargeUrl = imageQuality.fitArtworkUrlToQuality(sampleYt, "large");
  assert.match(highListUrl, /^\/api\/image\?.*size=640/);
  assert.equal(highLargeUrl, "https://i.ytimg.com/vi/34Na4j8AVgA/maxresdefault.jpg");
});
