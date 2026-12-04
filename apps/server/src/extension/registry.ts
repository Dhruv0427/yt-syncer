import type {
  ExtensionCommand,
  ExtensionCommandResult,
  ExtensionRegisterPayload,
  ExtensionStatusPayload,
} from "@yt-syncer/shared";

export interface ExtensionPeer {
  id: string;
  emit(event: "extension:command", command: ExtensionCommand): unknown;
}

export interface ExtensionConnection {
  peer: ExtensionPeer;
  registration: ExtensionRegisterPayload;
  connectedAt: number;
  lastHeartbeatAt: number;
  status?: ExtensionStatusPayload;
}

interface PendingCommand {
  socketId: string;
  acknowledge: (result: ExtensionCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ExtensionRegistry {
  private readonly connections = new Map<string, ExtensionConnection>();
  private readonly pendingCommands = new Map<string, PendingCommand>();

  constructor(
    private readonly commandTimeoutMs = 15_000,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.connections.size;
  }

  get(extensionId: string): ExtensionConnection | undefined {
    return this.connections.get(extensionId);
  }

  register(registration: ExtensionRegisterPayload, peer: ExtensionPeer): ExtensionConnection | undefined {
    const previous = this.connections.get(registration.extensionId);
    if (previous?.peer.id !== peer.id) this.finishPending(registration.extensionId, "Extension reconnected before completing the command.");
    this.connections.set(registration.extensionId, {
      peer,
      registration,
      connectedAt: this.now(),
      lastHeartbeatAt: this.now(),
    });
    return previous;
  }

  updateStatus(extensionId: string, socketId: string, status: ExtensionStatusPayload): boolean {
    const connection = this.connections.get(extensionId);
    if (!connection || connection.peer.id !== socketId) return false;
    connection.status = status;
    connection.lastHeartbeatAt = this.now();
    return true;
  }

  heartbeat(extensionId: string, socketId: string): boolean {
    const connection = this.connections.get(extensionId);
    if (!connection || connection.peer.id !== socketId) return false;
    connection.lastHeartbeatAt = this.now();
    return true;
  }

  unregister(extensionId: string, socketId: string): boolean {
    const connection = this.connections.get(extensionId);
    if (!connection || connection.peer.id !== socketId) return false;
    this.connections.delete(extensionId);
    this.finishPending(extensionId, "Extension disconnected before completing the command.");
    return true;
  }

  dispatch(
    extensionId: string,
    command: ExtensionCommand,
    acknowledge: (result: ExtensionCommandResult) => void,
  ): boolean {
    const connection = this.connections.get(extensionId);
    if (!connection) {
      acknowledge({ requestId: command.requestId, success: false, error: "The Chrome extension is not connected." });
      return false;
    }

    const key = `${extensionId}:${command.requestId}`;
    if (this.pendingCommands.has(key)) {
      acknowledge({ requestId: command.requestId, success: false, error: "A command with this requestId is already pending." });
      return false;
    }
    const timer = setTimeout(() => {
      this.pendingCommands.delete(key);
      acknowledge({
        requestId: command.requestId,
        success: false,
        error: "The extension did not acknowledge the command in time.",
      });
    }, this.commandTimeoutMs);
    timer.unref?.();
    this.pendingCommands.set(key, {
      socketId: connection.peer.id,
      acknowledge,
      timer,
    });
    connection.peer.emit("extension:command", command);
    return true;
  }

  completeCommand(extensionId: string, socketId: string, result: ExtensionCommandResult): boolean {
    const key = `${extensionId}:${result.requestId}`;
    const pending = this.pendingCommands.get(key);
    if (!pending || pending.socketId !== socketId) return false;
    clearTimeout(pending.timer);
    this.pendingCommands.delete(key);
    pending.acknowledge(result);
    return true;
  }

  private finishPending(extensionId: string, error: string): void {
    for (const [key, pending] of this.pendingCommands) {
      if (!key.startsWith(`${extensionId}:`)) continue;
      clearTimeout(pending.timer);
      pending.acknowledge({
        requestId: key.slice(extensionId.length + 1),
        success: false,
        error,
      });
      this.pendingCommands.delete(key);
    }
  }
}
