import assert from "node:assert/strict";
import test from "node:test";
import {
  createYouTubeVideoUrl,
  isYouTubeTabUrl,
  selectYouTubeTab,
} from "../src/background/tab-selection.js";

test("prefers an active YouTube tab and permits an explicit tab selection", () => {
  const tabs = [
    { id: 11, url: "https://www.youtube.com/watch?v=abcdefghijk", active: false, lastAccessed: 100 },
    { id: 22, url: "https://music.youtube.com/watch?v=abcdefghijk", active: true, lastAccessed: 10 },
  ];

  assert.equal(selectYouTubeTab(tabs)?.id, 22);
  assert.equal(selectYouTubeTab(tabs, 11)?.id, 11);
  assert.equal(selectYouTubeTab(tabs, 99), undefined);
});

test("rejects unsupported hosts and returns no tab when none is open", () => {
  assert.equal(isYouTubeTabUrl("https://www.youtube.com/watch?v=abcdefghijk"), true);
  assert.equal(isYouTubeTabUrl("https://music.youtube.com/watch?v=abcdefghijk"), true);
  assert.equal(isYouTubeTabUrl("https://youtube.com/watch?v=abcdefghijk"), false);
  assert.equal(isYouTubeTabUrl("https://example.com/"), false);
  assert.equal(selectYouTubeTab([]), undefined);
});

test("builds a video URL for the selected existing YouTube host only", () => {
  assert.equal(
    createYouTubeVideoUrl("https://music.youtube.com/watch?v=12345678901", "abcdefghijk"),
    "https://music.youtube.com/watch?v=abcdefghijk",
  );
  assert.equal(
    createYouTubeVideoUrl("https://www.youtube.com/", "abcdefghijk"),
    "https://www.youtube.com/watch?v=abcdefghijk",
  );
  assert.equal(createYouTubeVideoUrl("https://example.com/", "abcdefghijk"), undefined);
  assert.equal(createYouTubeVideoUrl("https://www.youtube.com/", "bad"), undefined);
});
