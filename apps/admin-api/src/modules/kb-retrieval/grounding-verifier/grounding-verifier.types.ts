import type { KbDocSensitivity } from "../../knowledge-base/entities/kb-doc.entity";

/** Claim-level verification status. */
export type GroundingClaimStatus =
  "supported" | "partially_supported" | "unsupported" | "broken_citation";

/** Overall reply grounding verdict. */
export type GroundingVerdict =
  "grounded" | "needs_review" | "hallucination_risk";

/** Confidentiality or secret-exposure alert kind. */
export type ConfidentialityAlertKind =
  "confidential_verbatim_quote" | "unredacted_secret";

/** Alert severity level. */
export type ConfidentialityAlertSeverity = "high" | "critical";

/** Origin of a resolved verification source. */
export type GroundingSourceOrigin = "inline" | "kb_doc";

/** Structured factual entity category checked for exact consistency. */
export type GroundingNumericKind =
  "port" | "error_code" | "percentage" | "version" | "number";

/** Verification thresholds (pure domain constants). */
export const GROUNDING_SUPPORTED_OVERLAP_THRESHOLD = 0.45;
export const GROUNDING_PARTIAL_OVERLAP_THRESHOLD = 0.22;
export const GROUNDING_SUGGESTION_OVERLAP_THRESHOLD = 0.22;
export const GROUNDING_MAX_SUGGESTED_CITATIONS = 3;
export const GROUNDING_MAX_MATCHED_TERMS = 16;
export const GROUNDING_MAX_SNIPPET_CHARS = 240;

/** Input bounds enforced by both DTO validation and service layer. */
export const GROUNDING_MAX_REPLY_CHARS = 20_000;
export const GROUNDING_MAX_INLINE_SOURCES = 30;
export const GROUNDING_MAX_SOURCE_CONTENT_CHARS = 20_000;
export const GROUNDING_MAX_SOURCE_TITLE_CHARS = 200;
export const GROUNDING_MAX_KB_DOC_IDS = 20;

/**
 * Safe masked placeholder for confidential sources in HTTP responses.
 * Verification runs server-side against real content, while returned snippets
 * NEVER expose confidential document excerpts.
 */
export const CONFIDENTIAL_GROUNDING_MASKED_SNIPPET =
  "[机密内容已脱敏] 该来源标记为机密级（confidential），已完成忠实度校验并隐藏原文片段。";

/** Extracted factual sentence from a bilingual ZH/EN markdown reply. */
export interface ExtractedReplyClaim {
  /** 1-based claim ordinal. */
  index: number;
  /** Original cleaned sentence text (with inline [n] citations preserved). */
  text: string;
  /** Sentence text with inline [n] citation brackets removed. */
  plainText: string;
  /** Deduplicated citation indices in order of appearance (may contain invalid values). */
  citationIndices: number[];
}

/** Internal verification source passed into the pure grounding engine. */
export interface GroundingVerificationSource {
  /** 1-based citation index matching `[n]` in the reply. */
  citationIndex: number;
  origin: GroundingSourceOrigin;
  docId: string | null;
  chunkId: string | null;
  title: string;
  /** Full unmasked text used strictly server-side for verification. */
  content: string;
  sensitivity: KbDocSensitivity;
}

/** Extracted structured number / identifier from a claim or source. */
export interface FactualEntity {
  kind: GroundingNumericKind;
  value: string;
}

/** Per-entity consistency check outcome. */
export interface GroundingNumericCheck {
  kind: GroundingNumericKind;
  value: string;
  matched: boolean;
}

/** Candidate unreferenced source suggested as a citation for a claim. */
export interface GroundingSuggestedCitation {
  citationIndex: number;
  docId: string | null;
  title: string;
  overlapScore: number;
  sensitivity: KbDocSensitivity;
  isMasked: boolean;
}

/** Detailed verification report for a single extracted claim. */
export interface GroundingClaimReport {
  index: number;
  text: string;
  citationIndices: number[];
  validCitations: number[];
  brokenCitations: number[];
  status: GroundingClaimStatus;
  overlapScore: number;
  matchedTerms: string[];
  numericChecks: GroundingNumericCheck[];
  hasNumericMismatch: boolean;
  suggestedCitations: GroundingSuggestedCitation[];
  reason: string;
}

/** Confidentiality leak or unredacted secret alert. */
export interface GroundingConfidentialityAlert {
  kind: ConfidentialityAlertKind;
  severity: ConfidentialityAlertSeverity;
  claimIndex: number | null;
  sourceIndex: number | null;
  docId: string | null;
  sourceTitle: string | null;
  matchedLength: number | null;
  redactedPreview: string | null;
  message: string;
}

/** Sanitized & confidentiality-masked source summary returned in HTTP responses. */
export interface GroundingSourceSummary {
  citationIndex: number;
  origin: GroundingSourceOrigin;
  docId: string | null;
  chunkId: string | null;
  title: string;
  sensitivity: KbDocSensitivity;
  isMasked: boolean;
  snippet: string;
  citedByCount: number;
}

/** Pure engine output from `verifyReplyGrounding`. */
export interface GroundingVerificationReport {
  faithfulnessScore: number;
  citationCoveragePct: number;
  verdict: GroundingVerdict;
  totalClaims: number;
  citedClaimCount: number;
  supportedCount: number;
  partiallySupportedCount: number;
  unsupportedCount: number;
  brokenCitationCount: number;
  maskedSourceCount: number;
  claims: GroundingClaimReport[];
  sources: GroundingSourceSummary[];
  confidentialityAlerts: GroundingConfidentialityAlert[];
}
