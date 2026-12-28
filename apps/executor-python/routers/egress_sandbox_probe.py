"""Pre-deploy egress proxy probe & non-destructive sandbox self-test endpoints.

Exposes (mounted under ``/api`` — 100% contract parity with ``executor-node``):
  - ``POST /api/probe-egress`` — evaluates target URLs (and optional proxy URL)
    against hardened SSRF guards and effective ``network_policy`` (allowlist,
    private-network policy, ``NO_PROXY``, redacted proxy origin), optionally
    performing bounded live ``HEAD`` probes via an injectable async probe
    function when ``dryRunPolicyOnly=False``.
  - ``POST /api/sandbox/self-test`` — non-destructive sandbox readiness report
    covering ``bwrap`` availability/version, symlink-safe ``workDir``
    writability, ``build_sandbox_cmd`` mount ordering (``--tmpfs /tmp`` before
    ``--bind`` and ``--ro-bind``), and child/prepare env scrubbing verification.
"""
from __future__ import annotations

import asyncio
import base64
from collections.abc import Awaitable, Callable, Iterable
from datetime import datetime, timezone
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any, Literal
from urllib.parse import unquote, urlsplit, urlunsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
import httpcore
import httpx
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, ValidationError

from admin_api import (
    _AWS_IPV6_IMDS,
    _METADATA_HOSTNAMES,
    _NAT64_LOCAL_USE_PREFIX,
    _NAT64_WELL_KNOWN_PREFIX,
    _is_unsafe_admin_ip,
    sanitize_admin_api_origin,
)
from auth import verify_token
from config import settings
import network_policy
from routers import execute as execute_module
import sandbox as sandbox_module

logger = logging.getLogger(__name__)

RUNTIME_LABEL = 'python'

PROBE_MIN_URLS: int = 1
PROBE_MAX_URLS: int = 10
PROBE_MAX_URL_LENGTH: int = 2048
PROBE_DEFAULT_TIMEOUT_MS: int = 3000
PROBE_MIN_TIMEOUT_MS: int = 500
PROBE_MAX_TIMEOUT_MS: int = 10_000
PROBE_DNS_TIMEOUT_SECONDS: float = 2.0
BWRAP_VERSION_TIMEOUT_SECONDS: float = 2.0

_CRED_IN_URL_RE = re.compile(r'([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s@]+@')
_BASIC_AUTH_HEADER_RE = re.compile(r'\bBasic\s+[A-Za-z0-9+/=]{4,}', re.IGNORECASE)
_IPV4_IMDS = ipaddress.IPv4Address('169.254.169.254')

_CLOUD_METADATA_HOSTNAMES: frozenset[str] = frozenset({
    *_METADATA_HOSTNAMES,
    'metadata.azure.internal',
    'instance-data',
    'instance-data.ec2.internal',
    'metadata.tencentyun.com',
    'metadata.aliyun.com',
    'metadata.packet.net',
    'metadata.platformequinix.com',
})

_ALLOW_HOSTS_ENV_KEYS: tuple[str, ...] = (
    'EXECUTOR_EGRESS_ALLOW_HOSTS',
    'EGRESS_ALLOW_HOSTS',
    'EXECUTOR_ALLOW_HOSTS',
)

_ENV_PROXY_KEYS_GENERAL: tuple[str, ...] = (
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'all_proxy',
)
_ENV_PROXY_KEYS_BY_SCHEME: dict[str, tuple[str, ...]] = {
    'https': ('HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'),
    'http': ('HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'),
}

_REQUIRED_SCRUBBED_SECRET_KEYS: tuple[str, ...] = (
    'EXECUTOR_SHARED_TOKEN',
    'EXECUTOR_SECRET',
    'EXECUTION_CALLBACK_SECRET',
    'ADMIN_API_TOKEN',
)
_EXTRA_FORBIDDEN_WHITELIST_KEYS: tuple[str, ...] = (
    'DATABASE_URL',
    'JWT_SECRET',
    'AWS_SECRET_ACCESS_KEY',
)

PolicyMode = Literal['allowlist', 'unrestricted_public']
ProbeFn = Callable[[str, str | None, int], Awaitable[dict[str, Any]]]
HostResolver = Callable[[str], list[str]]

_egress_probe_fn: ProbeFn | None = None
_dns_resolver_fn: HostResolver | None = None

router = APIRouter()


class ProbeEgressRequest(BaseModel):
    """Strict validated request body for ``POST /api/probe-egress``."""

    model_config = ConfigDict(extra='forbid')

    urls: list[StrictStr] = Field(
        ...,
        min_length=PROBE_MIN_URLS,
        max_length=PROBE_MAX_URLS,
    )
    proxyUrl: StrictStr | None = None
    timeoutMs: StrictInt = Field(
        default=PROBE_DEFAULT_TIMEOUT_MS,
        ge=PROBE_MIN_TIMEOUT_MS,
        le=PROBE_MAX_TIMEOUT_MS,
    )
    dryRunPolicyOnly: StrictBool = True


def _iso_utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .isoformat(timespec='milliseconds')
        .replace('+00:00', 'Z')
    )


def _extract_secret_tokens_from_url(raw_url: str | None) -> list[str]:
    """Collect raw/decoded userinfo & Basic-auth tokens so they are always scrubbed."""
    if not raw_url or not isinstance(raw_url, str):
        return []
    secrets: set[str] = set()
    try:
        parsed = urlsplit(raw_url.strip())
        if parsed.username:
            secrets.add(parsed.username)
            secrets.add(unquote(parsed.username))
        if parsed.password:
            secrets.add(parsed.password)
            secrets.add(unquote(parsed.password))
        if parsed.username is not None or parsed.password is not None:
            user = unquote(parsed.username or '')
            pwd = unquote(parsed.password or '')
            b64 = base64.b64encode(f'{user}:{pwd}'.encode('utf-8')).decode('ascii')
            secrets.add(b64)
    except ValueError:
        match = re.search(r'//([^/@\s]+)@', raw_url)
        if match:
            userinfo = match.group(1)
            secrets.add(userinfo)
            for part in userinfo.split(':'):
                if part:
                    secrets.add(part)
                    secrets.add(unquote(part))
    return [token for token in secrets if len(token) >= 3]


def _scrub_credentials_from_text(
    text: str,
    extra_secrets: tuple[str, ...] | list[str] = (),
) -> str:
    """Strip embedded URL credentials, Basic auth headers, and proxy secret values."""
    if not text:
        return ''
    out = _CRED_IN_URL_RE.sub(r'\1***@', text)
    out = _BASIC_AUTH_HEADER_RE.sub('Basic ***', out)
    for secret in extra_secrets:
        if secret and len(secret) >= 3 and secret in out:
            out = out.replace(secret, '***')
    return out


def set_egress_probe_fn(fn: ProbeFn | None) -> None:
    """Install a custom async probe function for ``dryRunPolicyOnly=False`` (or None for default)."""
    global _egress_probe_fn
    _egress_probe_fn = fn


def set_dns_resolver_fn(fn: HostResolver | None) -> None:
    """Install a custom host DNS resolver for deterministic SSRF checks (or None for default)."""
    global _dns_resolver_fn
    _dns_resolver_fn = fn


