import { io, type Socket } from "socket.io-client";
import { z } from "zod";
import {
  extensionCommandResultSchema,
  extensionCommandSchema,
  extensionSessionResponseSchema,
  playbackSnapshotSchema,
  playbackStateSchema,
} from "@yt-syncer/shared";
import type {
  ClientToServerEvents,
  ExtensionCommand,
  ExtensionCommandResult,
  ExtensionSessionResponse,
  ServerToClientEvents,
} from "@yt-syncer/shared";
import {
  createYouTubeVideoUrl,
  isYouTubeTabUrl,
  selectYouTubeTab,
  YOUTUBE_TAB_PATTERNS,
} from "./tab-selection.js";

type SyncSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
type ConnectionState = "starting" | "connecting" | "connected" | "offline" | "unauthorized" | "revoked";

const SERVER_URL = "http://127.0.0.1:3000";
const SESSION_TOKEN_KEY = "ytSyncerExtensionSessionToken";
const SESSION_EXTENSION_ID_KEY = "ytSyncerExtensionId";
const RECONNECT_ALARM = "yt-syncer-extension-reconnect";
const HEARTBEAT_INTERVAL_MS = 20_000;

const optionsMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("OPTIONS_GET_STATUS") }).strict(),
  z.object({ type: z.literal("OPTIONS_CONNECT") }).strict(),
  z.object({ type: z.literal("OPTIONS_DISCONNECT") }).strict(),
]);
const contentStateMessageSchema = z.object({
  type: z.literal("YT_SYNCER_PLAYBACK_STATE"),
  state: playbackSnapshotSchema,
}).strict();

function getErrorDescription(error: Error): unknown {
  return "description" in error ? error.description : undefined;
}

let socket: SyncSocket | null = null;
let state: ConnectionState = "starting";
let stateMessage = "";
let registered = false;
let recoveringAuth = false;
let connectionPromise: Promise<void> | null = null;
let heartbeatTimer: number | undefined;
let lastTabCount = 0;
let lastActiveTabId: number | undefined;

function makeSocketAuth(sessionToken: string) {
  return {
    clientType: "extension" as const,
    extensionId: chrome.runtime.id,
    sessionToken,
  };
}

function updateState(next: ConnectionState, message = ""): void {
  state = next;
  stateMessage = message;
  const status = {
    type: "YT_SYNCER_STATUS",
    state,
    message: stateMessage,
    extensionId: chrome.runtime.id,
    tabCount: lastTabCount,
    activeTabId: lastActiveTabId,
  };
  void chrome.runtime.sendMessage(status).catch((error: unknown) => {
    console.error("[YT Syncer][background] Failed to publish extension status.", error);
  });
}

async function queryYouTubeTabs(): Promise<chrome.tabs.Tab[]> {
  return chrome.tabs.query({ url: YOUTUBE_TAB_PATTERNS });
}

async function emitTabStatus(): Promise<void> {
  const tabs = await queryYouTubeTabs();
  const activeTab = selectYouTubeTab(tabs);
  lastTabCount = tabs.filter((tab) => typeof tab.id === "number" && isYouTubeTabUrl(tab.url)).length;
  lastActiveTabId = activeTab?.id;

  if (socket?.connected && registered) {
    socket.emit("extension:status", {
      tabs: tabs.flatMap((tab) => {
        if (typeof tab.id !== "number" || !isYouTubeTabUrl(tab.url)) return [];
        return [{
          tabId: tab.id,
          url: tab.url ?? "",
          title: (tab.title ?? "").slice(0, 500),
          active: tab.active ?? false,
        }];
      }),
      activeTabId: activeTab?.id,
      at: Date.now(),
    });
  }
  updateState(state);
}

