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
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../../project/project.entity";
import { UserRole } from "../../../users/entities/user.entity";
import { ActiveMemoryRecallController } from "../active-memory-recall.controller";
import type { ActiveMemoryRecallService } from "../active-memory-recall.service";
import { ActiveMemoryRecallPreviewRequestDto } from "../dto/active-memory-recall.dto";

describe("ActiveMemoryRecallController (BE-10)", () => {
  it("declares exact route, HTTP 200 status, JwtAuthGuard, @Roles(ADMIN, USER), and NO @WriteGuard/@Public", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, ActiveMemoryRecallController),
    ).toBe("memory/active-recall");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, ActiveMemoryRecallController),
    ).toEqual([JwtAuthGuard]);
    expect(
      Reflect.getMetadata(ROLES_KEY, ActiveMemoryRecallController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, ActiveMemoryRecallController),
    ).toBeUndefined();

    const handler = ActiveMemoryRecallController.prototype.preview;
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

  it("delegates preview to ActiveMemoryRecallService with authenticated viewer and dto", async () => {
    const mockResult = {
      decision: "skip" as const,
      reason: "no_recall_intent_signals" as const,
      intentSignals: [],
      latencyMs: 1,
      capsuleTokens: 0,
      capsuleText: "",
      citations: [],
      overlapThreshold: 0.35,
      flatOverlapScore: 0,
      turnKind: "chat",
      maxCapsuleTokens: 500,
      degradedSources: [],
    };
    const mockService = {
      preview: jest.fn().mockResolvedValue(mockResult),
    } as unknown as ActiveMemoryRecallService;

    const controller = new ActiveMemoryRecallController(mockService);
    const viewer: AuthUser = {
      id: 9,
      username: "bob",
      email: "bob@example.com",
      role: UserRole.USER,
      isActive: true,
    };
    const dto: ActiveMemoryRecallPreviewRequestDto = {
      userMessage: "Current queue status?",
      flatOverlapScore: 0.1,
    };

    const result = await controller.preview(dto, viewer);
    expect(result).toBe(mockResult);
    expect(mockService.preview).toHaveBeenCalledWith(viewer, dto);
  });

  it("validates ActiveMemoryRecallPreviewRequestDto bounds cleanly", async () => {
    const valid = plainToInstance(ActiveMemoryRecallPreviewRequestDto, {
      userMessage: "上周我们之前决定的方案",
      flatOverlapScore: 0.2,
      turnKind: "chat",
      maxCapsuleTokens: 500,
      maxCitations: 6,
    });
    expect(await validate(valid)).toHaveLength(0);

    const invalid = plainToInstance(ActiveMemoryRecallPreviewRequestDto, {
      userMessage: "",
      flatOverlapScore: 1.5,
      maxCapsuleTokens: 900,
      employeeId: "not-a-uuid",
    });
    const errors = await validate(invalid);
    const props = errors.map((e) => e.property);
    expect(props).toEqual(
      expect.arrayContaining([
        "userMessage",
        "flatOverlapScore",
        "maxCapsuleTokens",
        "employeeId",
      ]),
    );
  });

  it("accepts DEFAULT_PROJECT_ID (00000000-0000-0000-0000-000000000001) via ValidationPipe and rejects non-UUID employeeId", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    const accepted = (await pipe.transform(
      {
        userMessage: "上周我们之前决定的方案",
        employeeId: DEFAULT_PROJECT_ID,
      },
      { type: "body", metatype: ActiveMemoryRecallPreviewRequestDto },
    )) as ActiveMemoryRecallPreviewRequestDto;

    expect(accepted).toBeInstanceOf(ActiveMemoryRecallPreviewRequestDto);
    expect(accepted.employeeId).toBe("00000000-0000-0000-0000-000000000001");

    await expect(
      pipe.transform(
        {
          userMessage: "上周我们之前决定的方案",
          employeeId: "not-a-uuid",
        },
        { type: "body", metatype: ActiveMemoryRecallPreviewRequestDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
