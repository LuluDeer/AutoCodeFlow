import asyncio
import ipaddress
import logging
import os
import socket
import threading
import time
from typing import Callable, Sequence
from urllib.parse import urlparse, urlsplit, urlunsplit

import httpx

from config import settings
from network_policy import _is_nonstandard_ipv4, is_metadata_address

logger = logging.getLogger(__name__)

# Default cooldown window (seconds) after an active Admin API endpoint fails
# with a network/transport error or 5xx response before it becomes eligible again.
DEFAULT_ADMIN_FAILOVER_COOLDOWN_SECONDS: float = 30.0
# Bounded wall-clock wait for DNS SSRF validation of Admin API hostnames.
_ADMIN_HOST_DNS_TIMEOUT_SECONDS: float = 0.5

_METADATA_HOSTNAMES = frozenset({
    'metadata.google.internal',
    'metadata.goog',
})
_AWS_IPV6_IMDS = ipaddress.IPv6Address('fd00:ec2::254')
_NAT64_WELL_KNOWN_PREFIX = ipaddress.IPv6Network('64:ff9b::/96')
_NAT64_LOCAL_USE_PREFIX = ipaddress.IPv6Network('64:ff9b:1::/48')


def _normalize_configured_url(url: str | None) -> str:
    return (url or '').strip().rstrip('/')


def sanitize_admin_api_origin(url: str | None) -> str:
    """Return ONLY the sanitized origin (scheme://host[:port]) of an Admin API URL.

    Never surfaces embedded credentials (userinfo), path, query string, or
    fragment — safe for diagnostics payloads and warning logs.
    """
    raw = (url or '').strip()
    if not raw:
        return ''
    try:
        parsed = urlsplit(raw)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return ''
    if scheme not in ('http', 'https') or not hostname:
        return ''
    host = f'[{hostname}]' if ':' in hostname else hostname.lower()
    if port is not None:
        return f'{scheme}://{host}:{port}'
    return f'{scheme}://{host}'


def _is_unsafe_admin_ip(
    ip: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    """Return True if an IP literal/resolved IP targets metadata/link-local/unspecified/multicast."""
    if isinstance(ip, ipaddress.IPv6Address):
        if ip == _AWS_IPV6_IMDS:
            return True
        if ip.ipv4_mapped is not None:
            return _is_unsafe_admin_ip(ip.ipv4_mapped)
        packed = ip.packed
        if ip in _NAT64_WELL_KNOWN_PREFIX or (
            ip in _NAT64_LOCAL_USE_PREFIX and packed[6:12] == b'\x00' * 6
        ):
            embedded = ipaddress.IPv4Address(packed[12:16])
            if _is_unsafe_admin_ip(embedded):
                return True
        if packed[:12] == b'\x00' * 12 and int(ip) > 1:
            embedded = ipaddress.IPv4Address(packed[12:16])
            if _is_unsafe_admin_ip(embedded):
                return True
        sixtofour = getattr(ip, 'sixtofour', None)
        if sixtofour is not None and _is_unsafe_admin_ip(sixtofour):
            return True
        return bool(ip.is_link_local or ip.is_unspecified or ip.is_multicast)
    if is_metadata_address(str(ip)):
        return True
    return bool(ip.is_link_local or ip.is_unspecified or ip.is_multicast)


def _resolve_host_ips_bounded(
    hostname: str,
    timeout_seconds: float = _ADMIN_HOST_DNS_TIMEOUT_SECONDS,
) -> list[str]:
    """Resolve hostname IPs with a bounded wait; fail-open on offline DNS errors."""
    resolved: list[str] = []
    done = threading.Event()

    def _lookup() -> None:
        try:
            infos = socket.getaddrinfo(hostname, None)
            for info in infos:
                sockaddr = info[4] if len(info) > 4 else None
                if sockaddr and sockaddr[0]:
                    resolved.append(str(sockaddr[0]))
        except OSError:
            pass
        finally:
            done.set()

    worker = threading.Thread(target=_lookup, daemon=True)
    worker.start()
    if not done.wait(timeout=timeout_seconds):
        return []
    return list(resolved)


def _is_unsafe_admin_host(hostname: str) -> bool:
    """Reject cloud metadata endpoints, non-standard IPv4, IPv6 IMDS/NAT64, link-local,
    unspecified, and multicast hosts (both literal and DNS-resolved).

    Allows legitimate localhost / RFC1918 / internal compose DNS names and public
    domains that Admin API deployments use, while blocking SSRF-dangerous targets.
    """
    host_clean = (hostname or '').strip().strip('[]').lower().rstrip('.')
    if not host_clean:
        return True
    zone_stripped = host_clean.split('%', 1)[0]
    if not zone_stripped:
        return True
    if is_metadata_address(zone_stripped) or zone_stripped in _METADATA_HOSTNAMES:
        return True
    if _is_nonstandard_ipv4(zone_stripped):
        return True
    try:
        ip = ipaddress.ip_address(zone_stripped)
    except ValueError:
        ip = None
    if ip is not None:
        return _is_unsafe_admin_ip(ip)

    # Non-IP hostname: perform bounded DNS check. If resolution succeeds and
    # ANY answer points to metadata / link-local / unspecified / multicast,
    # block it; offline gaierror/timeout stays fail-open for literal-safe names.
    for addr in _resolve_host_ips_bounded(zone_stripped):
        addr_clean = addr.strip().strip('[]').split('%', 1)[0]
        if not addr_clean:
            continue
        if is_metadata_address(addr_clean):
            return True
        try:
            resolved_ip = ipaddress.ip_address(addr_clean)
        except ValueError:
            continue
        if _is_unsafe_admin_ip(resolved_ip):
            return True
    return False


def is_safe_single_admin_url(raw: str | None) -> bool:
    """Validate scheme, host syntax, and SSRF host safety for single-URL / config-reload paths."""
    if not isinstance(raw, str):
        return False
    candidate = raw.strip()
    if not candidate:
        return False
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F or ch.isspace() for ch in candidate):
        return False
    try:
        parsed = urlsplit(candidate)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        _ = parsed.port
    except ValueError:
        return False
    if scheme not in ('http', 'https') or not parsed.netloc or not hostname:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    if parsed.query or parsed.fragment:
        return False
    return not _is_unsafe_admin_host(hostname)


