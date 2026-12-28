import { createHash } from "node:crypto";
import {
  BUNDLED_MODEL_CATALOG,
  matchBundledModel,
  type BundledModelCatalogEntry,
} from "../../llm-gateway/catalog-sync/bundled-model-catalog";
import type { MultimodalMessage, MultimodalPart } from "../ai.service";

/**
 * Canonical ascending reasoning effort scale used when clamping requested effort
 * tiers onto a target model's supported `effortLevels`.
 */
const EFFORT_RANK_ORDER: readonly string[] = [
  "none",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Safe identifier pattern accepted verbatim as `ref=<id>` in media tombstones. */
const SAFE_MEDIA_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

/** Maximum characters kept for model labels inside tombstone strings. */
const MAX_MODEL_LABEL_CHARS = 128;

export interface TargetModelCapabilities {
  /** Optional model identifier used for catalog lookup and tombstone labels. */
  model?: string;
  visionSupported?: boolean;
  /**
   * Optional explicit video-part (`video_url`) capability override.
   * When omitted, inherits `visionSupported`.
   */
  videoSupported?: boolean;
  toolCallingSupported?: boolean;
  reasoningSupported?: boolean;
  effortLevels?: readonly string[];
}

export type TargetModelCapabilitiesInput = string | TargetModelCapabilities;

export interface SanitizeRequestParams {
  reasoning_effort?: string;
  reasoningEffort?: string;
  thinking?: unknown;
  reasoning?: unknown;
  tools?: unknown[];
  tool_choice?: unknown;
  toolChoice?: unknown;
  parallel_tool_calls?: boolean;
  [key: string]: unknown;
}

export interface SanitizeMessagesOptions {
  /** Optional model identifier override for tombstone formatting. */
  modelId?: string;
  /** Optional explicit video support override (e.g. from provider route metadata). */
  videoSupported?: boolean;
  /** Optional outbound request parameters (`reasoning_effort`, `thinking`, `tools`, etc.). */
  requestParams?: SanitizeRequestParams;
  /** Optional catalog override (defaults to air-gap-safe `BUNDLED_MODEL_CATALOG`). */
  catalog?: readonly BundledModelCatalogEntry[];
  /** Optional conservative defaults when a string `modelId` misses the catalog. */
  unknownModelFallback?: Partial<TargetModelCapabilities>;
  /**
   * When true, collapses a content array containing only text parts back into a
   * plain string if every media part was removed. Defaults to false (preserves array shape).
   */
  collapseTextOnlyArrays?: boolean;
}

export interface ResolvedModelCapabilities {
  model: string;
  visionSupported: boolean;
  videoSupported: boolean;
  toolCallingSupported: boolean;
  reasoningSupported: boolean;
  effortLevels: string[];
  catalogMatched: boolean;
  vendor: string | null;
  family: string | null;
}

export interface ModalitySanitizerStats {
  degraded: boolean;
  imagesOmitted: number;
  videosOmitted: number;
  reasoningStripped: boolean;
  effortClampedFrom?: string;
  effortClampedTo?: string;
  toolsStripped?: boolean;
  warnings: string[];
}

export interface SanitizeMessagesResult {
  messages: MultimodalMessage[];
  requestParams: SanitizeRequestParams;
  resolvedCapabilities: ResolvedModelCapabilities;
  stats: ModalitySanitizerStats;
}

interface InternalResolvedCapabilities extends ResolvedModelCapabilities {
  effortLevelsExplicit: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function deepCloneValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  const existing = seen.get(value as object);
  if (existing !== undefined) {
    return existing as T;
  }
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    seen.set(value, arr);
    for (const item of value) {
      arr.push(deepCloneValue(item, seen));
    }
    return arr as unknown as T;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value as object, copy);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    copy[key] = deepCloneValue((value as Record<string, unknown>)[key], seen);
  }
  return copy as T;
}

