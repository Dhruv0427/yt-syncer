import assert from "node:assert/strict";
import test from "node:test";
import { ExtensionAuthManager } from "../src/extension/auth.js";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";

test("only the configured extension origin and identity can obtain a session", () => {
  const manager = new ExtensionAuthManager(extensionId);
  assert.equal(manager.isAllowedOrigin(`chrome-extension://${extensionId}`), true);
  assert.equal(manager.isAllowedOrigin("https://example.com"), false);
  assert.equal(manager.createSession("ponmlkjihgfedcbaponmlkjihgfedcba").ok, false);

  const result = manager.createSession(extensionId);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(manager.authenticate(extensionId, result.sessionToken)?.extensionId, extensionId);
  assert.equal(manager.authenticate("ponmlkjihgfedcbaponmlkjihgfedcba", result.sessionToken), undefined);
  assert.equal(manager.authenticate(extensionId, "invalid-extension-token"), undefined);
});

test("revokes extension sessions until the host reauthorizes", () => {
  const manager = new ExtensionAuthManager(extensionId);
  const result = manager.createSession(extensionId);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(manager.revoke(extensionId, result.sessionToken), true);
  assert.equal(manager.authenticate(extensionId, result.sessionToken), undefined);
  assert.deepEqual(manager.createSession(extensionId), { ok: false, error: "revoked" });
  assert.equal(manager.authorizeConfiguredExtension(), true);
  assert.equal(manager.createSession(extensionId).ok, true);
});

test("expires extension sessions", () => {
  let now = 100_000;
  const manager = new ExtensionAuthManager(extensionId, 500, () => now);
  const result = manager.createSession(extensionId);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  now += 500;
  assert.equal(manager.authenticate(extensionId, result.sessionToken), undefined);
});
