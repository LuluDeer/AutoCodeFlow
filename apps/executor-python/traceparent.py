"""RT-02: W3C Trace Context `traceparent` validation shared by the Python
executor (HTTP accept, pull accept, callback header/payload).

Contract is byte-for-byte the same as executor-node/src/traceparent.ts:
lowercase hex only, exact field widths `version-traceId-parentId-flags`,
reject version `ff` and all-zero trace-id / parent-id. Pure and total:
never raises on arbitrary input.
"""
import re
from typing import Any

_TRACEPARENT_RE = re.compile(
    r'[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}'
)
_ZERO_TRACE_ID = '0' * 32
_ZERO_PARENT_ID = '0' * 16


def is_valid_traceparent(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    # fullmatch (not `$`): a trailing newline must NOT be accepted.
    if _TRACEPARENT_RE.fullmatch(value) is None:
        return False
    if value[0:2] == 'ff':
        return False
    if value[3:35] == _ZERO_TRACE_ID:
        return False
    if value[36:52] == _ZERO_PARENT_ID:
        return False
    return True
