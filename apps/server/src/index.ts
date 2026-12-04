import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import express from "express";
import type { ErrorRequestHandler } from "express";
import cors from "cors";
import { Server } from "socket.io";
import {
  extensionAuthorizeRequestSchema,
  extensionCommandResultSchema,
  extensionCommandSchema,
  extensionHeartbeatSchema,
  extensionRegisterSchema,
  extensionRevokeRequestSchema,
  extensionSessionRequestSchema,
  extensionStatusSchema,
  pairRequestSchema,
  pairingLinkRequestSchema,
  pingPayloadSchema,
  playbackStateSchema,
  sessionRevokeRequestSchema,
  socketAuthSchema,
  queueMutationSchema,
  youtubeSearchRequestSchema,
} from "@yt-syncer/shared";
import type {
  ClientToServerEvents,
  ConnectionStatusPayload,
  ExtensionCommand,
  ExtensionConnectionStatus,
  ExtensionSession,
  ServerToClientEvents,
  SessionMetadata,
} from "@yt-syncer/shared";
import { config } from "./config/index.js";
import { detectLanIpv4 } from "./pairing/network.js";
import { PairingManager } from "./pairing/manager.js";
import { createPairingQrDataUrl, printPairingQr } from "./pairing/qr.js";
import { ExtensionAuthManager } from "./extension/auth.js";
import { ExtensionRegistry, type ExtensionConnection } from "./extension/registry.js";
import { QueueManager } from "./queue/manager.js";
import { searchYouTubeVideos, YouTubeSearchError } from "./youtube/search.js";

type SocketIdentity =
  | { kind: "mobile"; session: SessionMetadata }
  | { kind: "desktop-monitor" }
  | { kind: "extension"; session: ExtensionSession };

interface SocketData {
  identity?: SocketIdentity;
  connectedAt?: number;
}

type YtSocket = import("socket.io").Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

const startedAt = Date.now();
const info = () => ({ name: "YT Syncer", version: "0.1.0", uptimeSec: Math.floor((Date.now() - startedAt) / 1000) });
const lanIp = config.LAN_IP ?? detectLanIpv4();
const pairingManager = new PairingManager();
const extensionAuthManager = new ExtensionAuthManager(config.EXTENSION_ID);
const extensionRegistry = new ExtensionRegistry();
const queueManager = new QueueManager();
let startupPairingToken: string | undefined = pairingManager.createPairingToken().token;
let lastEndedVideoId: string | null = null;
let queueAutoAdvanceInFlight = false;

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

const allowedOrigins = lanIp
  ? [
      `http://${lanIp}:${config.MOBILE_PORT}`,
      `http://localhost:${config.MOBILE_PORT}`,
      `http://127.0.0.1:${config.MOBILE_PORT}`,
    ]
  : [`http://localhost:${config.MOBILE_PORT}`, `http://127.0.0.1:${config.MOBILE_PORT}`];
const isAllowedOrigin = (origin: string | undefined) => !origin || allowedOrigins.includes(origin);
const isAllowedBrowserOrigin = (origin: string | undefined) =>
  isAllowedOrigin(origin) || extensionAuthManager.isAllowedOrigin(origin);
