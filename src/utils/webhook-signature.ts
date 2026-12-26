import { createHmac, timingSafeEqual } from "node:crypto";
import { ApiError } from "./api-error";

const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/;
const INTEGER_SECONDS_REGEX = /^\d+$/;

export interface ParsedSignatureHeader {
  timestamp: number;
  signature: string;
}

export interface VerifyWebhookSignatureOptions {
  toleranceSeconds: number;
  nowSeconds?: number;
}

export function computeWebhookSignature(
  secret: string,
  timestampSeconds: number,
  rawBody: string
): string {
  return createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`, "utf8")
    .digest("hex");
}

export function generateWebhookSignatureHeader(
  rawBody: string,
  secret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000)
): string {
  const signature = computeWebhookSignature(secret, timestampSeconds, rawBody);
  return `t=${timestampSeconds},v1=${signature}`;
}

export function parseSignatureHeader(headerValue: string | undefined): ParsedSignatureHeader {
  if (!headerValue || !headerValue.trim()) {
    throw ApiError.unauthorized("Missing X-Signature header");
  }

  const parts = headerValue.split(",").map((part) => part.trim());
  let timestampStr: string | undefined;
  let signatureStr: string | undefined;

  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      throw ApiError.unauthorized("Malformed X-Signature header");
    }

    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();

    if (key === "t") {
      if (timestampStr !== undefined) {
        throw ApiError.unauthorized("Duplicate timestamp in X-Signature header");
      }
      timestampStr = value;
    } else if (key === "v1") {
      if (signatureStr !== undefined) {
        throw ApiError.unauthorized("Duplicate signature in X-Signature header");
      }
      signatureStr = value.toLowerCase();
    }
  }

  if (!timestampStr || !INTEGER_SECONDS_REGEX.test(timestampStr)) {
    throw ApiError.unauthorized("Invalid timestamp in X-Signature header");
  }

  if (!signatureStr || !HEX_SHA256_REGEX.test(signatureStr)) {
    throw ApiError.unauthorized("Invalid v1 signature format in X-Signature header");
  }

  const timestamp = Number(timestampStr);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw ApiError.unauthorized("Invalid timestamp in X-Signature header");
  }

  return {
    timestamp,
    signature: signatureStr
  };
}

export function verifyWebhookSignature(
  rawBody: string,
  headerValue: string | undefined,
  secret: string,
  options: VerifyWebhookSignatureOptions
): { timestamp: number } {
  if (!secret) {
    throw ApiError.internal("Payment webhook secret is not configured");
  }

  const parsed = parseSignatureHeader(headerValue);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (Math.abs(nowSeconds - parsed.timestamp) > options.toleranceSeconds) {
    throw ApiError.unauthorized("Webhook signature timestamp is outside tolerance window");
  }

  const expectedHex = computeWebhookSignature(secret, parsed.timestamp, rawBody);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const providedBuf = Buffer.from(parsed.signature, "hex");

  if (
    expectedBuf.length !== providedBuf.length ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    throw ApiError.unauthorized("Invalid webhook signature");
  }

  return { timestamp: parsed.timestamp };
}
