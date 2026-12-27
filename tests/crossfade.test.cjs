const { test } = require("node:test");
const assert = require("node:assert/strict");

// Compiled from src/lib/crossfade.ts by the `npm test` script into
// .tmp-carousel/crossfade.js before the tests run.
const {
  CROSSFADE_DURATIONS,
  DEFAULT_CROSSFADE_SETTINGS,
  normaliseCrossfadeSeconds,
  parseLegacyCrossfade,
  getActiveCrossfade,
  setActiveCrossfade,
  crossfadeFadeInGain,
  crossfadeFadeOutGain,
} = require("../.tmp-carousel/crossfade.js");

test("allowed durations are exactly 6, 8, 10, 12, 14 (no 4)", () => {
  assert.deepEqual([...CROSSFADE_DURATIONS], [6, 8, 10, 12, 14]);
});

test("defaults are off with an 8 second fade and seamless DJ at 12s", () => {
  assert.deepEqual(DEFAULT_CROSSFADE_SETTINGS, {
    enabled: false, seconds: 8, mode: "off", djStyle: "seamless", djSeconds: 12,
  });
});

test("normaliseCrossfadeSeconds snaps to the nearest allowed value", () => {
  assert.equal(normaliseCrossfadeSeconds(6), 6);
  assert.equal(normaliseCrossfadeSeconds(14), 14);
  assert.equal(normaliseCrossfadeSeconds(4), 6); // 4 was removed
  assert.equal(normaliseCrossfadeSeconds(0), 6);
  assert.equal(normaliseCrossfadeSeconds(99), 14);
  assert.equal(normaliseCrossfadeSeconds(7), 8); // tie rounds up
  assert.equal(normaliseCrossfadeSeconds(9), 10);
  assert.equal(normaliseCrossfadeSeconds(undefined), 8);
  assert.equal(normaliseCrossfadeSeconds(null), 8);
  assert.equal(normaliseCrossfadeSeconds(NaN), 8);
});

test("legacy shubhu_crossfade values migrate", () => {
  assert.equal(parseLegacyCrossfade(null), null);
  assert.equal(parseLegacyCrossfade(""), null);
  assert.equal(parseLegacyCrossfade("garbage"), null);
  assert.equal(parseLegacyCrossfade("null").enabled, false);
  assert.equal(parseLegacyCrossfade("null").mode, "off");
  assert.equal(parseLegacyCrossfade("8").seconds, 8);
  assert.equal(parseLegacyCrossfade("8").mode, "crossfade");
  assert.equal(parseLegacyCrossfade("12").seconds, 12);
  assert.equal(parseLegacyCrossfade("4").seconds, 6);
});

test("fade curve is strong: halfway the gain is about a third, not ~71%", () => {
  // Endpoints: untouched at the edges, silent at the boundary.
  assert.equal(crossfadeFadeOutGain(1), 1);
  assert.equal(crossfadeFadeOutGain(0), 0);
  assert.equal(crossfadeFadeInGain(0), 0);
  assert.equal(crossfadeFadeInGain(1), 1);
  // Strength: halfway through an 8s fade the outgoing song is at ~33% gain
  // (the old sine curve was still at ~71% there — barely audible).
  const halfwayOut = crossfadeFadeOutGain(0.5);
  const halfwayIn = crossfadeFadeInGain(0.5);
  console.log(
    `    fade strength check → halfway out gain=${halfwayOut.toFixed(3)}, halfway in gain=${halfwayIn.toFixed(3)}`,
  );
  assert.ok(halfwayOut < 0.4, `halfway fade-out gain ${halfwayOut} should be < 0.4`);
  assert.ok(halfwayIn < 0.4, `halfway fade-in gain ${halfwayIn} should be < 0.4`);
  // Three quarters through the fade-out it must already be quiet.
  assert.ok(crossfadeFadeOutGain(0.25) < 0.15);
  // Out of-range input is clamped, never NaN/negative.
  assert.equal(crossfadeFadeOutGain(2), 1);
  assert.equal(crossfadeFadeInGain(-1), 0);
});

test("simulated 8s fade-out drops monotonically during playback", () => {
  const seconds = 8;
  let previous = Infinity;
  const samples = [];
  for (let remaining = seconds; remaining >= 0; remaining -= 0.5) {
    const gain = crossfadeFadeOutGain(remaining / seconds);
    samples.push(`${remaining.toFixed(1)}s:${Math.round(gain * 100)}%`);
    assert.ok(gain < previous, `gain must keep dropping at ${remaining}s remaining`);
    previous = gain;
  }
  console.log(`    simulated fade-out (remaining:gain) → ${samples.join(" ")}`);
});