def reset_probe_hooks_for_test() -> None:
    """Restore default probe and DNS resolver hooks between tests."""
    global _egress_probe_fn, _dns_resolver_fn
    _egress_probe_fn = None
    _dns_resolver_fn = None


# ---------------------------------------------------------------------------
# 1. Hardened SSRF / Effective Network Policy / Proxy & Live Egress Probe
# ---------------------------------------------------------------------------


def _effective_allow_private_network() -> bool:
    return bool(
        getattr(settings, 'allow_private_network', False)
        or network_policy.private_network_allowed()
    )


def _has_control_or_whitespace(raw: str) -> bool:
    return any(
        ord(ch) < 0x20 or ord(ch) == 0x7F or ch.isspace() or ch == '\\'
        for ch in raw
    )


def _format_host_port(hostname: str, port: int | None) -> str:
    host = f'[{hostname.lower()}]' if ':' in hostname else hostname.lower()
    return f'{host}:{port}' if port is not None else host


def _sanitize_target_url(raw: str) -> str:
    """Return a credential-free normalized URL safe to echo in probe results."""
    if not isinstance(raw, str):
        return '<invalid-url>'
    candidate = raw.strip()
    if not candidate or len(candidate) > PROBE_MAX_URL_LENGTH or _has_control_or_whitespace(candidate):
        return '<invalid-url>'
    try:
        parsed = urlsplit(candidate)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return '<invalid-url>'
    if not scheme or not hostname:
        return '<invalid-url>'
    has_creds = (
        parsed.username is not None
        or parsed.password is not None
        or '@' in parsed.netloc
    )
    netloc = _format_host_port(hostname, port)
    query = '' if has_creds else parsed.query
    return urlunsplit((scheme, netloc, parsed.path, query, ''))


def _normalize_host_token(hostname: str) -> str:
    host_clean = (hostname or '').strip().strip('[]').lower().rstrip('.')
    if not host_clean:
        return ''
    return host_clean.split('%', 1)[0]


def _is_cloud_metadata_hostname(host_clean: str) -> bool:
    if not host_clean:
        return False
    if host_clean in _CLOUD_METADATA_HOSTNAMES:
        return True
    return host_clean.endswith('.metadata.google.internal')


def _is_cloud_metadata_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address):
        return ip == _AWS_IPV6_IMDS or network_policy.is_metadata_address(str(ip))
    return ip == _IPV4_IMDS or network_policy.is_metadata_address(str(ip))


def _classify_ip_for_egress(
    ip: ipaddress.IPv4Address | ipaddress.IPv6Address,
    *,
    allow_private: bool,
) -> tuple[str | None, str | None]:
    """Classify an IP literal/resolved IP under hardened SSRF + network_policy.

    Returns ``(blocked_reason, restricted_category)``; ``(None, None)`` means allowed.
    """
    if isinstance(ip, ipaddress.IPv6Address):
        if _is_cloud_metadata_ip(ip):
            return 'metadata_address', 'reserved'

        packed = ip.packed
        if ip in _NAT64_LOCAL_USE_PREFIX:
            if packed[6:12] == b'\x00' * 6:
                embedded = ipaddress.IPv4Address(packed[12:16])
                if _is_cloud_metadata_ip(embedded):
                    return 'metadata_address', 'reserved'
                emb_cat = network_policy.classify_restricted_ipv4(str(embedded))
                if emb_cat == 'loopback':
                    return 'loopback_address', 'loopback'
                if emb_cat == 'linkLocal':
                    return 'link_local_address', 'linkLocal'
            return 'restricted_address', 'reserved'

        if ip.ipv4_mapped is not None:
            return _classify_ip_for_egress(ip.ipv4_mapped, allow_private=allow_private)

        if ip in _NAT64_WELL_KNOWN_PREFIX:
            embedded = ipaddress.IPv4Address(packed[12:16])
            return _classify_ip_for_egress(embedded, allow_private=allow_private)

        if packed[:12] == b'\x00' * 12 and int(ip) > 1:
            embedded = ipaddress.IPv4Address(packed[12:16])
            return _classify_ip_for_egress(embedded, allow_private=allow_private)

        sixtofour = getattr(ip, 'sixtofour', None)
        if sixtofour is not None:
            return _classify_ip_for_egress(sixtofour, allow_private=allow_private)

        if getattr(ip, 'teredo', None) is not None:
            return 'restricted_address', 'reserved'

    ip_str = str(ip)
    if _is_cloud_metadata_ip(ip):
        return 'metadata_address', 'reserved'

    if _is_unsafe_admin_ip(ip):
        if ip.is_link_local:
            return 'link_local_address', 'linkLocal'
        if ip.is_multicast:
            return 'restricted_address', 'multicast'
        if ip.is_unspecified:
            return 'restricted_address', 'unspecified'
        return 'metadata_address', 'reserved'

    category = network_policy.classify_restricted_address(ip_str)
    if category is None:
        return None, None
    if network_policy.category_allowed(category, allow_private=allow_private):
        return None, None

    if category == 'loopback':
        return 'loopback_address', 'loopback'
    if category == 'linkLocal':
        return 'link_local_address', 'linkLocal'
    if category == 'privateIPv4':
        return 'private_network_denied', 'privateIPv4'
    return 'restricted_address', category


def _check_host_ssrf_syntactic(
    hostname: str,
    *,
    allow_private: bool,
) -> tuple[bool, str | None, str | None, bool]:
    """Syntactic SSRF guard (no network I/O).

    Returns ``(safe, blocked_reason, restricted_category, is_ip_literal)``.
    """
    zone_stripped = _normalize_host_token(hostname)
    if not zone_stripped:
        return False, 'invalid_host', 'reserved', False

    if network_policy._is_nonstandard_ipv4(zone_stripped):
        return False, 'nonstandard_ipv4', 'reserved', True

    if network_policy.is_metadata_address(zone_stripped) or _is_cloud_metadata_hostname(zone_stripped):
        return False, 'metadata_address', 'reserved', False

    if network_policy.is_localhost_synonym(zone_stripped):
        return False, 'loopback_address', 'loopback', False

    try:
        literal_ip = ipaddress.ip_address(zone_stripped)
    except ValueError:
        literal_ip = None

    if literal_ip is not None:
        reason, category = _classify_ip_for_egress(literal_ip, allow_private=allow_private)
        if reason is not None:
            return False, reason, category, True
        return True, None, None, True

    return True, None, None, False


def _resolve_host_ips_sync(hostname: str) -> list[str]:
    """Resolve hostname to deduplicated IP strings via ``socket.getaddrinfo``."""
    infos = socket.getaddrinfo(hostname, None)
    seen: set[str] = set()
    ips: list[str] = []
    for info in infos:
        sockaddr = info[4] if len(info) > 4 else None
        if not sockaddr or not sockaddr[0]:
            continue
        addr = str(sockaddr[0]).strip().strip('[]')
        if addr and addr not in seen:
            seen.add(addr)
            ips.append(addr)
    return ips


