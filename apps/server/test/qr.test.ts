import assert from "node:assert/strict";
import test from "node:test";
import { pairingLinkResponseSchema } from "@yt-syncer/shared";
import { createPairingQrDataUrl } from "../src/pairing/qr.js";

test("generates a PNG QR data URL for the LAN pairing link response", async () => {
  const mobileUrl = "http://192.168.1.25:5173/?server=http%3A%2F%2F192.168.1.25%3A3000&token=temporary-token";
  const qrCodeDataUrl = await createPairingQrDataUrl(mobileUrl);

  assert.match(qrCodeDataUrl, /^data:image\/png;base64,/);
  const image = Buffer.from(qrCodeDataUrl.slice("data:image/png;base64,".length), "base64");
  assert.deepEqual(image.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const response = pairingLinkResponseSchema.safeParse({
    ok: true,
    mobileUrl,
    qrCodeDataUrl,
    expiresAt: Date.now() + 120_000,
  });
  assert.equal(response.success, true);
});