test("setActiveCrossfade updates in-memory settings (no window in Node)", () => {
  setActiveCrossfade({ enabled: true, seconds: 10 });
  assert.equal(getActiveCrossfade().enabled, true);
  assert.equal(getActiveCrossfade().seconds, 10);
  assert.equal(getActiveCrossfade().mode, "crossfade");
  setActiveCrossfade({ seconds: 4 });
  assert.equal(getActiveCrossfade().seconds, 6);
  setActiveCrossfade({ enabled: false });
  assert.equal(getActiveCrossfade().enabled, false);
  assert.equal(getActiveCrossfade().mode, "off");
});

test("crossfade and DJ Mix are mutually exclusive; both can be off", () => {
  const { setActiveDjMix, setTransitionMode, getActiveTransition, normaliseDjSeconds, getDjTransitionSpec, djFadeOutGain, djFadeInGain } = require("../.tmp-carousel/crossfade.js");
  setActiveCrossfade({ enabled: true, seconds: 10 });
  assert.equal(getActiveCrossfade().mode, "crossfade");
  // DJ on => crossfade off
  setActiveDjMix({ enabled: true, style: "party-cut", seconds: 16 });
  let s = getActiveCrossfade();
  assert.equal(s.mode, "dj");
  assert.equal(s.djStyle, "party-cut");
  assert.equal(s.djSeconds, 16);
  assert.equal(s.enabled, true);
  // Crossfade on => DJ off
  setActiveCrossfade({ enabled: true });
  assert.equal(getActiveCrossfade().mode, "crossfade");
  // Both off
  setTransitionMode("dj");
  assert.equal(getActiveCrossfade().mode, "dj");
  setTransitionMode("off");
  assert.equal(getActiveCrossfade().mode, "off");
  assert.equal(getActiveCrossfade().enabled, false);
  assert.equal(getActiveTransition(getActiveCrossfade()), null);
  // Normalisation
  assert.equal(normaliseDjSeconds(4), 8);
  assert.equal(normaliseDjSeconds(10), 12);
  assert.equal(normaliseDjSeconds(99), 20);
  assert.equal(normaliseDjSeconds(undefined), 12);
  // Specs
  assert.deepEqual(getDjTransitionSpec("party-cut", 20), { fadeOutSeconds: 2.5, fadeInSeconds: 0.6, introSkipSeconds: 3 });
  assert.equal(getDjTransitionSpec("seamless", 12).fadeInSeconds, 9);
  assert.equal(getDjTransitionSpec("club-blend", 16).introSkipSeconds, 2);
  // Active transition: single DJ behaviour — 3s fade handoff at segment end
  setActiveDjMix({ enabled: true, style: "seamless", seconds: 12 });
  const t = getActiveTransition(getActiveCrossfade());
  assert.equal(t.kind, "dj");
  assert.equal(t.fadeOutSeconds, 3);
  assert.equal(t.fadeInSeconds, 3);
  // Curves: party-cut holds full then crashes; seamless is smooth sine
  assert.equal(djFadeOutGain("party-cut", 0.5), 1);
  assert.ok(djFadeOutGain("party-cut", 0.1) < 0.2);
  assert.equal(djFadeOutGain("seamless", 1), 1);
  assert.ok(Math.abs(djFadeOutGain("seamless", 0.5) - Math.SQRT1_2) < 0.01);
  assert.equal(djFadeInGain("party-cut", 0.5), 1);
  assert.equal(djFadeInGain("seamless", 0), 0);
  assert.equal(djFadeInGain("club-blend", 1), 1);
});

test("DJ famous-part segment: hook start heuristic + 60s window", () => {
  const { getDjSegmentStart, getDjSegmentEnd, DJ_SEGMENT_SECONDS } = require("../.tmp-carousel/crossfade.js");
  assert.equal(DJ_SEGMENT_SECONDS, 60);
  assert.equal(getDjSegmentStart(60), 0); // short songs play from the top
  assert.equal(getDjSegmentStart(0), 0);
  assert.equal(getDjSegmentStart(NaN), 0);
  const start240 = getDjSegmentStart(240);
  assert.ok(start240 >= 12 && start240 <= 35, `240s hook start ${start240} in 12..35`);
  assert.equal(getDjSegmentEnd(240, start240), start240 + 60);
  assert.equal(getDjSegmentEnd(90, 20), 80);
  assert.equal(getDjSegmentEnd(70, 60), 70); // capped at track end
  assert.equal(getDjSegmentEnd(0, 30), 90); // unknown duration: full window
});