async def _resolve_host_ips(
    hostname: str,
    *,
    resolver: HostResolver | None,
    timeout_seconds: float,
) -> list[str] | None:
    """Resolve hostname with bounded timeout; returns ``None`` on failure."""
    effective_resolver = resolver if resolver is not None else _dns_resolver_fn
    try:
        if effective_resolver is not None:
            raw_ips = list(effective_resolver(hostname))
            seen: set[str] = set()
            deduped: list[str] = []
            for item in raw_ips:
                addr = str(item).strip().strip('[]')
                if addr and addr not in seen:
                    seen.add(addr)
                    deduped.append(addr)
            return deduped
        return await asyncio.wait_for(
            asyncio.to_thread(_resolve_host_ips_sync, hostname),
            timeout=timeout_seconds,
        )
    except (OSError, asyncio.TimeoutError, ValueError):
        return None


async def _verify_dns_ssrf_safe(
    hostname: str,
    *,
    allow_private: bool,
    resolver: HostResolver | None,
    dns_timeout_seconds: float,
) -> tuple[bool, str | None, str | None, list[str]]:
    """Resolve hostname, verify EVERY resolved IP passes SSRF + policy, and return them."""
    zone_stripped = _normalize_host_token(hostname)
    addresses = await _resolve_host_ips(
        zone_stripped,
        resolver=resolver,
        timeout_seconds=dns_timeout_seconds,
    )
    if not addresses:
        return False, 'dns_resolution_failed', 'reserved', []

    validated_ips: list[str] = []
    for raw_addr in addresses:
        addr_clean = _normalize_host_token(raw_addr)
        if not addr_clean:
            return False, 'dns_resolution_failed', 'reserved', []
        if network_policy._is_nonstandard_ipv4(addr_clean):
            return False, 'nonstandard_ipv4', 'reserved', []
        if network_policy.is_metadata_address(addr_clean):
            return False, 'metadata_address', 'reserved', []
        try:
            resolved_ip = ipaddress.ip_address(addr_clean)
        except ValueError:
            return False, 'dns_resolution_failed', 'reserved', []
        reason, category = _classify_ip_for_egress(resolved_ip, allow_private=allow_private)
        if reason is not None:
            return False, reason, category, []
        canonical = str(resolved_ip)
        if canonical not in validated_ips:
            validated_ips.append(canonical)
    if not validated_ips:
        return False, 'dns_resolution_failed', 'reserved', []
    return True, None, None, validated_ips


def _parse_allow_hosts_from_env() -> list[str]:
    raw = ''
    for key in _ALLOW_HOSTS_ENV_KEYS:
        val = os.environ.get(key, '').strip()
        if val:
            raw = val
            break
    if not raw:
        return []
    out: list[str] = []
    for token in re.split(r'[,\s]+', raw):
        cleaned = token.strip().lower().rstrip('.')
        if cleaned and cleaned not in out:
            out.append(cleaned)
    return out


def _host_matches_allowlist(hostname: str, allow_hosts: list[str]) -> bool:
    """Match exact host or explicit subdomain wildcards (``*.example.com`` / ``.example.com``)."""
    if not allow_hosts:
        return True
    target = _normalize_host_token(hostname)
    for raw_entry in allow_hosts:
        entry = raw_entry.strip().lower().rstrip('.')
        if not entry:
            continue
        if entry == target:
            return True
        if entry.startswith('*.') and len(entry) > 2:
            suffix = entry[1:]  # '.example.com'
            if target.endswith(suffix) and len(target) > len(suffix):
                return True
        elif entry.startswith('.') and len(entry) > 1:
            bare = entry[1:]
            if target == bare or target.endswith(entry):
                return True
    return False


def _read_no_proxy_env() -> str | None:
    raw = (os.environ.get('NO_PROXY') or os.environ.get('no_proxy') or '').strip()
    return raw or None


def _matches_no_proxy(
    scheme: str,
    hostname: str,
    port: int | None,
    no_proxy: str | None,
) -> bool:
    if not no_proxy:
        return False
    target_host = _normalize_host_token(hostname)
    target_port = str(port) if port is not None else ('443' if scheme == 'https' else '80')

    for raw_item in no_proxy.split(','):
        item = raw_item.strip().lower()
        if not item:
            continue
        if item == '*':
            return True
        pattern_host = item
        pattern_port: str | None = None
        if item.startswith('['):
            close_idx = item.find(']')
            if close_idx > 0:
                pattern_host = item[1:close_idx]
                if close_idx + 1 < len(item) and item[close_idx + 1] == ':':
                    pattern_port = item[close_idx + 2:]
        else:
            last_colon = item.rfind(':')
            if last_colon > 0 and item.find(':') == last_colon:
                pattern_host = item[:last_colon]
                pattern_port = item[last_colon + 1:]
        if pattern_port and pattern_port != target_port:
            continue
        normalized_pattern = pattern_host.lstrip('*.').rstrip('.')
        if not normalized_pattern:
            continue
        if target_host == normalized_pattern or target_host.endswith(f'.{normalized_pattern}'):
            return True
    return False


def _read_env_proxy(scheme: str | None = None) -> str | None:
    keys = (
        _ENV_PROXY_KEYS_BY_SCHEME.get(scheme, _ENV_PROXY_KEYS_GENERAL)
        if scheme
        else _ENV_PROXY_KEYS_GENERAL
    )
    for key in keys:
        val = os.environ.get(key, '').strip()
        if val:
            return val
    return None


def _validate_request_proxy_url(
    raw: str,
    *,
    allow_private: bool,
) -> tuple[str, str]:
    """Validate a caller-supplied ``proxyUrl`` (never echoes userinfo in errors or output).

    Allows corporate proxy basic-auth userinfo on valid http(s) proxies while
    stripping credentials from ``safe_origin`` and scrubbing them from all errors.
    """
    no_store_headers = {'Cache-Control': 'no-store'}
    candidate = raw.strip()
    if not candidate or len(candidate) > PROBE_MAX_URL_LENGTH or _has_control_or_whitespace(candidate):
        raise HTTPException(
            status_code=400,
            detail='Invalid proxyUrl format',
            headers=no_store_headers,
        )
    try:
        parsed = urlsplit(candidate)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail='Invalid proxyUrl format',
            headers=no_store_headers,
        ) from None

    if scheme not in ('http', 'https') or not parsed.netloc or not hostname:
        raise HTTPException(
            status_code=400,
            detail='proxyUrl must use http or https with a valid host',
            headers=no_store_headers,
        )
    if parsed.query or parsed.fragment:
        raise HTTPException(
            status_code=400,
            detail='proxyUrl must not contain query string or fragment',
            headers=no_store_headers,
        )

    safe, reason, _category, _is_ip = _check_host_ssrf_syntactic(
        hostname,
        allow_private=allow_private,
    )
    if not safe:
        raise HTTPException(
            status_code=400,
            detail=f'proxyUrl blocked by egress SSRF/network policy ({reason})',
            headers=no_store_headers,
        )

    safe_origin = f'{scheme}://{_format_host_port(hostname, port)}'
    return candidate, safe_origin