def validate_admin_api_url(raw: str | None) -> str | None:
    """Validate and normalize a single ADMIN_API_URLS entry (SSRF-safe).

    Enforces:
      - non-empty string with no internal whitespace or ASCII control chars
      - scheme strictly ``http`` or ``https``
      - non-empty hostname and valid port
      - no embedded credentials (userinfo), query string, or fragment
      - not a cloud metadata, link-local, unspecified, or multicast endpoint

    Returns the normalized URL (no trailing slash) or ``None`` when invalid.
    """
    if not isinstance(raw, str):
        return None
    candidate = raw.strip()
    if not candidate:
        return None
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F or ch.isspace() for ch in candidate):
        return None
    try:
        parsed = urlsplit(candidate)
        scheme = parsed.scheme.lower()
        hostname = parsed.hostname
        port = parsed.port
    except ValueError:
        return None
    if scheme not in ('http', 'https') or not parsed.netloc or not hostname:
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if parsed.query or parsed.fragment:
        return None
    if _is_unsafe_admin_host(hostname):
        return None
    host = f'[{hostname.lower()}]' if ':' in hostname else hostname.lower()
    netloc = f'{host}:{port}' if port is not None else host
    path = parsed.path.rstrip('/')
    return urlunsplit((scheme, netloc, path, '', ''))


def parse_admin_api_urls(raw: str | None) -> list[str]:
    """Parse a comma-separated ADMIN_API_URLS string into deduplicated valid URLs."""
    if not isinstance(raw, str) or not raw.strip():
        return []
    seen: set[str] = set()
    valid: list[str] = []
    invalid_count = 0
    for piece in raw.split(','):
        trimmed = piece.strip()
        if not trimmed:
            continue
        normalized = validate_admin_api_url(trimmed)
        if normalized is None:
            invalid_count += 1
            continue
        if normalized not in seen:
            seen.add(normalized)
            valid.append(normalized)
    if invalid_count > 0:
        logger.warning(
            'Ignored %d invalid or unsafe entry(ies) in ADMIN_API_URLS',
            invalid_count,
        )
    return valid


def should_failover_status(status_code: int | None) -> bool:
    """Return True only for transport errors (None) or 5xx server errors.

    4xx responses (400/401/403/404/409/422/429) are deterministic client/auth
    verdicts and MUST NEVER trigger active-standby failover.
    """
    if status_code is None:
        return True
    if 400 <= status_code < 500:
        return False
    return status_code >= 500


