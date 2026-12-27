const test = require("node:test");
const assert = require("node:assert/strict");
const { publicPublishOutcome, downloadByteProgress } = require("../.tmp-carousel/downloadOutcome.js");
const result = { ok: true, verified: true, uri: "content://media/external/audio/media/1", publicPath: "Internal Storage/Music/Shubhu/Downloads/Test/Test.ogg", sourceBytes: 5000, bytes: 5100, mimeType: "audio/ogg" };
test("verified remux may have a different output size", () => {
  assert.deepEqual(publicPublishOutcome(result, 5000), { status: "published", path: result.publicPath, uri: result.uri, bytes: 5100, sourceBytes: 5000, mimeType: "audio/ogg" });
});
test("requires source byte count, verified readable URI and nonempty output", () => {
  for (const invalid of [{ ...result, sourceBytes: 4999 }, { ...result, verified: false }, { ...result, uri: "https://wrong" }, { ...result, bytes: 0 }, undefined]) {
    assert.equal(publicPublishOutcome(invalid, 5000).status, "failed");
  }
});
test("legacy public file and same-size direct publication are verified", () => {
  assert.equal(publicPublishOutcome({ ...result, uri: "file:///sdcard/Music/test.mp3", sourceBytes: undefined, bytes: 5000 }, 5000).status, "published");
});
test("bytes never show 100% before publishing and unknown size is indeterminate", () => {
  assert.equal(downloadByteProgress(500, 1000), .5);
  assert.equal(downloadByteProgress(1000, 1000), .99);
  assert.equal(downloadByteProgress(500, 0), undefined);
});