async function requestSession(): Promise<ExtensionSessionResponse> {
  console.info("[YT Syncer][auth] Requesting an extension session.", {
    url: `${SERVER_URL}/api/extension/session`,
  });
  let response: Response;
  try {
    response = await fetch(`${SERVER_URL}/api/extension/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        extensionId: chrome.runtime.id,
        extensionName: "YT Syncer Chrome Extension",
      }),
    });
  } catch (error) {
    console.error("[YT Syncer][auth] Session request failed before receiving an HTTP response.", error);
    throw new Error("server-unavailable");
  }
  console.info("[YT Syncer][auth] Session endpoint responded.", {
    status: response.status,
    ok: response.ok,
  });

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    console.error("[YT Syncer][auth] Could not parse the session response.", error);
    throw new Error("server-unavailable");
  }
  if (!response.ok) {
    const errorCode = typeof body === "object" && body !== null && "error" in body
      && typeof body.error === "string"
      ? body.error
      : "extension-not-authorized";
    console.error("[YT Syncer][auth] Session request was rejected.", {
      status: response.status,
      errorCode,
    });
    throw new Error(errorCode);
  }
  const parsed = extensionSessionResponseSchema.safeParse(body);
  if (!parsed.success) {
    console.error("[YT Syncer][auth] Session response did not match the expected schema.", parsed.error.issues);
    throw new Error("server-unavailable");
  }
  console.info("[YT Syncer][auth] Extension session obtained. Token omitted.");
  return parsed.data;
}

async function getSessionToken(forceNew = false): Promise<string> {
  const stored = await chrome.storage.local.get([SESSION_TOKEN_KEY, SESSION_EXTENSION_ID_KEY]);
  const savedToken = stored[SESSION_TOKEN_KEY];
  const savedExtensionId = stored[SESSION_EXTENSION_ID_KEY];
  if (!forceNew && savedExtensionId === chrome.runtime.id && typeof savedToken === "string") {
    console.info("[YT Syncer][auth] Reusing the stored extension session. Token omitted.");
    return savedToken;
  }

  console.info("[YT Syncer][auth] No reusable extension session; requesting a new one.");
  const session = await requestSession();
  await chrome.storage.local.set({
    [SESSION_TOKEN_KEY]: session.sessionToken,
    [SESSION_EXTENSION_ID_KEY]: chrome.runtime.id,
  });
  return session.sessionToken;
}

function stopHeartbeat(): void {
  if (heartbeatTimer !== undefined) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
}

function startHeartbeat(): void {
  stopHeartbeat();
  socket?.emit("extension:heartbeat", { at: Date.now() });
  heartbeatTimer = setInterval(() => {
    if (socket?.connected && registered) socket.emit("extension:heartbeat", { at: Date.now() });
  }, HEARTBEAT_INTERVAL_MS);
}

async function connectSocket(sessionToken: string): Promise<void> {
  console.info("[YT Syncer][socket] connectSocket() called.", {
    serverUrl: SERVER_URL,
    existingSocket: Boolean(socket),
    connected: socket?.connected ?? false,
  });
  if (socket?.connected) {
    console.info("[YT Syncer][socket] An authenticated socket is already connected.");
    return;
  }
  if (socket) {
    console.info("[YT Syncer][socket] Reconnecting the existing Socket.IO client.", {
      serverUrl: SERVER_URL,
    });
    socket.connect();
    return;
  }

  console.info("[YT Syncer][socket] Creating Socket.IO client.", {
    serverUrl: SERVER_URL,
    transport: "websocket-only",
  });
  const nextSocket: SyncSocket = io(SERVER_URL, {
    auth: makeSocketAuth(sessionToken),
    autoConnect: false,
    transports: ["websocket"],
    upgrade: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 5_000,
    timeout: 10_000,
  });
  socket = nextSocket;
  updateState("connecting");

  nextSocket.on("connect", () => {
    if (socket !== nextSocket) return;
    console.info("[YT Syncer][socket] Socket.IO connected.", {
      socketId: nextSocket.id,
      transport: nextSocket.io.engine?.transport.name ?? "unknown",
    });
    console.info("[YT Syncer][socket] Emitting extension:register.");
    nextSocket.emit("extension:register", {
      extensionId: chrome.runtime.id,
      name: "YT Syncer Chrome Extension",
      version: chrome.runtime.getManifest().version,
    }, (ack) => {
      console.info("[YT Syncer][socket] Registration acknowledgement received.", {
        ok: ack.ok,
        error: ack.error,
      });
      if (!ack.ok) {
        registered = false;
        updateState("unauthorized", ack.error ?? "Extension registration was rejected.");
        nextSocket.disconnect();
        return;
      }
      registered = true;
      console.info("[YT Syncer][socket] Extension successfully registered with the backend.");
      updateState("connected");
      startHeartbeat();
      void emitTabStatus();
    });
  });

  nextSocket.on("extension:config", (config) => {
    stopHeartbeat();
    nextSocket.emit("extension:heartbeat", { at: Date.now() });
    heartbeatTimer = setInterval(() => {
      if (nextSocket.connected && registered) nextSocket.emit("extension:heartbeat", { at: Date.now() });
    }, config.heartbeatIntervalMs);
  });

  nextSocket.on("extension:command", (input) => {
    void dispatchCommand(input);
  });

  nextSocket.on("extension:disconnect", (payload) => {
    registered = false;
    recoveringAuth = true;
    stopHeartbeat();
    void chrome.storage.local.remove(SESSION_TOKEN_KEY);
    updateState("revoked", payload.reason);
    nextSocket.disconnect();
    socket = null;
    recoveringAuth = false;
  });

  nextSocket.on("connect_error", (error) => {
    if (socket !== nextSocket) return;
    console.error("[YT Syncer][socket] Socket.IO connect_error.", {
      message: error.message,
      description: getErrorDescription(error),
      serverUrl: SERVER_URL,
      transport: "websocket-only",
    });
    if (/unauthorized/i.test(error.message) && !recoveringAuth) {
      void refreshExpiredSession(nextSocket);
      return;
    }
    if (!recoveringAuth) updateState("offline", "Cannot connect to the local YT Syncer server.");
  });

  nextSocket.on("disconnect", (reason) => {
    if (socket !== nextSocket) return;
    console.warn("[YT Syncer][socket] Socket.IO disconnected.", {
      reason,
      serverUrl: SERVER_URL,
      transport: nextSocket.io.engine?.transport.name ?? "websocket-only",
    });
    registered = false;
    stopHeartbeat();
    if (recoveringAuth) return;
    if (reason === "io server disconnect") {
      updateState("offline", "The server closed the extension connection.");
    } else {
      updateState("connecting");
    }
  });

  nextSocket.io.on("error", (error) => {
    console.error("[YT Syncer][socket] Socket.IO manager error event.", {
      message: error instanceof Error ? error.message : String(error),
      serverUrl: SERVER_URL,
    });
  });

  console.info("[YT Syncer][socket] Calling Socket.IO connect().", {
    serverUrl: SERVER_URL,
    transport: "websocket-only",
  });
  nextSocket.connect();
}

async function refreshExpiredSession(currentSocket: SyncSocket): Promise<void> {
  if (recoveringAuth || socket !== currentSocket) return;
  console.warn("[YT Syncer][auth] Refreshing an expired or rejected extension session.");
  recoveringAuth = true;
  currentSocket.disconnect();
  registered = false;
  stopHeartbeat();
  await chrome.storage.local.remove(SESSION_TOKEN_KEY);
  try {
    const token = await getSessionToken(true);
    if (socket !== currentSocket) return;
    currentSocket.auth = makeSocketAuth(token);
    updateState("connecting");
    currentSocket.connect();
  } catch (error) {
    console.error("[YT Syncer][auth] Failed to refresh the extension session.", error);
    currentSocket.close();
    if (socket === currentSocket) socket = null;
    if (error instanceof Error && error.message === "extension_revoked") {
      updateState("revoked", "The host revoked this extension. Reauthorize it from PowerShell.");
    } else if (error instanceof Error && error.message === "extension_not_authorized") {
      updateState("unauthorized", "Set EXTENSION_ID in the server .env to this extension's ID, then restart.");
    } else {
      updateState("offline", "Cannot obtain an extension session from the local server.");
    }
  } finally {
    recoveringAuth = false;
  }
}

async function ensureConnection(): Promise<void> {
  console.info("[YT Syncer][background] ensureConnection() called.", {
    serverUrl: SERVER_URL,
    socketExists: Boolean(socket),
    socketConnected: socket?.connected ?? false,
    registered,
  });
  if (connectionPromise) {
    console.info("[YT Syncer][background] A connection attempt is already in progress.");
    return connectionPromise;
  }
  connectionPromise = (async () => {
    if (socket) {
      if (!socket.connected) {
        console.info("[YT Syncer][socket] Reconnecting the existing Socket.IO client.", {
          serverUrl: SERVER_URL,
        });
        socket.connect();
      }
      return;
    }
    updateState("connecting");
    try {
      const sessionToken = await getSessionToken();
      await connectSocket(sessionToken);
    } catch (error) {
      console.error("[YT Syncer][background] Extension connection setup failed.", error);
      if (error instanceof Error && error.message === "extension_revoked") {
        updateState("revoked", "The host revoked this extension. Reauthorize it from PowerShell.");
      } else if (error instanceof Error && error.message === "extension_not_authorized") {
        updateState("unauthorized", "Set EXTENSION_ID in the server .env to this extension's ID, then restart.");
      } else {
        updateState("offline", "Cannot connect to the local server. Start YT Syncer and retry.");
      }
    }
  })().finally(() => {
    connectionPromise = null;
  });
  return connectionPromise;
}

function commandFailure(requestId: string, error: string): ExtensionCommandResult {
  return { requestId, success: false, error };
}

async function initializeContentScript(tab: chrome.tabs.Tab): Promise<void> {
  if (typeof tab.id !== "number") throw new Error("YouTube tab is unavailable.");
  try {
    const initialized = await chrome.tabs.sendMessage(tab.id, { type: "YT_SYNCER_INIT" });
    if (initialized?.ok === true) return;
  } catch {
    // Existing tabs may not have received the manifest content script yet.
  }

  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  const initialized = await chrome.tabs.sendMessage(tab.id, { type: "YT_SYNCER_INIT" });
  if (initialized?.ok !== true) throw new Error("Could not initialize the YouTube content script.");
}

async function waitForTabNavigation(tabId: number, url: string): Promise<chrome.tabs.Tab> {
  const current = await chrome.tabs.get(tabId);
  if (current.url === url && current.status === "complete") return current;

  return new Promise((resolve, reject) => {
    let finished = false;
    const timeout = setTimeout(() => finish(new Error("The YouTube tab did not finish loading in time.")), 12_000);
    const listener: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish(undefined, tab);
    };
    const cleanup = () => {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(listener);
    };
    const finish = (error?: Error, tab?: chrome.tabs.Tab) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (error) reject(error);
      else if (tab) resolve(tab);
      else reject(new Error("The YouTube tab closed before it finished loading."));
    };

    chrome.tabs.onUpdated.addListener(listener);
    void chrome.tabs.update(tabId, { url }).then((updatedTab) => {
      if (updatedTab.status === "complete") finish(undefined, updatedTab);
    }).catch((error: unknown) => {
      finish(error instanceof Error ? error : new Error("Could not navigate the YouTube tab."));
    });
  });
}

async function dispatchCommand(input: unknown): Promise<void> {
  const parsed = extensionCommandSchema.safeParse(input);
  if (!parsed.success) {
    const requestId = typeof input === "object" && input !== null && "requestId" in input
      && typeof input.requestId === "string"
      ? input.requestId
      : "invalid";
    const issues = parsed.error.issues.map(({ code, path, message }) => ({
      code,
      path: path.length > 0 ? path.join(".") : "(root)",
      message,
    }));
    console.error("[YT Syncer][extension] Rejected command payload.", {
      requestId,
      action: typeof input === "object" && input !== null && "action" in input
        && input.action === "PLAY_VIDEO"
        ? "PLAY_VIDEO"
        : "other/invalid",
      payloadKeys: typeof input === "object" && input !== null && "payload" in input
        && typeof input.payload === "object" && input.payload !== null
        ? Object.keys(input.payload)
        : [],
      expected: 'PLAY_VIDEO payload: { videoId: an 11-character YouTube ID, tabId?: positive integer }',
      issues,
    });
    const issueSummary = issues
      .map((issue) => `${issue.path}: ${issue.message}`)
      .join("; ")
      .slice(0, 160);
    socket?.emit("extension:command-result", commandFailure(
      requestId,
      issueSummary ? `Invalid command payload: ${issueSummary}` : "Invalid command payload.",
    ));
    return;
  }

  const command: ExtensionCommand = parsed.data;
  if (command.action === "PLAY_VIDEO") {
    console.info("[YT Syncer][extension] Received PLAY_VIDEO command.", {
      requestId: command.requestId,
      videoId: command.payload.videoId,
    });
  }
  try {
    const tabs = await queryYouTubeTabs();
    const tab = selectYouTubeTab(tabs, command.payload.tabId);
    if (!tab || typeof tab.id !== "number") {
      if (command.action === "PLAY_VIDEO") {
        console.warn("[YT Syncer][extension] PLAY_VIDEO failed: no existing YouTube tab is open.", {
          requestId: command.requestId,
          videoId: command.payload.videoId,
        });
      }
      socket?.emit("extension:command-result", commandFailure(command.requestId, "No matching YouTube tab is open."));
      return;
    }

    let commandForTab: ExtensionCommand = command;
    let targetTab = tab;
    if (command.action === "PLAY_VIDEO") {
      const targetUrl = createYouTubeVideoUrl(tab.url, command.payload.videoId);
      if (!targetUrl) {
        socket?.emit("extension:command-result", commandFailure(command.requestId, "The selected video or YouTube tab is invalid."));
        return;
      }
      console.info("[YT Syncer][extension] Navigating the existing YouTube tab to the selected video.", {
        requestId: command.requestId,
        tabId: tab.id,
        videoId: command.payload.videoId,
      });
      targetTab = await waitForTabNavigation(tab.id, targetUrl);
      console.info("[YT Syncer][extension] Existing YouTube tab navigation completed.", {
        requestId: command.requestId,
        tabId: targetTab.id,
        videoId: command.payload.videoId,
      });
      commandForTab = {
        requestId: command.requestId,
        timestamp: command.timestamp,
        action: "PLAY",
        payload: { tabId: tab.id },
      };
    }

    await initializeContentScript(targetTab);
    const rawResult = await chrome.tabs.sendMessage(targetTab.id!, {
      type: "YT_SYNCER_COMMAND",
      command: commandForTab,
      tabId: targetTab.id!,
    });
    const result = extensionCommandResultSchema.safeParse(rawResult);
    if (!result.success || result.data.requestId !== command.requestId) {
      socket?.emit("extension:command-result", commandFailure(command.requestId, "The YouTube tab returned an invalid response."));
      return;
    }
    if (command.action === "PLAY_VIDEO") {
      console.info("[YT Syncer][extension] PLAY_VIDEO playback acknowledgement.", {
        requestId: command.requestId,
        success: result.data.success,
        tabId: result.data.result?.tabId,
        error: result.data.error,
      });
    }
    socket?.emit("extension:command-result", result.data);
  } catch (error) {
    if (command.action === "PLAY_VIDEO") {
      console.error("[YT Syncer][extension] PLAY_VIDEO dispatch failed.", {
        requestId: command.requestId,
        videoId: command.payload.videoId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    socket?.emit("extension:command-result", commandFailure(command.requestId, "The YouTube tab could not process the command."));
  }
}

function handlePlaybackState(message: unknown, sender: chrome.runtime.MessageSender): void {
  const parsed = contentStateMessageSchema.safeParse(message);
  if (!parsed.success || typeof sender.tab?.id !== "number" || !isYouTubeTabUrl(sender.tab.url)) return;
  const statePayload = playbackStateSchema.safeParse({ ...parsed.data.state, tabId: sender.tab.id });
  if (statePayload.success && socket?.connected && registered) {
    socket.emit("extension:playback-state", statePayload.data);
  }
}

async function disconnectExtension(): Promise<void> {
  const stored = await chrome.storage.local.get([SESSION_TOKEN_KEY]);
  const sessionToken = stored[SESSION_TOKEN_KEY];
  if (typeof sessionToken !== "string") {
    socket?.close();
    socket = null;
    registered = false;
    updateState("offline", "No extension session is stored.");
    return;
  }

  const response = await fetch(`${SERVER_URL}/api/extension/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ extensionId: chrome.runtime.id, sessionToken }),
  });
  if (!response.ok) throw new Error("Could not revoke the extension session.");
  await chrome.storage.local.remove(SESSION_TOKEN_KEY);
  socket?.close();
  socket = null;
  registered = false;
  stopHeartbeat();
  updateState("revoked", "Host authorization is required before reconnecting.");
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (contentStateMessageSchema.safeParse(message).success) {
    handlePlaybackState(message, sender);
    return false;
  }

  const parsed = optionsMessageSchema.safeParse(message);
  if (!parsed.success) return false;
  if (parsed.data.type === "OPTIONS_GET_STATUS") {
    sendResponse({
      type: "YT_SYNCER_STATUS",
      state,
      message: stateMessage,
      extensionId: chrome.runtime.id,
      tabCount: lastTabCount,
      activeTabId: lastActiveTabId,
    });
    return false;
  }
  if (parsed.data.type === "OPTIONS_CONNECT") {
    console.info("[YT Syncer][options] OPTIONS_CONNECT received.");
    void ensureConnection().then(() => {
      console.info("[YT Syncer][options] OPTIONS_CONNECT handling completed.");
      sendResponse({ ok: true });
    }).catch((error: unknown) => {
      console.error("[YT Syncer][options] OPTIONS_CONNECT handling failed.", error);
      sendResponse({ ok: false });
    });
    return true;
  }
  void disconnectExtension().then(() => sendResponse({ ok: true })).catch((error: unknown) => {
    console.error("[YT Syncer][options] OPTIONS_DISCONNECT handling failed.", error);
    sendResponse({ ok: false, message: "Could not revoke the extension session." });
  });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  console.info("[YT Syncer][background] Extension installed or updated.");
  void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 1 });
  void ensureConnection();
  void initializeExistingTabs();
});

chrome.runtime.onStartup.addListener(() => {
  console.info("[YT Syncer][background] Chrome startup event received.");
  void ensureConnection();
  void initializeExistingTabs();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) {
    console.info("[YT Syncer][background] Reconnect alarm fired.");
    void ensureConnection();
  }
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && isYouTubeTabUrl(tab.url)) {
    void initializeContentScript(tab).catch(() => undefined);
  }
  if (changeInfo.status === "complete" || changeInfo.url) void emitTabStatus();
});

chrome.tabs.onActivated.addListener(() => {
  void emitTabStatus();
});

chrome.tabs.onRemoved.addListener(() => {
  void emitTabStatus();
});

async function initializeExistingTabs(): Promise<void> {
  const tabs = await queryYouTubeTabs();
  await Promise.all(tabs.map((tab) => initializeContentScript(tab).catch(() => undefined)));
  await emitTabStatus();
}

console.info("[YT Syncer][background] Service worker started.", {
  extensionId: chrome.runtime.id,
  serverUrl: SERVER_URL,
});
void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 1 });
void ensureConnection();