async def _validate_proxy_host_for_live_probe(
    raw_proxy: str,
    *,
    allow_private: bool,
    resolver: HostResolver | None,
    dns_timeout_seconds: float,
) -> tuple[bool, str | None, list[str]]:
    """Syntactic + DNS SSRF validation for a proxy URL prior to live network I/O.

    Returns ``(ok, error_reason, validated_pinned_ips)`` so the caller can dial
    the validated proxy IP directly without a second unpinned DNS lookup.
    """
    candidate = raw_proxy.strip()
    if not candidate or len(candidate) > PROBE_MAX_URL_LENGTH or _has_control_or_whitespace(candidate):
        return False, 'invalid_proxy_url', []
    try:
        parsed = urlsplit(candidate)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        _ = parsed.port
    except ValueError:
        return False, 'invalid_proxy_url', []
    if scheme not in ('http', 'https') or not parsed.netloc or not hostname:
        return False, 'invalid_proxy_url', []

    safe, reason, _category, is_ip = _check_host_ssrf_syntactic(
        hostname,
        allow_private=allow_private,
    )
    if not safe:
        return False, f'proxy_blocked:{reason}', []
    if is_ip:
        try:
            canonical_ip = str(ipaddress.ip_address(_normalize_host_token(hostname)))
        except ValueError:
            return False, 'invalid_proxy_url', []
        return True, None, [canonical_ip]

    dns_ok, dns_reason, _dns_cat, resolved_ips = await _verify_dns_ssrf_safe(
        hostname,
        allow_private=allow_private,
        resolver=resolver,
        dns_timeout_seconds=dns_timeout_seconds,
    )
    if not dns_ok:
        return False, f'proxy_blocked:{dns_reason}', []
    return True, None, resolved_ips


def _canonical_pin_key(host: str) -> str:
    """Normalize a hostname or IP literal for pinned-host map lookups."""
    token = _normalize_host_token(host)
    if not token:
        return ''
    try:
        return str(ipaddress.ip_address(token))
    except ValueError:
        return token


class _PinnedAsyncNetworkBackend(httpcore.AsyncNetworkBackend):
    """Fail-closed ``httpcore.AsyncNetworkBackend`` wrapping ``httpcore.AnyIOBackend``.

    Dials pre-validated pinned IP addresses directly on ``connect_tcp`` so a
    second unpinned DNS lookup can never happen (eliminating DNS-rebinding TOCTOU)
    while ``httpcore`` preserves the original hostname for TLS SNI
    (``server_hostname``) and the HTTP ``Host`` header.
    """

    def __init__(
        self,
        pinned_hosts: dict[str, list[str]],
        *,
        inner: httpcore.AsyncNetworkBackend | None = None,
    ) -> None:
        normalized_map: dict[str, list[str]] = {}
        for raw_host, ips in pinned_hosts.items():
            if not ips:
                continue
            clean_ips = list(ips)
            key = _canonical_pin_key(raw_host)
            if key:
                normalized_map[key] = clean_ips
                # Also register IDNA ASCII punycode form for non-ASCII hostnames
                # because httpcore passes Origin.host as ASCII punycode.
                try:
                    ascii_key = key.encode('idna').decode('ascii').lower().rstrip('.')
                except UnicodeError:
                    ascii_key = ''
                if ascii_key and ascii_key != key:
                    normalized_map[ascii_key] = clean_ips
        self._pinned_hosts = normalized_map
        self._inner: httpcore.AsyncNetworkBackend = (
            inner if inner is not None else httpcore.AnyIOBackend()
        )

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        key = _canonical_pin_key(host)
        pinned_ips = self._pinned_hosts.get(key)
        if not pinned_ips:
            raise httpcore.ConnectError(
                f'Refusing unpinned TCP connection to host: {host}'
            )

        deadline = (time.monotonic() + timeout) if timeout is not None else None
        last_exc: Exception | None = None
        for pinned_ip in pinned_ips:
            attempt_timeout = timeout
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise httpcore.ConnectTimeout('Pinned TCP connection timed out')
                attempt_timeout = remaining
            try:
                return await self._inner.connect_tcp(
                    host=pinned_ip,
                    port=port,
                    timeout=attempt_timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout, OSError) as exc:
                last_exc = exc
                continue
        assert last_exc is not None
        raise last_exc

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        raise httpcore.ConnectError('Unix domain sockets are forbidden for egress probes')

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


class _PinnedAsyncHTTPTransport(httpx.AsyncHTTPTransport):
    """``httpx.AsyncHTTPTransport`` wired to a custom ``httpcore.AsyncNetworkBackend``.

    Supports both direct connections (``httpcore.AsyncConnectionPool``) and
    HTTP/HTTPS proxy connections (``httpcore.AsyncHTTPProxy``) without letting
    ``httpx.AsyncClient`` create an unpinned proxy mount.
    """

    def __init__(
        self,
        *,
        network_backend: httpcore.AsyncNetworkBackend,
        proxy: str | httpx.Proxy | None = None,
        trust_env: bool = False,
    ) -> None:
        super().__init__(proxy=proxy, trust_env=trust_env)
        self._pool._network_backend = network_backend


async def default_egress_probe(
    url: str,
    proxy_url: str | None,
    timeout_ms: int,
    *,
    pinned_hosts: dict[str, list[str]] | None = None,
    resolver: HostResolver | None = None,
) -> dict[str, Any]:
    """Perform a single DNS-pinned non-redirecting ``HEAD`` probe via ``httpx.AsyncClient``."""
    timeout_seconds = max(0.05, timeout_ms / 1000.0)
    dns_timeout_seconds = min(timeout_seconds, PROBE_DNS_TIMEOUT_SECONDS)
    proxy_secrets = _extract_secret_tokens_from_url(proxy_url)
    started = time.monotonic()

    effective_pinned_hosts: dict[str, list[str]]
    if pinned_hosts is not None:
        effective_pinned_hosts = {
            host: list(ips) for host, ips in pinned_hosts.items() if ips
        }
        if not effective_pinned_hosts:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            return {
                'reachable': False,
                'latencyMs': latency_ms,
                'ssrfViolation': True,
                'error': 'Missing validated pinned IP addresses for egress probe',
            }
    elif proxy_url:
        proxy_ok, proxy_err, proxy_ips = await _validate_proxy_host_for_live_probe(
            proxy_url,
            allow_private=False,
            resolver=resolver,
            dns_timeout_seconds=dns_timeout_seconds,
        )
        if not proxy_ok or not proxy_ips:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            return {
                'reachable': False,
                'latencyMs': latency_ms,
                'ssrfViolation': True,
                'error': _scrub_credentials_from_text(
                    proxy_err or 'proxy_blocked',
                    proxy_secrets,
                ),
            }
        proxy_hostname = urlsplit(proxy_url.strip()).hostname or ''
        effective_pinned_hosts = {_normalize_host_token(proxy_hostname): proxy_ips}
    else:
        try:
            parsed_target = urlsplit(url.strip())
            target_hostname = parsed_target.hostname or ''
        except ValueError:
            target_hostname = ''
        safe_host, blocked_reason, _cat, is_ip = _check_host_ssrf_syntactic(
            target_hostname,
            allow_private=False,
        )
        if not safe_host:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            return {
                'reachable': False,
                'latencyMs': latency_ms,
                'ssrfViolation': True,
                'error': f'Target host blocked by SSRF/network policy ({blocked_reason})',
            }
        if is_ip:
            canonical_ip = str(ipaddress.ip_address(_normalize_host_token(target_hostname)))
            effective_pinned_hosts = {_normalize_host_token(target_hostname): [canonical_ip]}
        else:
            dns_ok, dns_reason, _dns_cat, resolved_ips = await _verify_dns_ssrf_safe(
                target_hostname,
                allow_private=False,
                resolver=resolver,
                dns_timeout_seconds=dns_timeout_seconds,
            )
            if not dns_ok or not resolved_ips:
                latency_ms = max(0, int((time.monotonic() - started) * 1000))
                return {
                    'reachable': False,
                    'latencyMs': latency_ms,
                    'ssrfViolation': True,
                    'error': f'Target host DNS blocked by SSRF/network policy ({dns_reason})',
                }
            effective_pinned_hosts = {_normalize_host_token(target_hostname): resolved_ips}

    pinned_backend = _PinnedAsyncNetworkBackend(effective_pinned_hosts)
    transport = _PinnedAsyncHTTPTransport(
        network_backend=pinned_backend,
        proxy=proxy_url,
        trust_env=False,
    )
    try:
        async with httpx.AsyncClient(
            transport=transport,
            timeout=timeout_seconds,
            follow_redirects=False,
            trust_env=False,
        ) as client:
            resp = await client.head(url)
        latency_ms = max(0, int((time.monotonic() - started) * 1000))
        return {
            'reachable': True,
            'httpStatus': int(resp.status_code),
            'latencyMs': latency_ms,
        }
    except Exception as exc:
        latency_ms = max(0, int((time.monotonic() - started) * 1000))
        return {
            'reachable': False,
            'latencyMs': latency_ms,
            'error': _scrub_credentials_from_text(
                f'{type(exc).__name__}: {exc}',
                proxy_secrets,
            ),
        }