app.use((req, res, next) => {
  cors({
    origin(origin, callback) {
      if (isAllowedBrowserOrigin(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed"));
    },
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })(req, res, next);
});

app.get("/api/health", (_req, res) => res.json({
  ok: true,
  ...info(),
  extensionConnected: extensionRegistry.size > 0,
}));

app.post("/api/search", async (req, res) => {
  const authorization = req.get("authorization") ?? "";
  const bearer = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  const auth = socketAuthSchema.safeParse({ sessionToken: bearer });
  if (!auth.success || !pairingManager.authenticate(auth.data.sessionToken)) {
    return res.status(401).json({ ok: false, error: "unauthorized", message: "Pair your phone with this laptop to search." });
  }
  const parsed = youtubeSearchRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: "invalid_request", message: "Enter at least two characters to search." });
  }
  if (!config.YOUTUBE_API_KEY) {
    return res.status(503).json({
      ok: false,
      error: "youtube_not_configured",
      message: "YouTube search is not configured. Add YOUTUBE_API_KEY to the server .env file and restart.",
    });
  }

  try {
    const page = await searchYouTubeVideos(
      parsed.data.query,
      parsed.data.pageToken,
      config.YOUTUBE_API_KEY,
    );
    return res.json({ ok: true, ...page });
  } catch (error) {
    if (error instanceof YouTubeSearchError) {
      if (error.code === "search_rate_limited") {
        return res.status(429).json({
          ok: false,
          error: error.code,
          message: "YouTube search is temporarily rate-limited. Try again shortly.",
        });
      }
      if (error.code === "invalid_page_token") {
        return res.status(400).json({
          ok: false,
          error: error.code,
          message: "These search results have expired. Search again to refresh.",
        });
      }
    }
    console.error("[yt-syncer] YouTube search request failed.");
    return res.status(502).json({
      ok: false,
      error: "search_unavailable",
      message: "YouTube search is unavailable right now. Check the server connection and try again.",
    });
  }
});

const attempts = new Map<string, { count: number; resetAt: number }>();
const PAIR_ATTEMPT_LIMIT = 10;
const PAIR_ATTEMPT_WINDOW_MS = 60_000;

app.post("/api/pair", (req, res) => {
  const parsed = pairRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: "invalid_request", message: "Invalid pairing request." });
  }

  const now = Date.now();
  for (const [ip, limit] of attempts) {
    if (now >= limit.resetAt) attempts.delete(ip);
  }
  const clientIp = req.ip ?? req.socket.remoteAddress ?? "unknown";
  const limit = attempts.get(clientIp);
  if (limit && now < limit.resetAt && limit.count >= PAIR_ATTEMPT_LIMIT) {
    res.setHeader("Retry-After", Math.ceil((limit.resetAt - now) / 1000));
    return res.status(429).json({
      ok: false,
      error: "rate_limited",
      message: "Too many pairing attempts. Wait a minute and try again.",
    });
  }
  attempts.set(clientIp, limit && now < limit.resetAt
    ? { count: limit.count + 1, resetAt: limit.resetAt }
    : { count: 1, resetAt: now + PAIR_ATTEMPT_WINDOW_MS });

  const result = pairingManager.pair(parsed.data.token, parsed.data.deviceName);
  if (!result.ok) {
    const status = result.error === "expired_token" || result.error === "used_token" ? 410 : 401;
    const message = result.error === "expired_token"
      ? "This pairing QR code has expired. Generate a new one on your laptop."
      : result.error === "used_token"
        ? "This pairing QR code has already been used. Generate a new one on your laptop."
        : "The pairing token is invalid. Scan the current QR code.";
    return res.status(status).json({ ok: false, error: result.error, message });
  }
  return res.status(201).json(result.response);
});

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === "::1"
    || address === "127.0.0.1"
    || address.startsWith("127.")
    || address.startsWith("::ffff:127.");
}

function isLocalDesktopOrigin(origin: string | undefined): boolean {
  return origin === `http://localhost:${config.MOBILE_PORT}`
    || origin === `http://127.0.0.1:${config.MOBILE_PORT}`
    || origin === `http://[::1]:${config.MOBILE_PORT}`;
}

function makeMobileUrl(token: string): string | undefined {
  if (!lanIp) return undefined;
  const serverUrl = `http://${lanIp}:${config.PORT}`;
  const mobileUrl = new URL(`http://${lanIp}:${config.MOBILE_PORT}/`);
  mobileUrl.searchParams.set("server", serverUrl);
  mobileUrl.searchParams.set("token", token);
  return mobileUrl.toString();
}

