import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_FONT_SCALE,
  MAX_FONT_SCALE,
  MIN_FONT_SCALE,
  formatChatBodyFontPx,
  formatFontScalePercent,
  normalizeFontScale,
  normalizeLanguageMode,
  resolveSystemLanguage,
  stepFontScaleValue,
} from "./preferences";

test("normalizeFontScale clamps bounds, snaps to 5% grid, and handles invalid input", () => {
  assert.equal(normalizeFontScale(undefined), DEFAULT_FONT_SCALE);
  assert.equal(normalizeFontScale(null), DEFAULT_FONT_SCALE);
  assert.equal(normalizeFontScale("bad"), DEFAULT_FONT_SCALE);
  assert.equal(normalizeFontScale(-1), DEFAULT_FONT_SCALE);
  assert.equal(normalizeFontScale(0.4), MIN_FONT_SCALE);
  assert.equal(normalizeFontScale(2.5), MAX_FONT_SCALE);
  assert.equal(normalizeFontScale(1.14), 1.15);
  assert.equal(normalizeFontScale(1.12), 1.1);
  assert.equal(normalizeFontScale(1.0), 1);
});

test("stepFontScaleValue traverses discrete stops cleanly and always returns to 1.0", () => {
  let scale = DEFAULT_FONT_SCALE;
  scale = stepFontScaleValue(scale, -1);
  assert.equal(scale, 0.9);
  scale = stepFontScaleValue(scale, -1);
  assert.equal(scale, 0.85);
  scale = stepFontScaleValue(scale, -1);
  assert.equal(scale, 0.85);

  // Stepping back up from floor must pass through 0.9 and hit 1.0 cleanly
  scale = stepFontScaleValue(scale, 1);
  assert.equal(scale, 0.9);
  scale = stepFontScaleValue(scale, 1);
  assert.equal(scale, 1);
  scale = stepFontScaleValue(scale, 1);
  assert.equal(scale, 1.1);
  scale = stepFontScaleValue(1.45, 1);
  assert.equal(scale, 1.5);
  scale = stepFontScaleValue(1.5, 1);
  assert.equal(scale, 1.5);
});

test("formatFontScalePercent and formatChatBodyFontPx reflect scaled 14px chat baseline", () => {
  assert.equal(formatFontScalePercent(1), 100);
  assert.equal(formatChatBodyFontPx(1), "14");
  assert.equal(formatFontScalePercent(1.1), 110);
  assert.equal(formatChatBodyFontPx(1.1), "15.4");
  assert.equal(formatFontScalePercent(1.5), 150);
  assert.equal(formatChatBodyFontPx(1.5), "21");
  assert.equal(formatFontScalePercent(0.85), 85);
  assert.equal(formatChatBodyFontPx(0.85), "11.9");
});

test("resolveSystemLanguage and normalizeLanguageMode follow OS language cleanly", () => {
  assert.equal(resolveSystemLanguage(["zh-CN", "en-US"]), "zh-CN");
  assert.equal(resolveSystemLanguage(["zh-Hans-CN"]), "zh-CN");
  assert.equal(resolveSystemLanguage(["zh-TW"]), "zh-CN");
  assert.equal(resolveSystemLanguage(["en-US", "zh-CN"]), "en");
  assert.equal(resolveSystemLanguage(["ja-JP"]), "en");
  assert.equal(resolveSystemLanguage([]), "en");

  assert.equal(normalizeLanguageMode(undefined), "system");
  assert.equal(normalizeLanguageMode("invalid"), "system");
  assert.equal(normalizeLanguageMode("system"), "system");
  assert.equal(normalizeLanguageMode("zh-CN"), "zh-CN");
  assert.equal(normalizeLanguageMode("en"), "en");
});
