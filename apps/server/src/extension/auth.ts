import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { extensionSocketAuthSchema } from "@yt-syncer/shared";
import type { ExtensionSession } from "@yt-syncer/shared";

type SessionResult =
  | { ok: true; sessionToken: string; session: ExtensionSession }
  | { ok: false; error: "not_configured" | "not_authorized" | "revoked" };

const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest();

export class ExtensionAuthManager {
  private readonly sessions = new Map<string, ExtensionSession>();
  private revoked = false;

  constructor(
    readonly authorizedExtensionId: string | undefined,
    private readonly sessionTtlMs = 12 * 60 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  get origin(): string | undefined {
    return this.authorizedExtensionId
      ? `chrome-extension://${this.authorizedExtensionId}`
      : undefined;
  }

  isAllowedOrigin(origin: string | undefined): boolean {
    return origin !== undefined && origin === this.origin;
  }

  createSession(extensionId: string): SessionResult {
    if (!this.authorizedExtensionId) return { ok: false, error: "not_configured" };
    if (extensionId !== this.authorizedExtensionId) return { ok: false, error: "not_authorized" };
    if (this.revoked) return { ok: false, error: "revoked" };

    this.sessions.clear();
    const sessionToken = randomBytes(32).toString("base64url");
    const now = this.now();
    const session: ExtensionSession = {
      extensionId,
      createdAt: now,
      expiresAt: now + this.sessionTtlMs,
    };
    this.sessions.set(hashToken(sessionToken).toString("hex"), session);
    return { ok: true, sessionToken, session };
  }

  authenticate(extensionId: string, sessionToken: string): ExtensionSession | undefined {
    if (extensionId !== this.authorizedExtensionId || this.revoked) return undefined;
    const candidate = hashToken(sessionToken);
    for (const [key, session] of this.sessions) {
      if (!timingSafeEqual(Buffer.from(key, "hex"), candidate)) continue;
      if (this.now() >= session.expiresAt) {
        this.sessions.delete(key);
        return undefined;
      }
      return session;
    }
    return undefined;
  }

  authenticateSocket(auth: unknown, origin: string | undefined): ExtensionSession | undefined {
    const parsed = extensionSocketAuthSchema.safeParse(auth);
    if (!parsed.success || !this.isAllowedOrigin(origin)
      || origin !== `chrome-extension://${parsed.data.extensionId}`) return undefined;
    return this.authenticate(parsed.data.extensionId, parsed.data.sessionToken);
  }

  revoke(extensionId: string, sessionToken: string): boolean {
    const session = this.authenticate(extensionId, sessionToken);
    if (!session) return false;
    this.sessions.clear();
    this.revoked = true;
    return true;
  }

  authorizeConfiguredExtension(): boolean {
    if (!this.authorizedExtensionId) return false;
    this.sessions.clear();
    this.revoked = false;
    return true;
  }
}
