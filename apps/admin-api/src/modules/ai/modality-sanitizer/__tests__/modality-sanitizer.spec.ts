import {
  BadRequestException,
  HttpStatus,
  RequestMethod,
  ValidationPipe,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import type { MultimodalMessage } from "../../ai.service";
import {
  DEFAULT_URL_VISION_TOKENS,
  LOW_DETAIL_VISION_TOKENS,
  estimateImageVisionTokens,
  isHistoricalImageOffloadTombstone,
  offloadHistoricalImages,
} from "../image-offload.util";
import { ModalitySanitizerController } from "../modality-sanitizer.controller";
import { ModalitySanitizerService } from "../modality-sanitizer.service";
import {
  clampEffortToSupported,
  sanitizeMessagesForModelCapabilities,
} from "../modality-sanitizer.util";
import { ModalitySanitizerPreviewRequestDto } from "../dto/modality-sanitizer-preview.dto";

/** Build a minimal valid PNG header (24 bytes) with explicit width x height encoded in base64. */
function makeSyntheticPngDataUri(
  width: number,
  height: number,
  tailMarker = "PAYLOAD",
): string {
  const buf = Buffer.alloc(32);
  // PNG magic
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length (13) + chunk type "IHDR"
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf.write(tailMarker.slice(0, 8), 24, "ascii");
  return `data:image/png;base64,${buf.toString("base64")}`;
}

describe("modality-sanitizer.util", () => {
  const secretBase64Payload = `data:image/png;base64,${"SUPERSECRETBASE64DATA".repeat(12)}`;
  const signedMediaUrl =
    "https://internal.example.com/api/ai/media/m1?exp=1890000000&sig=top_secret_hmac_token";

  it("omits unsupported image_url and video_url for non-vision catalog model without leaking base64 or signed tokens", () => {
    const messages: MultimodalMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "Analyze this screenshot and clip." },
          { type: "image_url", image_url: { url: secretBase64Payload } },
          { type: "video_url", video_url: { url: signedMediaUrl } },
        ],
      },
    ];

    const res = sanitizeMessagesForModelCapabilities(messages, "deepseek-chat");

    expect(res.resolvedCapabilities.catalogMatched).toBe(true);
    expect(res.resolvedCapabilities.visionSupported).toBe(false);
    expect(res.stats.degraded).toBe(true);
    expect(res.stats.imagesOmitted).toBe(1);
    expect(res.stats.videosOmitted).toBe(1);
    expect(res.stats.reasoningStripped).toBe(false);
    expect(res.stats.warnings.length).toBeGreaterThan(0);

    const outParts = res.messages[0].content;
    expect(Array.isArray(outParts)).toBe(true);
    if (!Array.isArray(outParts)) throw new Error("expected array");

    expect(outParts).toHaveLength(3);
    expect(outParts[0]).toEqual({
      type: "text",
      text: "Analyze this screenshot and clip.",
    });
    expect(outParts[1].type).toBe("text");
    expect(outParts[2].type).toBe("text");

    const imgTombstone = outParts[1].type === "text" ? outParts[1].text : "";
    const vidTombstone = outParts[2].type === "text" ? outParts[2].text : "";

    expect(imgTombstone).toMatch(
      /^\[Media omitted: target model "deepseek-chat" does not support vision; ref=[0-9a-f]{12}\]$/,
    );
    expect(vidTombstone).toMatch(
      /^\[Media omitted: target model "deepseek-chat" does not support vision; ref=[0-9a-f]{12}\]$/,
    );

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain("SUPERSECRETBASE64DATA");
    expect(serialized).not.toContain("top_secret_hmac_token");

    // Deterministic output across repeated invocations
    const res2 = sanitizeMessagesForModelCapabilities(
      messages,
      "deepseek-chat",
    );
    expect(res2.messages).toEqual(res.messages);
  });

  it("uses safe explicit media id when present and ignores unsafe url-like ids", () => {
    const messages = [
      {
        role: "user" as const,
        content: [
          {
            type: "image_url" as const,
            id: "att_screenshot_01",
            image_url: { url: secretBase64Payload },
          },
          {
            type: "image_url" as const,
            mediaId: "data:image/png;base64,leak",
            image_url: { url: secretBase64Payload },
          },
        ],
      },
    ];

    const res = sanitizeMessagesForModelCapabilities(
      messages as unknown as MultimodalMessage[],
      "deepseek-chat",
    );
    const parts = res.messages[0].content;
    expect(Array.isArray(parts)).toBe(true);
    if (!Array.isArray(parts)) throw new Error("expected array");

    expect(parts[0]).toEqual({
      type: "text",
      text: '[Media omitted: target model "deepseek-chat" does not support vision; ref=att_screenshot_01]',
    });
    expect(parts[1].type).toBe("text");
    if (parts[1].type === "text") {
      expect(parts[1].text).not.toContain("data:image/png");
      expect(parts[1].text).toMatch(/ref=[0-9a-f]{12}\]$/);
    }
  });

  it("preserves image_url for vision-capable model and strips only video_url when videoSupported is false", () => {
    const messages: MultimodalMessage[] = [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: "https://cdn.example.com/1.png" },
          },
          {
            type: "video_url",
            video_url: { url: "https://cdn.example.com/1.mp4" },
          },
        ],
      },
    ];

    const fullVision = sanitizeMessagesForModelCapabilities(messages, "gpt-4o");
    expect(fullVision.stats.degraded).toBe(false);
    expect(fullVision.stats.imagesOmitted).toBe(0);
    expect(fullVision.stats.videosOmitted).toBe(0);
    expect(fullVision.messages[0].content).toEqual(messages[0].content);

    const noVideo = sanitizeMessagesForModelCapabilities(messages, "gpt-4o", {
      videoSupported: false,
    });
    expect(noVideo.stats.degraded).toBe(true);
    expect(noVideo.stats.imagesOmitted).toBe(0);
    expect(noVideo.stats.videosOmitted).toBe(1);
    const parts = noVideo.messages[0].content;
    expect(Array.isArray(parts)).toBe(true);
    if (Array.isArray(parts)) {
      expect(parts[0].type).toBe("image_url");
      expect(parts[1]).toEqual({
        type: "text",
        text: expect.stringMatching(
          /^\[Media omitted: target model "gpt-4o" does not support video; ref=[0-9a-f]{12}\]$/,
        ),
      });
    }
  });

  it("strips reasoning_effort and thinking params for non-reasoning models", () => {
    const res = sanitizeMessagesForModelCapabilities(
      [{ role: "user", content: "Hello" }],
      "gpt-4o",
      {
        requestParams: {
          temperature: 0.2,
          reasoning_effort: "high",
          thinking: { type: "enabled", budget_tokens: 8192 },
          reasoning: { effort: "high" },
        },
      },
    );

    expect(res.stats.degraded).toBe(true);
    expect(res.stats.reasoningStripped).toBe(true);
    expect(res.requestParams).toEqual({ temperature: 0.2 });
    expect(res.requestParams.reasoning_effort).toBeUndefined();
    expect(res.requestParams.thinking).toBeUndefined();
    expect(res.requestParams.reasoning).toBeUndefined();
  });

  it("clamps reasoning_effort downward or upward to supported effortLevels", () => {
    // o3-mini supports ["low", "medium", "high"] -> "max" clamps down to "high"
    const down = sanitizeMessagesForModelCapabilities(
      [{ role: "user", content: "Solve this proof" }],
      "o3-mini",
      {
        requestParams: { reasoning_effort: "max", max_tokens: 4096 },
      },
    );
    expect(down.stats.degraded).toBe(true);
    expect(down.stats.reasoningStripped).toBe(false);
    expect(down.stats.effortClampedFrom).toBe("max");
    expect(down.stats.effortClampedTo).toBe("high");
    expect(down.requestParams).toEqual({
      reasoning_effort: "high",
      max_tokens: 4096,
    });

    // deepseek-reasoner supports ["medium", "high"] -> "low" clamps up to "medium"
    const up = sanitizeMessagesForModelCapabilities(
      [{ role: "user", content: "Reason briefly" }],
      "deepseek-reasoner",
      {
        requestParams: { reasoning_effort: "low" },
      },
    );
    expect(up.stats.degraded).toBe(true);
    expect(up.stats.effortClampedFrom).toBe("low");
    expect(up.stats.effortClampedTo).toBe("medium");
    expect(up.requestParams.reasoning_effort).toBe("medium");

    // Supported level is preserved without degradation
    const exact = sanitizeMessagesForModelCapabilities(
      [{ role: "user", content: "Reason" }],
      "o3-mini",
      {
        requestParams: { reasoning_effort: "HIGH" },
      },
    );
    expect(exact.stats.degraded).toBe(false);
    expect(exact.stats.effortClampedFrom).toBeUndefined();
    expect(exact.requestParams.reasoning_effort).toBe("high");

    // Unknown effort token clamps deterministically
    expect(clampEffortToSupported("ultra", ["low", "medium", "high"])).toBe(
      "medium",
    );
  });

  it("strips tools and flattens tool conversation turns when toolCallingSupported is false", () => {
    const messages: MultimodalMessage[] = [
      { role: "user", content: "Check disk usage" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "run_shell", arguments: '{"cmd":"df -h"}' },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_1",
        content: "/dev/disk1 62% used",
      },
    ];

    const res = sanitizeMessagesForModelCapabilities(
      messages,
      {
        model: "legacy-text-model",
        visionSupported: false,
        toolCallingSupported: false,
        reasoningSupported: false,
        effortLevels: [],
      },
      {
        requestParams: {
          tools: [{ type: "function", function: { name: "run_shell" } }],
          tool_choice: "auto",
          temperature: 0,
        },
      },
    );

    expect(res.stats.degraded).toBe(true);
    expect(res.stats.toolsStripped).toBe(true);
    expect(res.requestParams).toEqual({ temperature: 0 });
    expect(res.messages[1].tool_calls).toBeUndefined();
    expect(String(res.messages[1].content)).toContain("run_shell");
    expect(res.messages[2].role).toBe("user");
    expect(res.messages[2].tool_call_id).toBeUndefined();
    expect(String(res.messages[2].content)).toContain("call_1");
    expect(String(res.messages[2].content)).toContain("/dev/disk1 62% used");
  });

  it("handles unknown catalog model with conservative defaults and never mutates caller inputs", () => {
    const originalMessages: MultimodalMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "Hi" },
          { type: "image_url", image_url: { url: secretBase64Payload } },
        ],
      },
    ];
    const originalParams = {
      reasoning_effort: "high",
      thinking: { type: "enabled", budget_tokens: 2048 },
      nested: { keep: true },
    };

    const snapMsgs = JSON.stringify(originalMessages);
    const snapParams = JSON.stringify(originalParams);

    const res = sanitizeMessagesForModelCapabilities(
      originalMessages,
      "custom-airgapped-llm-v9",
      {
        requestParams: originalParams,
        collapseTextOnlyArrays: true,
      },
    );

    expect(res.resolvedCapabilities.catalogMatched).toBe(false);
    expect(res.stats.degraded).toBe(true);
    expect(res.stats.imagesOmitted).toBe(1);
    expect(res.stats.reasoningStripped).toBe(true);
    expect(typeof res.messages[0].content).toBe("string");

    // Mutate returned output to verify deep clone isolation
    (res.requestParams.nested as Record<string, unknown>).keep = false;
    expect(JSON.stringify(originalMessages)).toBe(snapMsgs);
    expect(JSON.stringify(originalParams)).toBe(snapParams);
  });

  it("sanitizes Anthropic-style base64 image blocks without leaking payload", () => {
    const messages = [
      {
        role: "user" as const,
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/jpeg",
              data: "ANTHROPIC_PRIVATE_BASE64_BLOB_XYZ",
            },
          },
        ],
      },
    ];

    const res = sanitizeMessagesForModelCapabilities(
      messages as unknown as MultimodalMessage[],
      {
        model: "deepseek-chat",
        visionSupported: false,
        toolCallingSupported: true,
        reasoningSupported: false,
        effortLevels: [],
      },
    );

    expect(res.stats.imagesOmitted).toBe(1);
    expect(JSON.stringify(res.messages)).not.toContain(
      "ANTHROPIC_PRIVATE_BASE64_BLOB_XYZ",
    );
  });
});

