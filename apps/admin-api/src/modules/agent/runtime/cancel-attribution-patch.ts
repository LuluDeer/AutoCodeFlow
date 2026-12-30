import { CancelReason } from "../../../common/utils/cancel-attribution";

export interface CancelAttributionInput {
  cancelReason?: CancelReason | null;
  cancelledBy?: string | null;
  cancelReasonDetail?: string | null;
}

/** Wave 100: only cancellation write paths pass attribution; other terminal paths leave all 3 columns NULL. */
export function cancelAttributionPatch(
  input: CancelAttributionInput,
): CancelAttributionInput {
  const patch: CancelAttributionInput = {};
  if (input.cancelReason !== undefined) patch.cancelReason = input.cancelReason;
  if (input.cancelledBy !== undefined) patch.cancelledBy = input.cancelledBy;
  if (input.cancelReasonDetail !== undefined)
    patch.cancelReasonDetail = input.cancelReasonDetail;
  return patch;
}
