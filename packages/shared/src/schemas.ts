import { z } from "zod";

export const requestIdSchema = z.string().min(8).max(64);
export const pingPayloadSchema = z.object({ requestId: requestIdSchema });
// YouTube video IDs are exactly 11 chars of [A-Za-z0-9_-]
export const videoIdSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/);

export const pairRequestSchema = z.object({
  token: z.string().min(20).max(256),
  deviceName: z.string().trim().min(1).max(80),
});

export const sessionRevokeRequestSchema = z.object({
  sessionToken: z.string().min(32).max(256),
});

export const socketAuthSchema = z.object({
  sessionToken: z.string().min(32).max(256),
}).strict();

export const chromeExtensionIdSchema = z.string().regex(/^[a-p]{32}$/);

export const extensionSocketAuthSchema = z.object({
  clientType: z.literal("extension"),
  extensionId: chromeExtensionIdSchema,
  sessionToken: z.string().min(32).max(256),
}).strict();

export const extensionSessionRequestSchema = z.object({
  extensionId: chromeExtensionIdSchema,
  extensionName: z.string().trim().min(1).max(100),
}).strict();

export const extensionSessionResponseSchema = z.object({
  ok: z.literal(true),
  sessionToken: z.string().min(32).max(256),
  expiresAt: z.number().int().positive(),
});

export const extensionRevokeRequestSchema = z.object({
  extensionId: chromeExtensionIdSchema,
  sessionToken: z.string().min(32).max(256),
}).strict();

export const extensionAuthorizeRequestSchema = z.object({}).strict();

const tabIdSchema = z.number().int().positive();
const tabCommandPayloadSchema = z.object({ tabId: tabIdSchema.optional() }).strict();
const commandBase = { requestId: requestIdSchema, timestamp: z.number().finite().nonnegative() };
const musicTrackSchema = z.object({
  videoId: videoIdSchema,
  title: z.string().trim().min(1).max(500),
  channelName: z.string().trim().min(1).max(200),
  thumbnailUrl: z.string().url().max(2048),
  durationSeconds: z.number().finite().nonnegative().nullable(),
}).strict();

export const extensionCommandSchema = z.discriminatedUnion("action", [
  z.object({
    ...commandBase,
    action: z.literal("PLAY_VIDEO"),
    payload: tabCommandPayloadSchema.extend({ videoId: videoIdSchema }).strict(),
  }).strict(),
  z.object({ ...commandBase, action: z.literal("PLAY"), payload: tabCommandPayloadSchema }).strict(),
  z.object({ ...commandBase, action: z.literal("PAUSE"), payload: tabCommandPayloadSchema }).strict(),
  z.object({ ...commandBase, action: z.literal("TOGGLE"), payload: tabCommandPayloadSchema }).strict(),
  z.object({ ...commandBase, action: z.literal("NEXT"), payload: tabCommandPayloadSchema }).strict(),
  z.object({ ...commandBase, action: z.literal("PREVIOUS"), payload: tabCommandPayloadSchema }).strict(),
  z.object({ ...commandBase, action: z.literal("GET_STATE"), payload: tabCommandPayloadSchema }).strict(),
  z.object({
    ...commandBase,
    action: z.literal("SEEK"),
    payload: tabCommandPayloadSchema.extend({ seconds: z.number().finite().min(0) }).strict(),
  }).strict(),
  z.object({
    ...commandBase,
    action: z.literal("VOLUME"),
    payload: tabCommandPayloadSchema.extend({
      volume: z.number().finite().min(0).max(1),
      muted: z.boolean().optional(),
    }).strict(),
  }).strict(),
]);

export const youtubeSearchRequestSchema = z.object({
  query: z.string().trim().min(2).max(150),
  pageToken: z.string().min(1).max(2048).optional(),
}).strict();

export const youtubeSearchPageSchema = z.object({
  items: z.array(musicTrackSchema).max(25),
  nextPageToken: z.string().min(1).max(2048).optional(),
}).strict();
export const youtubeSearchResponseSchema = youtubeSearchPageSchema.extend({
  ok: z.literal(true),
}).strict();
export const apiErrorResponseSchema = z.object({
  ok: z.literal(false),
  error: z.string().min(1).max(80),
  message: z.string().min(1).max(300),
}).strict();

export const queueMutationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ADD"), track: musicTrackSchema }).strict(),
  z.object({ action: z.literal("PLAY_NEXT"), track: musicTrackSchema }).strict(),
  z.object({ action: z.literal("REMOVE"), queueId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("CLEAR") }).strict(),
]);

