import { useState, type ReactNode } from "react";
import {
  FastForward,
  LoaderCircle,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Rewind,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from "lucide-react";
import type {
  ExtensionCommand,
  ExtensionConnectionStatus,
  PlaybackState,
  ServerInfo,
} from "@yt-syncer/shared";

interface RemoteControlProps {
  embedded?: boolean;
  mobileConnected: boolean;
  connectionMessage: string;
  serverUrl: string;
  serverInfo: ServerInfo | null;
  deviceName: string;
  pairedAt: number;
  now: number;
  extensionStatus: ExtensionConnectionStatus | null;
  playbackState: PlaybackState | null;
  thumbnailUrl: string;
  channelName: string;
  pendingCommand: string | null;
  commandError: string;
  onCommand: (action: ExtensionCommand["action"], payload?: Record<string, unknown>) => void;
  onReconnect: () => void;
  onDisconnect: () => void;
}

function formatTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "--:--";
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return hours > 0
    ? `${hours}:${minutes.toString().padStart(2, "0")}:${remainder.toString().padStart(2, "0")}`
    : `${minutes}:${remainder.toString().padStart(2, "0")}`;
}

function formatDuration(startedAt: number, now: number): string {
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function IconButton({
  label,
  children,
  onClick,
  disabled,
  prominent = false,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled: boolean;
  prominent?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex shrink-0 items-center justify-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-40 ${
        prominent
          ? "h-[4.25rem] w-[4.25rem] bg-violet-500 text-white shadow-lg shadow-violet-950/40 hover:bg-violet-400"
          : "h-12 w-12 border border-white/[0.08] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]"
      }`}
    >
      {children}
    </button>
  );
}

export default function RemoteControl({
  embedded = false,
  mobileConnected,
  connectionMessage,
  serverUrl,
  serverInfo,
  deviceName,
  pairedAt,
  now,
  extensionStatus,
  playbackState,
  thumbnailUrl,
  channelName,
  pendingCommand,
  commandError,
  onCommand,
  onReconnect,
  onDisconnect,
}: RemoteControlProps) {
  const extensionConnected = extensionStatus?.connected === true;
  const controlsEnabled = mobileConnected && extensionConnected && pendingCommand === null;
  const videoAvailable = playbackState !== null;
  const duration = playbackState?.duration ?? null;
  const muted = playbackState?.muted ?? false;
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const volume = volumeDraft ?? playbackState?.volume ?? 0.5;
  const currentTime = playbackState?.currentTime ?? 0;
  const seekTime = seekDraft ?? currentTime;
  const playbackLabel = !playbackState
    ? "Waiting for a YouTube player"
    : playbackState.paused
      ? "Paused"
      : duration !== null && playbackState.currentTime >= duration
        ? "Finished"
        : "Playing";
  const seekDisabled = !controlsEnabled || !videoAvailable || duration === null || duration <= 0;

  const sendVolume = (nextVolume: number) => {
    setVolumeDraft(null);
    onCommand("VOLUME", { volume: nextVolume, muted: false });
  };

  return (
    <div className={embedded ? "w-full" : "min-h-dvh px-4 py-6 sm:px-8 sm:py-10"}>
      <div className={`mx-auto flex w-full max-w-lg flex-col ${embedded ? "" : "min-h-[calc(100dvh-3rem)]"}`}>
        {!embedded && <header className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-violet-400/20 bg-violet-400/10">
            <Radio size={21} className="text-violet-300" />
          </div>
          <div>
            <p className="text-lg font-semibold tracking-tight text-white">YT Syncer</p>
            <p className="text-xs text-zinc-500">YouTube remote</p>
          </div>
          <div className={`ml-auto flex items-center gap-2 rounded-full border px-3 py-1.5 ${
            extensionConnected
              ? "border-emerald-400/15 bg-emerald-400/[0.06]"
              : "border-amber-400/15 bg-amber-400/[0.06]"
          }`}>
            <span className={`h-1.5 w-1.5 rounded-full ${extensionConnected ? "bg-emerald-400" : "bg-amber-400"}`} />
            <span className={`text-xs ${extensionConnected ? "text-emerald-200" : "text-amber-200"}`}>
              {extensionConnected ? "Ready" : "Waiting"}
            </span>
          </div>
        </header>}

        <div className="space-y-4">
          {!embedded && <section className="rounded-3xl border border-white/[0.07] bg-card p-5 shadow-2xl shadow-black/20 sm:p-6">
            <div className="flex items-start gap-3">
              <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                mobileConnected && extensionConnected
                  ? "bg-emerald-400/10 text-emerald-300"
                  : "bg-amber-400/10 text-amber-300"
              }`}>
                {mobileConnected && extensionConnected ? <Wifi size={18} /> : <WifiOff size={18} />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-white">
                  {mobileConnected
                    ? extensionConnected ? "Connected to your laptop" : "Laptop connected · Extension offline"
                    : "Reconnecting to your laptop"}
                </p>
                <p className="mt-1 text-xs leading-5 text-zinc-500">
                  {connectionMessage || (extensionConnected
                    ? "Your YouTube controls are ready."
                    : "Open Chrome and make sure the YT Syncer extension is connected.")}
                </p>
              </div>
              {!mobileConnected && (
                <button
                  type="button"
                  onClick={onReconnect}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]"
                  aria-label="Reconnect to laptop"
                  title="Reconnect"
                >
                  <RefreshCw size={17} />
                </button>
              )}
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-white/[0.06] pt-4 text-sm">
              <div>
                <p className="text-xs text-zinc-500">Laptop</p>
                <p className="mt-1 truncate font-medium text-zinc-200">{serverUrl ? new URL(serverUrl).host : "—"}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-zinc-500">Paired device</p>
                <p className="mt-1 truncate font-medium text-zinc-200">{deviceName}</p>
              </div>
            </div>
            {serverInfo && (
              <p className="mt-4 border-t border-white/[0.06] pt-3 text-xs text-zinc-600">
                {serverInfo.name} · v{serverInfo.version}
              </p>
            )}
          </section>}

          <section className="rounded-3xl border border-white/[0.07] bg-card p-5 shadow-2xl shadow-black/20 sm:p-6">
            <div className="mb-6 overflow-hidden rounded-2xl border border-white/[0.06] bg-zinc-950">
              <div className="aspect-square max-h-[20rem] w-full">
                {thumbnailUrl ? (
                  <img
                    src={thumbnailUrl}
                    alt={playbackState?.title ? `Artwork for ${playbackState.title}` : "Current song artwork"}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center bg-gradient-to-br from-violet-500/20 to-zinc-900 text-5xl text-violet-200/80" aria-hidden="true">
                    ♪
                  </div>
                )}
              </div>
            </div>
            <div className="mb-5 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-xl font-semibold tracking-tight text-white">
                  {playbackState?.title || "Choose a song to play"}
                </p>
                <p className="mt-1 truncate text-sm text-zinc-400">{channelName || "YouTube Music"}</p>
                <p className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
                  <span className={`h-1.5 w-1.5 rounded-full ${
                    playbackState && !playbackState.paused ? "bg-emerald-400" : "bg-zinc-600"
                  }`} />
                  {playbackLabel}
                </p>
              </div>
              {pendingCommand && <LoaderCircle size={17} className="animate-spin text-violet-300" />}
            </div>

            <div className="flex items-center justify-between text-xs tabular-nums text-zinc-500">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(duration)}</span>
            </div>
            <input
              aria-label="Seek through video"
              type="range"
              min={0}
              max={Math.max(1, duration ?? 0)}
              step={1}
              value={Math.min(seekTime, duration ?? seekTime)}
              disabled={seekDisabled}
              onChange={(event) => setSeekDraft(Number(event.currentTarget.value))}
              onPointerUp={(event) => {
                setSeekDraft(null);
                onCommand("SEEK", { seconds: Number(event.currentTarget.value) });
              }}
              onKeyUp={(event) => {
                if (event.key.startsWith("Arrow")) {
                  setSeekDraft(null);
                  onCommand("SEEK", { seconds: Number(event.currentTarget.value) });
                }
              }}
              className="mt-2 h-2 w-full cursor-pointer accent-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
            />

            <div className="mt-6 flex items-center justify-center gap-3">
              <IconButton
                label="Previous video"
                onClick={() => onCommand("PREVIOUS")}
                disabled={!controlsEnabled}
              >
                <SkipBack size={21} />
              </IconButton>
              <IconButton
                label="Play"
                onClick={() => onCommand("PLAY")}
                disabled={!controlsEnabled}
                prominent
              >
                <Play size={23} fill="currentColor" />
              </IconButton>
              <IconButton
                label="Pause"
                onClick={() => onCommand("PAUSE")}
                disabled={!controlsEnabled}
              >
                <Pause size={21} fill="currentColor" />
              </IconButton>
              <IconButton
                label="Next video"
                onClick={() => onCommand("NEXT")}
                disabled={!controlsEnabled}
              >
                <SkipForward size={21} />
              </IconButton>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => onCommand("SEEK", { seconds: Math.max(0, currentTime - 10) })}
                disabled={seekDisabled}
                className="flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.035] py-3 text-sm font-medium text-zinc-300 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Rewind size={16} />
                -10 sec
              </button>
              <button
                type="button"
                onClick={() => onCommand("SEEK", { seconds: duration === null ? currentTime + 10 : Math.min(duration, currentTime + 10) })}
                disabled={seekDisabled}
                className="flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.035] py-3 text-sm font-medium text-zinc-300 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FastForward size={16} />
                +10 sec
              </button>
            </div>

            <div className="mt-7 flex items-center gap-3">
              <button
                type="button"
                aria-label={muted ? "Unmute" : "Mute"}
                title={muted ? "Unmute" : "Mute"}
                disabled={!controlsEnabled}
                onClick={() => onCommand("VOLUME", { volume, muted: !muted })}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-300 transition hover:bg-white/[0.06] disabled:opacity-40"
              >
                {muted ? <VolumeX size={19} /> : <Volume2 size={19} />}
              </button>
              <input
                aria-label="Volume"
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                disabled={!controlsEnabled}
                onChange={(event) => setVolumeDraft(Number(event.currentTarget.value))}
                onPointerUp={(event) => sendVolume(Number(event.currentTarget.value))}
                onKeyUp={(event) => {
                  if (event.key.startsWith("Arrow")) sendVolume(Number(event.currentTarget.value));
                }}
                className="h-2 w-full cursor-pointer accent-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
              />
              <span className="w-9 text-right text-xs tabular-nums text-zinc-500">
                {Math.round(volume * 100)}
              </span>
            </div>
            {commandError && (
              <p role="alert" className="mt-4 rounded-xl border border-rose-400/15 bg-rose-400/[0.06] px-3 py-2 text-xs leading-5 text-rose-200">
                {commandError}
              </p>
            )}
            {!extensionConnected && (
              <p className="mt-4 text-center text-xs text-zinc-500">
                Controls are unavailable until the Chrome extension reconnects.
              </p>
            )}
          </section>

          {!embedded && <section className="flex items-center justify-between rounded-2xl border border-white/[0.06] bg-white/[0.025] px-4 py-3">
            <div>
              <p className="text-xs text-zinc-500">Paired for</p>
              <p className="mt-1 text-sm font-medium tabular-nums text-zinc-300">{formatDuration(pairedAt, now)}</p>
            </div>
            <button
              type="button"
              onClick={onDisconnect}
              className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-rose-400/30 hover:bg-rose-400/[0.06] hover:text-rose-200"
            >
              Disconnect device
            </button>
          </section>}
        </div>

        {!embedded && <footer className="mt-6 text-center text-[11px] text-zinc-700">YT Syncer · Local network only</footer>}
      </div>
    </div>
  );
}
