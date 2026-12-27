/**
 * SOP Parameterized Launch, Static Validator & Single-Step Dry-Run Debugger API client.
 *
 * Backend controller: `apps/admin-api/src/modules/sop/step-debug/**` (`@Controller('sop-step-debug')`).
 * `client` baseURL already includes `/api`, so relative paths `/sop-step-debug/...` are used.
 *
 * All contract interfaces and types live in `pages/sops/sopStepDebugTypes` and are
 * re-exported here strictly via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import type {
  DebugSopStepRequest,
  DebugSopStepResponse,
  SopStepDebugSchemaResponse,
  ValidateSopMarkdownRequest,
  ValidateSopMarkdownResponse,
} from '../pages/sops/sopStepDebugTypes';

export type {
  DebugSopStepGatePolicySummary,
  DebugSopStepOutputSchemaResult,
  DebugSopStepRequest,
  DebugSopStepResponse,
  JsonObjectParseResult,
  OptionalJsonParseResult,
  ParamValidationErrorKind,
  SopApproverPolicy,
  SopCandidateCategory,
  SopCandidateParam,
  SopDiagnosticCategory,
  SopParamFieldError,
  SopParamType,
  SopParameterDef,
  SopParsedStep,
  SopSchemaEnforcement,
  SopStaticDiagnostic,
  SopStaticDiagnosticSeverity,
  SopStepDebugSchemaResponse,
  SopStepDebuggerDrawerProps,
  SopStepDebuggerTabKey,
  SopStepGateDef,
  SopValidatorFinding,
  TemplatePreviewResult,
  TemplatePreviewSegment,
  ValidateSopMarkdownRequest,
  ValidateSopMarkdownResponse,
} from '../pages/sops/sopStepDebugTypes';

/**
 * Fetch launch parameter schema, parsed steps, gates, and assembled markdown for an SOP.
 * `GET /api/sop-step-debug/:sopId/schema`
 */
export function getSopStepDebugSchema(
  sopId: string,
  signal?: AbortSignal,
): Promise<SopStepDebugSchemaResponse> {
  return client.get<SopStepDebugSchemaResponse>(
    `/sop-step-debug/${encodeURIComponent(sopId)}/schema`,
    signal ? { signal, skipGlobalToast: true } : { skipGlobalToast: true },
  );
}

/**
 * Run zero-mutation static validation + parameter/step extraction against SOP Markdown.
 * `POST /api/sop-step-debug/validate-markdown`
 */
export function validateSopMarkdownStatic(
  body: ValidateSopMarkdownRequest,
  signal?: AbortSignal,
): Promise<ValidateSopMarkdownResponse> {
  return client.post<ValidateSopMarkdownResponse>(
    '/sop-step-debug/validate-markdown',
    body,
    signal ? { signal, skipGlobalToast: true } : { skipGlobalToast: true },
  );
}

/**
 * Execute an isolated single-step dry-run (`dryRunTools: true`, zero production mutation).
 * `POST /api/sop-step-debug/:sopId/debug-step`
 */
export function debugSopStep(
  sopId: string,
  body: DebugSopStepRequest,
  signal?: AbortSignal,
): Promise<DebugSopStepResponse> {
  return client.post<DebugSopStepResponse>(
    `/sop-step-debug/${encodeURIComponent(sopId)}/debug-step`,
    { ...body, dryRunTools: true },
    signal ? { signal, skipGlobalToast: true } : { skipGlobalToast: true },
  );
}

export const sopStepDebugApi = {
  getSchema: getSopStepDebugSchema,
  validateMarkdown: validateSopMarkdownStatic,
  debugStep: debugSopStep,
};