function sanitizeModelLabel(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/[\r\n\t"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "unknown";
  return cleaned.length > MAX_MODEL_LABEL_CHARS
    ? cleaned.slice(0, MAX_MODEL_LABEL_CHARS)
    : cleaned;
}

function normalizeEffortList(levels: readonly string[] | undefined): string[] {
  if (!Array.isArray(levels)) return [];
  const out: string[] = [];
  for (const level of levels) {
    if (typeof level !== "string") continue;
    const normalized = level.trim().toLowerCase();
    if (normalized && !out.includes(normalized)) {
      out.push(normalized);
    }
  }
  return out;
}

function resolveCapabilitiesInternal(
  target: TargetModelCapabilitiesInput,
  options: SanitizeMessagesOptions | undefined,
  warnings: string[],
): InternalResolvedCapabilities {
  const catalog = options?.catalog ?? BUNDLED_MODEL_CATALOG;
  const fallback = options?.unknownModelFallback;

  if (typeof target === "string") {
    const rawModel = target.trim();
    const modelLabel = sanitizeModelLabel(rawModel || options?.modelId);
    const matched = rawModel ? matchBundledModel(rawModel, catalog) : null;

    if (matched) {
      const visionSupported = matched.visionSupported;
      const videoSupported =
        options?.videoSupported !== undefined
          ? options.videoSupported && visionSupported
          : visionSupported;
      return {
        model: modelLabel,
        visionSupported,
        videoSupported,
        toolCallingSupported: matched.toolCallingSupported,
        reasoningSupported: matched.reasoningSupported,
        effortLevels: normalizeEffortList(matched.effortLevels),
        catalogMatched: true,
        vendor: matched.vendor,
        family: matched.family,
        effortLevelsExplicit: true,
      };
    }

    const visionSupported = fallback?.visionSupported ?? false;
    const videoSupported =
      options?.videoSupported !== undefined
        ? options.videoSupported
        : (fallback?.videoSupported ?? visionSupported);
    const toolCallingSupported = fallback?.toolCallingSupported ?? true;
    const reasoningSupported = fallback?.reasoningSupported ?? false;
    const effortLevels = normalizeEffortList(fallback?.effortLevels);

    warnings.push(
      `Model "${modelLabel}" was not found in bundled catalog; applying conservative defaults (vision=${visionSupported}, reasoning=${reasoningSupported}, tools=${toolCallingSupported}).`,
    );

    return {
      model: modelLabel,
      visionSupported,
      videoSupported,
      toolCallingSupported,
      reasoningSupported,
      effortLevels,
      catalogMatched: false,
      vendor: null,
      family: null,
      effortLevelsExplicit: fallback?.effortLevels !== undefined,
    };
  }

  const rawModel = (target.model ?? options?.modelId ?? "").trim();
  const modelLabel = sanitizeModelLabel(rawModel);
  const matched = rawModel ? matchBundledModel(rawModel, catalog) : null;

  const hasExplicitModelMiss = rawModel.length > 0 && matched === null;
  const allExplicit =
    target.visionSupported !== undefined &&
    target.toolCallingSupported !== undefined &&
    target.reasoningSupported !== undefined;

  if (hasExplicitModelMiss && !allExplicit) {
    warnings.push(
      `Model "${modelLabel}" was not found in bundled catalog; unprovided capability flags fall back to conservative defaults.`,
    );
  }

  const visionDefault = matched
    ? matched.visionSupported
    : hasExplicitModelMiss
      ? (fallback?.visionSupported ?? false)
      : (fallback?.visionSupported ?? true);
  const visionSupported = target.visionSupported ?? visionDefault;

  const videoSupported =
    target.videoSupported !== undefined
      ? target.videoSupported
      : options?.videoSupported !== undefined
        ? options.videoSupported
        : matched
          ? visionSupported
          : (fallback?.videoSupported ?? visionSupported);

  const toolCallingSupported =
    target.toolCallingSupported ??
    matched?.toolCallingSupported ??
    fallback?.toolCallingSupported ??
    true;

  const reasoningSupported =
    target.reasoningSupported ??
    matched?.reasoningSupported ??
    fallback?.reasoningSupported ??
    false;

  const effortLevelsExplicit =
    target.effortLevels !== undefined ||
    matched !== null ||
    fallback?.effortLevels !== undefined;

  const effortLevels =
    target.effortLevels !== undefined
      ? normalizeEffortList(target.effortLevels)
      : matched
        ? normalizeEffortList(matched.effortLevels)
        : normalizeEffortList(fallback?.effortLevels);

  return {
    model: modelLabel,
    visionSupported,
    videoSupported,
    toolCallingSupported,
    reasoningSupported,
    effortLevels,
    catalogMatched: matched !== null,
    vendor: matched?.vendor ?? null,
    family: matched?.family ?? null,
    effortLevelsExplicit,
  };
}

/**
 * Resolve model capabilities from a catalog model ID or explicit capability descriptor.
 */
export function resolveTargetModelCapabilities(
  target: TargetModelCapabilitiesInput,
  options?: Pick<
    SanitizeMessagesOptions,
    "modelId" | "videoSupported" | "catalog" | "unknownModelFallback"
  >,
): ResolvedModelCapabilities {
  const warnings: string[] = [];
  const internal = resolveCapabilitiesInternal(target, options, warnings);
  const { effortLevelsExplicit: _ignored, ...resolved } = internal;
  return resolved;
}

function sha12(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 12);
}

