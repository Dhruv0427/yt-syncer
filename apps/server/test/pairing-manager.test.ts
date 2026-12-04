import assert from "node:assert/strict";
import test from "node:test";
import { pairingServerUrlSchema } from "@yt-syncer/shared";
import { PairingManager } from "../src/pairing/manager.js";

test("rejects unknown and expired pairing tokens", () => {
  let now = 1_000;
  const manager = new PairingManager(2_000, 10_000, () => now);
  const issued = manager.createPairingToken();

  assert.deepEqual(manager.pair("not-a-valid-token-value-123456", "Phone"), {
    ok: false,
    error: "invalid_token",
  });
  now += 2_000;
  assert.deepEqual(manager.pair(issued.token, "Phone"), {
    ok: false,
    error: "expired_token",
  });
});

test("consumes a pairing token once and authenticates then revokes its session", () => {
  const manager = new PairingManager();
  const issued = manager.createPairingToken();
  const firstPair = manager.pair(issued.token, "Android phone");

  assert.equal(firstPair.ok, true);
  if (!firstPair.ok) return;
  assert.equal(manager.authenticate(firstPair.response.sessionToken)?.deviceId, firstPair.response.deviceId);
  assert.deepEqual(manager.pair(issued.token, "Second device"), {
    ok: false,
    error: "used_token",
  });
  assert.equal(manager.revokeSession(firstPair.response.sessionToken), true);
  assert.equal(manager.authenticate(firstPair.response.sessionToken), undefined);
  assert.equal(manager.revokeSession(firstPair.response.sessionToken), false);
});

test("only one of multiple pairing attempts can consume a token", () => {
  const manager = new PairingManager();
  const issued = manager.createPairingToken();
  const results = Array.from({ length: 8 }, (_, index) => manager.pair(issued.token, `Phone ${index}`));

  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.filter((result) => !result.ok && result.error === "used_token").length, 7);
});

test("replacing the active pairing code invalidates the previous code", () => {
  const manager = new PairingManager();
  const previous = manager.createPairingToken();
  const current = manager.createPairingToken();

  assert.deepEqual(manager.pair(previous.token, "Phone"), {
    ok: false,
    error: "invalid_token",
  });
  assert.equal(manager.pair(current.token, "Phone").ok, true);
});

test("expires authenticated sessions", () => {
  let now = 50_000;
  const manager = new PairingManager(2_000, 1_000, () => now);
  const issued = manager.createPairingToken();
  const paired = manager.pair(issued.token, "Phone");

  assert.equal(paired.ok, true);
  if (!paired.ok) return;
  now += 1_000;
  assert.equal(manager.authenticate(paired.response.sessionToken), undefined);
});

test("accepts only private IPv4 pairing server origins", () => {
  assert.equal(pairingServerUrlSchema.safeParse("http://192.168.1.25:3000").success, true);
  assert.equal(pairingServerUrlSchema.safeParse("http://8.8.8.8:3000").success, false);
  assert.equal(pairingServerUrlSchema.safeParse("https://user:pass@192.168.1.25:3000").success, false);
});
