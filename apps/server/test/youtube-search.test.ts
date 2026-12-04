import assert from "node:assert/strict";
import test from "node:test";
import { searchYouTubeVideos, YouTubeSearchError } from "../src/youtube/search.js";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("searches music videos, fetches durations, and returns pagination tokens", async () => {
  const requestedUrls: URL[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = input instanceof URL ? input : new URL(input.toString());
    requestedUrls.push(url);
    if (url.pathname.endsWith("/search")) {
      return response({
        nextPageToken: "next-page",
        items: [{
          id: { videoId: "abcdefghijk" },
          snippet: {
            title: "Test song",
            channelTitle: "Test artist",
            thumbnails: { high: { url: "https://img.youtube.com/test.jpg" } },
          },
        }],
      });
    }
    return response({
      items: [{ id: "abcdefghijk", contentDetails: { duration: "PT4M13S" } }],
    });
  };

  const result = await searchYouTubeVideos("test song", "previous-page", "secret-key", fetchImpl);
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.items[0], {
    videoId: "abcdefghijk",
    title: "Test song",
    channelName: "Test artist",
    thumbnailUrl: "https://img.youtube.com/test.jpg",
    durationSeconds: 253,
  });
  assert.equal(result.nextPageToken, "next-page");
  assert.equal(requestedUrls[0].searchParams.get("videoCategoryId"), "10");
  assert.equal(requestedUrls[0].searchParams.get("pageToken"), "previous-page");
  assert.equal(requestedUrls[1].searchParams.get("part"), "contentDetails");
});

test("does not fetch video details when search returns no results", async () => {
  let requests = 0;
  const result = await searchYouTubeVideos("no results", undefined, "secret-key", async () => {
    requests += 1;
    return response({ items: [] });
  });
  assert.equal(requests, 1);
  assert.deepEqual(result.items, []);
});

test("maps YouTube quota failures without exposing provider response details", async () => {
  await assert.rejects(
    searchYouTubeVideos("test", undefined, "secret-key", async () => response({
      error: { errors: [{ reason: "quotaExceeded" }], message: "provider detail" },
    }, 403)),
    (error: unknown) => error instanceof YouTubeSearchError
      && error.code === "search_rate_limited"
      && !error.message.includes("secret-key")
      && !error.message.includes("provider detail"),
  );
});
