import assert from "node:assert/strict";
import test from "node:test";
import { executePlayerCommand, type PlayerContext, type VideoLike } from "../src/content/player.js";

function createVideo(): VideoLike {
  const video: VideoLike = {
    currentTime: 12,
    duration: 120,
    volume: 0.6,
    paused: true,
    muted: false,
    playbackRate: 1,
    ended: false,
    async play() {
      video.paused = false;
    },
    pause() {
      video.paused = true;
    },
  };
  return video;
}

function createContext(video: VideoLike | null): PlayerContext {
  return {
    video,
    tabId: 7,
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    title: "Test video",
  };
}

test("PLAY and PAUSE report the resulting video state", async () => {
  const video = createVideo();
  const play = await executePlayerCommand({
    requestId: "play-request-1",
    timestamp: Date.now(),
    action: "PLAY",
    payload: {},
  }, createContext(video));
  assert.equal(play.success, true);
  assert.equal(play.result?.playbackState?.paused, false);

  const pause = await executePlayerCommand({
    requestId: "pause-request-1",
    timestamp: Date.now(),
    action: "PAUSE",
    payload: {},
  }, createContext(video));
  assert.equal(pause.success, true);
  assert.equal(pause.result?.playbackState?.paused, true);
});

test("SEEK and VOLUME apply requested values", async () => {
  const video = createVideo();
  const seek = await executePlayerCommand({
    requestId: "seek-request-1",
    timestamp: Date.now(),
    action: "SEEK",
    payload: { seconds: 45 },
  }, createContext(video));
  assert.equal(seek.success, true);
  assert.equal(video.currentTime, 45);

  const volume = await executePlayerCommand({
    requestId: "volume-request-1",
    timestamp: Date.now(),
    action: "VOLUME",
    payload: { volume: 0.25, muted: true },
  }, createContext(video));
  assert.equal(volume.success, true);
  assert.equal(volume.result?.playbackState?.volume, 0.25);
  assert.equal(volume.result?.playbackState?.muted, true);
});

test("rejects invalid commands and missing video elements", async () => {
  const invalid = await executePlayerCommand({
    requestId: "invalid-request-1",
    timestamp: Date.now(),
    action: "VOLUME",
    payload: { volume: 2 },
  }, createContext(createVideo()));
  assert.equal(invalid.success, false);

  const missingVideo = await executePlayerCommand({
    requestId: "missing-request-1",
    timestamp: Date.now(),
    action: "PLAY",
    payload: {},
  }, createContext(null));
  assert.equal(missingVideo.success, false);
  assert.match(missingVideo.error ?? "", /video element/i);
});

test("does not claim PLAY succeeded when autoplay is blocked", async () => {
  const video = createVideo();
  video.play = async () => {
    throw new Error("NotAllowedError");
  };
  const result = await executePlayerCommand({
    requestId: "blocked-play-1",
    timestamp: Date.now(),
    action: "PLAY",
    payload: {},
  }, createContext(video));
  assert.equal(result.success, false);
  assert.match(result.error ?? "", /rejected/i);
});
