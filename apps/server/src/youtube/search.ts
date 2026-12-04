import { z } from "zod";
import type { MusicTrack, YouTubeSearchPage } from "@yt-syncer/shared";

const thumbnailsSchema = z.object({
  default: z.object({ url: z.string().url() }).optional(),
  medium: z.object({ url: z.string().url() }).optional(),
  high: z.object({ url: z.string().url() }).optional(),
}).passthrough();

const searchResponseSchema = z.object({
  nextPageToken: z.string().optional(),
  items: z.array(z.object({
    id: z.object({ videoId: z.string() }).passthrough(),
    snippet: z.object({
      title: z.string(),
      channelTitle: z.string(),
      thumbnails: thumbnailsSchema,
    }).passthrough(),
  }).passthrough()).default([]),
}).passthrough();

const detailsResponseSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    contentDetails: z.object({ duration: z.string() }).passthrough(),
  }).passthrough()).default([]),
}).passthrough();

const googleErrorSchema = z.object({
  error: z.object({
    errors: z.array(z.object({ reason: z.string().optional() }).passthrough()).optional(),
  }).passthrough(),
}).passthrough();

export type YouTubeSearchErrorCode = "search_unavailable" | "search_rate_limited" | "invalid_page_token";

export class YouTubeSearchError extends Error {
  constructor(readonly code: YouTubeSearchErrorCode) {
    super(code);
    this.name = "YouTubeSearchError";
  }
}

function parseDuration(duration: string): number | null {
  const parsed = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(duration);
  if (!parsed) return null;
  const days = Number(parsed[1] ?? 0);
  const hours = Number(parsed[2] ?? 0);
  const minutes = Number(parsed[3] ?? 0);
  const seconds = Number(parsed[4] ?? 0);
  return days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new YouTubeSearchError("search_unavailable");
  }
}

function responseErrorCode(status: number, body: unknown): YouTubeSearchErrorCode {
  const parsed = googleErrorSchema.safeParse(body);
  const reasons = parsed.success
    ? parsed.data.error.errors?.map((error) => error.reason) ?? []
    : [];
  if (status === 429 || reasons.some((reason) => reason === "quotaExceeded" || reason === "dailyLimitExceeded")) {
    return "search_rate_limited";
  }
  if (status === 400 && reasons.includes("invalidPageToken")) return "invalid_page_token";
  return "search_unavailable";
}

async function requestJson(
  url: URL,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new YouTubeSearchError("search_unavailable");
  }
  const body = await readJson(response);
  if (!response.ok) throw new YouTubeSearchError(responseErrorCode(response.status, body));
  return body;
}

export async function searchYouTubeVideos(
  query: string,
  pageToken: string | undefined,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YouTubeSearchPage> {
  const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
  searchUrl.search = new URLSearchParams({
    part: "snippet",
    type: "video",
    videoCategoryId: "10",
    maxResults: "12",
    q: query,
    key: apiKey,
    ...(pageToken ? { pageToken } : {}),
  }).toString();
  const searchData = searchResponseSchema.safeParse(await requestJson(searchUrl, fetchImpl));
  if (!searchData.success) throw new YouTubeSearchError("search_unavailable");

  const results: MusicTrack[] = searchData.data.items.flatMap((item) => {
    const videoId = item.id.videoId;
    const thumbnailUrl = item.snippet.thumbnails.high?.url
      ?? item.snippet.thumbnails.medium?.url
      ?? item.snippet.thumbnails.default?.url;
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || !thumbnailUrl || !item.snippet.title.trim()) return [];
    return [{
      videoId,
      title: item.snippet.title.slice(0, 500),
      channelName: item.snippet.channelTitle.slice(0, 200) || "Unknown channel",
      thumbnailUrl,
      durationSeconds: null,
    }];
  });

  if (results.length === 0) {
    return youtubePageSchema.parse({ items: [], nextPageToken: searchData.data.nextPageToken });
  }

  const detailsUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
  detailsUrl.search = new URLSearchParams({
    part: "contentDetails",
    id: results.map((item) => item.videoId).join(","),
    key: apiKey,
  }).toString();
  const detailsData = detailsResponseSchema.safeParse(await requestJson(detailsUrl, fetchImpl));
  if (!detailsData.success) throw new YouTubeSearchError("search_unavailable");
  const durations = new Map(detailsData.data.items.map((item) => [
    item.id,
    parseDuration(item.contentDetails.duration),
  ]));
  return youtubePageSchema.parse({
    items: results.map((item) => ({
      ...item,
      durationSeconds: durations.get(item.videoId) ?? null,
    })),
    nextPageToken: searchData.data.nextPageToken,
  });
}

const youtubePageSchema = z.object({
  items: z.array(z.object({
    videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
    title: z.string().min(1).max(500),
    channelName: z.string().min(1).max(200),
    thumbnailUrl: z.string().url(),
    durationSeconds: z.number().finite().nonnegative().nullable(),
  }).strict()).max(12),
  nextPageToken: z.string().min(1).max(2048).optional(),
}).strict();
