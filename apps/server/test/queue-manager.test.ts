import assert from "node:assert/strict";
import test from "node:test";
import type { MusicTrack } from "@yt-syncer/shared";
import { QueueManager } from "../src/queue/manager.js";

const track: MusicTrack = {
  videoId: "abcdefghijk",
  title: "Test song",
  channelName: "Test artist",
  thumbnailUrl: "https://img.youtube.com/test.jpg",
  durationSeconds: 180,
};

test("adds songs, inserts play-next items, and removes only the requested item", () => {
  const queue = new QueueManager();
  const first = queue.mutate({ action: "ADD", track });
  const second = queue.mutate({ action: "ADD", track: { ...track, videoId: "12345678901" } });
  const next = queue.mutate({ action: "PLAY_NEXT", track: { ...track, videoId: "abcdefghij_" } });

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(next.ok, true);
  assert.equal(next.state.items[0].videoId, "abcdefghij_");
  assert.equal(queue.remove(second.state.items[1].queueId), true);
  assert.deepEqual(queue.snapshot().items.map((item) => item.videoId), ["abcdefghij_", "abcdefghijk"]);
});

test("clears the queue and reports attempts to remove unknown items", () => {
  const queue = new QueueManager();
  const added = queue.mutate({ action: "ADD", track });
  const missing = queue.mutate({ action: "REMOVE", queueId: "00000000-0000-4000-8000-000000000000" });
  assert.equal(missing.ok, false);
  assert.equal(missing.state.items.length, 1);
  assert.equal(queue.mutate({ action: "CLEAR" }).state.items.length, 0);
  assert.equal(added.state.items.length, 1);
});
