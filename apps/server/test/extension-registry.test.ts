import assert from "node:assert/strict";
import test from "node:test";
import { extensionCommandSchema } from "@yt-syncer/shared";
import type { ExtensionCommand, ExtensionRegisterPayload } from "@yt-syncer/shared";
import { ExtensionRegistry, type ExtensionPeer } from "../src/extension/registry.js";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const registration: ExtensionRegisterPayload = {
  extensionId,
  name: "YT Syncer Chrome Extension",
  version: "0.1.0",
};
const command: ExtensionCommand = {
  requestId: "request-1",
  action: "PLAY",
  payload: {},
  timestamp: Date.now(),
};

function createPeer(id: string, commands: ExtensionCommand[] = []): ExtensionPeer {
  return {
    id,
    emit(_event, input) {
      commands.push(input);
    },
  };
}

test("registers one extension and only its current socket can unregister it", () => {
  const registry = new ExtensionRegistry();
  const peer = createPeer("socket-1");

  assert.equal(registry.register(registration, peer), undefined);
  assert.equal(registry.size, 1);
  assert.equal(registry.get(extensionId)?.peer.id, "socket-1");
  assert.equal(registry.unregister(extensionId, "stale-socket"), false);
  assert.equal(registry.unregister(extensionId, "socket-1"), true);
  assert.equal(registry.size, 0);
});

test("routes commands and acknowledges the matching extension result", () => {
  const registry = new ExtensionRegistry();
  const sent: ExtensionCommand[] = [];
  registry.register(registration, createPeer("socket-1", sent));
  const acknowledgements: unknown[] = [];

  assert.equal(registry.dispatch(extensionId, command, (result) => acknowledgements.push(result)), true);
  assert.deepEqual(sent, [command]);
  assert.equal(registry.completeCommand(extensionId, "wrong-socket", {
    requestId: command.requestId,
    success: true,
  }), false);
  assert.equal(registry.completeCommand(extensionId, "socket-1", {
    requestId: command.requestId,
    success: true,
    result: { tabId: 7 },
  }), true);
  assert.deepEqual(acknowledgements, [{
    requestId: command.requestId,
    success: true,
    result: { tabId: 7 },
  }]);
});

test("validates and forwards selected-video commands through the existing extension channel", () => {
  const mobileCommand = {
    requestId: "play-video-1",
    timestamp: Date.now(),
    action: "PLAY_VIDEO",
    payload: { videoId: "cYPJaHT5f3E" },
  } as const;
  const parsed = extensionCommandSchema.safeParse(mobileCommand);
  assert.equal(parsed.success, true);
  if (!parsed.success) return;

  const registry = new ExtensionRegistry();
  const sent: ExtensionCommand[] = [];
  registry.register(registration, createPeer("socket-video", sent));
  assert.equal(registry.dispatch(extensionId, parsed.data, () => undefined), true);
  assert.deepEqual(sent, [parsed.data]);
  assert.deepEqual(sent[0], mobileCommand);
});

test("requires PLAY_VIDEO videoId at the top level of payload", () => {
  const parsed = extensionCommandSchema.safeParse({
    requestId: "play-video-2",
    timestamp: Date.now(),
    action: "PLAY_VIDEO",
    payload: { track: { videoId: "cYPJaHT5f3E" } },
  });
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    assert.ok(parsed.error.issues.some((issue) => issue.path.join(".") === "payload.videoId"));
  }
});

test("fails pending commands when the extension disconnects and rejects missing extensions", () => {
  const registry = new ExtensionRegistry();
  const peer = createPeer("socket-1");
  registry.register(registration, peer);
  const acknowledgements: unknown[] = [];

  registry.dispatch(extensionId, command, (result) => acknowledgements.push(result));
  assert.equal(registry.unregister(extensionId, peer.id), true);
  assert.equal(acknowledgements.length, 1);
  assert.deepEqual(acknowledgements[0], {
    requestId: command.requestId,
    success: false,
    error: "Extension disconnected before completing the command.",
  });

  registry.dispatch(extensionId, command, (result) => acknowledgements.push(result));
  assert.deepEqual(acknowledgements[1], {
    requestId: command.requestId,
    success: false,
    error: "The Chrome extension is not connected.",
  });
});
