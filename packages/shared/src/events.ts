import type {
  Ack,
  ConnectionStatusPayload,
  ExtensionCommand,
  ExtensionCommandResult,
  ExtensionConfig,
  ExtensionConnectionStatus,
  ExtensionHeartbeat,
  ExtensionRegisterPayload,
  ExtensionStatusPayload,
  QueueMutation,
  QueueMutationResponse,
  QueueState,
  PlaybackState,
  ServerInfo,
} from "./types";

// Central Socket.IO contract. Later phases extend these maps.
export interface ClientToServerEvents {
  "system:ping": (payload: { requestId: string }, ack: (res: Ack<ServerInfo>) => void) => void;
  "extension:register": (
    payload: ExtensionRegisterPayload,
    ack: (res: { ok: boolean; error?: string }) => void,
  ) => void;
  "extension:status": (payload: ExtensionStatusPayload) => void;
  "extension:playback-state": (payload: PlaybackState) => void;
  "extension:command-result": (payload: ExtensionCommandResult) => void;
  "extension:heartbeat": (payload: ExtensionHeartbeat) => void;
  "extension:send-command": (
    payload: ExtensionCommand,
    ack: (res: ExtensionCommandResult) => void,
  ) => void;
  "queue:mutate": (
    payload: QueueMutation,
    ack: (res: QueueMutationResponse) => void,
  ) => void;
}

export interface ServerToClientEvents {
  "connection:status": (payload: ConnectionStatusPayload) => void;
  "extension:command": (command: ExtensionCommand) => void;
  "extension:config": (config: ExtensionConfig) => void;
  "extension:disconnect": (payload: { reason: string }) => void;
  "extension:connection": (status: ExtensionConnectionStatus) => void;
  "extension:playback-state": (state: PlaybackState) => void;
  "queue:state": (state: QueueState) => void;
  "queue:notice": (notice: { message: string }) => void;
}