app.post("/api/pairing/new", async (req, res) => {
  if (!isLoopbackAddress(req.socket.remoteAddress) || !isAllowedOrigin(req.get("origin"))) {
    return res.status(403).json({ ok: false, message: "Request a new QR code from the laptop itself." });
  }
  const parsed = pairingLinkRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, message: "Invalid request." });
  if (!lanIp) {
    return res.status(503).json({
      ok: false,
      message: "No usable private IPv4 address found. Set LAN_IP in .env to your Wi-Fi IPv4 address.",
    });
  }

  const pairing = pairingManager.createPairingToken();
  const mobileUrl = makeMobileUrl(pairing.token);
  if (!mobileUrl) return res.status(503).json({ ok: false, message: "Pairing is unavailable without a LAN address." });
  void printPairingQr(mobileUrl).catch((error: unknown) => {
    console.error("[yt-syncer] Failed to render the pairing QR code.", error);
  });
  try {
    const qrCodeDataUrl = await createPairingQrDataUrl(mobileUrl);
    return res.json({
      ok: true,
      mobileUrl,
      qrCodeDataUrl,
      expiresAt: pairing.expiresAt,
    });
  } catch {
    console.error("[yt-syncer] Failed to generate the pairing QR image.");
    return res.status(500).json({
      ok: false,
      message: "Could not generate the pairing QR code. Please try again.",
    });
  }
});

function isAuthorizedExtensionRequest(req: express.Request): boolean {
  return isLoopbackAddress(req.socket.remoteAddress)
    && extensionAuthManager.isAllowedOrigin(req.get("origin"));
}

app.post("/api/extension/session", (req, res) => {
  if (!isAuthorizedExtensionRequest(req)) {
    return res.status(403).json({ ok: false, error: "extension_not_authorized", message: "This extension origin is not authorized." });
  }
  const parsed = extensionSessionRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: "invalid_request", message: "Invalid extension session request." });
  }
  const session = extensionAuthManager.createSession(parsed.data.extensionId);
  if (!session.ok) {
    const status = session.error === "not_configured" ? 503 : 403;
    return res.status(status).json({
      ok: false,
      error: session.error === "revoked" ? "extension_revoked" : "extension_not_authorized",
      message: session.error === "revoked"
        ? "This extension was revoked by the laptop host."
        : "The laptop host has not authorized this extension ID.",
    });
  }
  return res.status(201).json({
    ok: true,
    sessionToken: session.sessionToken,
    expiresAt: session.session.expiresAt,
  });
});

app.post("/api/extension/authorize", (req, res) => {
  if (!isLoopbackAddress(req.socket.remoteAddress) || req.get("origin") !== undefined) {
    return res.status(403).json({ ok: false, message: "Run host authorization from PowerShell on this laptop." });
  }
  const parsed = extensionAuthorizeRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, message: "Invalid authorization request." });
  if (!extensionAuthManager.authorizeConfiguredExtension()) {
    return res.status(503).json({ ok: false, message: "Set EXTENSION_ID in .env before authorizing the extension." });
  }
  return res.json({ ok: true });
});

const server = http.createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(server, {
  cors: {
    origin(origin, callback) {
      if (isAllowedBrowserOrigin(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed"));
    },
    methods: ["GET", "POST"],
  },
  pingInterval: 10_000,
  pingTimeout: 8_000,
});

io.use((socket, next) => {
  const origin = socket.handshake.headers.origin;
  const auth = socket.handshake.auth;
  const authType = typeof auth === "object" && auth !== null && "clientType" in auth
    ? auth.clientType
    : undefined;

  if (authType === "desktop-monitor") {
    if (!isLoopbackAddress(socket.handshake.address) || !isLocalDesktopOrigin(origin)) {
      return next(new Error("Unauthorized"));
    }
    socket.data.identity = { kind: "desktop-monitor" };
    return next();
  }

  if (authType === "extension") {
    const session = extensionAuthManager.authenticateSocket(auth, origin);
    if (!session) return next(new Error("Unauthorized"));
    socket.data.identity = { kind: "extension", session };
    return next();
  }

  const parsed = socketAuthSchema.safeParse(auth);
  if (!parsed.success || (origin !== undefined && !allowedOrigins.includes(origin))) {
    return next(new Error("Unauthorized"));
  }
  const session = pairingManager.authenticate(parsed.data.sessionToken);
  if (!session) return next(new Error("Unauthorized"));
  socket.data.identity = { kind: "mobile", session };
  return next();
});

app.post("/api/session/revoke", (req, res) => {
  const parsed = sessionRevokeRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, message: "Invalid session request." });
  const session = pairingManager.authenticate(parsed.data.sessionToken);
  if (!session || !pairingManager.revokeSession(parsed.data.sessionToken)) {
    return res.status(401).json({ ok: false, message: "Session is invalid or has expired." });
  }
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.identity?.kind === "mobile" && socket.data.identity.session.deviceId === session.deviceId) {
      socket.disconnect(true);
    }
  }
  return res.json({ ok: true });
});