def should_failover_exception(exc: BaseException) -> bool:
    """Return True when an exception indicates a failover-eligible backend fault."""
    if isinstance(exc, asyncio.CancelledError):
        return False
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code if exc.response is not None else None
        return should_failover_status(status)
    return isinstance(
        exc,
        (httpx.TransportError, httpx.TimeoutException, OSError, TimeoutError, ConnectionError),
    )


def _single_fallback_admin_url() -> str:
    """Legacy single-URL resolution: external > internal > default (SSRF-validated)."""
    for url in (
        settings.admin_api_url_external,
        settings.admin_api_url_internal,
        settings.admin_api_url,
    ):
        normalized = _normalize_configured_url(url)
        if not normalized:
            continue
        if is_safe_single_admin_url(normalized):
            return normalized
        logger.warning(
            'Ignored unsafe or invalid Admin API URL (%s)',
            sanitize_admin_api_origin(normalized) or '<invalid>',
        )
    return ''


def _read_raw_admin_api_urls() -> str:
    """Read ADMIN_API_URLS preferring live os.environ over settings (.env)."""
    if 'ADMIN_API_URLS' in os.environ:
        return os.environ.get('ADMIN_API_URLS', '')
    return getattr(settings, 'admin_api_urls', '') or ''


def _resolve_configured_urls() -> tuple[str, ...]:
    """Resolve active-standby URL ring from ADMIN_API_URLS or single-URL fallback."""
    raw_multi = _read_raw_admin_api_urls()
    if raw_multi.strip():
        parsed = parse_admin_api_urls(raw_multi)
        if parsed:
            return tuple(parsed)
        logger.warning(
            'ADMIN_API_URLS contained no valid http(s) URLs; falling back to single ADMIN_API_URL'
        )
    fallback = _single_fallback_admin_url()
    return (fallback,) if fallback else ()