describe("image-offload.util", () => {
  it("keeps the most recent 2 images by default and replaces older images with deterministic tombstones", () => {
    const img1 = makeSyntheticPngDataUri(1920, 1080, "IMG_ONE!");
    const img2 = "https://files.example.com/screen2.png?token=secret_tok_2";
    const img3 = makeSyntheticPngDataUri(512, 512, "IMG_THR!");
    const img4 = "https://files.example.com/screen4.png";

    const messages: MultimodalMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "Turn 1" },
          { type: "image_url", image_url: { url: img1 } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: img2 } },
          { type: "image_url", image_url: { url: img3 } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Turn 3" },
          { type: "image_url", image_url: { url: img4 } },
        ],
      },
    ];
    const snapshot = JSON.stringify(messages);

    const res = offloadHistoricalImages(messages);

    expect(res.offloadedCount).toBe(2);
    expect(res.keptCount).toBe(2);
    expect(res.offloadedRefs).toHaveLength(2);
    expect(res.estimatedVisionTokensSaved).toBe(
      res.offloadedRefs[0].estimatedTokensSaved +
        res.offloadedRefs[1].estimatedTokensSaved,
    );
    // 1920x1080 scales to 1365x768 -> 3x2 = 6 tiles -> 85 + 6*170 = 1105 tokens
    expect(res.offloadedRefs[0].estimatedTokensSaved).toBe(1105);
    // HTTPS URL default -> 765 tokens
    expect(res.offloadedRefs[1].estimatedTokensSaved).toBe(
      DEFAULT_URL_VISION_TOKENS,
    );
    expect(res.estimatedVisionTokensSaved).toBe(1105 + 765);

    const m0Parts = res.messages[0].content;
    const m1Parts = res.messages[1].content;
    const m2Parts = res.messages[2].content;
    if (
      !Array.isArray(m0Parts) ||
      !Array.isArray(m1Parts) ||
      !Array.isArray(m2Parts)
    ) {
      throw new Error("expected array contents");
    }

    // Oldest two images offloaded
    expect(m0Parts[1].type).toBe("text");
    expect(m1Parts[0].type).toBe("text");
    if (m0Parts[1].type === "text" && m1Parts[0].type === "text") {
      expect(m0Parts[1].text).toMatch(
        /^\[Historical image offloaded \(~1105 vision tokens saved\); ref=[0-9a-f]{12}; re-read attachment if needed\]$/,
      );
      expect(m1Parts[0].text).toMatch(
        /^\[Historical image offloaded \(~765 vision tokens saved\); ref=[0-9a-f]{12}; re-read attachment if needed\]$/,
      );
      expect(isHistoricalImageOffloadTombstone(m0Parts[1].text)).toBe(true);
      expect(m0Parts[1].text).not.toContain("IMG_ONE");
      expect(m1Parts[0].text).not.toContain("secret_tok_2");
    }

    // Most recent two images preserved intact
    expect(m1Parts[1]).toEqual({ type: "image_url", image_url: { url: img3 } });
    expect(m2Parts[1]).toEqual({ type: "image_url", image_url: { url: img4 } });

    // Non-mutation guarantee
    expect(JSON.stringify(messages)).toBe(snapshot);

    // Idempotent when re-run on its own output
    const secondPass = offloadHistoricalImages(res.messages);
    expect(secondPass.offloadedCount).toBe(0);
    expect(secondPass.keptCount).toBe(2);
    expect(secondPass.estimatedVisionTokensSaved).toBe(0);
    expect(secondPass.messages).toEqual(res.messages);
  });

  it("respects custom keepRecentImages=0 and low-detail token accounting", () => {
    const messages = [
      {
        role: "user" as const,
        content: [
          {
            type: "image_url" as const,
            image_url: {
              url: "https://cdn.example.com/thumb.png",
              detail: "low",
            },
          },
        ],
      },
    ];

    expect(
      estimateImageVisionTokens(
        messages[0].content[0] as unknown as Record<string, unknown>,
      ),
    ).toBe(LOW_DETAIL_VISION_TOKENS);

    const res = offloadHistoricalImages(
      messages as unknown as MultimodalMessage[],
      { keepRecentImages: 0 },
    );
    expect(res.offloadedCount).toBe(1);
    expect(res.keptCount).toBe(0);
    expect(res.estimatedVisionTokensSaved).toBe(LOW_DETAIL_VISION_TOKENS);
  });
});

