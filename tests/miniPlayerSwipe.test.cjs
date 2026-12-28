const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync("src/lib/miniPlayerSwipe.ts", "utf8");
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: exportsObject });
const { lockSwipeAxis, movedBeyondTap, swipeDirection } = exportsObject;

test("a slow intentional drag maps left to Next and right to Previous", () => {
  assert.equal(swipeDirection(lockSwipeAxis("pending", -62, 9), -62, 9, 0), "next");
  assert.equal(swipeDirection(lockSwipeAxis("pending", 62, -9), 62, -9, 0), "previous");
});

test("a fast short flick must be moving in the direction of travel", () => {
  assert.equal(swipeDirection("horizontal", -30, 2, -0.8), "next");
  assert.equal(swipeDirection("horizontal", 30, 2, 0.8), "previous");
  assert.equal(swipeDirection("horizontal", -30, 2, 0.8), null);
  assert.equal(swipeDirection("horizontal", 23, 2, 2), null);
});

test("tap jitter and incomplete drags cannot skip", () => {
  assert.equal(lockSwipeAxis("pending", 5, -5), "pending");
  assert.equal(movedBeyondTap(5, -5), false);
  assert.equal(movedBeyondTap(20, 0), true);
  assert.equal(swipeDirection("horizontal", -45, 2, -0.1), null);
});

test("vertical scroll keeps its lock and diagonal movement cannot commit", () => {
  const axis = lockSwipeAxis("pending", 4, 18);
  assert.equal(axis, "vertical");
  assert.equal(lockSwipeAxis(axis, -100, 20), "vertical");
  assert.equal(swipeDirection(axis, -100, 20, -1), null);
  assert.equal(lockSwipeAxis("pending", 14, 13), "pending");
  assert.equal(swipeDirection("horizontal", 75, 70, 1.0), null);
});
