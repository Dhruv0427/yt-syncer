import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { LoaderCircle, RadioTower, RefreshCw, ShieldCheck, Smartphone, WifiOff } from "lucide-react";
import { z } from "zod";
import {
  connectionStatusSchema,
  extensionCommandResultSchema,
  extensionCommandSchema,
  pairRequestSchema,
  pairResponseSchema,
  pairingErrorResponseSchema,
  pairingLinkErrorResponseSchema,
  pairingLinkResponseSchema,
  playbackStateSchema,
  pairingServerUrlSchema,
  queueMutationResponseSchema,
  queueMutationSchema,
  queueStateSchema,
  socketAuthSchema,
} from "@yt-syncer/shared";
import type {
  ClientToServerEvents,
  ExtensionCommand,
  ExtensionCommandResult,
  ExtensionConnectionStatus,
  MusicTrack,
  QueueItem,
  QueueMutation,
  QueueState,
  PlaybackState,
  PairingLinkResponse,
  ServerInfo,
  ServerToClientEvents,
} from "@yt-syncer/shared";
import MusicRemote from "./MusicRemote";

type SyncSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
type ScreenState = "starting" | "pairing" | "connecting" | "disconnecting" | "connected" | "error" | "idle";
type DesktopPhoneStatus = "waiting" | "connected" | "disconnected" | "reconnecting";

interface ConnectedPhone {
  deviceId: string;
  deviceName: string;
  connectedAt: number;
}

const SESSION_KEY = "yt-syncer-session";

function isLocalPairingHost(): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname);
}

const savedSessionSchema = socketAuthSchema.extend({
  serverUrl: pairingServerUrlSchema,
  deviceName: pairRequestSchema.shape.deviceName,
  deviceId: pairResponseSchema.shape.deviceId,
  pairedAt: z.number().int().nonnegative(),
});

type SavedSession = {
  sessionToken: string;
  serverUrl: string;
  deviceName: string;
  deviceId: string;
  pairedAt: number;
};

function readSavedSession(): SavedSession | undefined {
  const saved = sessionStorage.getItem(SESSION_KEY);
  if (!saved) return undefined;
  const parsed = savedSessionSchema.safeParse(JSON.parse(saved));
  if (!parsed.success) {
    sessionStorage.removeItem(SESSION_KEY);
    return undefined;
  }
  const value = parsed.data;
  return {
    sessionToken: value.sessionToken,
    serverUrl: value.serverUrl,
    deviceName: value.deviceName,
    deviceId: value.deviceId,
    pairedAt: typeof value.pairedAt === "number" ? value.pairedAt : Date.now(),
  };
}

function describeError(error: unknown): string {
  const code = error instanceof Error ? error.message : "server_unavailable";
  if (code === "invalid_qr" || code === "invalid_request" || code === "invalid_token") {
    return "This QR code is not valid. Scan the current code displayed on your laptop.";
  }
  if (code === "expired_token") return "This QR code expired. Generate a fresh pairing code on your laptop and scan it again.";
  if (code === "used_token") return "This QR code has already been used. Generate a fresh pairing code on your laptop.";
  if (code === "rate_limited") return "There were too many pairing attempts. Wait a minute before trying again.";
  if (code === "authentication_failure") return "Your session is no longer valid. Scan a new QR code to pair again.";
  if (code === "server_unavailable") return "Can't reach your laptop. Check that both devices are on the same Wi-Fi and YT Syncer is running.";
  return "The connection was interrupted. Check your Wi-Fi and try again.";
}

function getDeviceName(): string {
  const userAgent = navigator.userAgent;
  if (/android/i.test(userAgent)) return "Android phone";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "iPhone or iPad";
  return "Mobile browser";
}