async def run_egress_probe(
    req: ProbeEgressRequest,
    *,
    probe_fn: ProbeFn | None = None,
    resolver: HostResolver | None = None,
) -> dict[str, Any]:
    """Execute policy evaluation and optional live probes for ``POST /api/probe-egress``."""
    # Strict fail-closed SSRF posture (parity with executor-node): probe-egress
    # ALWAYS denies private/RFC1918/loopback/link-local/metadata/CGNAT/reserved
    # addresses even when EXECUTOR_ALLOW_PRIVATE_NETWORK=true is enabled for
    # internal ADMIN_API_URL connectivity.
    allow_private = False
    deny_private = not allow_private
    allow_hosts = _parse_allow_hosts_from_env()
    policy_mode: PolicyMode = 'allowlist' if allow_hosts else 'unrestricted_public'
    no_proxy = _read_no_proxy_env()
    timeout_ms = int(req.timeoutMs)
    dry_run = bool(req.dryRunPolicyOnly)
    dns_timeout_seconds = min(timeout_ms / 1000.0, PROBE_DNS_TIMEOUT_SECONDS)

    request_proxy_url: str | None = None
    request_proxy_origin: str | None = None
    if req.proxyUrl is not None and req.proxyUrl.strip():
        request_proxy_url, request_proxy_origin = _validate_request_proxy_url(
            req.proxyUrl,
            allow_private=allow_private,
        )

    env_proxy_general = _read_env_proxy()
    effective_summary_proxy = request_proxy_url or env_proxy_general
    safe_proxy_origin = (
        request_proxy_origin
        if request_proxy_origin is not None
        else (sanitize_admin_api_origin(env_proxy_general) or None)
    )
    proxy_secrets = _extract_secret_tokens_from_url(effective_summary_proxy)

    effective_probe_fn: ProbeFn = (
        probe_fn
        if probe_fn is not None
        else (_egress_probe_fn if _egress_probe_fn is not None else default_egress_probe)
    )

    results: list[dict[str, Any]] = []
    ssrf_safe_count = 0
    allowed_count = 0
    probed_count = 0
    reachable_count = 0

    for raw_url in req.urls:
        sanitized = _sanitize_target_url(raw_url)
        candidate = raw_url.strip() if isinstance(raw_url, str) else ''

        if not candidate or len(candidate) > PROBE_MAX_URL_LENGTH or _has_control_or_whitespace(candidate):
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'blockedReason': 'invalid_url',
                'error': 'Invalid target URL format',
            })
            continue

        try:
            parsed = urlsplit(candidate)
            scheme = parsed.scheme.lower()
            hostname = parsed.hostname
            port = parsed.port
        except ValueError:
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'blockedReason': 'invalid_url',
                'error': 'Invalid target URL format',
            })
            continue

        if scheme not in ('http', 'https'):
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'blockedReason': 'unsupported_scheme',
                'error': f'Unsupported URL scheme ({scheme or "empty"}); only http and https are allowed',
            })
            continue

        if not parsed.netloc or not hostname:
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'blockedReason': 'invalid_url',
                'error': 'Target URL is missing a valid host',
            })
            continue

        if (
            parsed.username is not None
            or parsed.password is not None
            or '@' in parsed.netloc
        ):
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'blockedReason': 'embedded_credentials',
                'error': 'Target URL must not contain embedded credentials',
            })
            continue

        safe_host, blocked_reason, category, is_ip = _check_host_ssrf_syntactic(
            hostname,
            allow_private=allow_private,
        )
        if not safe_host:
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'blockedReason': blocked_reason,
                'restrictedCategory': category,
                'error': f'Target host blocked by SSRF/network policy ({blocked_reason})',
            })
            continue

        # Allowlist check
        if not _host_matches_allowlist(hostname, allow_hosts):
            ssrf_safe_count += 1
            results.append({
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': True,
                'blockedReason': 'not_in_allowlist',
                'error': f'Target host {_normalize_host_token(hostname)} is not in egress allowHosts',
            })
            continue

        # Dry-run policy-only mode: zero outbound network I/O (except if explicit DNS resolver
        # is provided? No — dry-run stays pure syntactic + policy; DNS rebinding is checked on
        # live probe, or if IP literal it was already checked above).
        if dry_run:
            ssrf_safe_count += 1
            allowed_count += 1
            results.append({
                'url': sanitized,
                'allowedByPolicy': True,
                'ssrfSafe': True,
            })
            continue

        # Active live probe mode (`dryRunPolicyOnly=False`)
        bypassed_proxy = _matches_no_proxy(scheme, hostname, port, no_proxy)
        per_url_proxy = (
            None
            if bypassed_proxy
            else (request_proxy_url if request_proxy_url is not None else _read_env_proxy(scheme))
        )
        per_url_secrets = list(dict.fromkeys([
            *proxy_secrets,
            *_extract_secret_tokens_from_url(per_url_proxy),
        ]))

        # Validate proxy host (including DNS) before making live connection through it
        pinned_hosts: dict[str, list[str]] = {}
        if per_url_proxy is not None:
            proxy_ok, proxy_err, proxy_pinned_ips = await _validate_proxy_host_for_live_probe(
                per_url_proxy,
                allow_private=allow_private,
                resolver=resolver,
                dns_timeout_seconds=dns_timeout_seconds,
            )
            if not proxy_ok:
                results.append({
                    'url': sanitized,
                    'allowedByPolicy': False,
                    'ssrfSafe': False,
                    'reachable': False,
                    'blockedReason': proxy_err,
                    'error': proxy_err,
                })
                continue
            proxy_host = urlsplit(per_url_proxy.strip()).hostname or ''
            pinned_hosts = {_normalize_host_token(proxy_host): proxy_pinned_ips}

        # Enforce DNS rebinding & fail-closed resolution for direct connections
        if per_url_proxy is None:
            if is_ip:
                canonical_ip = str(ipaddress.ip_address(_normalize_host_token(hostname)))
                pinned_hosts = {_normalize_host_token(hostname): [canonical_ip]}
            else:
                dns_ok, dns_reason, dns_cat, resolved_ips = await _verify_dns_ssrf_safe(
                    hostname,
                    allow_private=allow_private,
                    resolver=resolver,
                    dns_timeout_seconds=dns_timeout_seconds,
                )
                if not dns_ok:
                    results.append({
                        'url': sanitized,
                        'allowedByPolicy': False,
                        'ssrfSafe': False,
                        'reachable': False,
                        'blockedReason': dns_reason,
                        'restrictedCategory': dns_cat,
                        'error': f'Target host DNS blocked by SSRF/network policy ({dns_reason})',
                    })
                    continue
                pinned_hosts = {_normalize_host_token(hostname): resolved_ips}

        probed_count += 1
        started = time.monotonic()
        try:
            probe_coro = (
                default_egress_probe(
                    sanitized,
                    per_url_proxy,
                    timeout_ms,
                    pinned_hosts=pinned_hosts,
                    resolver=resolver,
                )
                if effective_probe_fn is default_egress_probe
                else effective_probe_fn(sanitized, per_url_proxy, timeout_ms)
            )
            outcome = await asyncio.wait_for(
                probe_coro,
                timeout=max(0.05, timeout_ms / 1000.0),
            )
        except asyncio.TimeoutError:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            ssrf_safe_count += 1
            allowed_count += 1
            results.append({
                'url': sanitized,
                'allowedByPolicy': True,
                'ssrfSafe': True,
                'reachable': False,
                'latencyMs': latency_ms,
                'error': f'Probe timed out after {timeout_ms}ms',
            })
            continue
        except Exception as exc:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
            ssrf_safe_count += 1
            allowed_count += 1
            results.append({
                'url': sanitized,
                'allowedByPolicy': True,
                'ssrfSafe': True,
                'reachable': False,
                'latencyMs': latency_ms,
                'error': _scrub_credentials_from_text(
                    f'{type(exc).__name__}: {exc}',
                    per_url_secrets,
                ),
            })
            continue

        if outcome.get('ssrfViolation'):
            raw_err = outcome.get('error') or 'SSRF violation detected during probe'
            entry: dict[str, Any] = {
                'url': sanitized,
                'allowedByPolicy': False,
                'ssrfSafe': False,
                'reachable': False,
                'error': _scrub_credentials_from_text(str(raw_err), per_url_secrets),
            }
            if isinstance(outcome.get('latencyMs'), (int, float)) and not isinstance(outcome.get('latencyMs'), bool):
                entry['latencyMs'] = max(0, int(outcome['latencyMs']))
            results.append(entry)
            continue

        ssrf_safe_count += 1
        allowed_count += 1
        reachable = bool(outcome.get('reachable', False))
        if reachable:
            reachable_count += 1

        raw_status = outcome.get('httpStatus', outcome.get('statusCode'))
        http_status = (
            int(raw_status)
            if isinstance(raw_status, int) and not isinstance(raw_status, bool)
            else None
        )
        raw_latency = outcome.get('latencyMs')
        if isinstance(raw_latency, (int, float)) and not isinstance(raw_latency, bool):
            latency_ms = max(0, int(raw_latency))
        else:
            latency_ms = max(0, int((time.monotonic() - started) * 1000))
        raw_error = outcome.get('error')
        error_text = (
            _scrub_credentials_from_text(str(raw_error), per_url_secrets)
            if raw_error is not None and str(raw_error).strip()
            else None
        )

        entry = {
            'url': sanitized,
            'allowedByPolicy': True,
            'ssrfSafe': True,
            'reachable': reachable,
            'latencyMs': latency_ms,
        }
        if http_status is not None:
            entry['httpStatus'] = http_status
        if error_text is not None:
            entry['error'] = error_text
        results.append(entry)

    return {
        'runtime': RUNTIME_LABEL,
        'dryRunPolicyOnly': dry_run,
        'timeoutMs': timeout_ms,
        'effectivePolicy': {
            'policyMode': policy_mode,
            'allowHosts': allow_hosts,
            'denyPrivateNetwork': deny_private,
            'proxyConfigured': bool(effective_summary_proxy),
            'proxyOrigin': safe_proxy_origin,
            'noProxyConfigured': bool(no_proxy),
        },
        'results': results,
        'summary': {
            'total': len(results),
            'ssrfSafeCount': ssrf_safe_count,
            'allowedCount': allowed_count,
            'probedCount': probed_count,
            'reachableCount': reachable_count,
        },
        'timestamp': _iso_utc_now(),
    }


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f'Non-finite JSON constant not allowed: {token}')


