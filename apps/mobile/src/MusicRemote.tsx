import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Info,
  ListMusic,
  LoaderCircle,
  MoreHorizontal,
  Music2,
  Play,
  Plus,
  Search,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  apiErrorResponseSchema,
  videoIdSchema,
  youtubeSearchResponseSchema,
} from "@yt-syncer/shared";
import type {
  ExtensionCommand,
  ExtensionCommandResult,
  ExtensionConnectionStatus,
  MusicTrack,
  QueueItem,
  QueueMutation,
  QueueState,
  PlaybackState,
  ServerInfo,
} from "@yt-syncer/shared";
import RemoteControl from "./RemoteControl";

type MusicView = "search" | "player" | "queue";
type SearchPage = { items: MusicTrack[]; nextPageToken?: string };

interface MusicRemoteProps {
  mobileConnected: boolean;
  connectionMessage: string;
  serverUrl: string;
  sessionToken: string;
  serverInfo: ServerInfo | null;
  deviceName: string;
  pairedAt: number;
  now: number;
  extensionStatus: ExtensionConnectionStatus | null;
  playbackState: PlaybackState | null;
  selectedTrack: MusicTrack | null;
  queueState: QueueState;
  queueNotice: string;
  pendingCommand: ExtensionCommand["action"] | null;
  commandError: string;
  onCommand: (
    action: ExtensionCommand["action"],
    payload?: Record<string, unknown>,
  ) => Promise<ExtensionCommandResult>;
  onPlayTrack: (track: MusicTrack) => Promise<ExtensionCommandResult>;
  onPlayQueueItem: (item: QueueItem) => Promise<void>;
  onQueueMutation: (mutation: QueueMutation) => void;
  onReconnect: () => void;
  onDisconnect: () => void;
}

function formatTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "--:--";
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

function thumbnailFor(videoId: string | null | undefined): string {
  return videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "";
}

