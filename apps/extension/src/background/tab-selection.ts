export const YOUTUBE_TAB_PATTERNS = [
  "https://www.youtube.com/*",
  "https://music.youtube.com/*",
];

export interface YouTubeTabCandidate {
  id?: number;
  url?: string;
  active?: boolean;
  lastAccessed?: number;
}

export function isYouTubeTabUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:"
      && (parsed.hostname === "www.youtube.com" || parsed.hostname === "music.youtube.com");
  } catch {
    return false;
  }
}

export function createYouTubeVideoUrl(tabUrl: string | undefined, videoId: string): string | undefined {
  if (!isYouTubeTabUrl(tabUrl) || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return undefined;
  const current = new URL(tabUrl!);
  const target = new URL("/watch", current.origin);
  target.searchParams.set("v", videoId);
  return target.toString();
}

export function selectYouTubeTab<T extends YouTubeTabCandidate>(
  tabs: T[],
  requestedTabId?: number,
): T | undefined {
  const available = tabs.filter((tab) => typeof tab.id === "number" && isYouTubeTabUrl(tab.url));
  if (requestedTabId !== undefined) return available.find((tab) => tab.id === requestedTabId);
  return available.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
  })[0];
}