def _parse_probe_egress_body(raw_bytes: bytes) -> ProbeEgressRequest:
    """Strictly parse and validate raw JSON body for ``POST /api/probe-egress`` (HTTP 400)."""
    no_store_headers = {'Cache-Control': 'no-store'}
    if not raw_bytes or not raw_bytes.strip():
        raise HTTPException(
            status_code=400,
            detail='Request body must be a JSON object',
            headers=no_store_headers,
        )
    try:
        parsed_body = json.loads(
            raw_bytes.decode('utf-8'),
            parse_constant=_reject_non_finite_json_constant,
        )
    except (UnicodeDecodeError, ValueError):
        raise HTTPException(
            status_code=400,
            detail='Invalid JSON request body',
            headers=no_store_headers,
        ) from None

    if not isinstance(parsed_body, dict):
        raise HTTPException(
            status_code=400,
            detail='Request body must be a JSON object',
            headers=no_store_headers,
        )

    allowed_keys = {'urls', 'proxyUrl', 'timeoutMs', 'dryRunPolicyOnly'}
    unknown_keys = sorted(k for k in parsed_body if k not in allowed_keys)
    if unknown_keys:
        raise HTTPException(
            status_code=400,
            detail=f'Unknown field(s): {", ".join(unknown_keys)}',
            headers=no_store_headers,
        )

    urls = parsed_body.get('urls')
    if (
        not isinstance(urls, list)
        or len(urls) < PROBE_MIN_URLS
        or len(urls) > PROBE_MAX_URLS
        or not all(isinstance(u, str) for u in urls)
    ):
        raise HTTPException(
            status_code=400,
            detail=f'urls must be an array of {PROBE_MIN_URLS}..{PROBE_MAX_URLS} strings',
            headers=no_store_headers,
        )

    if 'dryRunPolicyOnly' in parsed_body:
        if not isinstance(parsed_body['dryRunPolicyOnly'], bool):
            raise HTTPException(
                status_code=400,
                detail='dryRunPolicyOnly must be a boolean',
                headers=no_store_headers,
            )

    if 'timeoutMs' in parsed_body:
        raw_timeout = parsed_body['timeoutMs']
        if (
            isinstance(raw_timeout, bool)
            or not isinstance(raw_timeout, int)
            or raw_timeout < PROBE_MIN_TIMEOUT_MS
            or raw_timeout > PROBE_MAX_TIMEOUT_MS
        ):
            raise HTTPException(
                status_code=400,
                detail=(
                    f'timeoutMs must be an integer between '
                    f'{PROBE_MIN_TIMEOUT_MS} and {PROBE_MAX_TIMEOUT_MS}'
                ),
                headers=no_store_headers,
            )

    if 'proxyUrl' in parsed_body:
        raw_proxy = parsed_body['proxyUrl']
        if raw_proxy is not None and not isinstance(raw_proxy, str):
            raise HTTPException(
                status_code=400,
                detail='proxyUrl must be a string or null',
                headers=no_store_headers,
            )

    try:
        return ProbeEgressRequest.model_validate(parsed_body)
    except ValidationError:
        raise HTTPException(
            status_code=400,
            detail='Invalid probe-egress request body',
            headers=no_store_headers,
        ) from None