/**
 * Extract a deterministic, leak-free reference token (`<id>` or 12-char sha256)
 * for a media content part. Never embeds raw base64 or signed query parameters.
 */
export function extractMediaReference(part: Record<string, unknown>): string {
  for (const key of ["id", "mediaId", "attachmentId", "ref"] as const) {
    const candidate = part[key];
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (
      trimmed.length > 0 &&
      SAFE_MEDIA_ID_RE.test(trimmed) &&
      !trimmed.toLowerCase().startsWith("data:") &&
      !trimmed.toLowerCase().startsWith("http:") &&
      !trimmed.toLowerCase().startsWith("https:")
    ) {
      return trimmed;
    }
  }

  const payload = extractMediaPayloadForHash(part);
  return sha12(payload);
}

function extractMediaPayloadForHash(part: Record<string, unknown>): string {
  const partType = typeof part.type === "string" ? part.type : "";
  if (partType === "image_url" || partType === "input_image") {
    const img = part.image_url;
    if (typeof img === "string") return img;
    if (isPlainRecord(img) && typeof img.url === "string") return img.url;
  }
  if (partType === "video_url") {
    const vid = part.video_url;
    if (typeof vid === "string") return vid;
    if (isPlainRecord(vid) && typeof vid.url === "string") return vid.url;
  }
  if (partType === "image" && isPlainRecord(part.source)) {
    const src = part.source;
    if (typeof src.data === "string") {
      const mediaType =
        typeof src.media_type === "string" ? src.media_type : "image";
      return `${mediaType}:${src.data}`;
    }
    if (typeof src.url === "string") return src.url;
  }
  return JSON.stringify(part);
}

type MediaPartKind = "image" | "video" | null;

function classifyMediaPart(part: unknown): MediaPartKind {
  if (!isPlainRecord(part) || typeof part.type !== "string") return null;
  if (
    part.type === "image_url" ||
    part.type === "input_image" ||
    part.type === "image"
  ) {
    return "image";
  }
  if (part.type === "video_url") {
    return "video";
  }
  return null;
}

export function formatMediaOmittedTombstone(
  model: string,
  ref: string,
  unsupportedCapability: "vision" | "video" = "vision",
): string {
  return `[Media omitted: target model "${sanitizeModelLabel(model)}" does not support ${unsupportedCapability}; ref=${ref}]`;
}

function effortRank(level: string): number {
  return EFFORT_RANK_ORDER.indexOf(level.trim().toLowerCase());
}

/**
 * Clamp a requested reasoning effort string onto a non-empty list of supported
 * effort tiers (prefers highest supported tier <= requested; if requested is
 * below the minimum supported tier, clamps up to the lowest supported tier).
 */
