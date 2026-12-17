import assert from "node:assert/strict";
import test from "node:test";
import {
  clampZoomScale,
  computeAnchorFromRects,
  computeScrollDeltaForAnchor,
  stepZoomScale,
  wheelEventToZoomMultiplier,
} from "./pan-zoom";

const STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3] as const;

test("stepZoomScale moves cleanly across preset steps even from continuous pinch values", () => {
  assert.equal(stepZoomScale(1, 1, STEPS, 0.1, 4), 1.5);
  assert.equal(stepZoomScale(1, -1, STEPS, 0.1, 4), 0.75);
  assert.equal(stepZoomScale(1.18, 1, STEPS, 0.1, 4), 1.5);
  assert.equal(stepZoomScale(1.18, -1, STEPS, 0.1, 4), 1);
  assert.equal(stepZoomScale(3, 1, STEPS, 0.1, 4), 4);
  assert.equal(stepZoomScale(0.25, -1, STEPS, 0.1, 4), 0.1);
});

test("clampZoomScale enforces bounds and handles non-finite inputs", () => {
  assert.equal(clampZoomScale(10, 0.1, 8), 8);
  assert.equal(clampZoomScale(0.01, 0.1, 8), 0.1);
  assert.equal(clampZoomScale(Number.NaN, 0.1, 8), 0.1);
});

test("wheelEventToZoomMultiplier zooms in on negative deltaY and out on positive deltaY", () => {
  assert.ok(wheelEventToZoomMultiplier(-20) > 1);
  assert.ok(wheelEventToZoomMultiplier(20) < 1);
  assert.equal(wheelEventToZoomMultiplier(0), 1);
  assert.ok(wheelEventToZoomMultiplier(-3, 1) > wheelEventToZoomMultiplier(-3, 0));
});

test("computeAnchorFromRects and computeScrollDeltaForAnchor keep clicked point locked under cursor", () => {
  const containerRect = { left: 100, top: 50, width: 400, height: 300 };
  const beforeContentRect = { left: 150, top: 80, width: 200, height: 150 };
  const anchor = computeAnchorFromRects({
    clientX: 300,
    clientY: 155,
    containerRect,
    contentRect: beforeContentRect,
  });

  assert.equal(anchor.viewportRelX, 200);
  assert.equal(anchor.viewportRelY, 105);
  assert.equal(anchor.anchorRatioX, 0.75);
  assert.equal(anchor.anchorRatioY, 0.5);

  // Content zoomed to 4x size (800x600) starting at (116, 66) before scroll adjustment
  const delta = computeScrollDeltaForAnchor({
    containerLeft: 100,
    containerTop: 50,
    contentLeft: 116,
    contentTop: 66,
    contentWidth: 800,
    contentHeight: 600,
    anchor,
  });

  // Target in container is (16 + 600 = 616, 16 + 300 = 316); delta moves it to (200, 105)
  assert.equal(delta.deltaX, 416);
  assert.equal(delta.deltaY, 211);
});