@router.post('/probe-egress', dependencies=[Depends(verify_token)])
async def probe_egress(
    request: Request,
    response: Response,
) -> dict[str, Any]:
    """Pre-deploy egress policy & connectivity probe (SSRF-hardened, no-store)."""
    response.headers['Cache-Control'] = 'no-store'
    body = _parse_probe_egress_body(await request.body())
    return await run_egress_probe(body)


# ---------------------------------------------------------------------------
# 2. POST /api/sandbox/self-test — non-destructive sandbox readiness self-test
# ---------------------------------------------------------------------------


def _probe_bwrap() -> tuple[bool, str | None]:
    """Check ``bwrap`` availability and best-effort version string (POSIX only)."""
    if sys.platform == 'win32':
        return False, None
    bwrap_path = shutil.which('bwrap')
    if not bwrap_path:
        return False, None
    try:
        proc = subprocess.run(
            [bwrap_path, '--version'],
            capture_output=True,
            text=True,
            timeout=BWRAP_VERSION_TIMEOUT_SECONDS,
            check=False,
        )
        raw_out = (proc.stdout or proc.stderr or '').strip()
        first_line = raw_out.splitlines()[0].strip() if raw_out else ''
        return True, (first_line or None)
    except (OSError, subprocess.SubprocessError):
        return True, None


def _is_work_dir_writable(work_dir: str) -> bool:
    """Non-destructive writability probe refusing symlinks and leaving zero files."""
    if not work_dir:
        return False
    try:
        st = os.lstat(work_dir)
    except OSError:
        return False
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        return False
    try:
        with tempfile.TemporaryFile(dir=work_dir):
            return True
    except OSError:
        return False


def _find_flag_pair_indices(argv: list[str], flag: str, value: str) -> list[int]:
    indices: list[int] = []
    for idx in range(len(argv) - 1):
        if argv[idx] == flag and argv[idx + 1] == value:
            indices.append(idx)
    return indices


def _find_triple_indices(argv: list[str], flag: str, src: str, dst: str) -> list[int]:
    indices: list[int] = []
    for idx in range(len(argv) - 2):
        if argv[idx] == flag and argv[idx + 1] == src and argv[idx + 2] == dst:
            indices.append(idx)
    return indices


def _verify_bwrap_argv_mount_order(
    argv: list[str],
    sample_work_dir: Path,
    sample_cmd: list[str],
) -> bool:
    """Verify ``build_sandbox_cmd`` places ``--tmpfs /tmp`` strictly before
    ``--bind <wd>`` and any non-root ``--ro-bind`` (venv / ``/tmp`` interpreter)."""
    if not argv or '--' not in argv:
        return False
    sep_idx = argv.index('--')
    if argv[sep_idx + 1:] != sample_cmd:
        return False
    flags = argv[:sep_idx]

    if '--die-with-parent' not in flags or '--unshare-all' not in flags:
        return False
    if not _find_flag_pair_indices(flags, '--proc', '/proc'):
        return False
    if not _find_flag_pair_indices(flags, '--dev', '/dev'):
        return False
    if not _find_flag_pair_indices(flags, '--chdir', str(sample_work_dir)):
        return False

    root_ro_indices = _find_triple_indices(flags, '--ro-bind', '/', '/')
    tmpfs_tmp_indices = _find_flag_pair_indices(flags, '--tmpfs', '/tmp')
    wd = str(sample_work_dir)
    bind_indices = _find_triple_indices(flags, '--bind', wd, wd)
    if not root_ro_indices or not tmpfs_tmp_indices or not bind_indices:
        return False

    root_ro_idx = root_ro_indices[0]
    tmpfs_tmp_idx = tmpfs_tmp_indices[0]
    bind_idx = bind_indices[0]

    if not (root_ro_idx < tmpfs_tmp_idx < bind_idx):
        return False

    non_root_ro_indices: list[int] = []
    idx = 0
    while idx < len(flags):
        token = flags[idx]
        if token == '--ro-bind' and idx + 2 < len(flags):
            src, dst = flags[idx + 1], flags[idx + 2]
            if not (src == '/' and dst == '/') and src != '/dev/null':
                non_root_ro_indices.append(idx)
            idx += 3
            continue
        idx += 1

    if not non_root_ro_indices:
        return False
    if any(ro_idx <= tmpfs_tmp_idx for ro_idx in non_root_ro_indices):
        return False

    for idx in range(len(flags)):
        if flags[idx] == '--bind' and idx <= tmpfs_tmp_idx:
            return False

    return True


def _verify_sample_sandbox_argv(configured_mode: str, work_dir: str) -> tuple[bool, str]:
    """Verify ``sandbox.build_sandbox_cmd`` non-destructively (zero disk writes)."""
    raw_root = (
        Path(work_dir)
        if work_dir and Path(work_dir).is_absolute() and str(Path(work_dir)) != '/'
        else Path('/tmp/autocodeflow-selftest-root')
    )
    sample_work_dir = raw_root / '__sandbox_selftest_probe__'
    sample_venv_exe = raw_root / '.venvs' / 'selftest' / 'bin' / 'python'
    sample_cmd = [str(sample_venv_exe), '-c', 'pass']

    if configured_mode == 'none':
        try:
            argv = sandbox_module.build_sandbox_cmd(sample_cmd, sample_work_dir)
        except Exception as exc:
            return False, f'passthrough_failed: {type(exc).__name__}'
        if argv == sample_cmd:
            return True, 'passthrough_verified'
        return False, 'passthrough_mismatch'

    if configured_mode != sandbox_module.SANDBOX_BWRAP:
        return False, f'unsupported_sandbox_mode: {configured_mode}'

    try:
        argv_venv = sandbox_module.build_sandbox_cmd(sample_cmd, sample_work_dir)
    except sandbox_module.SandboxUnavailable:
        return False, 'sandbox_unavailable'
    except Exception as exc:
        return False, f'build_sandbox_cmd_error: {type(exc).__name__}'

    if not _verify_bwrap_argv_mount_order(argv_venv, sample_work_dir, sample_cmd):
        return False, 'bwrap_mount_order_invalid'

    # Also verify a synthetic interpreter residing under /tmp receives --ro-bind AFTER --tmpfs /tmp.
    tmp_interp_cmd = ['/tmp/__selftest_interp__/bin/python', '-c', 'pass']
    try:
        argv_tmp_interp = sandbox_module.build_sandbox_cmd(tmp_interp_cmd, sample_work_dir)
    except Exception as exc:
        return False, f'build_sandbox_cmd_tmp_interp_error: {type(exc).__name__}'

    if not _verify_bwrap_argv_mount_order(argv_tmp_interp, sample_work_dir, tmp_interp_cmd):
        return False, 'bwrap_tmp_interp_order_invalid'

    return True, 'bwrap_mount_order_verified'