function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function formatConnectionDuration(connectedAt: number, now: number): string {
  const totalSeconds = Math.max(0, Math.floor((now - connectedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export default function App() {
  const localPairingHost = isLocalPairingHost();
  const [screenState, setScreenState] = useState<ScreenState>("starting");
  const [errorMessage, setErrorMessage] = useState("");
  const [serverUrl, setServerUrl] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [pairedAt, setPairedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [pairingQr, setPairingQr] = useState<PairingLinkResponse | null>(null);
  const [pairingQrLoading, setPairingQrLoading] = useState(localPairingHost);
  const [pairingQrError, setPairingQrError] = useState("");
  const [desktopPhoneStatus, setDesktopPhoneStatus] = useState<DesktopPhoneStatus>("waiting");
  const [connectedPhones, setConnectedPhones] = useState<ConnectedPhone[]>([]);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [extensionStatus, setExtensionStatus] = useState<ExtensionConnectionStatus | null>(null);
  const [playbackState, setPlaybackState] = useState<PlaybackState | null>(null);
  const [sessionInfo, setSessionInfo] = useState<SavedSession | null>(null);
  const [selectedTrack, setSelectedTrack] = useState<MusicTrack | null>(null);
  const [queueState, setQueueState] = useState<QueueState>({ items: [], updatedAt: Date.now() });
  const [queueNotice, setQueueNotice] = useState("");
  const [pendingCommand, setPendingCommand] = useState<ExtensionCommand["action"] | null>(null);
  const [commandError, setCommandError] = useState("");
  const socketRef = useRef<SyncSocket | null>(null);
  const commandTimeoutRef = useRef<number | null>(null);
  const commandRequestRef = useRef<string | null>(null);
  const commandResolverRef = useRef<((result: ExtensionCommandResult) => void) | null>(null);
  const pairingRequestRef = useRef<Promise<ReturnType<typeof pairResponseSchema.parse>> | null>(null);
  const pairingQrRequestRef = useRef<Promise<PairingLinkResponse> | null>(null);
  const connectedPhonesRef = useRef(new Map<string, ConnectedPhone>());
  const hasSeenConnectedPhoneRef = useRef(false);
  const savedSessionRef = useRef<SavedSession | null>(null);

  const loadPairingQr = useCallback(() => {
    if (!localPairingHost || pairingQrRequestRef.current) return;
    setPairingQrLoading(true);
    setPairingQrError("");

    const request = (async (): Promise<PairingLinkResponse> => {
      let response: Response;
      try {
        response = await fetch("/api/pairing/new", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          cache: "no-store",
        });
      } catch {
        throw new Error("Can't reach the YT Syncer server. Check that it is running, then retry.");
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new Error("The server returned an unreadable pairing response.");
      }
      if (!response.ok) {
        const failure = pairingLinkErrorResponseSchema.safeParse(body);
        throw new Error(failure.success
          ? failure.data.message
          : "Could not generate a pairing QR code. Please retry.");
      }
      const parsed = pairingLinkResponseSchema.safeParse(body);
      if (!parsed.success) throw new Error("The server returned invalid pairing information.");
      return parsed.data;
    })();

    pairingQrRequestRef.current = request;
    void request.then(setPairingQr).catch((error: unknown) => {
      setPairingQrError(error instanceof Error ? error.message : "Could not generate a pairing QR code.");
    }).finally(() => setPairingQrLoading(false));
  }, [localPairingHost]);

  const refreshPairingQr = () => {
    pairingQrRequestRef.current = null;
    setPairingQr(null);
    setPairingQrError("");
    loadPairingQr();
  };

  useEffect(() => {
    if (screenState === "idle") loadPairingQr();
  }, [screenState, loadPairingQr]);

  useEffect(() => {
    if (!localPairingHost || screenState !== "idle") return;
    let active = true;
    const socket: SyncSocket = io({
      auth: { clientType: "desktop-monitor" },
      reconnection: true,
      reconnectionDelayMax: 5_000,
    });

    socket.on("connect", () => {
      if (!active) return;
      connectedPhonesRef.current.clear();
      setConnectedPhones([]);
      setDesktopPhoneStatus(hasSeenConnectedPhoneRef.current ? "disconnected" : "waiting");
    });
    socket.on("connection:status", (input) => {
      if (!active) return;
      const parsed = connectionStatusSchema.safeParse(input);
      if (!parsed.success) return;
      const status = parsed.data;

      if (status.connected && status.deviceId && status.deviceName) {
        const phone = {
          deviceId: status.deviceId,
          deviceName: status.deviceName,
          connectedAt: status.connectedAt ?? status.at,
        };
        connectedPhonesRef.current.set(phone.deviceId, phone);
        hasSeenConnectedPhoneRef.current = true;
        setConnectedPhones([...connectedPhonesRef.current.values()]);
        setDesktopPhoneStatus("connected");
      } else if (!status.connected && status.deviceId) {
        connectedPhonesRef.current.delete(status.deviceId);
        const phones = [...connectedPhonesRef.current.values()];
        setConnectedPhones(phones);
        setDesktopPhoneStatus(phones.length > 0 ? "connected" : "disconnected");
      }
    });
    socket.on("disconnect", () => {
      if (active) setDesktopPhoneStatus("reconnecting");
    });
    socket.on("connect_error", () => {
      if (active) setDesktopPhoneStatus("reconnecting");
    });

    return () => {
      active = false;
      socket.close();
      connectedPhonesRef.current.clear();
    };
  }, [localPairingHost, screenState]);

  const clearPendingCommand = (result?: ExtensionCommandResult) => {
    const requestId = commandRequestRef.current ?? "command-interrupted";
    if (commandTimeoutRef.current !== null) {
      window.clearTimeout(commandTimeoutRef.current);
      commandTimeoutRef.current = null;
    }
    commandRequestRef.current = null;
    setPendingCommand(null);
    const resolve = commandResolverRef.current;
    commandResolverRef.current = null;
    resolve?.(result ?? {
      requestId,
      success: false,
      error: "The command was interrupted before the laptop confirmed it.",
    });
  };

  const sendPlaybackCommand = (
    action: ExtensionCommand["action"],
    payload: Record<string, unknown> = {},
  ): Promise<ExtensionCommandResult> => new Promise((resolve) => {
    const requestId = createRequestId();
    const failure = (error: string): ExtensionCommandResult => ({ requestId, success: false, error });
    const socket = socketRef.current;
    if (!socket?.connected) {
      const error = "Your phone is reconnecting to the laptop. Try again when it is connected.";
      setCommandError(error);
      if (action === "PLAY_VIDEO" && import.meta.env.DEV) {
        console.warn("[YT Syncer][mobile] PLAY_VIDEO was not sent: mobile socket is disconnected.", { requestId });
      }
      resolve(failure(error));
      return;
    }
    if (!extensionStatus?.connected) {
      const error = "The Chrome extension is offline. Reconnect it on the laptop and try again.";
      setCommandError(error);
      if (action === "PLAY_VIDEO" && import.meta.env.DEV) {
        console.warn("[YT Syncer][mobile] PLAY_VIDEO was not sent: extension is offline.", { requestId });
      }
      resolve(failure(error));
      return;
    }
    if (commandRequestRef.current) {
      resolve(failure("Another playback command is still waiting for a response."));
      return;
    }

    const parsedCommand = extensionCommandSchema.safeParse({
      requestId,
      timestamp: Date.now(),
      action,
      payload,
    });
    if (!parsedCommand.success) {
      const error = "This playback command is invalid. Please try again.";
      setCommandError(error);
      if (action === "PLAY_VIDEO" && import.meta.env.DEV) {
        console.error("[YT Syncer][mobile] PLAY_VIDEO payload failed shared validation.", {
          requestId,
          videoId: typeof payload.videoId === "string" ? payload.videoId : undefined,
          expected: 'payload: { videoId: an 11-character YouTube ID, tabId?: positive integer }',
          issues: parsedCommand.error.issues.map(({ code, path, message }) => ({
            code,
            path: path.length > 0 ? path.join(".") : "(root)",
            message,
          })),
        });
      }
      resolve(failure(error));
      return;
    }

    const command = parsedCommand.data;
    if (command.action === "PLAY_VIDEO" && import.meta.env.DEV) {
      console.info("[YT Syncer][mobile] Sending PLAY_VIDEO through extension:send-command.", {
        requestId: command.requestId,
        videoId: command.payload.videoId,
        socketConnected: socket.connected,
        extensionConnected: extensionStatus.connected,
      });
    }
    commandResolverRef.current = resolve;
    commandRequestRef.current = command.requestId;
    setPendingCommand(command.action);
    setCommandError("");
    commandTimeoutRef.current = window.setTimeout(() => {
      if (commandRequestRef.current !== command.requestId) {
        resolve(failure("The playback command was superseded."));
        return;
      }
      const result = failure("The YouTube tab did not respond in time. Check that it is open and try again.");
      clearPendingCommand(result);
      setCommandError(result.error ?? "");
    }, 18_000);

    socket.emit("extension:send-command", command, (result) => {
      if (commandRequestRef.current !== command.requestId) {
        resolve(failure("The playback response did not match the active command."));
        return;
      }
      const parsedResult = extensionCommandResultSchema.safeParse(result);
      if (!parsedResult.success) {
        const invalid = failure("The laptop returned an invalid command response.");
        clearPendingCommand(invalid);
        setCommandError(invalid.error ?? "");
        return;
      }
      if (command.action === "PLAY_VIDEO" && import.meta.env.DEV) {
        console.info("[YT Syncer][mobile] PLAY_VIDEO acknowledgement received.", {
          requestId: command.requestId,
          success: parsedResult.data.success,
          tabId: parsedResult.data.result?.tabId,
          error: parsedResult.data.error,
        });
      }
      clearPendingCommand(parsedResult.data);
      if (!parsedResult.data.success) {
        setCommandError(parsedResult.data.error ?? "The YouTube command could not be completed.");
        return;
      }
      setCommandError("");
      const state = parsedResult.data.result?.playbackState;
      if (state) {
        const parsedState = playbackStateSchema.safeParse(state);
        if (parsedState.success) setPlaybackState(parsedState.data);
      }
    });
  });

  const mutateQueue = (mutation: QueueMutation) => {
    const socket = socketRef.current;
    if (!socket?.connected) {
      setQueueNotice("Reconnect to your laptop to update the queue.");
      return;
    }
    const parsedMutation = queueMutationSchema.safeParse(mutation);
    if (!parsedMutation.success) {
      setQueueNotice("That queue action is invalid.");
      return;
    }
    socket.emit("queue:mutate", parsedMutation.data, (response) => {
      const parsedResponse = queueMutationResponseSchema.safeParse(response);
      if (!parsedResponse.success) {
        setQueueNotice("The laptop returned an invalid queue update.");
        return;
      }
      setQueueState(parsedResponse.data.state);
      setQueueNotice(parsedResponse.data.ok ? "" : parsedResponse.data.error ?? "The queue could not be updated.");
    });
  };

  const playTrack = async (track: MusicTrack): Promise<ExtensionCommandResult> => {
    const result = await sendPlaybackCommand("PLAY_VIDEO", { videoId: track.videoId });
    if (result.success) setSelectedTrack(track);
    return result;
  };

  const playQueueItem = async (item: QueueItem): Promise<void> => {
    if ((await playTrack(item)).success) mutateQueue({ action: "REMOVE", queueId: item.queueId });
  };

  useEffect(() => {
    let active = true;

    const showError = (error: unknown) => {
      if (!active) return;
      setErrorMessage(describeError(error));
      setScreenState("error");
    };

    const connect = (url: string, sessionToken: string, name: string, id: string, startedAt: number) => {
      const auth = socketAuthSchema.safeParse({ sessionToken });
      if (!auth.success) {
        showError(new Error("authentication_failure"));
        return;
      }

      setServerUrl(url);
      setDeviceName(name);
      setPairedAt(startedAt);
      setSessionInfo({
        sessionToken,
        serverUrl: url,
        deviceName: name,
        deviceId: id,
        pairedAt: startedAt,
      });
      setScreenState("connecting");

      let stateRequestSent = false;
      const socket: SyncSocket = io(url, {
        auth: auth.data,
        reconnection: true,
        reconnectionDelayMax: 5_000,
      });
      socketRef.current = socket;
      socket.on("connect", () => {
        if (!active) return;
        stateRequestSent = false;
        setErrorMessage("");
        setScreenState("connected");
        socket.emit("system:ping", { requestId: createRequestId() }, (response) => {
          if (response.ok && response.data) setServerInfo(response.data);
        });
      });
      socket.on("extension:connection", (status) => {
        if (!active) return;
        setExtensionStatus(status);
        if (!status.connected || stateRequestSent) return;
        const request = extensionCommandSchema.safeParse({
          requestId: createRequestId(),
          timestamp: Date.now(),
          action: "GET_STATE",
          payload: {},
        });
        if (!request.success) return;
        stateRequestSent = true;
        socket.emit("extension:send-command", request.data, (result) => {
          if (!active) return;
          const parsedResult = extensionCommandResultSchema.safeParse(result);
          const state = parsedResult.success && parsedResult.data.success
            ? parsedResult.data.result?.playbackState
            : undefined;
          if (!state) return;
          const parsedState = playbackStateSchema.safeParse(state);
          if (parsedState.success) setPlaybackState(parsedState.data);
        });
      });
      socket.on("extension:playback-state", (state) => {
        if (!active) return;
        const parsed = playbackStateSchema.safeParse(state);
        if (parsed.success) setPlaybackState(parsed.data);
      });
      socket.on("queue:state", (state) => {
        if (!active) return;
        const parsed = queueStateSchema.safeParse(state);
        if (parsed.success) setQueueState(parsed.data);
      });
      socket.on("queue:notice", (notice) => {
        if (active && typeof notice.message === "string") setQueueNotice(notice.message);
      });
      socket.on("connection:status", (status) => {
        if (!active) return;
        if (status.deviceId !== id) {
          sessionStorage.removeItem(SESSION_KEY);
          savedSessionRef.current = null;
          setSessionInfo(null);
          setExtensionStatus({ connected: false });
          socket.disconnect();
          showError(new Error("authentication_failure"));
          return;
        }
        if (status.deviceName) setDeviceName(status.deviceName);
      });
      socket.on("connect_error", (error) => {
        if (!active) return;
        if (/unauthorized/i.test(error.message)) {
          sessionStorage.removeItem(SESSION_KEY);
          savedSessionRef.current = null;
          setSessionInfo(null);
          setExtensionStatus({ connected: false });
          socket.disconnect();
          showError(new Error("authentication_failure"));
        } else {
          setExtensionStatus({ connected: false });
          setErrorMessage(describeError(new Error("server_unavailable")));
          setScreenState("connecting");
        }
      });
      socket.on("disconnect", (reason) => {
        if (!active) return;
        setExtensionStatus({ connected: false });
        if (commandRequestRef.current) {
          clearPendingCommand();
          setCommandError("Connection dropped before the command was confirmed.");
        }
        if (reason === "io server disconnect") {
          sessionStorage.removeItem(SESSION_KEY);
          savedSessionRef.current = null;
          setSessionInfo(null);
          showError(new Error("authentication_failure"));
        } else {
          setScreenState("connecting");
        }
      });
    };

    const pair = async (server: string, token: string, name: string) => {
      const request = pairRequestSchema.safeParse({ token, deviceName: name });
      if (!request.success) throw new Error("invalid_qr");

      let response: Response;
      try {
        response = await fetch(`${server}/api/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request.data),
        });
      } catch {
        throw new Error("server_unavailable");
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new Error("server_unavailable");
      }
      if (!response.ok) {
        const failure = pairingErrorResponseSchema.safeParse(body);
        throw new Error(failure.success ? failure.data.error : "server_unavailable");
      }
      const paired = pairResponseSchema.safeParse(body);
      if (!paired.success) throw new Error("server_unavailable");
      return paired.data;
    };

    const start = async () => {
      let saved: SavedSession | undefined;
      try {
        saved = readSavedSession();
      } catch {
        showError(new Error("server_unavailable"));
        return;
      }

      const query = new URLSearchParams(window.location.search);
      const requestedServer = query.get("server");
      const temporaryToken = query.get("token");

      if (requestedServer !== null || temporaryToken !== null) {
        const validServer = pairingServerUrlSchema.safeParse(requestedServer);
        if (!validServer.success || !temporaryToken) {
          showError(new Error("invalid_qr"));
          return;
        }
        const server = new URL(validServer.data).origin;
        const name = getDeviceName();
        setScreenState("pairing");
        try {
          pairingRequestRef.current ??= pair(server, temporaryToken, name);
          const paired = await pairingRequestRef.current;
          if (!active) return;
          const stored: SavedSession = {
            sessionToken: paired.sessionToken,
            serverUrl: server,
            deviceName: name,
            deviceId: paired.deviceId,
            pairedAt: Date.now(),
          };
          sessionStorage.setItem(SESSION_KEY, JSON.stringify(stored));
          savedSessionRef.current = stored;
          setExtensionStatus(null);
          setPlaybackState(null);
          setCommandError("");
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete("server");
          cleanUrl.searchParams.delete("token");
          window.history.replaceState({}, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
          connect(server, paired.sessionToken, name, paired.deviceId, stored.pairedAt);
        } catch (error) {
          showError(error);
        }
        return;
      }

      if (saved) {
        savedSessionRef.current = saved;
        connect(saved.serverUrl, saved.sessionToken, saved.deviceName, saved.deviceId, saved.pairedAt);
        return;
      }
      setScreenState("idle");
    };

    void start();
    return () => {
      active = false;
      if (commandTimeoutRef.current !== null) {
        window.clearTimeout(commandTimeoutRef.current);
        commandTimeoutRef.current = null;
      }
      commandRequestRef.current = null;
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (pairedAt === null && pairingQr === null && connectedPhones.length === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [pairedAt, pairingQr, connectedPhones.length]);

  const disconnect = async () => {
    const saved = savedSessionRef.current;
    if (!saved) return;
    clearPendingCommand();
    setScreenState("disconnecting");
    try {
      const response = await fetch(`${saved.serverUrl}/api/session/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionToken: saved.sessionToken }),
      });
      if (!response.ok) {
        setErrorMessage("Couldn't revoke this session. Reconnect to your laptop and try disconnecting again.");
        setScreenState("error");
        return;
      }
      socketRef.current?.close();
      socketRef.current = null;
      clearPendingCommand();
      sessionStorage.removeItem(SESSION_KEY);
      savedSessionRef.current = null;
      setServerUrl("");
      setDeviceName("");
      setPairedAt(null);
      setServerInfo(null);
      setExtensionStatus(null);
      setPlaybackState(null);
      setCommandError("");
      setSelectedTrack(null);
      setQueueNotice("");
      setScreenState("idle");
    } catch {
      setErrorMessage("Couldn't reach your laptop to revoke the session. Reconnect to the same Wi-Fi and try again.");
      setScreenState("error");
    }
  };

  const retry = () => {
    const saved = savedSessionRef.current;
    if (saved && socketRef.current) {
      setErrorMessage("");
      setScreenState("connecting");
      socketRef.current.connect();
      return;
    }
    const query = new URLSearchParams(window.location.search);
    if (query.has("server") && query.has("token")) {
      pairingRequestRef.current = null;
      window.location.reload();
      return;
    }
    sessionStorage.removeItem(SESSION_KEY);
    savedSessionRef.current = null;
    setSessionInfo(null);
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("server");
    cleanUrl.searchParams.delete("token");
    window.history.replaceState({}, "", `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
    pairingRequestRef.current = null;
    setExtensionStatus(null);
    setPlaybackState(null);
    setCommandError("");
    setErrorMessage("");
    setScreenState("idle");
  };

  const isConnected = screenState === "connected";
  const showRemote = savedSessionRef.current !== null
    && (screenState === "connected" || screenState === "connecting");
  const isWorking = screenState === "starting"
    || screenState === "pairing"
    || screenState === "connecting"
    || screenState === "disconnecting";
  const pairingQrSecondsRemaining = pairingQr
    ? Math.max(0, Math.ceil((pairingQr.expiresAt - now) / 1000))
    : 0;
  const pairingQrTimeRemaining = `${Math.floor(pairingQrSecondsRemaining / 60)}:${(pairingQrSecondsRemaining % 60).toString().padStart(2, "0")}`;
  const desktopPhoneStatusText: Record<DesktopPhoneStatus, string> = {
    waiting: "Waiting for your phone to connect",
    connected: "Phone connected successfully",
    disconnected: "Phone disconnected",
    reconnecting: "Reconnecting...",
  };
  const desktopPhoneIndicatorClass: Record<DesktopPhoneStatus, string> = {
    waiting: "bg-zinc-500",
    connected: "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.6)]",
    disconnected: "bg-rose-400",
    reconnecting: "animate-pulse bg-amber-400",
  };

  if (showRemote && pairedAt !== null) {
    return (
      <MusicRemote
        mobileConnected={isConnected}
        connectionMessage={errorMessage}
        serverUrl={serverUrl}
        sessionToken={sessionInfo?.sessionToken ?? ""}
        serverInfo={serverInfo}
        deviceName={deviceName}
        pairedAt={pairedAt}
        now={now}
        extensionStatus={extensionStatus}
        playbackState={playbackState}
        selectedTrack={selectedTrack}
        queueState={queueState}
        queueNotice={queueNotice}
        pendingCommand={pendingCommand}
        commandError={commandError}
        onCommand={sendPlaybackCommand}
        onPlayTrack={playTrack}
        onPlayQueueItem={playQueueItem}
        onQueueMutation={mutateQueue}
        onReconnect={retry}
        onDisconnect={() => void disconnect()}
      />
    );
  }

  return (
    <main className="min-h-dvh px-5 py-10 sm:px-8">
      <div className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-md flex-col">
        <header className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-violet-400/20 bg-violet-400/10">
            <RadioTower size={22} className="text-violet-300" />
          </div>
          <div>
            <p className="text-lg font-semibold tracking-tight text-white">YT Syncer</p>
            <p className="text-xs text-zinc-500">Your YouTube remote</p>
          </div>
          <div className="ml-auto flex items-center gap-2 rounded-full border border-white/5 bg-white/[0.03] px-3 py-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-zinc-600" />
            <span className="text-xs text-zinc-400">Private pairing</span>
          </div>
        </header>

        <section className="my-auto py-12">
          <div className="rounded-3xl border border-white/[0.07] bg-card p-6 shadow-2xl shadow-black/20 sm:p-8">
            <div className={`mb-7 flex h-16 w-16 items-center justify-center rounded-2xl ${
              screenState === "error" ? "bg-rose-400/10 text-rose-300" : "bg-violet-400/10 text-violet-300"
            }`}>
              {isWorking
                ? <LoaderCircle size={28} className="animate-spin" />
                : screenState === "error"
                  ? <WifiOff size={28} />
                  : <Smartphone size={28} />}
            </div>

            {screenState === "error" ? (
              <>
                <p className="mb-2 text-sm font-medium text-rose-300">Connection needs attention</p>
                <h1 className="text-2xl font-semibold tracking-tight text-white">Not connected</h1>
                <p className="mt-3 text-sm leading-6 text-zinc-400">{errorMessage}</p>
                <button onClick={retry} className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-violet-500 px-4 py-3 text-sm font-semibold text-white transition hover:bg-violet-400">
                  <RefreshCw size={16} />
                  {savedSessionRef.current ? "Retry connection" : "Back to pairing"}
                </button>
              </>
            ) : screenState === "idle" ? (
              <>
                <p className="mb-2 text-sm font-medium text-violet-300">Secure, local pairing</p>
                <h1 className="text-2xl font-semibold tracking-tight text-white">Connect your phone</h1>
                <p className="mt-3 text-sm leading-6 text-zinc-400">
                  {localPairingHost
                    ? "Scan this pairing QR code with your phone camera."
                    : "Start YT Syncer on your laptop, then scan its pairing QR code with your phone camera."}
                </p>
                {localPairingHost && (
                  <section
                    aria-label="Phone connection status"
                    aria-live="polite"
                    className="mt-5 rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4"
                  >
                    <div className="flex items-center gap-3">
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${desktopPhoneIndicatorClass[desktopPhoneStatus]}`} />
                      <p className="min-w-0 flex-1 text-sm font-medium text-zinc-100">
                        {desktopPhoneStatusText[desktopPhoneStatus]}
                      </p>
                      {desktopPhoneStatus === "connected" && (
                        <span className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                          Connected
                        </span>
                      )}
                    </div>
                    {desktopPhoneStatus === "connected" && connectedPhones.map((phone) => (
                      <div key={phone.deviceId} className="ml-[1.375rem] mt-3">
                        <p className="text-sm text-zinc-300">{phone.deviceName}</p>
                        <p className="mt-0.5 text-xs tabular-nums text-zinc-500">
                          Connected for {formatConnectionDuration(phone.connectedAt, now)}
                        </p>
                      </div>
                    ))}
                    {desktopPhoneStatus === "disconnected" && (
                      <button
                        type="button"
                        onClick={refreshPairingQr}
                        disabled={pairingQrLoading}
                        className="ml-[1.375rem] mt-3 inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-300 transition hover:bg-white/[0.08] disabled:opacity-50"
                      >
                        <RefreshCw size={13} />
                        Generate a fresh QR to reconnect
                      </button>
                    )}
                  </section>
                )}
                {localPairingHost && (
                  <div className="mt-6 rounded-2xl border border-white/[0.06] bg-black/20 p-4 text-center">
                    {pairingQrLoading ? (
                      <div role="status" className="flex flex-col items-center gap-3 py-8 text-sm text-zinc-400">
                        <LoaderCircle size={25} className="animate-spin text-violet-300" />
                        Generating your pairing QR code…
                      </div>
                    ) : pairingQrError ? (
                      <div role="alert">
                        <p className="text-sm leading-6 text-rose-200">{pairingQrError}</p>
                        <button
                          type="button"
                          onClick={refreshPairingQr}
                          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-400"
                        >
                          <RefreshCw size={15} />
                          Try again
                        </button>
                      </div>
                    ) : pairingQr && pairingQrSecondsRemaining > 0 ? (
                      <>
                        <div className="mx-auto w-fit rounded-xl bg-white p-2.5">
                          <img
                            src={pairingQr.qrCodeDataUrl}
                            alt="Scan this QR code to pair your phone with YT Syncer"
                            width={256}
                            height={256}
                            className="block h-64 w-64"
                          />
                        </div>
                        <p className="mt-3 text-xs text-zinc-400">Scan with your phone camera</p>
                        <p className="mt-1 text-xs tabular-nums text-zinc-500">
                          Code expires in {pairingQrTimeRemaining}
                        </p>
                      </>
                    ) : (
                      <div role="status">
                        <p className="text-sm text-amber-200">This pairing QR code has expired.</p>
                        <button
                          type="button"
                          onClick={refreshPairingQr}
                          className="mt-4 inline-flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-400"
                        >
                          <RefreshCw size={15} />
                          Generate a fresh QR code
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div className="mt-6 flex items-start gap-3 rounded-2xl border border-white/[0.06] bg-black/20 p-4">
                  <ShieldCheck size={18} className="mt-0.5 shrink-0 text-emerald-300" />
                  <p className="text-xs leading-5 text-zinc-500">
                    Pairing works only while both devices are on the same Wi-Fi. The QR code expires after two minutes.
                  </p>
                </div>
              </>
            ) : (
              <>
                <p className="mb-2 text-sm font-medium text-violet-300">
                  {screenState === "pairing"
                    ? "Pairing this device"
                    : screenState === "disconnecting"
                      ? "Disconnecting this device"
                      : "Finding your laptop"}
                </p>
                <h1 className="text-2xl font-semibold tracking-tight text-white">
                  {screenState === "pairing"
                    ? "Securing your connection…"
                    : screenState === "disconnecting"
                      ? "Revoking your session…"
                      : "Connecting securely…"}
                </h1>
                <p className="mt-3 text-sm leading-6 text-zinc-400">
                  {screenState === "pairing"
                    ? "Verifying your one-time pairing code."
                    : screenState === "disconnecting"
                      ? "Removing this browser's access to your laptop."
                      : "Your session is secured with a private device token."}
                </p>
              </>
            )}
          </div>

          <p className="mt-6 flex items-center justify-center gap-2 text-center text-xs text-zinc-600">
            <WifiOff size={13} />
            {screenState === "connecting" ? "If connection stalls, check your Wi-Fi." : "Your pairing token stays private to this browser session."}
          </p>
        </section>

        <footer className="text-center text-[11px] text-zinc-700">YT Syncer · Local network only</footer>
      </div>
    </main>
  );
}