export function clampEffortToSupported(
  requestedEffort: string,
  supportedLevels: readonly string[],
): string {
  const normalizedSupported = normalizeEffortList(supportedLevels);
  if (normalizedSupported.length === 0) {
    return requestedEffort.trim().toLowerCase();
  }
  const normalizedReq = requestedEffort.trim().toLowerCase();
  if (normalizedSupported.includes(normalizedReq)) {
    return normalizedReq;
  }

  const rankedSupported = normalizedSupported
    .map((level, idx) => ({
      level,
      rank: effortRank(level),
      idx,
    }))
    .sort((a, b) => {
      if (a.rank >= 0 && b.rank >= 0) return a.rank - b.rank;
      if (a.rank >= 0) return -1;
      if (b.rank >= 0) return 1;
      return a.idx - b.idx;
    });

  const reqRank = effortRank(normalizedReq);
  if (reqRank < 0) {
    if (normalizedSupported.includes("medium")) return "medium";
    return rankedSupported[Math.floor((rankedSupported.length - 1) / 2)].level;
  }

  // Pick the highest supported effort that does not exceed the requested effort.
  let bestLower: string | null = null;
  for (const item of rankedSupported) {
    if (item.rank >= 0 && item.rank <= reqRank) {
      bestLower = item.level;
    }
  }
  if (bestLower !== null) {
    return bestLower;
  }

  // Requested effort is lower than every supported level -> clamp up to minimum.
  return rankedSupported[0].level;
}

function sanitizeRequestParamsForCapabilities(
  rawParams: SanitizeRequestParams | undefined,
  caps: InternalResolvedCapabilities,
  stats: ModalitySanitizerStats,
): SanitizeRequestParams {
  const params = rawParams ? deepCloneValue(rawParams) : {};

  // 1. Reasoning / thinking parameter sanitization
  const hasReasoningEffortSnake =
    typeof params.reasoning_effort === "string" &&
    params.reasoning_effort.trim().length > 0;
  const hasReasoningEffortCamel =
    typeof params.reasoningEffort === "string" &&
    params.reasoningEffort.trim().length > 0;
  const hasThinking = params.thinking !== undefined && params.thinking !== null;
  const hasReasoningObj =
    params.reasoning !== undefined && params.reasoning !== null;
  const nestedReasoningEffort =
    isPlainRecord(params.reasoning) &&
    typeof params.reasoning.effort === "string" &&
    params.reasoning.effort.trim().length > 0
      ? params.reasoning.effort.trim()
      : null;

  if (!caps.reasoningSupported) {
    const strippedKeys: string[] = [];
    if (params.reasoning_effort !== undefined) {
      delete params.reasoning_effort;
      strippedKeys.push("reasoning_effort");
    }
    if (params.reasoningEffort !== undefined) {
      delete params.reasoningEffort;
      strippedKeys.push("reasoningEffort");
    }
    if (params.thinking !== undefined) {
      delete params.thinking;
      strippedKeys.push("thinking");
    }
    if (params.reasoning !== undefined) {
      delete params.reasoning;
      strippedKeys.push("reasoning");
    }
    if (strippedKeys.length > 0) {
      stats.reasoningStripped = true;
      stats.degraded = true;
      stats.warnings.push(
        `Stripped unsupported reasoning parameter(s) [${strippedKeys.join(", ")}] for target model "${caps.model}".`,
      );
    }
  } else {
    const requestedEffort = hasReasoningEffortSnake
      ? params.reasoning_effort!.trim()
      : hasReasoningEffortCamel
        ? params.reasoningEffort!.trim()
        : nestedReasoningEffort;

    if (requestedEffort !== null) {
      if (caps.effortLevels.length > 0) {
        const normalizedReq = requestedEffort.toLowerCase();
        if (!caps.effortLevels.includes(normalizedReq)) {
          const clamped = clampEffortToSupported(
            requestedEffort,
            caps.effortLevels,
          );
          if (hasReasoningEffortSnake) params.reasoning_effort = clamped;
          if (hasReasoningEffortCamel) params.reasoningEffort = clamped;
          if (
            nestedReasoningEffort !== null &&
            isPlainRecord(params.reasoning)
          ) {
            params.reasoning.effort = clamped;
          }
          stats.effortClampedFrom = requestedEffort;
          stats.effortClampedTo = clamped;
          stats.degraded = true;
          stats.warnings.push(
            `Clamped reasoning effort from "${requestedEffort}" to "${clamped}" for target model "${caps.model}" (supported: ${caps.effortLevels.join(", ")}).`,
          );
        } else {
          // Canonicalize casing without flagging degradation.
          if (hasReasoningEffortSnake) params.reasoning_effort = normalizedReq;
          if (hasReasoningEffortCamel) params.reasoningEffort = normalizedReq;
          if (
            nestedReasoningEffort !== null &&
            isPlainRecord(params.reasoning)
          ) {
            params.reasoning.effort = normalizedReq;
          }
        }
      } else if (caps.effortLevelsExplicit) {
        const strippedEffortKeys: string[] = [];
        if (hasReasoningEffortSnake) {
          delete params.reasoning_effort;
          strippedEffortKeys.push("reasoning_effort");
        }
        if (hasReasoningEffortCamel) {
          delete params.reasoningEffort;
          strippedEffortKeys.push("reasoningEffort");
        }
        if (nestedReasoningEffort !== null && isPlainRecord(params.reasoning)) {
          delete params.reasoning.effort;
          strippedEffortKeys.push("reasoning.effort");
        }
        if (strippedEffortKeys.length > 0) {
          stats.reasoningStripped = true;
          stats.degraded = true;
          stats.warnings.push(
            `Stripped reasoning effort parameter(s) [${strippedEffortKeys.join(", ")}] because target model "${caps.model}" declares no supported effortLevels.`,
          );
        }
      }
    } else if (!hasThinking && !hasReasoningObj) {
      // No reasoning parameters present; nothing to adjust.
    }
  }

  // 2. Tool calling parameter sanitization
  if (!caps.toolCallingSupported) {
    const strippedToolKeys: string[] = [];
    if (params.tools !== undefined) {
      delete params.tools;
      strippedToolKeys.push("tools");
    }
    if (params.tool_choice !== undefined) {
      delete params.tool_choice;
      strippedToolKeys.push("tool_choice");
    }
    if (params.toolChoice !== undefined) {
      delete params.toolChoice;
      strippedToolKeys.push("toolChoice");
    }
    if (params.parallel_tool_calls !== undefined) {
      delete params.parallel_tool_calls;
      strippedToolKeys.push("parallel_tool_calls");
    }
    if (strippedToolKeys.length > 0) {
      stats.toolsStripped = true;
      stats.degraded = true;
      stats.warnings.push(
        `Stripped unsupported tool-calling parameter(s) [${strippedToolKeys.join(", ")}] for target model "${caps.model}".`,
      );
    }
  }

  return params;
}

