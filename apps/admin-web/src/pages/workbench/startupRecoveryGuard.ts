/**
 * Fail-closed consumer of the startup decision published by `runStartupRecovery()`.
 *
 * Only `authoritative-recovery-required` AND `recoveryMayInit === 'false'` blocks
 * new-session initialization and authoritative layout snapshot overwrites. Other
 * decisions (including `restore`, whose `mayInitializeNewSession` is also false)
 * and missing/unknown dataset values leave existing shell semantics untouched.
 */
export const AUTHORITATIVE_RECOVERY_DECISION = 'authoritative-recovery-required';

export function isAuthoritativeRecoveryRequired(
  root?: { readonly dataset?: DOMStringMap } | null,
): boolean {
  const dataset = root?.dataset;
  if (!dataset) return false;
  return dataset.recoveryDecision === AUTHORITATIVE_RECOVERY_DECISION
    && dataset.recoveryMayInit === 'false';
}