async function requestSearch(
  serverUrl: string,
  sessionToken: string,
  query: string,
  pageToken?: string,
  signal?: AbortSignal,
): Promise<SearchPage> {
  let response: Response;
  try {
    response = await fetch(`${serverUrl}/api/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }),
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("Can't reach your laptop. Check Wi-Fi and try the search again.");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("The laptop returned an unreadable search response.");
  }
  if (!response.ok) {
    const parsedError = apiErrorResponseSchema.safeParse(body);
    throw new Error(parsedError.success
      ? parsedError.data.message
      : "YouTube search failed. Try again in a moment.");
  }
  const parsedPage = youtubeSearchResponseSchema.safeParse(body);
  if (!parsedPage.success) throw new Error("The laptop returned invalid search results.");
  return { items: parsedPage.data.items, nextPageToken: parsedPage.data.nextPageToken };
}

function SearchResult({
  track,
  onPlay,
  onAdd,
  onPlayNext,
  busy,
}: {
  track: MusicTrack;
  onPlay: () => void;
  onAdd: () => void;
  onPlayNext: () => void;
  busy: boolean;
}) {
  return (
    <article className="group flex gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.025] p-3 transition hover:border-violet-400/20 hover:bg-white/[0.045]">
      <button type="button" onClick={onPlay} disabled={busy} aria-label={`Play ${track.title}`} className="relative h-[4.5rem] w-28 shrink-0 overflow-hidden rounded-xl bg-zinc-900 disabled:opacity-70">
        <img src={track.thumbnailUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover transition group-hover:scale-105" />
        <span className={`absolute inset-0 flex items-center justify-center bg-black/40 text-white transition ${busy ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
          {busy ? <LoaderCircle size={22} className="animate-spin" /> : <Play size={22} fill="currentColor" />}
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={onPlay} className="block w-full text-left">
          <span className="line-clamp-2 text-sm font-medium leading-5 text-zinc-100">{track.title}</span>
        </button>
        <p className="mt-1 truncate text-xs text-zinc-500">{track.channelName}</p>
        <p className="mt-1 text-[11px] tabular-nums text-zinc-600">
          {track.durationSeconds === null ? "Duration unavailable" : formatTime(track.durationSeconds)}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <button type="button" onClick={onAdd} aria-label={`Add ${track.title} to queue`} title="Add to queue" className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-violet-400/10 hover:text-violet-200">
          <Plus size={19} />
        </button>
        <details className="relative">
          <summary aria-label={`More options for ${track.title}`} className="flex h-8 w-9 cursor-pointer list-none items-center justify-center rounded-full text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200">
            <MoreHorizontal size={19} />
          </summary>
          <div className="absolute right-0 top-9 z-20 w-40 rounded-xl border border-white/10 bg-[#18181d] p-1 shadow-xl">
            <button type="button" onClick={onPlayNext} className="w-full rounded-lg px-3 py-2 text-left text-xs text-zinc-200 hover:bg-white/[0.07]">Play next</button>
            <button type="button" onClick={onAdd} className="w-full rounded-lg px-3 py-2 text-left text-xs text-zinc-200 hover:bg-white/[0.07]">Add to queue</button>
          </div>
        </details>
      </div>
    </article>
  );
}

function MiniPlayer({
  track,
  playbackState,
  enabled,
  onExpand,
  onToggle,
}: {
  track: MusicTrack | null;
  playbackState: PlaybackState | null;
  enabled: boolean;
  onExpand: () => void;
  onToggle: () => void;
}) {
  const videoId = playbackState?.videoId ?? track?.videoId;
  if (!track && !videoId) return null;
  const image = track?.thumbnailUrl || thumbnailFor(videoId);
  const title = playbackState?.title || track?.title || "YouTube video";

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
    <div className="pointer-events-auto mx-auto flex max-w-lg items-center gap-3 rounded-2xl border border-white/10 bg-[#17171c]/95 p-2.5 shadow-2xl shadow-black/50 backdrop-blur-xl">
        <button type="button" onClick={onExpand} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label="Expand now playing">
          <img src={image} alt="" loading="lazy" className="h-11 w-11 shrink-0 rounded-xl object-cover" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-white">{title}</span>
            <span className="block truncate text-xs text-zinc-500">{track?.channelName || "Now playing on your laptop"}</span>
          </span>
        </button>
        <button type="button" onClick={onToggle} disabled={!enabled} aria-label={playbackState?.paused === false ? "Pause current song" : "Play current song"} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-violet-500 text-white transition hover:bg-violet-400 disabled:opacity-40">
          {playbackState?.paused === false ? <span aria-hidden="true">Ⅱ</span> : <Play size={18} fill="currentColor" />}
        </button>
      </div>
    </div>
  );
}

export default function MusicRemote({
  mobileConnected,
  connectionMessage,
  serverUrl,
  sessionToken,
  serverInfo,
  deviceName,
  pairedAt,
  now,
  extensionStatus,
  playbackState,
  selectedTrack,
  queueState,
  queueNotice,
  pendingCommand,
  commandError,
  onCommand,
  onPlayTrack,
  onPlayQueueItem,
  onQueueMutation,
  onReconnect,
  onDisconnect,
}: MusicRemoteProps) {
  const [view, setView] = useState<MusicView>("search");
  const [deviceInfoOpen, setDeviceInfoOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [results, setResults] = useState<MusicTrack[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>();
  const [searchLoading, setSearchLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchMessage, setSearchMessage] = useState("");
  const [playingVideoId, setPlayingVideoId] = useState<string | null>(null);
  const cacheRef = useRef(new Map<string, SearchPage>());
  const activeSearchRef = useRef("");
  const extensionConnected = extensionStatus?.connected === true;
  const controlsEnabled = mobileConnected && extensionConnected && pendingCommand === null;
  const currentTrack = selectedTrack?.videoId === playbackState?.videoId || !playbackState?.videoId
    ? selectedTrack
    : queueState.items.find((item) => item.videoId === playbackState.videoId) ?? null;
  const activeVideoId = playbackState?.videoId ?? currentTrack?.videoId;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 320);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const searchTerm = debouncedQuery.trim();
    activeSearchRef.current = searchTerm;
    if (searchTerm.length < 2) {
      setResults([]);
      setNextPageToken(undefined);
      setSearchError("");
      setSearchMessage("");
      setSearchLoading(false);
      return;
    }

    const cacheKey = `${searchTerm}\n`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setResults(cached.items);
      setNextPageToken(cached.nextPageToken);
      setSearchError("");
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    setResults([]);
    setNextPageToken(undefined);
    setSearchError("");
    setSearchMessage("");
    void requestSearch(serverUrl, sessionToken, searchTerm, undefined, controller.signal).then((page) => {
      if (activeSearchRef.current !== searchTerm) return;
      cacheRef.current.set(cacheKey, page);
      if (cacheRef.current.size > 50) {
        const oldestKey = cacheRef.current.keys().next().value;
        if (oldestKey) cacheRef.current.delete(oldestKey);
      }
      setResults(page.items);
      setNextPageToken(page.nextPageToken);
      if (page.items.length === 0) setSearchMessage("No songs matched that search. Try another title or artist.");
    }).catch((error: unknown) => {
      if (controller.signal.aborted || activeSearchRef.current !== searchTerm) return;
      setSearchError(error instanceof Error ? error.message : "YouTube search failed. Try again.");
    }).finally(() => {
      if (activeSearchRef.current === searchTerm) setSearchLoading(false);
    });
    return () => controller.abort();
  }, [debouncedQuery, serverUrl, sessionToken]);

  const playTrack = async (track: MusicTrack) => {
    const validVideoId = videoIdSchema.safeParse(track.videoId).success;
    if (import.meta.env.DEV) {
      console.info("[YT Syncer][mobile] Search-result Play handler invoked.", {
        videoId: track.videoId,
        validVideoId,
      });
    }
    if (!validVideoId) {
      setSearchError("This search result has an invalid YouTube video ID. Choose another result.");
      return;
    }
    setSearchError("");
    setPlayingVideoId(track.videoId);
    try {
      const result = await onPlayTrack(track);
      if (result.success) {
        setSearchError("");
        setView("player");
      } else {
        setSearchError(result.error ?? "Could not start this video on your laptop.");
      }
    } finally {
      setPlayingVideoId(null);
    }
  };

  const loadMore = async () => {
    const token = nextPageToken;
    const searchTerm = debouncedQuery.trim();
    if (!token || loadingMore || searchTerm.length < 2) return;
    const cacheKey = `${searchTerm}\n${token}`;
    setLoadingMore(true);
    setSearchError("");
    try {
      const page = cacheRef.current.get(cacheKey)
        ?? await requestSearch(serverUrl, sessionToken, searchTerm, token);
      cacheRef.current.set(cacheKey, page);
      if (activeSearchRef.current !== searchTerm) return;
      setResults((existing) => {
        const ids = new Set(existing.map((item) => item.videoId));
        return [...existing, ...page.items.filter((item) => !ids.has(item.videoId))];
      });
      setNextPageToken(page.nextPageToken);
    } catch (error) {
      if (activeSearchRef.current === searchTerm) {
        setSearchError(error instanceof Error ? error.message : "Could not load more results.");
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const renderSearch = () => (
    <section aria-label="YouTube music search" className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-300">Discover</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">Find your next song</h1>
      </div>
      <label className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.04] px-4 py-3 focus-within:border-violet-400/40 focus-within:ring-2 focus-within:ring-violet-400/10">
        <Search size={19} className="shrink-0 text-zinc-500" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Songs, artists, albums..."
          aria-label="Search YouTube music"
          className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-zinc-600"
        />
        {query && (
          <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.08] hover:text-white">
            <X size={17} />
          </button>
        )}
      </label>

      {queueNotice && <p role="status" className="rounded-xl border border-amber-400/15 bg-amber-400/[0.05] px-3 py-2 text-xs text-amber-200">{queueNotice}</p>}
      {searchError && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-400/15 bg-rose-400/[0.06] px-3 py-3 text-sm text-rose-200">
          <AlertCircle size={17} className="mt-0.5 shrink-0" />
          <span>{searchError}</span>
        </div>
      )}
      {searchLoading && (
        <div className="space-y-3" aria-label="Loading search results">
          {[0, 1, 2, 3].map((item) => <div key={item} className="h-[6.25rem] animate-pulse rounded-2xl border border-white/[0.04] bg-white/[0.035]" />)}
        </div>
      )}
      {!searchLoading && searchMessage && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.025] px-5 py-8 text-center">
          <Music2 size={26} className="mx-auto text-zinc-600" />
          <p className="mt-3 text-sm text-zinc-400">{searchMessage}</p>
        </div>
      )}
      {!searchLoading && !searchError && debouncedQuery.length < 2 && (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.025] px-5 py-8 text-center">
          <Search size={24} className="mx-auto text-zinc-600" />
          <p className="mt-3 text-sm text-zinc-500">Search songs and artists. Results play on your laptop.</p>
        </div>
      )}
      {!searchLoading && results.length > 0 && (
        <>
          <div className="space-y-2.5">
            {results.map((track) => (
              <SearchResult
                key={track.videoId}
                track={track}
                onPlay={() => void playTrack(track)}
                onAdd={() => onQueueMutation({ action: "ADD", track })}
                onPlayNext={() => onQueueMutation({ action: "PLAY_NEXT", track })}
                busy={playingVideoId === track.videoId}
              />
            ))}
          </div>
          {nextPageToken && (
            <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.035] py-3 text-sm font-medium text-zinc-300 transition hover:bg-white/[0.07] disabled:opacity-50">
              {loadingMore && <LoaderCircle size={16} className="animate-spin" />}
              {loadingMore ? "Loading more" : "Load more"}
            </button>
          )}
        </>
      )}
    </section>
  );

  const renderQueue = () => (
    <section aria-label="Up next queue" className="space-y-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-violet-300">Up next</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-white">Your queue</h1>
          <p className="mt-1 text-xs text-zinc-500">{queueState.items.length} {queueState.items.length === 1 ? "song" : "songs"}</p>
        </div>
        {queueState.items.length > 0 && (
          <button type="button" onClick={() => onQueueMutation({ action: "CLEAR" })} className="flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs text-zinc-500 transition hover:bg-rose-400/[0.06] hover:text-rose-200">
            <Trash2 size={14} /> Clear
          </button>
        )}
      </div>
      {queueNotice && <p role="status" className="rounded-xl border border-amber-400/15 bg-amber-400/[0.05] px-3 py-2 text-xs text-amber-200">{queueNotice}</p>}
      {queueState.items.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.025] px-5 py-10 text-center">
          <ListMusic size={28} className="mx-auto text-zinc-600" />
          <p className="mt-3 font-medium text-zinc-300">Your queue is empty</p>
          <p className="mt-1 text-sm text-zinc-500">Add songs from Search and they’ll show up here.</p>
          <button type="button" onClick={() => setView("search")} className="mt-5 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-400">Find music</button>
        </div>
      ) : (
        <ol className="space-y-2.5">
          {queueState.items.map((item, index) => (
            <li key={item.queueId} className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.025] p-3">
              <span className="w-5 text-center text-xs tabular-nums text-zinc-600">{index + 1}</span>
              <button type="button" onClick={() => void onPlayQueueItem(item)} aria-label={`Play ${item.title}`} className="h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-zinc-900">
                <img src={item.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
              <button type="button" onClick={() => void onPlayQueueItem(item)} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-medium text-zinc-100">{item.title}</span>
                <span className="mt-1 block truncate text-xs text-zinc-500">{item.channelName}</span>
              </button>
              <span className="text-xs tabular-nums text-zinc-600">{item.durationSeconds === null ? "" : formatTime(item.durationSeconds)}</span>
              <button type="button" onClick={() => onQueueMutation({ action: "REMOVE", queueId: item.queueId })} aria-label={`Remove ${item.title} from queue`} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-white/[0.07] hover:text-rose-200">
                <X size={17} />
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  const renderPlayer = () => (
    <>
      <RemoteControl
        embedded
        mobileConnected={mobileConnected}
        connectionMessage={connectionMessage}
        serverUrl={serverUrl}
        serverInfo={serverInfo}
        deviceName={deviceName}
        pairedAt={pairedAt}
        now={now}
        extensionStatus={extensionStatus}
        playbackState={playbackState}
        thumbnailUrl={currentTrack?.thumbnailUrl || thumbnailFor(activeVideoId)}
        channelName={currentTrack?.channelName ?? ""}
        pendingCommand={pendingCommand}
        commandError={commandError}
        onCommand={(action, payload) => void onCommand(action, payload)}
        onReconnect={onReconnect}
        onDisconnect={onDisconnect}
      />
      {queueNotice && <p role="status" className="mt-4 rounded-xl border border-amber-400/15 bg-amber-400/[0.05] px-3 py-2 text-xs text-amber-200">{queueNotice}</p>}
      {!activeVideoId && (
        <button type="button" onClick={() => setView("search")} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-violet-500 px-4 py-3 text-sm font-semibold text-white hover:bg-violet-400">
          <Search size={16} /> Search for a song
        </button>
      )}
    </>
  );

  return (
    <main className="min-h-dvh px-4 pb-28 pt-5 sm:px-8 sm:pt-8">
      <div className="mx-auto w-full max-w-lg">
        <header className="mb-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-violet-400/20 bg-violet-400/10 text-violet-200">
              <Music2 size={20} />
            </div>
            <div className="min-w-0">
              <p className="text-lg font-semibold tracking-tight text-white">YT Syncer</p>
              <p className="text-xs text-zinc-500">Music remote</p>
            </div>
            <button type="button" onClick={() => setDeviceInfoOpen((open) => !open)} aria-expanded={deviceInfoOpen} aria-label="Paired device information" className="ml-auto flex items-center gap-2 rounded-full border border-white/[0.07] bg-white/[0.035] px-3 py-2 text-xs text-zinc-300">
              {mobileConnected && extensionConnected ? <Wifi size={14} className="text-emerald-300" /> : <WifiOff size={14} className="text-amber-300" />}
              {extensionConnected ? "Connected" : "Reconnecting"}
              <Info size={14} className="text-zinc-500" />
            </button>
          </div>
          <nav aria-label="Music remote navigation" className="mt-5 grid grid-cols-3 gap-1 rounded-xl border border-white/[0.06] bg-white/[0.025] p-1">
            {([
              ["search", "Search", Search],
              ["player", "Now Playing", Music2],
              ["queue", "Queue", ListMusic],
            ] as const).map(([id, label, Icon]) => (
              <button key={id} type="button" onClick={() => setView(id)} aria-current={view === id ? "page" : undefined} className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-medium transition ${view === id ? "bg-violet-400/15 text-violet-100" : "text-zinc-500 hover:text-zinc-200"}`}>
                <Icon size={15} />{label}{id === "queue" && queueState.items.length > 0 && <span className="ml-0.5 rounded-full bg-white/10 px-1.5 text-[10px]">{queueState.items.length}</span>}
              </button>
            ))}
          </nav>
        </header>

        {deviceInfoOpen && (
          <section aria-label="Paired laptop information" className="mb-4 rounded-2xl border border-white/[0.07] bg-card p-4">
            <div className="flex items-start gap-3">
              {mobileConnected && extensionConnected
                ? <Wifi size={17} className="mt-0.5 text-emerald-300" />
                : <WifiOff size={17} className="mt-0.5 text-amber-300" />}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-white">{mobileConnected ? extensionConnected ? "Connected to your laptop" : "Laptop connected · Extension offline" : "Reconnecting to your laptop"}</p>
                <p className="mt-1 text-xs leading-5 text-zinc-500">{connectionMessage || (extensionConnected ? "Your music controls are ready." : "Open Chrome and reconnect the YT Syncer extension.")}</p>
              </div>
              {!mobileConnected && <button type="button" onClick={onReconnect} aria-label="Reconnect to laptop" className="rounded-lg border border-white/10 p-2 text-zinc-300"><LoaderCircle size={16} /></button>}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-3 text-xs">
              <div><p className="text-zinc-500">Laptop</p><p className="mt-1 truncate text-zinc-200">{serverUrl ? new URL(serverUrl).host : "—"}</p></div>
              <div className="text-right"><p className="text-zinc-500">Paired device</p><p className="mt-1 truncate text-zinc-200">{deviceName}</p></div>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-3">
              <p className="text-[11px] text-zinc-600">
                {serverInfo ? `${serverInfo.name} · v${serverInfo.version}` : "YT Syncer"} · paired {formatTime((now - pairedAt) / 1000)}
              </p>
              <button type="button" onClick={onDisconnect} className="rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-rose-400/[0.06] hover:text-rose-200">Disconnect</button>
            </div>
          </section>
        )}

        {view === "search" ? renderSearch() : view === "queue" ? renderQueue() : renderPlayer()}

        {!extensionConnected && (
          <p className="mt-4 text-center text-xs text-zinc-600">Playback controls will be available when the Chrome extension reconnects.</p>
        )}
        <footer className="mt-7 text-center text-[11px] text-zinc-700">Playback stays on your laptop · Local network only</footer>
      </div>

      <MiniPlayer
        track={currentTrack}
        playbackState={playbackState}
        enabled={controlsEnabled}
        onExpand={() => setView("player")}
        onToggle={() => void onCommand(playbackState?.paused === false ? "PAUSE" : "PLAY")}
      />
    </main>
  );
}
