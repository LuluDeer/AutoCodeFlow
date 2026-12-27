"""Streaming chunk-boundary-safe secret value redactor for task logs & errors.

Scrubs injected secret values (``req.secrets`` values with ``len >= 6``,
``AUTOFLOW_CALLBACK_TOKEN``, and their URL-encoded representations) across
arbitrary stdout/stderr chunk boundaries BEFORE data reaches
``BoundedLogBuffer``, the on-disk execution log file, ``LogStreamPusher``, or
callback ``errorMessage``.

Design properties:
  * **Chunk-boundary safe**: holds back only the longest trailing suffix that
    is a proper prefix of a known secret pattern. Non-matching lines emit with
    zero latency so real-time streaming is unaffected.
  * **Overlap / prefix-shadow safe**: patterns are sorted longest-first and
    leftmost matches that could still extend into a longer pattern at the end
    of the current buffer are deferred until the next chunk or ``flush()``.
    The streamed output therefore matches ``redact_text(full_stream)`` for
    every possible chunk split.
  * **Fast no-op path**: when no secret values qualify, ``redact_chunk`` and
    ``redact_text`` return the input string directly with zero regex work.
"""
from __future__ import annotations

import re
from typing import Any, Iterable, Mapping
from urllib.parse import quote, quote_plus

MIN_SECRET_LENGTH = 6
REDACTED_PLACEHOLDER = '[REDACTED]'

_PCT_HEX_RE = re.compile(r'%[0-9A-F]{2}')


def _expand_variants(value: str, min_length: int) -> list[str]:
    """Return raw value plus distinct URL-encoded representations meeting min_length."""
    if len(value) < min_length:
        return []
    variants: list[str] = [value]
    for encoded in (quote(value, safe=''), quote_plus(value)):
        if encoded and len(encoded) >= min_length and encoded not in variants:
            variants.append(encoded)
        # Also catch lowercase percent-encoding (e.g. %2f vs %2F) produced by
        # some HTTP libraries / scripts.
        lower_hex = _PCT_HEX_RE.sub(lambda m: m.group(0).lower(), encoded)
        if lower_hex and len(lower_hex) >= min_length and lower_hex not in variants:
            variants.append(lower_hex)
    return variants


def collect_secret_values(
    secrets: Mapping[str, Any] | None = None,
    *,
    extra_secrets: Iterable[str | None] = (),
    min_length: int = MIN_SECRET_LENGTH,
) -> tuple[str, ...]:
    """Collect deduplicated secret patterns (longest first) for redaction.

    Includes:
      - Non-None values from ``secrets`` whose string form has ``len >= min_length``;
      - Non-empty string values from ``extra_secrets`` (e.g. ``AUTOFLOW_CALLBACK_TOKEN``);
      - URL-encoded variants (``quote(..., safe='')``, ``quote_plus(...)``, and
        lowercase ``%xx`` hex variants) of every qualifying secret.
    """
    seen: set[str] = set()
    raw_values: list[str] = []

    if isinstance(secrets, Mapping):
        for val in secrets.values():
            if val is None or isinstance(val, bool):
                continue
            text = str(val)
            if len(text) >= min_length:
                raw_values.append(text)

    for extra in extra_secrets:
        if isinstance(extra, str) and len(extra) >= min_length:
            raw_values.append(extra)

    for raw in raw_values:
        for variant in _expand_variants(raw, min_length):
            seen.add(variant)

    # Longest first so alternation prefers longer secrets sharing a prefix.
    return tuple(sorted(seen, key=lambda s: (-len(s), s)))


