import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PairResponse, SessionMetadata } from "@yt-syncer/shared";

type PairingStatus = "active" | "used" | "revoked";

interface PairingRecord {
  expiresAt: number;
  retainUntil: number;
  status: PairingStatus;
}

export type PairingResult =
  | { ok: true; response: PairResponse; session: SessionMetadata }
  | { ok: false; error: "invalid_token" | "expired_token" | "used_token" };

const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest();

function findHashKey<T>(records: Map<string, T>, token: string): string | undefined {
  const candidate = hashToken(token);
  for (const key of records.keys()) {
    if (timingSafeEqual(Buffer.from(key, "hex"), candidate)) return key;
  }
  return undefined;
}

export class PairingManager {
  private readonly pairingTokens = new Map<string, PairingRecord>();
  private readonly sessions = new Map<string, SessionMetadata>();
  private activePairingKey: string | undefined;

  constructor(
    private readonly pairingTtlMs = 2 * 60 * 1000,
    private readonly sessionTtlMs = 12 * 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  createPairingToken(): { token: string; expiresAt: number } {
    const now = this.now();
    this.prunePairingTokens(now);
    if (this.activePairingKey) {
      const current = this.pairingTokens.get(this.activePairingKey);
      if (current?.status === "active") current.status = "revoked";
    }

    const token = randomBytes(32).toString("base64url");
    const key = hashToken(token).toString("hex");
    const expiresAt = now + this.pairingTtlMs;
    this.pairingTokens.set(key, {
      expiresAt,
      retainUntil: expiresAt + 10 * 60 * 1000,
      status: "active",
    });
    this.activePairingKey = key;
    return { token, expiresAt };
  }

  pair(token: string, deviceName: string): PairingResult {
    const now = this.now();
    this.prunePairingTokens(now);
    const key = findHashKey(this.pairingTokens, token);
    if (!key) return { ok: false, error: "invalid_token" };

    const pairing = this.pairingTokens.get(key);
    if (!pairing || pairing.status === "revoked") return { ok: false, error: "invalid_token" };
    if (now >= pairing.expiresAt) {
      pairing.status = "revoked";
      return { ok: false, error: "expired_token" };
    }
    if (pairing.status === "used") return { ok: false, error: "used_token" };

    pairing.status = "used";
    const sessionToken = randomBytes(32).toString("base64url");
    const session: SessionMetadata = {
      deviceId: randomUUID(),
      deviceName,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
    };
    this.sessions.set(hashToken(sessionToken).toString("hex"), session);
    return {
      ok: true,
      response: { ok: true, sessionToken, deviceId: session.deviceId },
      session,
    };
  }

  authenticate(sessionToken: string): SessionMetadata | undefined {
    const now = this.now();
    const key = findHashKey(this.sessions, sessionToken);
    if (!key) return undefined;
    const session = this.sessions.get(key);
    if (!session || now >= session.expiresAt) {
      this.sessions.delete(key);
      return undefined;
    }
    return session;
  }

  revokeSession(sessionToken: string): boolean {
    const key = findHashKey(this.sessions, sessionToken);
    if (!key) return false;
    this.sessions.delete(key);
    return true;
  }

  private prunePairingTokens(now: number): void {
    for (const [key, record] of this.pairingTokens) {
      if (now >= record.retainUntil) {
        this.pairingTokens.delete(key);
        if (this.activePairingKey === key) this.activePairingKey = undefined;
      }
    }
  }
}