function extensionConnectionStatus(connection: ExtensionConnection): ExtensionConnectionStatus {
  return {
    connected: true,
    extensionId: connection.registration.extensionId,
    connectedAt: connection.connectedAt,
    lastHeartbeatAt: connection.lastHeartbeatAt,
    tabCount: connection.status?.tabs.length ?? 0,
    activeTabId: connection.status?.activeTabId,
  };
}

function removeExtensionConnection(extensionId: string, socketId: string, reason: string): void {
  if (!extensionRegistry.unregister(extensionId, socketId)) return;
  io.to("mobile").emit("extension:connection", { connected: false, extensionId });
  if (reason) console.log(`[yt-syncer] Extension ${reason}.`);
}

function isRegisteredExtension(socket: YtSocket, extensionId: string): boolean {
  return socket.data.identity?.kind === "extension"
    && socket.data.identity.session.extensionId === extensionId
    && extensionRegistry.get(extensionId)?.peer.id === socket.id;
}

function activeMobileConnections(excludedSocketId?: string): ConnectionStatusPayload[] {
  const devices = new Map<string, ConnectionStatusPayload>();
  for (const client of io.sockets.sockets.values()) {
    if (client.id === excludedSocketId) continue;
    const identity = client.data.identity;
    if (identity?.kind !== "mobile") continue;
    const connectedAt = client.data.connectedAt ?? Date.now();
    const current = devices.get(identity.session.deviceId);
    if (!current || connectedAt < (current.connectedAt ?? Number.POSITIVE_INFINITY)) {
      devices.set(identity.session.deviceId, {
        connected: true,
        at: Date.now(),
        connectedAt,
        deviceId: identity.session.deviceId,
        deviceName: identity.session.deviceName,
      });
    }
  }
  return [...devices.values()];
}

function playNextQueuedVideo(extensionId: string): void {
  if (queueAutoAdvanceInFlight) return;
  const item = queueManager.peek();
  if (!item) return;
  queueAutoAdvanceInFlight = true;
  const command: ExtensionCommand = {
    requestId: randomUUID(),
    timestamp: Date.now(),
    action: "PLAY_VIDEO",
    payload: { videoId: item.videoId },
  };
  const dispatched = extensionRegistry.dispatch(extensionId, command, (result) => {
    queueAutoAdvanceInFlight = false;
    if (result.success && queueManager.remove(item.queueId)) {
      io.to("mobile").emit("queue:state", queueManager.snapshot());
      return;
    }
    if (!result.success) {
      io.to("mobile").emit("queue:notice", {
        message: result.error ?? "The next queued song could not be played.",
      });
    }
  });
  if (!dispatched) queueAutoAdvanceInFlight = false;
}

app.post("/api/extension/revoke", (req, res) => {
  if (!isAuthorizedExtensionRequest(req)) {
    return res.status(403).json({ ok: false, message: "This extension origin is not authorized." });
  }
  const parsed = extensionRevokeRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, message: "Invalid extension revoke request." });
  if (!extensionAuthManager.revoke(parsed.data.extensionId, parsed.data.sessionToken)) {
    return res.status(401).json({ ok: false, message: "Extension session is invalid or expired." });
  }
  const connection = extensionRegistry.get(parsed.data.extensionId);
  if (connection) {
    const extensionSocket = io.sockets.sockets.get(connection.peer.id);
    extensionSocket?.emit("extension:disconnect", { reason: "Revoked by the laptop host." });
    extensionSocket?.disconnect(true);
  }
  return res.json({ ok: true });
});