class AdminApiFailoverSelector:
    """Thread-safe active-standby Admin API failover ring with per-node cooldown."""

    def __init__(
        self,
        urls: Sequence[str] = (),
        *,
        cooldown_seconds: float = DEFAULT_ADMIN_FAILOVER_COOLDOWN_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._lock = threading.Lock()
        self._urls: tuple[str, ...] = tuple(urls)
        self._active_index: int = 0
        self._cooldown_until: dict[str, float] = {}
        self._failovers_total: int = 0
        self._cooldown_seconds: float = max(0.0, float(cooldown_seconds))
        self._clock = clock

    def configure(
        self,
        urls: Sequence[str],
        *,
        cooldown_seconds: float | None = None,
    ) -> None:
        next_urls = tuple(urls)
        with self._lock:
            if cooldown_seconds is not None:
                self._cooldown_seconds = max(0.0, float(cooldown_seconds))
            if next_urls == self._urls:
                return
            current_active = (
                self._urls[self._active_index]
                if self._urls and 0 <= self._active_index < len(self._urls)
                else None
            )
            self._urls = next_urls
            if current_active is not None and current_active in next_urls:
                self._active_index = next_urls.index(current_active)
            else:
                self._active_index = 0
            valid_set = set(next_urls)
            self._cooldown_until = {
                u: until for u, until in self._cooldown_until.items() if u in valid_set
            }

    def _match_url_locked(self, url: str | None) -> str | None:
        if not self._urls:
            return None
        if url is None:
            return self._urls[self._active_index]
        normalized = _normalize_configured_url(url)
        if not normalized:
            return None
        if normalized in self._urls:
            return normalized
        best: str | None = None
        for base in self._urls:
            if normalized == base or normalized.startswith(base + '/'):
                if best is None or len(base) > len(best):
                    best = base
        return best

    def get_configured_urls(self) -> list[str]:
        with self._lock:
            return list(self._urls)

    def get_active_url(self) -> str:
        with self._lock:
            if not self._urls:
                return ''
            if len(self._urls) == 1:
                return self._urls[0]
            now = self._clock()
            active = self._urls[self._active_index]
            if now >= self._cooldown_until.get(active, 0.0):
                return active
            # Current active is in cooldown: prefer the first standby whose cooldown has expired.
            n = len(self._urls)
            for offset in range(1, n):
                idx = (self._active_index + offset) % n
                candidate = self._urls[idx]
                if now >= self._cooldown_until.get(candidate, 0.0):
                    self._active_index = idx
                    return candidate
            # All nodes in cooldown: pick the one with the earliest expiry.
            best_idx = min(
                range(n),
                key=lambda idx: self._cooldown_until.get(self._urls[idx], 0.0),
            )
            self._active_index = best_idx
            return self._urls[best_idx]

    def is_in_cooldown(self, url: str) -> bool:
        with self._lock:
            matched = self._match_url_locked(url)
            if matched is None:
                return False
            return self._clock() < self._cooldown_until.get(matched, 0.0)

    def get_failover_count(self) -> int:
        with self._lock:
            return self._failovers_total

    def record_success(self, url: str | None = None) -> None:
        with self._lock:
            matched = self._match_url_locked(url)
            if matched is not None:
                self._cooldown_until.pop(matched, None)

    def record_failure(
        self,
        failed_url: str | None = None,
        *,
        status_code: int | None = None,
        exc: BaseException | None = None,
    ) -> tuple[bool, str]:
        """Record a failure on ``failed_url`` and rotate to a standby if eligible.

        Returns ``(rotated, active_url)``. Never rotates on 4xx errors or when
        only one Admin API URL is configured.
        """
        if status_code is not None:
            if not should_failover_status(status_code):
                return False, self.get_active_url()
        elif exc is not None:
            if not should_failover_exception(exc):
                return False, self.get_active_url()

        with self._lock:
            if not self._urls:
                return False, ''
            if len(self._urls) <= 1:
                return False, self._urls[0]

            matched = self._match_url_locked(failed_url)
            if matched is None:
                return False, self._urls[self._active_index]

            now = self._clock()
            self._cooldown_until[matched] = now + self._cooldown_seconds
            current_active = self._urls[self._active_index]
            if matched != current_active:
                # Another concurrent request already rotated away from `matched`.
                return False, current_active

            n = len(self._urls)
            next_idx: int | None = None
            for offset in range(1, n):
                idx = (self._active_index + offset) % n
                candidate = self._urls[idx]
                if now >= self._cooldown_until.get(candidate, 0.0):
                    next_idx = idx
                    break
            if next_idx is None:
                # All standbys are also in cooldown — pick the standby expiring soonest.
                standby_indices = [
                    (self._active_index + offset) % n for offset in range(1, n)
                ]
                next_idx = min(
                    standby_indices,
                    key=lambda idx: self._cooldown_until.get(self._urls[idx], 0.0),
                )

            previous = self._urls[self._active_index]
            self._active_index = next_idx
            self._failovers_total += 1
            next_url = self._urls[self._active_index]
            logger.warning(
                'Admin API failover #%d: %s -> %s (cooldown=%.0fs)',
                self._failovers_total,
                sanitize_admin_api_origin(previous) or '<unknown>',
                sanitize_admin_api_origin(next_url) or '<unknown>',
                self._cooldown_seconds,
            )
            return True, next_url

    def reset(self) -> None:
        with self._lock:
            self._urls = ()
            self._active_index = 0
            self._cooldown_until.clear()
            self._failovers_total = 0


_failover_selector = AdminApiFailoverSelector()
_last_raw_multi_env: str | None = None
_last_raw_single_urls: tuple[str, str, str] | None = None
_sync_lock = threading.Lock()


def _read_raw_single_admin_urls() -> tuple[str, str, str]:
    return (
        _normalize_configured_url(settings.admin_api_url_external),
        _normalize_configured_url(settings.admin_api_url_internal),
        _normalize_configured_url(settings.admin_api_url),
    )


def _sync_selector() -> AdminApiFailoverSelector:
    """Keep the process-wide selector in sync with env / settings changes."""
    global _last_raw_multi_env, _last_raw_single_urls
    raw_multi = _read_raw_admin_api_urls()
    raw_single = _read_raw_single_admin_urls()
    with _sync_lock:
        if raw_multi != _last_raw_multi_env or raw_single != _last_raw_single_urls:
            urls = _resolve_configured_urls()
            _failover_selector.configure(urls)
            _last_raw_multi_env = raw_multi
            _last_raw_single_urls = raw_single
    return _failover_selector


def get_configured_admin_api_urls() -> list[str]:
    """Return the validated list of configured Admin API base URLs."""
    return _sync_selector().get_configured_urls()


def get_admin_api_candidate_urls() -> list[str]:
    """Return configured Admin API URLs ordered starting from the currently active node."""
    selector = _sync_selector()
    configured = selector.get_configured_urls()
    active = selector.get_active_url()
    if not configured:
        return [active] if active else []
    if active and active in configured:
        idx = configured.index(active)
        return configured[idx:] + configured[:idx]
    return list(configured)


def get_admin_api_base_url() -> str:
    """Return the active Admin API service URL without a trailing slash.

    Uses the active-standby ring from ``ADMIN_API_URLS`` when configured,
    falling back cleanly to ``external > internal > default``.
    """
    return _sync_selector().get_active_url()


def get_active_admin_api_origin() -> str:
    """Return the sanitized origin (scheme://host[:port]) of the active Admin API."""
    return sanitize_admin_api_origin(get_admin_api_base_url())


def get_admin_failovers_total() -> int:
    """Return total active-standby Admin API failovers performed in this process."""
    return _failover_selector.get_failover_count()


def record_admin_api_success(url: str | None = None) -> None:
    """Clear cooldown for an Admin API URL after a successful response."""
    _sync_selector().record_success(url)


def record_admin_api_failure(
    failed_url: str | None = None,
    *,
    status_code: int | None = None,
    exc: BaseException | None = None,
) -> tuple[bool, str]:
    """Record a failure on ``failed_url`` and rotate to standby if eligible."""
    return _sync_selector().record_failure(
        failed_url,
        status_code=status_code,
        exc=exc,
    )


def swap_admin_api_base(url: str, failed_base: str, next_base: str) -> str | None:
    """Rewrite a full Admin API request URL from ``failed_base`` to ``next_base``."""
    norm_failed = _normalize_configured_url(failed_base)
    norm_next = _normalize_configured_url(next_base)
    if not url or not norm_failed or not norm_next:
        return None
    failed_api = norm_failed if norm_failed.endswith('/api') else f'{norm_failed}/api'
    next_api = norm_next if norm_next.endswith('/api') else f'{norm_next}/api'
    if url == failed_api or url.startswith(failed_api + '/'):
        return f'{next_api}{url[len(failed_api):]}'
    if url == norm_failed or url.startswith(norm_failed + '/'):
        next_root = norm_next[:-4] if norm_next.endswith('/api') else norm_next
        return f'{next_root}{url[len(norm_failed):]}'
    return None


def match_configured_admin_base(url: str) -> str | None:
    """Return the configured Admin API base matching ``url`` (longest prefix)."""
    configured = get_configured_admin_api_urls()
    norm = _normalize_configured_url(url)
    if not norm:
        return None
    best: str | None = None
    for base in configured:
        if norm == base or norm.startswith(base + '/'):
            if best is None or len(base) > len(best):
                best = base
    return best


def reset_admin_failover_for_test() -> None:
    """Reset module-level failover selector and cache (for test isolation)."""
    global _last_raw_multi_env, _last_raw_single_urls
    with _sync_lock:
        _failover_selector.reset()
        _last_raw_multi_env = None
        _last_raw_single_urls = None


def build_admin_api_url_for_base(base_url: str, path: str) -> str:
    """Build a full Admin API endpoint URL for a specific base URL."""
    normalized_base = _normalize_configured_url(base_url)
    normalized_path = '/' + path.lstrip('/')
    if normalized_path == '/api':
        normalized_path = ''
    elif normalized_path.startswith('/api/'):
        normalized_path = normalized_path[4:]
    api_base = normalized_base if normalized_base.endswith('/api') else f'{normalized_base}/api'
    return f'{api_base}{normalized_path}'


def build_admin_api_url(path: str) -> str:
    """Build a full Admin API endpoint URL.

    ``path`` should be the API path without the global ``/api`` prefix, for example
    ``/executors/heartbeat``. For backwards compatibility, if the configured base
    URL or path already includes ``/api`` we avoid appending the prefix twice.
    """
    return build_admin_api_url_for_base(get_admin_api_base_url(), path)


async def check_admin_api_connectivity(
    attempts: int = 3,
    initial_delay_seconds: float = 1.0,
    timeout_seconds: float = 5.0,
) -> bool:
    """Probe Admin API health at startup with multi-admin failover and backoff."""
    delay = initial_delay_seconds

    for attempt in range(1, attempts + 1):
        configured = get_configured_admin_api_urls()
        max_targets = max(1, len(configured))
        tried: set[str] = set()

        current_base = get_admin_api_base_url()
        for _ in range(max_targets):
            base_url = current_base
            if not base_url or base_url in tried:
                break
            tried.add(base_url)
            health_url = build_admin_api_url_for_base(base_url, '/health')
            try:
                # 网络性能审计（2026-09-18）：改用 O-24 共享连接池（延迟导入避免
                # admin_api↔scheduler 模块级环）。启动探测 3 次尝试复用同一池。
                from scheduler import get_http_client
                client = get_http_client()
                response = await client.get(health_url, timeout=timeout_seconds)
                response.raise_for_status()
                record_admin_api_success(base_url)
                logger.info(
                    'Admin API connectivity check succeeded: %s',
                    sanitize_admin_api_origin(base_url) or base_url,
                )
                return True
            except Exception as exc:
                logger.warning(
                    'Admin API connectivity check failed for %s (attempt %s/%s): %s',
                    sanitize_admin_api_origin(base_url) or base_url,
                    attempt,
                    attempts,
                    exc,
                )
                status = (
                    exc.response.status_code
                    if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None
                    else None
                )
                if status is not None and not should_failover_status(status):
                    # 4xx client/auth error: do not rotate to standby
                    break
                if status is None and not should_failover_exception(exc):
                    # Non-failover exception: do not rotate to standby
                    break
                _rotated, next_base = record_admin_api_failure(
                    base_url,
                    status_code=status,
                    exc=exc if status is None else None,
                )
                if next_base and next_base != base_url and next_base not in tried:
                    current_base = next_base
                    continue
                break

        if attempt < attempts:
            logger.warning('Admin API is not reachable yet; retrying in %.1fs', delay)
            await asyncio.sleep(delay)
            delay *= 2

    logger.warning(
        'Admin API connectivity check failed after startup retries; executor will continue and heartbeat will retry in the background.'
    )
    return False


def rewrite_package_url_to_admin_base(package_url: str) -> str:
    """把 admin 下发的 packageUrl 同源改写成本执行器自己配置的 admin 地址。

    2026-10-30 生产故障（与 node 侧 ``rewritePackageUrlToAdminBase`` 同源修复）：
    中台 ``API_BASE_URL`` 是**全局单一**值，一个中台同时服务局域网执行器与
    跨网执行器时必然二选一：
      · 填公网域名 → 局域网执行器每次下包都绕公网 + frp 隧道回来，TLS 握手中断
        概率被放大，表现为偶发 ``package_fetch_failed``；
      · 填内网地址 → 跨网执行器不可达。
    执行器自己知道「我怎么访问中台」（``ADMIN_API_URL*``，心跳/回调/pull 用的
    就是它），所以下载也走同一条路。

    改写条件（全部满足才改，否则原样返回）：
      1. package_url 是 http(s) 绝对 URL；
      2. 路径以 ``/uploads/`` 开头（只有这条路径由本中台托管）；
      3. 解析出的 origin 与 admin 基址 origin 不同（同源无需改写）；
      4. admin 基址非空且是 http(s)。
    只替换 scheme+host+port，**路径与查询串逐字节保留**（内容寻址路径含
    sha256，改一个字就 404）。
    """
    try:
        parsed = urlparse(package_url)
        if parsed.scheme not in ('http', 'https'):
            return package_url
        if not parsed.path.startswith('/uploads/'):
            return package_url

        base = get_admin_api_base_url()
        if not base:
            return package_url
        # 基址可能带 /api 后缀，与 build_admin_api_url 的兼容逻辑一致
        if base.endswith('/api'):
            base = base[: -len('/api')]
        base_parsed = urlparse(base)
        if base_parsed.scheme not in ('http', 'https'):
            return package_url
        if not base_parsed.netloc:
            return package_url

        target_origin = f'{parsed.scheme}://{parsed.netloc}'
        base_origin = f'{base_parsed.scheme}://{base_parsed.netloc}'
        if target_origin == base_origin:
            return package_url

        rewritten = f'{base_origin}{parsed.path}'
        if parsed.query:
            rewritten = f'{rewritten}?{parsed.query}'
        return rewritten
    except Exception:  # noqa: BLE001 - 改写失败一律回退原值，交给下游 SSRF 闸
        return package_url
