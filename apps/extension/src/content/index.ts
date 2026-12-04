import { playbackSnapshotSchema } from "@yt-syncer/shared";
import type { ExtensionCommand, PlaybackSnapshot } from "@yt-syncer/shared";
import { executePlayerCommand } from "./player.js";
import {
  canReuseContentController,
  createContentLifecycle,
  createSafeRuntimeMessenger,
  isExtensionContextInvalidated,
  type ContentControllerMarker,
  type RuntimeMessagingPort,
} from "./runtime-lifecycle.js";

interface CommandMessage {
  type: "YT_SYNCER_COMMAND";
  command: ExtensionCommand;
  tabId: number;
}

interface WindowWithSyncer extends Window {
  __ytSyncerContentInitialized?: unknown;
}

(() => {
  const syncerWindow = window as WindowWithSyncer;
  const lifecycle = createContentLifecycle((error) => {
    console.error("[yt-syncer] Content-script cleanup failed.", error);
  });
  let runtime: RuntimeMessagingPort;
  try {
    runtime = chrome.runtime;
  } catch (error) {
    if (!isExtensionContextInvalidated(error)) {
      console.error("[yt-syncer] Could not access the Chrome runtime.", error);
    }
    lifecycle.dispose();
    return;
  }
  const messenger = createSafeRuntimeMessenger(
    runtime,
    () => lifecycle.dispose(),
    (error) => console.error("[yt-syncer] Chrome runtime messaging failed.", error),
  );
  if (!messenger.isAvailable()) return;

  let extensionId: string | undefined;
  try {
    extensionId = runtime.id;
  } catch (error) {
    messenger.handleError(error);
    return;
  }
  if (!extensionId) return;

  const existingController = syncerWindow.__ytSyncerContentInitialized;
  if (canReuseContentController(existingController, extensionId)) return;
  if (typeof existingController === "object" && existingController !== null) {
    try {
      const staleController = existingController as Partial<ContentControllerMarker>;
      if (typeof staleController.dispose === "function") staleController.dispose();
    } catch (error) {
      if (!isExtensionContextInvalidated(error)) {
        console.error("[yt-syncer] Previous content-script cleanup failed.", error);
      }
    }
  }

  let observedVideo: HTMLVideoElement | null = null;
  let lastTimeReport = 0;
  let reportTimer = 0;
  let pageObserver: MutationObserver | undefined;
  let runtimeListener: Parameters<typeof chrome.runtime.onMessage.addListener>[0] | undefined;
  const commandWaiters = new Set<() => void>();
  const navigationEvents = ["yt-navigate-finish", "yt-page-data-updated", "popstate", "hashchange"];
  const videoEvents = ["play", "pause", "ended", "volumechange", "loadedmetadata", "durationchange", "ratechange", "emptied"];

  const controller: ContentControllerMarker = {
    extensionId,
    isActive: lifecycle.isActive,
    hasRuntimeContext: messenger.isAvailable,
    dispose: lifecycle.dispose,
  };
  syncerWindow.__ytSyncerContentInitialized = controller;
  lifecycle.addCleanup(() => {
    if (syncerWindow.__ytSyncerContentInitialized === controller) {
      delete syncerWindow.__ytSyncerContentInitialized;
    }
  });

  function sendPlaybackState(): void {
    if (!lifecycle.isActive()) return;
    const video = document.querySelector("video");
    if (!video) return;
    const snapshot: PlaybackSnapshot = {
      videoId: getVideoId(location.href),
      title: document.title.replace(/\s+-\s+YouTube$/, "").slice(0, 500),
      currentTime: Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0,
      duration: Number.isFinite(video.duration) ? Math.max(0, video.duration) : null,
      volume: Math.max(0, Math.min(1, video.volume)),
      paused: video.paused,
      muted: video.muted,
      playbackRate: video.playbackRate,
      url: location.href,
      ended: video.ended,
    };
    const parsed = playbackSnapshotSchema.safeParse(snapshot);
    if (!parsed.success) {
      console.error("[yt-syncer] Playback state failed validation.", parsed.error);
      return;
    }
    messenger.sendMessage({ type: "YT_SYNCER_PLAYBACK_STATE", state: parsed.data });
  }

  function getVideoId(url: string): string | null {
    try {
      const parsed = new URL(url);
      const id = parsed.searchParams.get("v")
        ?? parsed.pathname.match(/\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})/)?.[1];
      return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  function scheduleReport(): void {
    if (!lifecycle.isActive()) return;
    window.clearTimeout(reportTimer);
    reportTimer = window.setTimeout(sendPlaybackState, 150);
  }

  function attachVideoListeners(): void {
    if (!lifecycle.isActive()) return;
    const video = document.querySelector("video");
    if (video === observedVideo) return;
    if (observedVideo) {
      for (const event of videoEvents) {
        observedVideo.removeEventListener(event, scheduleReport);
      }
      observedVideo.removeEventListener("timeupdate", reportTimeUpdate);
    }
    observedVideo = video;
    if (!video) return;
    for (const event of videoEvents) {
      video.addEventListener(event, scheduleReport);
    }
    video.addEventListener("timeupdate", reportTimeUpdate);
    scheduleReport();
  }

  function reportTimeUpdate(): void {
    if (!lifecycle.isActive()) return;
    const now = Date.now();
    if (now - lastTimeReport < 5_000) return;
    lastTimeReport = now;
    sendPlaybackState();
  }

  lifecycle.addCleanup(() => {
    window.clearTimeout(reportTimer);
    pageObserver?.disconnect();
    if (observedVideo) {
      for (const event of videoEvents) observedVideo.removeEventListener(event, scheduleReport);
      observedVideo.removeEventListener("timeupdate", reportTimeUpdate);
      observedVideo = null;
    }
    for (const cancel of [...commandWaiters]) cancel();
    for (const event of navigationEvents) window.removeEventListener(event, scheduleReport);
  });

  function waitForVideo(timeoutMs = 3_000): Promise<HTMLVideoElement | null> {
    if (!lifecycle.isActive()) return Promise.resolve(null);
    const existing = document.querySelector("video");
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (!lifecycle.isActive()) {
          finish(null);
          return;
        }
        const video = document.querySelector("video");
        if (video) finish(video);
      });
      const timeout = window.setTimeout(() => finish(null), timeoutMs);
      const cancel = () => finish(null);
      let removeCleanup: () => void = () => undefined;
      commandWaiters.add(cancel);
      const finish = (video: HTMLVideoElement | null) => {
        observer.disconnect();
        window.clearTimeout(timeout);
        commandWaiters.delete(cancel);
        removeCleanup();
        resolve(video);
      };
      removeCleanup = lifecycle.addCleanup(cancel);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });
  }

  async function handleCommand(message: CommandMessage) {
    const video = message.command.action === "NEXT" || message.command.action === "PREVIOUS"
      ? document.querySelector("video")
      : await waitForVideo();
    return executePlayerCommand(message.command, {
      video,
      tabId: message.tabId,
      url: location.href,
      title: document.title.replace(/\s+-\s+YouTube$/, ""),
      clickNavigationControl(action) {
        const selector = action === "NEXT" ? ".ytp-next-button" : ".ytp-prev-button";
        const button = document.querySelector<HTMLButtonElement>(selector);
        if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return false;
        const bounds = button.getBoundingClientRect();
        if (bounds.width === 0 || bounds.height === 0) return false;
        button.click();
        return true;
      },
    });
  }

  runtimeListener = (message: unknown, _sender, sendResponse) => {
    if (!lifecycle.isActive() || !messenger.isAvailable()) return false;
    const respond = (response: unknown) => {
      if (!lifecycle.isActive() || !messenger.isAvailable()) return;
      try {
        sendResponse(response);
      } catch (error) {
        messenger.handleError(error);
      }
    };
    if (typeof message !== "object" || message === null || !("type" in message)) return false;
    if (message.type === "YT_SYNCER_INIT") {
      attachVideoListeners();
      sendPlaybackState();
      respond({ ok: true });
      return false;
    }
    if (message.type === "YT_SYNCER_COMMAND" && "command" in message && "tabId" in message) {
      void handleCommand(message as CommandMessage).then(respond).catch((error: unknown) => {
        if (lifecycle.isActive()) {
          console.error("[yt-syncer] YouTube command processing failed.", error);
        }
        respond({
          requestId: "invalid",
          success: false,
          error: "The YouTube tab could not process the command.",
        });
      });
      return true;
    }
    return false;
  };
  lifecycle.addCleanup(() => {
    if (!runtimeListener) return;
    try {
      chrome.runtime.onMessage.removeListener(runtimeListener);
    } catch (error) {
      messenger.handleError(error);
    }
  });
  try {
    if (messenger.isAvailable()) chrome.runtime.onMessage.addListener(runtimeListener);
  } catch (error) {
    messenger.handleError(error);
  }
  if (!lifecycle.isActive()) return;

  pageObserver = new MutationObserver(() => {
    if (lifecycle.isActive()) attachVideoListeners();
  });
  pageObserver.observe(document.documentElement, { childList: true, subtree: true });
  for (const event of navigationEvents) {
    window.addEventListener(event, scheduleReport);
  }
  attachVideoListeners();
})();