io.on("connection", (socket) => {
  const identity = socket.data.identity;
  if (!identity) {
    socket.disconnect(true);
    return;
  }
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  if (identity.kind === "desktop-monitor") {
    socket.join("desktop-monitor");
    for (const status of activeMobileConnections()) socket.emit("connection:status", status);
  } else {
    const expiresAt = identity.session.expiresAt;
    expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now()));
    expiryTimer.unref();
  }

  if (identity.kind === "mobile") {
    const connectedAt = Date.now();
    socket.data.connectedAt = connectedAt;
    socket.join("mobile");
    socket.emit("connection:status", {
      connected: true,
      at: connectedAt,
      connectedAt,
      deviceId: identity.session.deviceId,
      deviceName: identity.session.deviceName,
    });
    const status = activeMobileConnections().find((device) => device.deviceId === identity.session.deviceId);
    if (status) io.to("desktop-monitor").emit("connection:status", status);
    const connection = extensionRegistry.get(config.EXTENSION_ID ?? "");
    socket.emit("extension:connection", connection
      ? extensionConnectionStatus(connection)
      : { connected: false });
    socket.emit("queue:state", queueManager.snapshot());
    socket.on("system:ping", (payload, ack) => {
      if (typeof ack !== "function") return;
      const parsed = pingPayloadSchema.safeParse(payload);
      if (!parsed.success) return ack({ ok: false, requestId: "invalid", error: "Invalid payload" });
      ack({ ok: true, requestId: parsed.data.requestId, data: info() });
    });
    socket.on("extension:send-command", (input, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const parsed = extensionCommandSchema.safeParse(input);
      if (!parsed.success) {
        console.warn("[yt-syncer][mobile] Rejected extension command payload.", {
          expected: 'PLAY_VIDEO payload: { videoId: an 11-character YouTube ID, tabId?: positive integer }',
          issues: parsed.error.issues.map(({ code, path, message }) => ({
            code,
            path: path.length > 0 ? path.join(".") : "(root)",
            message,
          })),
        });
        const requestId = typeof input === "object" && input !== null && "requestId" in input
          && typeof input.requestId === "string"
          ? input.requestId
          : "invalid-command";
        acknowledge({ requestId, success: false, error: "Invalid playback command." });
        return;
      }

      const command: ExtensionCommand = parsed.data;
      if (command.action === "PLAY_VIDEO") {
        console.info("[yt-syncer][mobile] Received PLAY_VIDEO command.", {
          requestId: command.requestId,
          videoId: command.payload.videoId,
          deviceId: identity.session.deviceId,
        });
      }
      const extensionId = config.EXTENSION_ID;
      if (!extensionId) {
        acknowledge({ requestId: command.requestId, success: false, error: "The Chrome extension is not authorized." });
        return;
      }
      const dispatched = extensionRegistry.dispatch(extensionId, command, (result) => {
        if (command.action === "PLAY_VIDEO") {
          console.info("[yt-syncer][extension] PLAY_VIDEO command result received.", {
            requestId: result.requestId,
            success: result.success,
            tabId: result.result?.tabId,
            error: result.error,
          });
        }
        acknowledge(result);
      });
      if (command.action === "PLAY_VIDEO") {
        console.info("[yt-syncer][extension] PLAY_VIDEO command forwarded.", {
          requestId: command.requestId,
          extensionId,
          dispatched,
        });
      }
    });
    socket.on("queue:mutate", (input, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const parsed = queueMutationSchema.safeParse(input);
      if (!parsed.success) {
        acknowledge({ ok: false, state: queueManager.snapshot(), error: "Invalid queue action." });
        return;
      }
      const result = queueManager.mutate(parsed.data);
      if (result.ok) io.to("mobile").emit("queue:state", result.state);
      acknowledge(result);
    });
  }

  if (identity.kind === "extension") {
    const extensionId = identity.session.extensionId;
    socket.on("extension:register", (input, acknowledge) => {
      if (typeof acknowledge !== "function") return;
      const parsed = extensionRegisterSchema.safeParse(input);
      if (!parsed.success || parsed.data.extensionId !== extensionId) {
        acknowledge({ ok: false, error: "Extension identity does not match the authenticated session." });
        socket.disconnect(true);
        return;
      }

      const previous = extensionRegistry.register(parsed.data, socket);
      if (previous && previous.peer.id !== socket.id) {
        io.sockets.sockets.get(previous.peer.id)?.disconnect(true);
      }
      const connection = extensionRegistry.get(extensionId);
      if (!connection) {
        acknowledge({ ok: false, error: "Failed to register extension connection." });
        socket.disconnect(true);
        return;
      }
      socket.emit("extension:config", { heartbeatIntervalMs: 20_000, commandTimeoutMs: 15_000 });
      io.to("mobile").emit("extension:connection", extensionConnectionStatus(connection));
      acknowledge({ ok: true });
    });

    socket.on("extension:status", (input) => {
      const parsed = extensionStatusSchema.safeParse(input);
      const connection = extensionRegistry.get(extensionId);
      if (!parsed.success || !isRegisteredExtension(socket, extensionId) || !connection
        || !extensionRegistry.updateStatus(extensionId, socket.id, parsed.data)) return;
      io.to("mobile").emit("extension:connection", extensionConnectionStatus(connection));
    });

    socket.on("extension:playback-state", (input) => {
      const parsed = playbackStateSchema.safeParse(input);
      if (!parsed.success || !isRegisteredExtension(socket, extensionId)) return;
      io.to("mobile").emit("extension:playback-state", parsed.data);
      if (!parsed.data.ended) {
        lastEndedVideoId = null;
      } else if (parsed.data.videoId && parsed.data.videoId !== lastEndedVideoId) {
        lastEndedVideoId = parsed.data.videoId;
        playNextQueuedVideo(extensionId);
      }
    });

    socket.on("extension:heartbeat", (input) => {
      const parsed = extensionHeartbeatSchema.safeParse(input);
      if (parsed.success) extensionRegistry.heartbeat(extensionId, socket.id);
    });

    socket.on("extension:command-result", (input) => {
      const parsed = extensionCommandResultSchema.safeParse(input);
      if (!parsed.success || !isRegisteredExtension(socket, extensionId)) return;
      extensionRegistry.completeCommand(extensionId, socket.id, parsed.data);
    });
  }

  socket.on("disconnect", () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    if (identity.kind === "extension") {
      removeExtensionConnection(identity.session.extensionId, socket.id, "disconnected");
    } else if (identity.kind === "mobile") {
      const status = activeMobileConnections(socket.id)
        .find((device) => device.deviceId === identity.session.deviceId) ?? {
        connected: false,
        at: Date.now(),
        connectedAt: socket.data.connectedAt,
        deviceId: identity.session.deviceId,
        deviceName: identity.session.deviceName,
      };
      io.to("desktop-monitor").emit("connection:status", status);
    }
  });
});

const requestErrorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof Error && error.message === "Origin not allowed") {
    return res.status(403).json({ ok: false, message: "Origin is not allowed." });
  }
  if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.parse.failed") {
    return res.status(400).json({ ok: false, message: "Request body must be valid JSON." });
  }
  console.error("[yt-syncer] Request processing failed.");
  return res.status(500).json({ ok: false, message: "Internal server error." });
};
app.use(requestErrorHandler);

server.listen(config.PORT, config.HOST, async () => {
  const address = server.address() as AddressInfo | null;
  const actualPort = address?.port ?? config.PORT;
  const token = startupPairingToken;
  startupPairingToken = undefined;
  console.log(`[yt-syncer] listening on http://${config.HOST}:${actualPort}`);
  if (!lanIp) {
    console.error("[yt-syncer] Could not detect a private IPv4 address for this laptop.");
    console.error("[yt-syncer] Connect to Wi-Fi or set LAN_IP in .env, then restart.");
    return;
  }
  if (actualPort !== config.PORT) {
    console.error("[yt-syncer] The server is using an unexpected port; set PORT to the displayed port before pairing.");
  }
  try {
    const mobileUrl = token ? makeMobileUrl(token) : undefined;
    if (mobileUrl) await printPairingQr(mobileUrl);
  } catch (error) {
    console.error("[yt-syncer] Failed to render the pairing QR code.", error);
  }
});
