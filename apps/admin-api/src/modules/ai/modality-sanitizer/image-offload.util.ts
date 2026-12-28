import { createHash } from "node:crypto";
import type { MultimodalMessage, MultimodalPart } from "../ai.service";

export const DEFAULT_KEEP_RECENT_IMAGES = 2;
export const MIN_KEEP_RECENT_IMAGES = 0;
export const MAX_KEEP_RECENT_IMAGES = 50;

/** Low-detail vision tokenization floor (e.g. OpenAI `detail: "low"`). */
export const LOW_DETAIL_VISION_TOKENS = 85;
/** Per-512px tile cost in standard high-detail vision accounting. */
const HIGH_DETAIL_TILE_TOKENS = 170;
/** Default high-detail estimate for opaque HTTP/HTTPS image URLs (1024x1024 = 4 tiles). */
export const DEFAULT_URL_VISION_TOKENS =
  LOW_DETAIL_VISION_TOKENS + 4 * HIGH_DETAIL_TILE_TOKENS; // 765
/** Upper bound per single image to prevent distorted estimates on huge headers. */
const MAX_SINGLE_IMAGE_VISION_TOKENS = 2_890;

const HISTORICAL_IMAGE_TOMBSTONE_PREFIX = "[Historical image offloaded (~";
const DATA_URI_BASE64_RE = /^data:image\/([a-z0-9.+-]+);base64,([\s\S]*)$/i;

export interface OffloadHistoricalImagesOptions {
  /** Number of most recent visual attachments to preserve intact (default 2). */
  keepRecentImages?: number;
}

export interface OffloadedImageRef {
  messageIndex: number;
  partIndex: number;
  ref: string;
  estimatedTokensSaved: number;
}

export interface OffloadHistoricalImagesResult {
  messages: MultimodalMessage[];
  offloadedCount: number;
  keptCount: number;
  estimatedVisionTokensSaved: number;
  offloadedRefs: OffloadedImageRef[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function deepCloneMessage(msg: MultimodalMessage): MultimodalMessage {
  const cloned: MultimodalMessage = {
    role: msg.role,
    content:
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map((part) => clonePart(part))
          : "",
  };
  if (msg.tool_call_id !== undefined) {
    cloned.tool_call_id = msg.tool_call_id;
  }
  if (Array.isArray(msg.tool_calls)) {
    cloned.tool_calls = msg.tool_calls.map((call) => {
      if (!call || typeof call !== "object") return call;
      return {
        ...call,
        ...(call.function && typeof call.function === "object"
          ? {
              function: {
                name: call.function.name,
                arguments: call.function.arguments,
              },
            }
          : {}),
      };
    });
  }
  return cloned;
}

function clonePart(part: MultimodalPart): MultimodalPart {
  if (!isPlainRecord(part)) return part;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(part)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    const val = (part as Record<string, unknown>)[key];
    copy[key] = isPlainRecord(val)
      ? { ...val }
      : Array.isArray(val)
        ? [...val]
        : val;
  }
  return copy as unknown as MultimodalPart;
}

function isImageContentPart(part: unknown): part is Record<string, unknown> {
  if (!isPlainRecord(part) || typeof part.type !== "string") return false;
  return (
    part.type === "image_url" ||
    part.type === "input_image" ||
    part.type === "image"
  );
}

function extractImageSourcePayload(part: Record<string, unknown>): {
  rawPayload: string;
  detail: string | null;
} {
  if (part.type === "image_url" || part.type === "input_image") {
    const img = part.image_url;
    if (typeof img === "string") {
      return { rawPayload: img, detail: null };
    }
    if (isPlainRecord(img)) {
      const url = typeof img.url === "string" ? img.url : "";
      const detail =
        typeof img.detail === "string" ? img.detail.trim().toLowerCase() : null;
      return { rawPayload: url, detail };
    }
  }
  if (part.type === "image" && isPlainRecord(part.source)) {
    const src = part.source;
    if (typeof src.data === "string") {
      const mediaType =
        typeof src.media_type === "string" ? src.media_type : "image/png";
      return {
        rawPayload: `data:${mediaType};base64,${src.data}`,
        detail: null,
      };
    }
    if (typeof src.url === "string") {
      return { rawPayload: src.url, detail: null };
    }
  }
  return { rawPayload: JSON.stringify(part), detail: null };
}

function tryReadImageDimensionsFromBase64(
  base64Payload: string,
): { width: number; height: number } | null {
  const cleanPrefix = base64Payload.replace(/\s+/g, "").slice(0, 64);
  if (cleanPrefix.length < 16) return null;
  let buf: Buffer;
  try {
    buf = Buffer.from(cleanPrefix, "base64");
  } catch {
    return null;
  }

  // PNG signature (8 bytes) + IHDR length/type (8 bytes) + width (4) + height (4)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[12] === 0x49 &&
    buf[13] === 0x48 &&
    buf[14] === 0x44 &&
    buf[15] === 0x52
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0 && width <= 32_768 && height <= 32_768) {
      return { width, height };
    }
  }

  // GIF87a / GIF89a header: width LE @ 6, height LE @ 8
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }

  return null;
}

