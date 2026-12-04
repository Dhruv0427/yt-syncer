import QRCode from "qrcode";

export function createPairingQrDataUrl(mobileUrl: string): Promise<string> {
  return QRCode.toDataURL(mobileUrl, {
    width: 320,
    margin: 2,
    errorCorrectionLevel: "M",
  });
}

export async function printPairingQr(mobileUrl: string): Promise<void> {
  const qr = await QRCode.toString(mobileUrl, { type: "terminal", small: true, errorCorrectionLevel: "M" });
  console.log("\n[yt-syncer] Scan this QR code with your phone camera:");
  console.log(qr);
  console.log(`[yt-syncer] Mobile URL: ${mobileUrl}\n`);
}