describe("ModalitySanitizerController & ModalitySanitizerService", () => {
  const service = new ModalitySanitizerService();
  const controller = new ModalitySanitizerController(service);

  it("runs full dry-run preview pipeline: image offload + modality degradation + length continuation + stitch", () => {
    const preview = controller.preview({
      targetModel: "o3-mini",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "https://cdn.example.com/img1.png" },
            },
            {
              type: "image_url",
              image_url: { url: "https://cdn.example.com/img2.png" },
            },
            {
              type: "image_url",
              image_url: { url: "https://cdn.example.com/img3.png" },
            },
          ],
        },
      ],
      requestParams: {
        reasoning_effort: "max",
      },
      imageOffload: {
        enabled: true,
        keepRecentImages: 1,
      },
      lengthRecovery: {
        finishReason: "length",
        replyContent:
          "## Findings\nAuth token sk-abcdefghijklmnopqrstuvwxyz1234567890 was rotated successfully and verified",
        tokensOut: 1024,
        continuationsUsed: 0,
        maxContinuations: 2,
        remainingTokenBudget: 4000,
        remainingWallClockMs: 30_000,
        sampleContinuationText: "successfully and verified in staging.",
      },
    });

    expect(preview.targetModel).toBe("o3-mini");
    expect(preview.catalogMatched).toBe(true);
    expect(preview.resolvedCapabilities.visionSupported).toBe(false);
    expect(preview.resolvedCapabilities.reasoningSupported).toBe(true);

    // 3 images -> 2 offloaded, 1 kept by Stage-1 offload
    expect(preview.imageOffload.enabled).toBe(true);
    expect(preview.imageOffload.offloadedCount).toBe(2);
    expect(preview.imageOffload.keptCount).toBe(1);
    expect(preview.imageOffload.estimatedVisionTokensSaved).toBe(
      2 * DEFAULT_URL_VISION_TOKENS,
    );

    // Remaining 1 image omitted by o3-mini non-vision sanitizer + effort clamped max -> high
    expect(preview.sanitization.stats.degraded).toBe(true);
    expect(preview.sanitization.stats.imagesOmitted).toBe(1);
    expect(preview.sanitization.stats.effortClampedFrom).toBe("max");
    expect(preview.sanitization.stats.effortClampedTo).toBe("high");
    expect(preview.sanitization.requestParams.reasoning_effort).toBe("high");

    // Length recovery truncated_text with scrubbed secret + deduplicated stitched reply
    expect(preview.lengthRecovery).not.toBeNull();
    expect(preview.lengthRecovery?.shouldContinue).toBe(true);
    expect(preview.lengthRecovery?.mode).toBe("truncated_text");
    expect(preview.lengthRecovery?.anchoredTail).not.toContain(
      "sk-abcdefghijklmnopqrstuvwxyz1234567890",
    );
    expect(preview.lengthRecovery?.anchoredTail).toContain("[REDACTED]");
    expect(preview.lengthRecovery?.stitchedReply).toBe(
      "## Findings\nAuth token sk-abcdefghijklmnopqrstuvwxyz1234567890 was rotated successfully and verified in staging.",
    );
  });

  it("supports disabling image offload so all images are evaluated by modality sanitizer", () => {
    const preview = controller.preview({
      targetModel: "deepseek-chat",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "https://cdn.example.com/a.png" },
            },
            {
              type: "image_url",
              image_url: { url: "https://cdn.example.com/b.png" },
            },
            {
              type: "image_url",
              image_url: { url: "https://cdn.example.com/c.png" },
            },
          ],
        },
      ],
      imageOffload: { enabled: false },
    });

    expect(preview.imageOffload.enabled).toBe(false);
    expect(preview.imageOffload.offloadedCount).toBe(0);
    expect(preview.imageOffload.keptCount).toBe(3);
    expect(preview.sanitization.stats.imagesOmitted).toBe(3);
    expect(preview.lengthRecovery).toBeNull();
  });

  it("validates request DTO under strict global ValidationPipe whitelist rules", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    const valid = (await pipe.transform(
      {
        targetModel: "o3-mini",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              {
                type: "image_url",
                image_url: { url: "https://cdn.example.com/a.png" },
              },
            ],
          },
        ],
        requestParams: { reasoning_effort: "max" },
        imageOffload: { enabled: true, keepRecentImages: 2 },
        lengthRecovery: {
          finishReason: "length",
          replyContent: "halfway...",
          tokensOut: 512,
        },
      },
      { type: "body", metatype: ModalitySanitizerPreviewRequestDto },
    )) as ModalitySanitizerPreviewRequestDto;

    expect(valid.targetModel).toBe("o3-mini");
    expect(Array.isArray(valid.messages?.[0].content)).toBe(true);
    expect(valid.requestParams).toEqual({ reasoning_effort: "max" });

    await expect(
      pipe.transform(
        {
          targetModel: "o3-mini",
          unexpectedField: "should-reject",
        },
        { type: "body", metatype: ModalitySanitizerPreviewRequestDto },
      ),
    ).rejects.toThrow();

    await expect(
      pipe.transform(
        {
          messages: [{ role: "hacker", content: "hi" }],
        },
        { type: "body", metatype: ModalitySanitizerPreviewRequestDto },
      ),
    ).rejects.toThrow();
  });

  it("enforces PreviewMessageDto.content string or <= 100 plain-object array under ValidationPipe", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    const validString = (await pipe.transform(
      {
        messages: [{ role: "user", content: "hello world" }],
      },
      { type: "body", metatype: ModalitySanitizerPreviewRequestDto },
    )) as ModalitySanitizerPreviewRequestDto;
    expect(validString.messages?.[0].content).toBe("hello world");

    const maxParts = Array.from({ length: 100 }, (_, idx) => ({
      type: "text",
      text: `part-${idx}`,
    }));
    const validParts = (await pipe.transform(
      {
        messages: [{ role: "user", content: maxParts }],
      },
      { type: "body", metatype: ModalitySanitizerPreviewRequestDto },
    )) as ModalitySanitizerPreviewRequestDto;
    expect(Array.isArray(validParts.messages?.[0].content)).toBe(true);
    expect((validParts.messages?.[0].content as unknown[]).length).toBe(100);

    const invalidContents: unknown[] = [
      12345,
      ["bad"],
      Array(101).fill({ type: "text" }),
      [null],
      [[]],
      null,
    ];

    for (const badContent of invalidContents) {
      let caught: unknown;
      try {
        await pipe.transform(
          {
            messages: [{ role: "user", content: badContent }],
          },
          { type: "body", metatype: ModalitySanitizerPreviewRequestDto },
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BadRequestException);
      expect((caught as BadRequestException).getStatus()).toBe(
        HttpStatus.BAD_REQUEST,
      );
    }
  });

  it("declares JwtAuthGuard + @Roles(ADMIN, USER) and NO @WriteGuard or @Public", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, ModalitySanitizerController),
    ).toBe("ai/modality-sanitizer");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, ModalitySanitizerController),
    ).toEqual([JwtAuthGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, ModalitySanitizerController)).toEqual(
      [UserRole.ADMIN, UserRole.USER],
    );
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, ModalitySanitizerController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, ModalitySanitizerController),
    ).toBeUndefined();

    const handler = ModalitySanitizerController.prototype.preview;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("preview");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
  });
});
