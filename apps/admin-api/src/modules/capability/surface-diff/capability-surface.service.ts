import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  canViewCapability,
  type CapabilityViewer,
} from "../capability-visibility";
import { Capability } from "../entities/capability.entity";
import {
  MAX_CODE_SAFETY_SCAN_BYTES,
  MAX_CODE_SAFETY_SCAN_FILES,
  buildWideningConsentPayload,
  diffDeclaredSurfaceWidening,
  extractDeclaredSurface,
  scanCapabilityCodeSafety,
  type CapabilityDeclaredSurface,
  type CodeSafetyFileInput,
  type CodeSafetyScanResult,
  type DeclaredSurfaceWideningDiff,
  type WideningConsentPayload,
} from "./capability-surface.util";

export interface DiffCapabilitySurfaceInput {
  previousManifest: Record<string, unknown>;
  nextManifest: Record<string, unknown>;
  acceptedSurfaceHash?: string;
}

export interface CapabilitySurfaceDiffResult extends DeclaredSurfaceWideningDiff {
  acceptedSurfaceHash: string | null;
  requiresConsent: boolean;
  consent: WideningConsentPayload | null;
}

export interface CapabilitySurfaceInspectResult {
  key: string;
  version: string;
  declaredSurface: CapabilityDeclaredSurface;
  declaredSurfaceHash: string;
}

const MAX_FILE_PATH_LENGTH = 512;
const MAX_CAPABILITY_KEY_LENGTH = 128;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid(detail: string): never {
  throw new AppError("VALIDATION_FAILED", { detail });
}

/**
 * Declared capability permission surface inspector, upgrade widening consent
 * gate, and static code-safety scanner (zero DB migration — reads `capabilities`).
 */
@Injectable()
export class CapabilitySurfaceService {
  constructor(
    @InjectRepository(Capability)
    private readonly capabilities: Repository<Capability>,
  ) {}

  /**
   * Compute canonical widening diff between `previousManifest` and `nextManifest`,
   * and evaluate whether upgrade consent is required (`requiresConsent`).
   */
  diffManifests(
    input: DiffCapabilitySurfaceInput,
  ): CapabilitySurfaceDiffResult {
    if (!isPlainObject(input?.previousManifest)) {
      invalid("previousManifest must be a plain object");
    }
    if (!isPlainObject(input?.nextManifest)) {
      invalid("nextManifest must be a plain object");
    }
    if (
      input.acceptedSurfaceHash !== undefined &&
      typeof input.acceptedSurfaceHash !== "string"
    ) {
      invalid("acceptedSurfaceHash must be a string when provided");
    }

    const diff = diffDeclaredSurfaceWidening(
      input.previousManifest,
      input.nextManifest,
    );
    const acceptedSurfaceHash = input.acceptedSurfaceHash ?? null;
    const requiresConsent =
      diff.hasWidening && input.acceptedSurfaceHash !== diff.nextHash;

    return {
      ...diff,
      acceptedSurfaceHash,
      requiresConsent,
      consent: requiresConsent ? buildWideningConsentPayload(diff) : null,
    };
  }

  /**
   * Programmatic enforcement gate for upgrade/install callers: throws HTTP 409
   * with the canonical `WideningConsentPayload` when widening is unacknowledged.
   */
  assertUpgradeConsent(
    input: DiffCapabilitySurfaceInput,
  ): CapabilitySurfaceDiffResult {
    const result = this.diffManifests(input);
    if (result.requiresConsent && result.consent) {
      throw new AppError("STATUS_CONFLICT", { detail: result.consent.message });
    }
    return result;
  }

  /**
   * Validate file count / byte caps (50 files, 512 KiB total UTF-8 content)
   * and execute the linear-time static code-safety scan.
   */
  scanCodeSafety(
    files: ReadonlyArray<CodeSafetyFileInput>,
  ): CodeSafetyScanResult {
    if (!Array.isArray(files)) {
      invalid("files must be an array");
    }
    if (files.length > MAX_CODE_SAFETY_SCAN_FILES) {
      invalid(
        `files must not exceed ${MAX_CODE_SAFETY_SCAN_FILES} entries (got ${files.length})`,
      );
    }

    let totalBytes = 0;
    for (let i = 0; i < files.length; i++) {
      const entry = files[i];
      if (!entry || typeof entry !== "object") {
        invalid(`files[${i}] must be an object`);
      }
      if (
        typeof entry.path !== "string" ||
        entry.path.trim().length === 0 ||
        entry.path.length > MAX_FILE_PATH_LENGTH
      ) {
        invalid(
          `files[${i}].path must be a non-empty string of at most ${MAX_FILE_PATH_LENGTH} chars`,
        );
      }
      if (typeof entry.content !== "string") {
        invalid(`files[${i}].content must be a string`);
      }
      totalBytes += Buffer.byteLength(entry.content, "utf8");
      if (totalBytes > MAX_CODE_SAFETY_SCAN_BYTES) {
        invalid(
          `total scanned content exceeds ${MAX_CODE_SAFETY_SCAN_BYTES} bytes (512 KiB)`,
        );
      }
    }

    return scanCapabilityCodeSafety(files);
  }

  /**
   * Load a capability's manifest from the `capabilities` table by `key`
   * (404 when missing or outside caller visibility) and return its canonical
   * declared permission surface + SHA-256 hash.
   */
  async inspectCapability(
    key: string,
    viewer?: CapabilityViewer | null,
  ): Promise<CapabilitySurfaceInspectResult> {
    if (
      typeof key !== "string" ||
      key.trim().length === 0 ||
      key.length > MAX_CAPABILITY_KEY_LENGTH
    ) {
      invalid(
        `key must be a non-empty string of at most ${MAX_CAPABILITY_KEY_LENGTH} chars`,
      );
    }

    const cap = await this.capabilities.findOne({ where: { key } });
    if (!cap) {
      throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);
    }
    if (viewer !== undefined && !canViewCapability(cap, viewer)) {
      throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);
    }

    const { declaredSurface, declaredSurfaceHash } = extractDeclaredSurface(
      cap.manifest,
    );

    return {
      key: cap.key,
      version: cap.version,
      declaredSurface,
      declaredSurfaceHash,
    };
  }
}