function appendTextToContent(
  content: string | MultimodalPart[],
  addition: string,
): string | MultimodalPart[] {
  if (typeof content === "string") {
    return content.length > 0 ? `${content}\n${addition}` : addition;
  }
  return [...content, { type: "text", text: addition }];
}

function flattenContentToText(content: string | MultimodalPart[]): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .filter((chunk) => chunk.length > 0)
    .join("\n");
}

/**
 * Pure non-mutating clone-sanitizer that degrades multimodal messages and
 * provider request parameters to match a target model's declared capabilities.
 *
 * - Resolves capabilities from `matchBundledModel(modelId)` or explicit flags.
 * - Replaces unsupported `image_url` / `video_url` blocks with deterministic
 *   tombstone text without ever leaking raw base64 payloads or signed tokens.
 * - Strips unsupported `reasoning_effort` / `thinking` params or clamps effort
 *   levels into `effortLevels`.
 * - Strips/flattens tool calls when `toolCallingSupported === false`.
 */
export function sanitizeMessagesForModelCapabilities(
  messages: readonly MultimodalMessage[],
  targetModelCapabilities: TargetModelCapabilitiesInput,
  options?: SanitizeMessagesOptions,
): SanitizeMessagesResult {
  const warnings: string[] = [];
  const internalCaps = resolveCapabilitiesInternal(
    targetModelCapabilities,
    options,
    warnings,
  );
  const { effortLevelsExplicit: _ignored, ...resolvedCapabilities } =
    internalCaps;

  const stats: ModalitySanitizerStats = {
    degraded: false,
    imagesOmitted: 0,
    videosOmitted: 0,
    reasoningStripped: false,
    warnings,
  };

  const sanitizedMessages: MultimodalMessage[] = [];
  let toolMessagesFlattened = false;

  for (const rawMsg of messages ?? []) {
    const clonedMsg = deepCloneValue(rawMsg);

    // 1. Sanitize multimodal content parts
    if (Array.isArray(clonedMsg.content)) {
      const nextParts: MultimodalPart[] = [];
      let hadMediaPart = false;
      let keptMediaPart = false;

      for (const rawPart of clonedMsg.content) {
        const mediaKind = classifyMediaPart(rawPart);
        if (mediaKind === "image") {
          hadMediaPart = true;
          if (!internalCaps.visionSupported) {
            const ref = extractMediaReference(
              rawPart as unknown as Record<string, unknown>,
            );
            stats.imagesOmitted += 1;
            stats.degraded = true;
            nextParts.push({
              type: "text",
              text: formatMediaOmittedTombstone(
                internalCaps.model,
                ref,
                "vision",
              ),
            });
          } else {
            keptMediaPart = true;
            nextParts.push(rawPart);
          }
          continue;
        }

        if (mediaKind === "video") {
          hadMediaPart = true;
          if (!internalCaps.visionSupported || !internalCaps.videoSupported) {
            const ref = extractMediaReference(
              rawPart as unknown as Record<string, unknown>,
            );
            stats.videosOmitted += 1;
            stats.degraded = true;
            const unsupportedCap = !internalCaps.visionSupported
              ? "vision"
              : "video";
            nextParts.push({
              type: "text",
              text: formatMediaOmittedTombstone(
                internalCaps.model,
                ref,
                unsupportedCap,
              ),
            });
          } else {
            keptMediaPart = true;
            nextParts.push(rawPart);
          }
          continue;
        }

        nextParts.push(rawPart);
      }

      if (
        options?.collapseTextOnlyArrays === true &&
        hadMediaPart &&
        !keptMediaPart &&
        nextParts.every((p) => p.type === "text")
      ) {
        clonedMsg.content = nextParts
          .map((p) => (p.type === "text" ? p.text : ""))
          .join("\n");
      } else {
        clonedMsg.content = nextParts;
      }
    }

    // 2. Flatten tool-calling roles/fields when target model lacks tool calling
    if (!internalCaps.toolCallingSupported) {
      if (
        Array.isArray(clonedMsg.tool_calls) &&
        clonedMsg.tool_calls.length > 0
      ) {
        const callNames = clonedMsg.tool_calls
          .map((call) => call?.function?.name?.trim() || "unknown_tool")
          .join(", ");
        clonedMsg.content = appendTextToContent(
          clonedMsg.content,
          `[Tool calls omitted: target model "${internalCaps.model}" does not support tool calling; calls=${callNames}]`,
        );
        delete clonedMsg.tool_calls;
        toolMessagesFlattened = true;
        stats.toolsStripped = true;
        stats.degraded = true;
      }

      if (clonedMsg.role === "tool") {
        const callId = clonedMsg.tool_call_id?.trim() || "unknown";
        const bodyText = flattenContentToText(clonedMsg.content);
        clonedMsg.role = "user";
        delete clonedMsg.tool_call_id;
        clonedMsg.content = bodyText
          ? `[Tool result flattened for non-tool model "${internalCaps.model}"; tool_call_id=${callId}]\n${bodyText}`
          : `[Tool result flattened for non-tool model "${internalCaps.model}"; tool_call_id=${callId}]`;
        toolMessagesFlattened = true;
        stats.toolsStripped = true;
        stats.degraded = true;
      }
    }

    sanitizedMessages.push(clonedMsg);
  }

  if (stats.imagesOmitted > 0 || stats.videosOmitted > 0) {
    stats.warnings.push(
      `Omitted unsupported media for target model "${internalCaps.model}" (images=${stats.imagesOmitted}, videos=${stats.videosOmitted}).`,
    );
  }
  if (toolMessagesFlattened) {
    stats.warnings.push(
      `Flattened tool-call conversation turns for non-tool target model "${internalCaps.model}".`,
    );
  }

  const requestParams = sanitizeRequestParamsForCapabilities(
    options?.requestParams,
    internalCaps,
    stats,
  );

  return {
    messages: sanitizedMessages,
    requestParams,
    resolvedCapabilities,
    stats,
  };
}
