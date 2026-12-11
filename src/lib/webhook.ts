import crypto from "crypto";

if (typeof window !== "undefined") {
  throw new Error("webhook.ts must only be imported on the server.");
}

const MAX_TIMESTAMP_DRIFT_SECONDS = 300; // 5 minutes replay window

export function verifyWebhookSignature({
  rawBody,
  signatureHeader,
  timestampHeader,
}: {
  rawBody: string;
  signatureHeader: string | null;
  timestampHeader: string | null;
}): { valid: boolean; reason?: string } {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret || secret.length < 16) {
    return { valid: false, reason: "Webhook secret is not configured." };
  }
  if (!signatureHeader || !timestampHeader) {
    return { valid: false, reason: "Missing signature or timestamp header." };
  }

  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts)) {
    return { valid: false, reason: "Invalid timestamp." };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > MAX_TIMESTAMP_DRIFT_SECONDS) {
    return { valid: false, reason: "Webhook timestamp expired." };
  }

  const normalizedSig = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice(7).trim()
    : signatureHeader.trim();

  if (!/^[a-f0-9]{64}$/i.test(normalizedSig)) {
    return { valid: false, reason: "Malformed signature." };
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest("hex");

  const sigBuf = Buffer.from(normalizedSig, "hex");
  const expectedBuf = Buffer.from(expected, "hex");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: "Invalid webhook signature." };
  }

  return { valid: true };
}
