export interface ServerInfo {
  name: string;
  version: string;
  uptimeSec: number;
}

export interface Ack<T = undefined> {
  ok: boolean;
  requestId: string;
  data?: T;
  error?: string;
}

export interface PairRequest {
  token: string;
  deviceName: string;
}

export interface PairResponse {
  ok: true;
  sessionToken: string;
  deviceId: string;
}

export interface PairingErrorResponse {
  ok: false;
  error: "invalid_token" | "expired_token" | "used_token" | "rate_limited" | "invalid_request";
  message: string;
}

export interface SessionRevokeRequest {
  sessionToken: string;
}

export interface SessionMetadata {
  deviceId: string;
  deviceName: string;
  createdAt: number;
  expiresAt: number;
}

export interface PairingLinkResponse {
  ok: true;
  mobileUrl: string;
  qrCodeDataUrl: string;
  expiresAt: number;
}

export interface ExtensionSession {
  extensionId: string;
  createdAt: number;
  expiresAt: number;
}

export interface ExtensionSessionResponse {
  ok: true;
  sessionToken: string;
  expiresAt: number;
}

export interface ExtensionRegisterPayload {
  extensionId: string;
  name: string;
  version: string;
}

export interface YouTubeTabSummary {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
}

export interface ExtensionStatusPayload {
  tabs: YouTubeTabSummary[];
  activeTabId?: number;
  at: number;
}

export interface PlaybackSnapshot {
  videoId: string | null;
  title: string;
  currentTime: number;
  duration: number | null;
  volume: number;
  paused: boolean;
  muted: boolean;
  playbackRate: number;
  url: string;
  ended?: boolean;
}

export interface PlaybackState extends PlaybackSnapshot {
  tabId: number;
}

export interface TabCommandPayload {
  tabId?: number;
}

export type ExtensionCommand =
  | { requestId: string; timestamp: number; action: "PLAY_VIDEO"; payload: TabCommandPayload & { videoId: string } }
  | { requestId: string; timestamp: number; action: "PLAY"; payload: TabCommandPayload }
  | { requestId: string; timestamp: number; action: "PAUSE"; payload: TabCommandPayload }
  | { requestId: string; timestamp: number; action: "TOGGLE"; payload: TabCommandPayload }
  | { requestId: string; timestamp: number; action: "NEXT"; payload: TabCommandPayload }
  | { requestId: string; timestamp: number; action: "PREVIOUS"; payload: TabCommandPayload }
  | { requestId: string; timestamp: number; action: "GET_STATE"; payload: TabCommandPayload }
  | { requestId: string; timestamp: number; action: "SEEK"; payload: TabCommandPayload & { seconds: number } }
  | { requestId: string; timestamp: number; action: "VOLUME"; payload: TabCommandPayload & { volume: number; muted?: boolean } };

export interface MusicTrack {
  videoId: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  durationSeconds: number | null;
}

export interface YouTubeSearchPage {
  items: MusicTrack[];
  nextPageToken?: string;
}

export type QueueMutation =
  | { action: "ADD"; track: MusicTrack }
  | { action: "PLAY_NEXT"; track: MusicTrack }
  | { action: "REMOVE"; queueId: string }
  | { action: "CLEAR" };

export interface QueueItem extends MusicTrack {
  queueId: string;
  addedAt: number;
}

export interface QueueState {
  items: QueueItem[];
  updatedAt: number;
}

export interface QueueMutationResponse {
  ok: boolean;
  state: QueueState;
  error?: string;
}

export interface ExtensionCommandResultData {
  tabId: number;
  message?: string;
  playbackState?: PlaybackState;
}

export interface ExtensionCommandResult {
  requestId: string;
  success: boolean;
  error?: string;
  result?: ExtensionCommandResultData;
}

export interface ExtensionConnectionStatus {
  connected: boolean;
  extensionId?: string;
  connectedAt?: number;
  lastHeartbeatAt?: number;
  tabCount?: number;
  activeTabId?: number;
}

export interface ConnectionStatusPayload {
  connected: boolean;
  at: number;
  deviceId?: string;
  deviceName?: string;
  connectedAt?: number;
}

export interface ExtensionConfig {
  heartbeatIntervalMs: number;
  commandTimeoutMs: number;
}

export interface ExtensionHeartbeat {
  at: number;
}

export interface ExtensionSocketAuth {
  clientType: "extension";
  extensionId: string;
  sessionToken: string;
}