def _verify_env_scrubbing() -> tuple[bool, str]:
    """Thread-safe, non-destructive verification of child/prepare env scrubbing."""
    whitelist_upper = {k.upper() for k in execute_module._ENV_WHITELIST}
    passthrough_upper = {k.upper() for k in execute_module._PREPARE_ENV_PASSTHROUGH}
    denylist_upper = {k.upper() for k in execute_module._PREPARE_ENV_DENYLIST}

    forbidden_upper = {
        k.upper()
        for k in (*_REQUIRED_SCRUBBED_SECRET_KEYS, *_EXTRA_FORBIDDEN_WHITELIST_KEYS)
    }

    if whitelist_upper & forbidden_upper:
        return False, 'secret_key_present_in_env_whitelist'
    if passthrough_upper & forbidden_upper:
        return False, 'secret_key_present_in_prepare_passthrough'
    required_deny = {'EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'EXECUTION_CALLBACK_SECRET'}
    if not required_deny.issubset(denylist_upper):
        return False, 'prepare_env_denylist_incomplete'

    try:
        child_env = execute_module._build_child_env()
        prepare_env = execute_module._build_prepare_env()
    except Exception as exc:
        return False, f'env_builder_failed: {type(exc).__name__}'

    for env_map in (child_env, prepare_env):
        if not isinstance(env_map, dict):
            return False, 'env_builder_invalid_type'
        for key in env_map:
            if key.upper() in forbidden_upper:
                return False, f'secret_key_leaked: {key}'

    for key in child_env:
        if sys.platform == 'win32':
            if key.upper() not in whitelist_upper:
                return False, f'non_whitelisted_child_env_key: {key}'
        else:
            if key not in execute_module._ENV_WHITELIST:
                return False, f'non_whitelisted_child_env_key: {key}'

    live_secret_values = {
        os.environ[k]
        for k in os.environ
        if k.upper() in forbidden_upper and len(os.environ[k]) >= 6
    }
    if live_secret_values:
        for env_map in (child_env, prepare_env):
            for val in env_map.values():
                if val in live_secret_values:
                    return False, 'secret_value_leaked_into_child_env'

    return True, 'env_scrubbing_verified'


def run_sandbox_self_test() -> dict[str, Any]:
    """Run all non-destructive sandbox self-test checks and return parity report."""
    raw_sandbox = str(getattr(settings, 'task_sandbox', '') or '').strip().lower()
    configured_mode = raw_sandbox or 'none'
    work_dir = str(getattr(settings, 'work_dir', '') or '')

    bwrap_available, bwrap_version = _probe_bwrap()
    work_dir_writable = _is_work_dir_writable(work_dir)
    sample_argv_valid, sample_argv_detail = _verify_sample_sandbox_argv(configured_mode, work_dir)
    env_scrubbing_verified, env_scrub_detail = _verify_env_scrubbing()

    bwrap_check_passed = (
        (sys.platform != 'win32' and bwrap_available)
        if configured_mode == sandbox_module.SANDBOX_BWRAP
        else (configured_mode == 'none')
    )
    if configured_mode == sandbox_module.SANDBOX_BWRAP:
        bwrap_detail = (
            f'bwrap available ({bwrap_version or "version unknown"})'
            if bwrap_available and sys.platform != 'win32'
            else ('bwrap unsupported on win32' if sys.platform == 'win32' else 'bwrap binary not found on PATH')
        )
    elif configured_mode == 'none':
        bwrap_detail = (
            f'sandbox mode none (bwrap installed: {bwrap_version or "yes"})'
            if bwrap_available
            else 'sandbox mode none (bwrap not required)'
        )
    else:
        bwrap_detail = f'unsupported sandbox mode: {configured_mode}'

    if configured_mode == sandbox_module.SANDBOX_BWRAP:
        overall_pass = bool(
            sys.platform != 'win32'
            and bwrap_available
            and work_dir_writable
            and sample_argv_valid
            and env_scrubbing_verified
        )
    elif configured_mode == 'none':
        overall_pass = bool(
            work_dir_writable
            and sample_argv_valid
            and env_scrubbing_verified
        )
    else:
        overall_pass = False

    checks = [
        {'name': 'bwrap', 'passed': bwrap_check_passed, 'detail': bwrap_detail},
        {
            'name': 'workDirWritable',
            'passed': work_dir_writable,
            'detail': 'workDir exists and is writable' if work_dir_writable else 'workDir missing, symlink, or not writable',
        },
        {'name': 'sampleArgv', 'passed': sample_argv_valid, 'detail': sample_argv_detail},
        {'name': 'envScrubbing', 'passed': env_scrubbing_verified, 'detail': env_scrub_detail},
    ]

    return {
        'runtime': RUNTIME_LABEL,
        'platform': sys.platform,
        'configuredMode': configured_mode,
        'bwrapAvailable': bwrap_available,
        'bwrapVersion': bwrap_version,
        'workDirWritable': work_dir_writable,
        'sampleArgvValid': sample_argv_valid,
        'envScrubbingVerified': env_scrubbing_verified,
        'overallPass': overall_pass,
        'checks': checks,
        'timestamp': _iso_utc_now(),
    }


def _validate_sandbox_self_test_body(raw_bytes: bytes) -> None:
    """Strictly validate optional JSON body for ``POST /api/sandbox/self-test`` (HTTP 400)."""
    no_store_headers = {'Cache-Control': 'no-store'}
    if not raw_bytes or not raw_bytes.strip():
        return
    try:
        parsed_body = json.loads(
            raw_bytes.decode('utf-8'),
            parse_constant=_reject_non_finite_json_constant,
        )
    except (UnicodeDecodeError, ValueError):
        raise HTTPException(
            status_code=400,
            detail='Invalid JSON request body',
            headers=no_store_headers,
        ) from None

    if not isinstance(parsed_body, dict):
        raise HTTPException(
            status_code=400,
            detail='Request body must be a JSON object',
            headers=no_store_headers,
        )

    if parsed_body:
        unknown_keys = sorted(str(k) for k in parsed_body)
        raise HTTPException(
            status_code=400,
            detail=f'Unknown field(s): {", ".join(unknown_keys)}',
            headers=no_store_headers,
        )


@router.post('/sandbox/self-test', dependencies=[Depends(verify_token)])
async def sandbox_self_test(
    request: Request,
    response: Response,
) -> dict[str, Any]:
    """Non-destructive pre-deploy sandbox self-test (no-store)."""
    response.headers['Cache-Control'] = 'no-store'
    _validate_sandbox_self_test_body(await request.body())
    return await asyncio.to_thread(run_sandbox_self_test)