class SecretStreamRedactor:
    """Stateful streaming secret-value scrubber safe across chunk boundaries."""

    def __init__(
        self,
        patterns: Iterable[str] = (),
        *,
        replacement: str = REDACTED_PLACEHOLDER,
        min_length: int = MIN_SECRET_LENGTH,
    ) -> None:
        cleaned = sorted(
            {p for p in patterns if isinstance(p, str) and len(p) >= min_length},
            key=lambda s: (-len(s), s),
        )
        self._patterns: tuple[str, ...] = tuple(cleaned)
        self._replacement = replacement
        self._pending: str = ''
        self._max_len: int = max((len(p) for p in self._patterns), default=0)
        self._by_first_char: dict[str, tuple[str, ...]] = {}
        if self._patterns:
            grouped: dict[str, list[str]] = {}
            for pat in self._patterns:
                grouped.setdefault(pat[0], []).append(pat)
            self._by_first_char = {ch: tuple(pats) for ch, pats in grouped.items()}
            self._regex: re.Pattern[str] | None = re.compile(
                '|'.join(re.escape(p) for p in self._patterns)
            )
        else:
            self._regex = None

    @classmethod
    def from_secrets(
        cls,
        secrets: Mapping[str, Any] | None = None,
        *,
        extra_secrets: Iterable[str | None] = (),
        replacement: str = REDACTED_PLACEHOLDER,
        min_length: int = MIN_SECRET_LENGTH,
    ) -> 'SecretStreamRedactor':
        """Build a redactor from task ``req.secrets`` + optional extra secrets."""
        patterns = collect_secret_values(
            secrets,
            extra_secrets=extra_secrets,
            min_length=min_length,
        )
        return cls(patterns, replacement=replacement, min_length=min_length)

    @property
    def active(self) -> bool:
        """Whether at least one secret pattern is configured."""
        return self._regex is not None

    def _can_extend_to_longer_pattern(self, suffix: str) -> bool:
        """Return True if ``suffix`` is a proper prefix of any pattern."""
        suffix_len = len(suffix)
        if suffix_len == 0 or suffix_len >= self._max_len:
            return False
        candidates = self._by_first_char.get(suffix[0])
        if not candidates:
            return False
        for pat in candidates:
            if len(pat) > suffix_len and pat.startswith(suffix):
                return True
        return False

    def _trailing_prefix_holdback(self, text: str) -> int:
        """Length of longest non-empty suffix of ``text`` that is a proper prefix of a pattern."""
        if not text or self._max_len <= 1:
            return 0
        start_min = max(0, len(text) - (self._max_len - 1))
        by_first = self._by_first_char
        for idx in range(start_min, len(text)):
            candidates = by_first.get(text[idx])
            if not candidates:
                continue
            suffix = text[idx:]
            suffix_len = len(suffix)
            for pat in candidates:
                if len(pat) > suffix_len and pat.startswith(suffix):
                    return suffix_len
        return 0

    def redact_chunk(self, chunk: str) -> str:
        """Scrub a streamed chunk, holding back any trailing partial secret prefix."""
        if not chunk:
            return ''
        if self._regex is None:
            return chunk

        buf = self._pending + chunk
        self._pending = ''

        out: list[str] = []
        cursor = 0
        for match in self._regex.finditer(buf):
            start, end = match.start(), match.end()
            # If the remaining slice starting at this match could still extend
            # into a longer secret once more bytes arrive, defer it.
            if self._can_extend_to_longer_pattern(buf[start:]):
                if start > cursor:
                    out.append(buf[cursor:start])
                self._pending = buf[start:]
                return ''.join(out)
            if start > cursor:
                out.append(buf[cursor:start])
            out.append(self._replacement)
            cursor = end

        tail = buf[cursor:]
        holdback = self._trailing_prefix_holdback(tail)
        if holdback:
            emit_end = len(tail) - holdback
            if emit_end > 0:
                out.append(tail[:emit_end])
            self._pending = tail[emit_end:]
        elif tail:
            out.append(tail)

        return ''.join(out)

    def flush(self) -> str:
        """Flush buffered tail at stream EOF/cancellation (scrubbing any complete match)."""
        if not self._pending:
            return ''
        pending = self._pending
        self._pending = ''
        if self._regex is None:
            return pending
        return self._regex.sub(self._replacement, pending)

    def redact_text(self, text: str | None) -> str | None:
        """Stateless one-shot redaction for complete strings (e.g. errorMessage)."""
        if text is None or not text or self._regex is None:
            return text
        return self._regex.sub(self._replacement, text)
