import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { Sop } from "../entities/sop.entity";
import { SopVersion } from "../entities/sop-version.entity";
import type {
  SopDiffPreviewRequestDto,
  SopDiffResponseDto,
  SopVersionDiffQueryDto,
} from "./dto/sop-diff.dto";
import {
  compareSemverDesc,
  computeSopDiff,
  normalizeFrontMatterObject,
  normalizeNewlines,
  renderCanonicalSopMarkdown,
  splitSopMarkdownDocument,
  type ComputeSopDiffSide,
} from "./sop-diff.util";

function resolveActor(user: RequestUser | undefined): {
  userId: number | null;
  isAdmin: boolean;
} {
  if (!user) return { userId: null, isAdmin: false };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      userId: Number.isInteger(id) && id > 0 ? id : null,
      isAdmin: false,
    };
  }
  const id = Number(user.id);
  return {
    userId: Number.isInteger(id) && id > 0 ? id : null,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function isDraftToken(version: string): boolean {
  const lowered = version.trim().toLowerCase();
  return lowered === "draft" || lowered === "working";
}

function sortVersionsNewestFirst(
  versions: readonly SopVersion[],
): SopVersion[] {
  return [...versions].sort((a, b) => {
    const pubDiff = toTimestampMs(b.publishedAt) - toTimestampMs(a.publishedAt);
    if (pubDiff !== 0) return pubDiff;
    const semverDiff = compareSemverDesc(a.version, b.version);
    if (semverDiff !== 0) return semverDiff;
    return toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt);
  });
}

function buildVersionSide(version: SopVersion, sop: Sop): ComputeSopDiffSide {
  const frontMatter = normalizeFrontMatterObject(version.frontMatterJson);
  const bodyMarkdown = normalizeNewlines(version.bodyMarkdown ?? "");
  const rawMarkdown = renderCanonicalSopMarkdown(frontMatter, bodyMarkdown);
  const status =
    sop.status === "deprecated" && sop.currentVersion === version.version
      ? "deprecated"
      : "published";

  return {
    meta: {
      version: version.version,
      status,
      updatedAt: toIsoOrNull(version.publishedAt ?? version.createdAt),
      contentHash: version.contentHash ?? null,
      publishedBy: version.publishedBy ?? null,
      changelog: version.changelog ?? null,
    },
    rawMarkdown,
    bodyMarkdown,
    frontMatter,
  };
}

function buildWorkingDraftSide(sop: Sop): ComputeSopDiffSide {
  const frontMatter = normalizeFrontMatterObject(sop.frontMatterJson);
  const bodyMarkdown = normalizeNewlines(sop.bodyMarkdown ?? "");
  const rawMarkdown = renderCanonicalSopMarkdown(frontMatter, bodyMarkdown);

  return {
    meta: {
      version: "draft",
      status: sop.status,
      updatedAt: toIsoOrNull(sop.updatedAt ?? sop.createdAt),
      contentHash: null,
      publishedBy: sop.createdBy ?? null,
      changelog: null,
    },
    rawMarkdown,
    bodyMarkdown,
    frontMatter,
  };
}

function buildEmptyInitialSide(): ComputeSopDiffSide {
  return {
    meta: {
      version: null,
      status: "initial",
      updatedAt: null,
      contentHash: null,
      publishedBy: null,
      changelog: null,
    },
    rawMarkdown: "",
    bodyMarkdown: "",
    frontMatter: {},
  };
}

/**
 * SOP 版本结构化对比与安全变更审计服务（零写库）。
 */
@Injectable()
export class SopDiffService {
  constructor(
    @InjectRepository(Sop)
    private readonly sops: Repository<Sop>,
    @InjectRepository(SopVersion)
    private readonly versions: Repository<SopVersion>,
  ) {}

