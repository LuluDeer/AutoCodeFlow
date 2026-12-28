import { Injectable } from "@nestjs/common";
import {
  planLengthContinuation,
  stitchContinuedReply,
  type RawToolCallInput,
} from "../../agent/runtime/length-recovery.util";
import type { MultimodalMessage } from "../ai.service";
import {
  DEFAULT_KEEP_RECENT_IMAGES,
  offloadHistoricalImages,
  type OffloadHistoricalImagesOptions,
  type OffloadHistoricalImagesResult,
} from "./image-offload.util";
import {
  sanitizeMessagesForModelCapabilities,
  type SanitizeMessagesOptions,
  type SanitizeMessagesResult,
  type TargetModelCapabilities,
  type TargetModelCapabilitiesInput,
} from "./modality-sanitizer.util";
import type {
  LengthRecoveryPreviewResultDto,
  ModalitySanitizerPreviewRequestDto,
  ModalitySanitizerPreviewResponseDto,
} from "./dto/modality-sanitizer-preview.dto";

function countImageParts(messages: readonly MultimodalMessage[]): number {
  let count = 0;
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (
        part &&
        typeof part === "object" &&
        (part.type === "image_url" ||
          (part as { type?: string }).type === "input_image" ||
          (part as { type?: string }).type === "image")
      ) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Stateless service exposing cross-provider modality degradation sanitization,
 * Stage-1 historical image offload, and `finishReason: "length"` continuation
 * dry-run previews without any persistence or upstream network calls.
 */
@Injectable()
export class ModalitySanitizerService {
  sanitizeForModel(
    messages: readonly MultimodalMessage[],
    target: TargetModelCapabilitiesInput,
    options?: SanitizeMessagesOptions,
  ): SanitizeMessagesResult {
    return sanitizeMessagesForModelCapabilities(messages, target, options);
  }

  offloadImages(
    messages: readonly MultimodalMessage[],
    options?: OffloadHistoricalImagesOptions,
  ): OffloadHistoricalImagesResult {
    return offloadHistoricalImages(messages, options);
  }

  preview(
    dto: ModalitySanitizerPreviewRequestDto = {},
  ): ModalitySanitizerPreviewResponseDto {
    const inputMessages = (dto.messages ??
      []) as unknown as MultimodalMessage[];
    const offloadEnabled = dto.imageOffload?.enabled ?? true;
    const keepRecentImages =
      dto.imageOffload?.keepRecentImages ?? DEFAULT_KEEP_RECENT_IMAGES;

    let postOffloadMessages: readonly MultimodalMessage[] = inputMessages;
    let imageOffload: ModalitySanitizerPreviewResponseDto["imageOffload"];

    if (offloadEnabled) {
      const offloadRes = offloadHistoricalImages(inputMessages, {
        keepRecentImages,
      });
      postOffloadMessages = offloadRes.messages;
      imageOffload = {
        enabled: true,
        keepRecentImages,
        offloadedCount: offloadRes.offloadedCount,
        keptCount: offloadRes.keptCount,
        estimatedVisionTokensSaved: offloadRes.estimatedVisionTokensSaved,
        offloadedRefs: offloadRes.offloadedRefs,
      };
    } else {
      imageOffload = {
        enabled: false,
        keepRecentImages,
        offloadedCount: 0,
        keptCount: countImageParts(inputMessages),
        estimatedVisionTokensSaved: 0,
        offloadedRefs: [],
      };
    }

    const targetInput: TargetModelCapabilitiesInput = dto.capabilities
      ? ({
          ...(dto.targetModel ? { model: dto.targetModel } : {}),
          ...dto.capabilities,
        } satisfies TargetModelCapabilities)
      : (dto.targetModel ?? "");

    const sanitized = sanitizeMessagesForModelCapabilities(
      postOffloadMessages,
      targetInput,
      {
        ...(dto.targetModel ? { modelId: dto.targetModel } : {}),
        ...(dto.requestParams ? { requestParams: dto.requestParams } : {}),
      },
    );

    let lengthRecovery: LengthRecoveryPreviewResultDto | null = null;
    if (dto.lengthRecovery) {
      const lr = dto.lengthRecovery;
      const plan = planLengthContinuation({
        finishReason: lr.finishReason,
        replyContent: lr.replyContent,
        tokensOut: lr.tokensOut,
        rawToolCalls: lr.rawToolCalls as
          readonly RawToolCallInput[] | null | undefined,
        continuationsUsed: lr.continuationsUsed ?? 0,
        maxContinuations: lr.maxContinuations,
        remainingTokenBudget: lr.remainingTokenBudget,
        remainingWallClockMs: lr.remainingWallClockMs,
      });

      lengthRecovery = {
        ...plan,
        ...(typeof lr.sampleContinuationText === "string"
          ? {
              stitchedReply: stitchContinuedReply(
                lr.replyContent ?? "",
                lr.sampleContinuationText,
              ),
            }
          : {}),
      };
    }

    const { catalogMatched, ...resolvedCapabilities } =
      sanitized.resolvedCapabilities;

    return {
      targetModel: resolvedCapabilities.model,
      catalogMatched,
      resolvedCapabilities,
      imageOffload,
      sanitization: {
        messages: sanitized.messages as unknown as Record<string, unknown>[],
        requestParams: sanitized.requestParams,
        stats: sanitized.stats,
      },
      lengthRecovery,
    };
  }
}
