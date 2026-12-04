import assert from "node:assert/strict";
import test from "node:test";
import {
  canReuseContentController,
  createContentLifecycle,
  createSafeRuntimeMessenger,
  type RuntimeMessagingPort,
} from "../src/content/runtime-lifecycle.js";

function createRuntime(overrides: Partial<RuntimeMessagingPort> = {}): RuntimeMessagingPort {
  const runtime: RuntimeMessagingPort = {
    id: overrides.id ?? "extension-id",
    sendMessage: overrides.sendMessage ?? (() => undefined),
  };
  const lastError = Object.getOwnPropertyDescriptor(overrides, "lastError");
  if (lastError) Object.defineProperty(runtime, "lastError", lastError);
  return runtime;
}

test("synchronous context invalidation disposes resources and prevents later reports", () => {
  let sendCount = 0;
  const cleanupCalls = [0, 0, 0];
  const lifecycle = createContentLifecycle((error) => {
    throw error;
  });
  const runtime = createRuntime({
    sendMessage() {
      sendCount += 1;
      throw new Error("Extension context invalidated.");
    },
  });
  const messenger = createSafeRuntimeMessenger(runtime, () => lifecycle.dispose(), (error) => {
    throw error;
  });
  cleanupCalls.forEach((_, index) => {
    lifecycle.addCleanup(() => {
      cleanupCalls[index] += 1;
    });
  });

  assert.equal(messenger.sendMessage({ type: "playback-state" }), false);
  assert.equal(lifecycle.isActive(), false);
  assert.equal(messenger.sendMessage({ type: "playback-state" }), false);
  assert.equal(sendCount, 1);
  assert.deepEqual(cleanupCalls, [1, 1, 1]);
});

test("lastError invalidation stops the content lifecycle", () => {
  let responseCallback: ((response: unknown) => void) | undefined;
  let lastError: { message?: string } | undefined;
  const lifecycle = createContentLifecycle(() => undefined);
  const runtime = createRuntime({
    get lastError() {
      return lastError;
    },
    sendMessage(_message, callback) {
      responseCallback = callback;
    },
  });
  const messenger = createSafeRuntimeMessenger(runtime, () => lifecycle.dispose(), (error) => {
    throw error;
  });

  assert.equal(messenger.sendMessage({ type: "playback-state" }), true);
  lastError = { message: "Extension context invalidated." };
  responseCallback?.(undefined);
  assert.equal(lifecycle.isActive(), false);
  assert.equal(messenger.sendMessage({ type: "playback-state" }), false);
});

test("reports unrelated runtime errors without disabling healthy messaging", () => {
  let responseCallback: ((response: unknown) => void) | undefined;
  let lastError: { message?: string } | undefined;
  const errors: unknown[] = [];
  const lifecycle = createContentLifecycle(() => undefined);
  const runtime = createRuntime({
    get lastError() {
      return lastError;
    },
    sendMessage(_message, callback) {
      responseCallback = callback;
    },
  });
  const messenger = createSafeRuntimeMessenger(runtime, () => lifecycle.dispose(), (error) => errors.push(error));

  messenger.sendMessage({ type: "playback-state" });
  lastError = { message: "Could not establish connection. Receiving end does not exist." };
  responseCallback?.(undefined);
  assert.equal(lifecycle.isActive(), true);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /Receiving end does not exist/);
});

test("does not reuse a content controller after its runtime context is lost", () => {
  const controller = {
    extensionId: "extension-id",
    isActive: () => true,
    hasRuntimeContext: () => true,
    dispose: () => undefined,
  };

  assert.equal(canReuseContentController(controller, "extension-id"), true);
  assert.equal(canReuseContentController({
    ...controller,
    hasRuntimeContext: () => false,
  }, "extension-id"), false);
  assert.equal(canReuseContentController(true, "extension-id"), false);
});