export const queueItemSchema = musicTrackSchema.extend({
  queueId: z.string().uuid(),
  addedAt: z.number().int().nonnegative(),
}).strict();

export const queueStateSchema = z.object({
  items: z.array(queueItemSchema).max(500),
  updatedAt: z.number().int().nonnegative(),
}).strict();
export const queueMutationResponseSchema = z.object({
  ok: z.boolean(),
  state: queueStateSchema,
  error: z.string().min(1).max(300).optional(),
}).strict();

export const extensionRegisterSchema = z.object({
  extensionId: chromeExtensionIdSchema,
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(30),
}).strict();

export const youtubeTabSummarySchema = z.object({
  tabId: tabIdSchema,
  url: z.string().url().max(2048),
  title: z.string().max(500),
  active: z.boolean(),
}).strict();

export const extensionStatusSchema = z.object({
  tabs: z.array(youtubeTabSummarySchema).max(100),
  activeTabId: tabIdSchema.optional(),
  at: z.number().finite().nonnegative(),
}).strict();

export const connectionStatusSchema = z.object({
  connected: z.boolean(),
  at: z.number().finite().nonnegative(),
  deviceId: z.string().uuid().optional(),
  deviceName: z.string().trim().min(1).max(80).optional(),
  connectedAt: z.number().finite().nonnegative().optional(),
}).strict();

export const playbackSnapshotSchema = z.object({
  videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).nullable(),
  title: z.string().max(500),
  currentTime: z.number().finite().nonnegative(),
  duration: z.number().finite().nonnegative().nullable(),
  volume: z.number().finite().min(0).max(1),
  paused: z.boolean(),
  muted: z.boolean(),
  playbackRate: z.number().finite().positive().max(16),
  url: z.string().url().max(2048),
  ended: z.boolean().optional(),
}).strict();

export const playbackStateSchema = playbackSnapshotSchema.extend({ tabId: tabIdSchema }).strict();

export const extensionCommandResultSchema = z.object({
  requestId: requestIdSchema,
  success: z.boolean(),
  error: z.string().min(1).max(200).optional(),
  result: z.object({
    tabId: tabIdSchema,
    message: z.string().max(200).optional(),
    playbackState: playbackStateSchema.optional(),
  }).strict().optional(),
}).strict().superRefine((result, context) => {
  if (!result.success && !result.error) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Failed commands must include an error." });
  }
});

export const extensionHeartbeatSchema = z.object({
  at: z.number().finite().nonnegative(),
}).strict();

export const extensionConfigSchema = z.object({
  heartbeatIntervalMs: z.number().int().positive(),
  commandTimeoutMs: z.number().int().positive(),
}).strict();

export const extensionUiStatusSchema = z.object({
  type: z.literal("YT_SYNCER_STATUS"),
  state: z.enum(["starting", "connecting", "connected", "offline", "unauthorized", "revoked"]),
  message: z.string().optional(),
  extensionId: chromeExtensionIdSchema.optional(),
  tabCount: z.number().int().nonnegative().optional(),
  activeTabId: tabIdSchema.optional(),
}).strict();

export const pairingLinkRequestSchema = z.object({});

export const privateIpv4Schema = z.string().ip({ version: "v4" }).refine((address) => {
  const [first, second] = address.split(".").map(Number);
  return first === 10
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}, "Expected a private IPv4 address");

export const pairResponseSchema = z.object({
  ok: z.literal(true),
  sessionToken: z.string().min(32).max(256),
  deviceId: z.string().uuid(),
});

export const pairingErrorResponseSchema = z.object({
  ok: z.literal(false),
  error: z.enum(["invalid_token", "expired_token", "used_token", "rate_limited", "invalid_request"]),
  message: z.string().min(1).max(200),
});

export const pairingLinkResponseSchema = z.object({
  ok: z.literal(true),
  mobileUrl: z.string().url(),
  qrCodeDataUrl: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/),
  expiresAt: z.number().int().positive(),
}).strict();

export const pairingLinkErrorResponseSchema = z.object({
  ok: z.literal(false),
  message: z.string().min(1).max(200),
}).strict();

export const pairingServerUrlSchema = z.string().url().refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:")
      && !url.username
      && !url.password
      && !url.search
      && !url.hash
      && (url.pathname === "/" || url.pathname === "")
      && privateIpv4Schema.safeParse(url.hostname).success;
  } catch {
    return false;
  }
}, "Expected an HTTP(S) server origin with a private IPv4 address");