  /**
   * 对比指定 SOP 的两个版本。
   * - 缺省 toVersion 取当前最新版（若从未发布则取工作草稿）；
   * - 缺省 fromVersion 取 toVersion 的上一版本（若已是首个版本则以空基线对比）；
   * - 支持传入 draft / working 与当前工作副本实时比对。
   */
  async diffVersions(
    sopId: string,
    query: SopVersionDiffQueryDto = {},
    user?: RequestUser,
  ): Promise<SopDiffResponseDto> {
    const sop = await this.sops.findOne({ where: { id: sopId } });
    if (!sop) {
      throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId });
    }
    this.assertCanReadSop(sop, user);

    const rawVersions = await this.versions.find({
      where: { sopId: sop.id },
      order: { publishedAt: "DESC", createdAt: "DESC" },
    });
    const orderedVersions = sortVersionsNewestFirst(rawVersions);

    const requestedFrom = query.fromVersion?.trim() || undefined;
    const requestedTo = query.toVersion?.trim() || undefined;

    let toSide: ComputeSopDiffSide;
    let toIndex = -1;

    if (requestedTo) {
      if (isDraftToken(requestedTo)) {
        toSide = buildWorkingDraftSide(sop);
        toIndex = -1;
      } else {
        const idx = orderedVersions.findIndex((v) => v.version === requestedTo);
        if (idx === -1) {
          throw new AppError(ErrorCode.SOP_VERSION_NOT_FOUND, {
            slug: sop.slug,
            version: requestedTo,
          });
        }
        toSide = buildVersionSide(orderedVersions[idx], sop);
        toIndex = idx;
      }
    } else if (orderedVersions.length > 0) {
      const currentIdx = sop.currentVersion
        ? orderedVersions.findIndex((v) => v.version === sop.currentVersion)
        : 0;
      toIndex = currentIdx >= 0 ? currentIdx : 0;
      toSide = buildVersionSide(orderedVersions[toIndex], sop);
    } else {
      toSide = buildWorkingDraftSide(sop);
      toIndex = -1;
    }

    let fromSide: ComputeSopDiffSide;
    if (requestedFrom) {
      if (isDraftToken(requestedFrom)) {
        fromSide = buildWorkingDraftSide(sop);
      } else {
        const idx = orderedVersions.findIndex(
          (v) => v.version === requestedFrom,
        );
        if (idx === -1) {
          throw new AppError(ErrorCode.SOP_VERSION_NOT_FOUND, {
            slug: sop.slug,
            version: requestedFrom,
          });
        }
        fromSide = buildVersionSide(orderedVersions[idx], sop);
      }
    } else if (toIndex >= 0 && toIndex + 1 < orderedVersions.length) {
      fromSide = buildVersionSide(orderedVersions[toIndex + 1], sop);
    } else if (toIndex === -1 && orderedVersions.length > 0) {
      const latestIdx = sop.currentVersion
        ? orderedVersions.findIndex((v) => v.version === sop.currentVersion)
        : 0;
      fromSide = buildVersionSide(
        orderedVersions[latestIdx >= 0 ? latestIdx : 0],
        sop,
      );
    } else {
      fromSide = buildEmptyInitialSide();
    }

    return computeSopDiff({
      sopId: sop.id,
      slug: sop.slug,
      from: fromSide,
      to: toSide,
    });
  }

  /**
   * 编辑中草稿与基准版本的实时对比（纯内存计算，零落库）。
   */
  diffPreview(dto: SopDiffPreviewRequestDto): SopDiffResponseDto {
    const baseParsed = splitSopMarkdownDocument(dto.baseMarkdown);
    const targetParsed = splitSopMarkdownDocument(dto.targetMarkdown);

    const baseLabel = dto.baseVersionLabel?.trim() || "base";
    const targetLabel = dto.targetVersionLabel?.trim() || "draft";

    return computeSopDiff({
      from: {
        meta: {
          version: baseLabel,
          status: "preview",
          updatedAt: null,
        },
        rawMarkdown: normalizeNewlines(dto.baseMarkdown),
        bodyMarkdown: baseParsed.bodyMarkdown,
        frontMatter: baseParsed.frontMatter,
        parseError: baseParsed.parseError,
      },
      to: {
        meta: {
          version: targetLabel,
          status: "preview",
          updatedAt: null,
        },
        rawMarkdown: normalizeNewlines(dto.targetMarkdown),
        bodyMarkdown: targetParsed.bodyMarkdown,
        frontMatter: targetParsed.frontMatter,
        parseError: targetParsed.parseError,
      },
    });
  }

  /**
   * 复用与 SopValidateController 一致的 SOP 只读可见性策略：
   * - ADMIN 可读全部 SOP；
   * - 普通已认证用户仅可读 published 状态或本人创建的 SOP；
   * - 不可见时统一返回 SOP_NOT_FOUND，避免泄露他人草稿存在性。
   */
  private assertCanReadSop(sop: Sop, user: RequestUser | undefined): void {
    if (!user) return;
    const actor = resolveActor(user);
    if (actor.isAdmin) return;
    if (sop.status === "published") return;
    if (actor.userId !== null && sop.createdBy === `user:${actor.userId}`) {
      return;
    }
    throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId: sop.id });
  }
}
