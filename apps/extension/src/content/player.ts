import { extensionCommandSchema } from "@yt-syncer/shared";
import type {
  ExtensionCommand,
  ExtensionCommandResult,
  PlaybackState,
} from "@yt-syncer/shared";

export interface PlayerContext {
  video: VideoLike | null;
  tabId: number;
  url: string;
  title: string;
  clickNavigationControl?: (action: "NEXT" | "PREVIOUS") => boolean;
}

export interface VideoLike {
  currentTime: number;
  duration: number;
  volume: number;
  paused: boolean;
  muted: boolean;
  playbackRate: number;
  ended: boolean;
  play(): Promise<void>;
  pause(): void;
}

function currentVideoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const id = parsed.searchParams.get("v")
      ?? parsed.pathname.match(/\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})/)?.[1];
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function readPlaybackState(context: PlayerContext): PlaybackState | null {
  const { video } = context;
  if (!video) return null;
  return {
    videoId: currentVideoId(context.url),
    title: context.title.slice(0, 500),
    currentTime: Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0,
    duration: Number.isFinite(video.duration) ? Math.max(0, video.duration) : null,
    volume: Math.max(0, Math.min(1, video.volume)),
    paused: video.paused,
    muted: video.muted,
    playbackRate: video.playbackRate,
    url: context.url,
    ended: video.ended,
    tabId: context.tabId,
  };
}

function failure(command: ExtensionCommand, error: string): ExtensionCommandResult {
  return { requestId: command.requestId, success: false, error };
}

function runNavigation(
  requestId: string,
  action: "NEXT" | "PREVIOUS",
  context: PlayerContext,
): ExtensionCommandResult {
  if (!context.clickNavigationControl?.(action)) {
    return {
      requestId,
      success: false,
      error: `YouTube's ${action.toLowerCase()} control is unavailable or not visible.`,
    };
  }
  return {
    requestId,
    success: true,
    result: { tabId: context.tabId, message: "Activated YouTube's visible player control." },
  };
}

export async function executePlayerCommand(
  input: unknown,
  context: PlayerContext,
): Promise<ExtensionCommandResult> {
  const parsed = extensionCommandSchema.safeParse(input);
  if (!parsed.success) {
    return {
      requestId: typeof input === "object" && input !== null && "requestId" in input
        && typeof input.requestId === "string"
        ? input.requestId
        : "invalid",
      success: false,
      error: "Invalid playback command.",
    };
  }

  const command: ExtensionCommand = parsed.data;
  if (command.action === "PLAY_VIDEO") {
    return failure(command, "Video selection must be handled by the extension service worker.");
  }
  if (command.action === "NEXT" || command.action === "PREVIOUS") {
    return runNavigation(command.requestId, command.action, context);
  }
  if (!context.video) return failure(command, "No YouTube video element is available in this tab.");

  const video = context.video;
  try {
    switch (command.action) {
      case "PLAY":
        await video.play();
        if (video.paused) return failure(command, "Playback did not start. Tap Play in YouTube once, then retry.");
        break;
      case "PAUSE":
        video.pause();
        if (!video.paused) return failure(command, "YouTube did not pause playback.");
        break;
      case "TOGGLE":
        if (video.paused) {
          await video.play();
          if (video.paused) return failure(command, "Playback did not start. Tap Play in YouTube once, then retry.");
        } else {
          video.pause();
          if (!video.paused) return failure(command, "YouTube did not pause playback.");
        }
        break;
      case "SEEK": {
        const target = Number.isFinite(video.duration)
          ? Math.min(command.payload.seconds, video.duration)
          : command.payload.seconds;
        video.currentTime = target;
        if (Math.abs(video.currentTime - target) > 0.5) return failure(command, "YouTube did not seek to the requested position.");
        break;
      }
      case "VOLUME":
        video.volume = command.payload.volume;
        if (command.payload.muted !== undefined) video.muted = command.payload.muted;
        if (Math.abs(video.volume - command.payload.volume) > 0.01) {
          return failure(command, "YouTube did not apply the requested volume.");
        }
        if (command.payload.muted !== undefined && video.muted !== command.payload.muted) {
          return failure(command, "YouTube did not apply the requested mute state.");
        }
        break;
      case "GET_STATE":
        break;
    }
  } catch {
    return failure(command, "The video operation was rejected by the browser or YouTube.");
  }

  const playbackState = readPlaybackState(context);
  if (!playbackState) return failure(command, "The YouTube video element is no longer available.");
  return {
    requestId: command.requestId,
    success: true,
    result: { tabId: context.tabId, playbackState },
  };
}