function estimateHighDetailTokensFromDimensions(
  width: number,
  height: number,
): number {
  // Standard high-detail scaling: fit inside 2048x2048, then shortest side <= 768.
  let w = width;
  let h = height;
  if (w > 2048 || h > 2048) {
    const scale = 2048 / Math.max(w, h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }
  const shortest = Math.min(w, h);
  if (shortest > 768) {
    const scale = 768 / shortest;
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }
  const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
  return Math.min(
    MAX_SINGLE_IMAGE_VISION_TOKENS,
    LOW_DETAIL_VISION_TOKENS + tiles * HIGH_DETAIL_TILE_TOKENS,
  );
}

/**
 * Deterministic zero-I/O vision token estimator for an image content part.
 *
 * - `detail: "low"` -> 85 tokens.
 * - Inline base64 with valid PNG/GIF header -> exact 512px tile accounting.
 * - Other inline base64 -> compressed byte-size tier heuristic.
 * - Remote/signed URL -> standard 4-tile high-detail default (765 tokens).
 */
export function estimateImageVisionTokens(
  part: Record<string, unknown>,
): number {
  const { rawPayload, detail } = extractImageSourcePayload(part);
  if (detail === "low") {
    return LOW_DETAIL_VISION_TOKENS;
  }

  const dataMatch = DATA_URI_BASE64_RE.exec(rawPayload.trim());
  if (dataMatch) {
    const b64Body = dataMatch[2] ?? "";
    const dims = tryReadImageDimensionsFromBase64(b64Body);
    if (dims) {
      return estimateHighDetailTokensFromDimensions(dims.width, dims.height);
    }

    const approxBytes = Math.max(0, Math.floor((b64Body.length * 3) / 4));
    if (approxBytes < 16 * 1024) {
      return LOW_DETAIL_VISION_TOKENS + HIGH_DETAIL_TILE_TOKENS; // 255 (1 tile)
    }
    if (approxBytes < 64 * 1024) {
      return LOW_DETAIL_VISION_TOKENS + 3 * HIGH_DETAIL_TILE_TOKENS; // 595 (3 tiles)
    }
    if (approxBytes < 256 * 1024) {
      return LOW_DETAIL_VISION_TOKENS + 4 * HIGH_DETAIL_TILE_TOKENS; // 765 (4 tiles)
    }
    if (approxBytes < 1024 * 1024) {
      return LOW_DETAIL_VISION_TOKENS + 6 * HIGH_DETAIL_TILE_TOKENS; // 1105 (6 tiles)
    }
    return LOW_DETAIL_VISION_TOKENS + 8 * HIGH_DETAIL_TILE_TOKENS; // 1445 (8 tiles)
  }

  return DEFAULT_URL_VISION_TOKENS;
}

export function formatHistoricalImageOffloadTombstone(
  estimatedTokensSaved: number,
  sha12Ref: string,
): string {
  return `[Historical image offloaded (~${estimatedTokensSaved} vision tokens saved); ref=${sha12Ref}; re-read attachment if needed]`;
}

export function isHistoricalImageOffloadTombstone(text: unknown): boolean {
  return (
    typeof text === "string" &&
    text.startsWith(HISTORICAL_IMAGE_TOMBSTONE_PREFIX) &&
    text.endsWith("; re-read attachment if needed]")
  );
}

function clampKeepRecentImages(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_KEEP_RECENT_IMAGES;
  }
  return Math.max(
    MIN_KEEP_RECENT_IMAGES,
    Math.min(MAX_KEEP_RECENT_IMAGES, Math.floor(value)),
  );
}

function computeImageSha12(part: Record<string, unknown>): string {
  const { rawPayload } = extractImageSourcePayload(part);
  return createHash("sha256").update(rawPayload).digest("hex").slice(0, 12);
}

/**
 * Stage-1 Historical Image Offload (pure, non-mutating, idempotent).
 *
 * Keeps the most recent `keepRecentImages` (default 2) visual attachments intact
 * in chronological order while replacing older inline base64 / URL image blocks
 * with deterministic tombstones that never leak raw base64 payloads or tokens.
 */
export function offloadHistoricalImages(
  messages: readonly MultimodalMessage[],
  options: OffloadHistoricalImagesOptions = {},
): OffloadHistoricalImagesResult {
  const keepRecentImages = clampKeepRecentImages(options.keepRecentImages);
  const clonedMessages = (messages ?? []).map((msg) => deepCloneMessage(msg));

  const imagePositions: Array<{ messageIndex: number; partIndex: number }> = [];
  for (let mIdx = 0; mIdx < clonedMessages.length; mIdx += 1) {
    const content = clonedMessages[mIdx].content;
    if (!Array.isArray(content)) continue;
    for (let pIdx = 0; pIdx < content.length; pIdx += 1) {
      if (isImageContentPart(content[pIdx])) {
        imagePositions.push({ messageIndex: mIdx, partIndex: pIdx });
      }
    }
  }

  const totalImages = imagePositions.length;
  const offloadBoundary = Math.max(0, totalImages - keepRecentImages);
  const keptCount = totalImages - offloadBoundary;
  const offloadedRefs: OffloadedImageRef[] = [];
  let estimatedVisionTokensSaved = 0;

  for (let i = 0; i < offloadBoundary; i += 1) {
    const { messageIndex, partIndex } = imagePositions[i];
    const content = clonedMessages[messageIndex].content;
    if (!Array.isArray(content)) continue;
    const imagePart = content[partIndex] as unknown as Record<string, unknown>;
    const ref = computeImageSha12(imagePart);
    const saved = estimateImageVisionTokens(imagePart);
    estimatedVisionTokensSaved += saved;

    content[partIndex] = {
      type: "text",
      text: formatHistoricalImageOffloadTombstone(saved, ref),
    };
    offloadedRefs.push({
      messageIndex,
      partIndex,
      ref,
      estimatedTokensSaved: saved,
    });
  }

  return {
    messages: clonedMessages,
    offloadedCount: offloadedRefs.length,
    keptCount,
    estimatedVisionTokensSaved,
    offloadedRefs,
  };
}
