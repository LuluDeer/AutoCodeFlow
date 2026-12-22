/**
 * RT-02: W3C Trace Context `traceparent` validation shared by every
 * executor-node consumer (push accept, pull accept, callback header/payload).
 *
 * Contract: lowercase hex only, exact field widths
 * `version-traceId-parentId-flags`, reject version `ff` and all-zero
 * trace-id / parent-id. Pure and total: never throws on arbitrary input.
 */
const TRACEPARENT_RE = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_PARENT_ID = '0'.repeat(16);

export function isValidTraceparent(value: unknown): value is string {
  if (typeof value !== 'string' || !TRACEPARENT_RE.test(value)) return false;
  if (value.slice(0, 2) === 'ff') return false;
  if (value.slice(3, 35) === ZERO_TRACE_ID) return false;
  if (value.slice(36, 52) === ZERO_PARENT_ID) return false;
  return true;
}
