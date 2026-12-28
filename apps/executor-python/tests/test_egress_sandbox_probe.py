"""Tests for Wave 57 EXEC-PY-1 pre-deploy egress probe & sandbox self-test routes.

Covers 100% contract parity with ``executor-node``:
  1. ``POST /api/probe-egress`` — auth, ``Cache-Control: no-store``, strict
     Pydantic schema (``extra='forbid'``, bounds on ``urls`` & ``timeoutMs``),
     hardened SSRF guards (metadata, cloud metadata hostnames, link-local,
     loopback, non-standard IPv4, IPv6 IMDS ``fd00:ec2::254``, NAT64, embedded
     creds on target URLs, DNS rebinding, fail-closed DNS), effective
     ``network_policy`` (``allowHosts`` allowlist, ``denyPrivateNetwork``,
     ``NO_PROXY`` bypass), proxy validation & zero userinfo/Basic-auth leakage,
     and injectable async live probe when ``dryRunPolicyOnly=False``.
  2. ``POST /api/sandbox/self-test`` — auth, ``Cache-Control: no-store``,
     non-destructive & symlink-refusing ``workDirWritable``, ``bwrapAvailable``
     + ``bwrapVersion``, real ``build_sandbox_cmd`` mount order verification
     (``--tmpfs /tmp`` before ``--bind`` and ``--ro-bind``), fail-closed missing
     ``bwrap``, env scrubbing verification & regression detection, ``checks``
     breakdown, and ``main.app`` router mount verification.
"""
from __future__ import annotations

import asyncio
import base64
from pathlib import Path
import socket
import sys
from types import SimpleNamespace

import httpcore
import pytest

import auth as auth_module
from config import settings
import main as main_module
from routers import egress_sandbox_probe as probe_module
from routers import execute as execute_module
import sandbox as sandbox_module


def _public_resolver(host: str) -> list[str]:
    if host in ('pypi.org', 'registry.npmjs.org', 'example.com', 'sub.example.com', 'proxy.corp.example'):
        return ['93.184.216.34']
    if host == 'internal.corp.local':
        return ['10.20.30.40']
    if host == 'rebind-imds.example':
        return ['93.184.216.34', '169.254.169.254']
    if host == 'rebind-ipv6-imds.example':
        return ['fd00:ec2::254']
    if host == 'rebind-nat64.example':
        return ['64:ff9b::169.254.169.254']
    if host == 'rebind-loopback.example':
        return ['127.0.0.1']
    if host == 'rebind-proxy.example':
        return ['169.254.169.254']
    raise socket.gaierror('unresolvable test host')


def _clear_proxy_and_policy_env(monkeypatch) -> None:
    for key in (
        'HTTPS_PROXY',
        'https_proxy',
        'HTTP_PROXY',
        'http_proxy',
        'ALL_PROXY',
        'all_proxy',
        'NO_PROXY',
        'no_proxy',
        'EXECUTOR_EGRESS_ALLOW_HOSTS',
        'EGRESS_ALLOW_HOSTS',
        'EXECUTOR_ALLOW_HOSTS',
        'EXECUTOR_ALLOW_PRIVATE_NETWORK',
    ):
        monkeypatch.delenv(key, raising=False)


# ---------------------------------------------------------------------------
# 1. POST /api/probe-egress — auth, headers, strict schema validation
# ---------------------------------------------------------------------------


def test_probe_egress_requires_auth_and_fails_closed_without_token(client, monkeypatch):
    payload = {'urls': ['https://93.184.216.34/health']}
    assert client.post('/api/probe-egress', json=payload).status_code == 401
    assert (
        client.post(
            '/api/probe-egress',
            json=payload,
            headers={'Authorization': 'Bearer wrong-token'},
        ).status_code
        == 401
    )

    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.delenv('EXECUTOR_ALLOW_NO_TOKEN', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    assert client.post('/api/probe-egress', json=payload).status_code == 503


@pytest.mark.parametrize(
    'bad_body',
    [
        [],
        'bad',
        123,
        True,
        None,
        {},
        {'urls': []},
        {'urls': [f'https://93.184.216.{i}/' for i in range(1, 12)]},
        {'urls': [123]},
        {'urls': ['https://93.184.216.34/'], 'extraField': True},
        {'urls': ['https://93.184.216.34/'], 'timeoutMs': 499},
        {'urls': ['https://93.184.216.34/'], 'timeoutMs': 10001},
        {'urls': ['https://93.184.216.34/'], 'timeoutMs': '3000'},
        {'urls': ['https://93.184.216.34/'], 'timeoutMs': 3000.5},
        {'urls': ['https://93.184.216.34/'], 'timeoutMs': True},
        {'urls': ['https://93.184.216.34/'], 'timeoutMs': None},
        {'urls': ['https://93.184.216.34/'], 'dryRunPolicyOnly': 'true'},
        {'urls': ['https://93.184.216.34/'], 'dryRunPolicyOnly': 'false'},
        {'urls': ['https://93.184.216.34/'], 'dryRunPolicyOnly': 1},
        {'urls': ['https://93.184.216.34/'], 'dryRunPolicyOnly': None},
        {'urls': ['https://93.184.216.34/'], 'proxyUrl': 8080},
    ],
)
def test_probe_egress_strict_validation_returns_400_with_no_store(auth_client, bad_body):
    resp = auth_client.post('/api/probe-egress', json=bad_body)
    assert resp.status_code == 400
    assert resp.headers.get('cache-control') == 'no-store'


@pytest.mark.parametrize(
    'raw_payload',
    [
        b'',
        b'   ',
        b'null',
        b'{not-valid-json',
        b'{"urls": ["https://93.184.216.34/"], "timeoutMs": NaN}',
    ],
)
def test_probe_egress_malformed_raw_body_returns_400_with_no_store(auth_client, raw_payload):
    resp = auth_client.post(
        '/api/probe-egress',
        content=raw_payload,
        headers={'Content-Type': 'application/json'},
    )
    assert resp.status_code == 400
    assert resp.headers.get('cache-control') == 'no-store'


def test_probe_egress_defaults_dry_run_no_store_and_parity_envelope(auth_client, monkeypatch):
    _clear_proxy_and_policy_env(monkeypatch)
    monkeypatch.setattr(settings, 'allow_private_network', False)

    called: list[str] = []

    async def fake_probe(url: str, proxy_url: str | None, timeout_ms: int) -> dict:
        called.append(url)
        return {'reachable': True, 'httpStatus': 200, 'latencyMs': 5}

    probe_module.set_egress_probe_fn(fake_probe)

    resp = auth_client.post('/api/probe-egress', json={'urls': ['https://pypi.org/simple/']})
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'

    data = resp.json()
    assert data['runtime'] == 'python'
    assert data['dryRunPolicyOnly'] is True
    assert data['timeoutMs'] == 3000
    assert data['effectivePolicy'] == {
        'policyMode': 'unrestricted_public',
        'allowHosts': [],
        'denyPrivateNetwork': True,
        'proxyConfigured': False,
        'proxyOrigin': None,
        'noProxyConfigured': False,
    }
    assert data['summary'] == {
        'total': 1,
        'ssrfSafeCount': 1,
        'allowedCount': 1,
        'probedCount': 0,
        'reachableCount': 0,
    }
    assert isinstance(data['timestamp'], str) and data['timestamp'].endswith('Z')

    assert data['results'] == [
        {
            'url': 'https://pypi.org/simple/',
            'allowedByPolicy': True,
            'ssrfSafe': True,
        }
    ]
    assert called == []


# ---------------------------------------------------------------------------
# 2. POST /api/probe-egress — hardened SSRF matrix & effective network_policy
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    'unsafe_url,expected_reason',
    [
        # Cloud metadata IPv4 & hostnames
        ('http://169.254.169.254/latest/meta-data/', 'metadata_address'),
        ('http://100.100.100.200/latest/meta-data/', 'metadata_address'),
        ('http://192.0.0.192/opc/v1/instance/', 'metadata_address'),
        ('http://metadata.google.internal/computeMetadata/v1/', 'metadata_address'),
        ('http://sub.metadata.google.internal/computeMetadata/v1/', 'metadata_address'),
        ('http://metadata.goog/computeMetadata/v1/', 'metadata_address'),
        ('http://metadata.azure.internal/', 'metadata_address'),
        ('http://instance-data.ec2.internal/', 'metadata_address'),
        ('http://metadata.tencentyun.com/', 'metadata_address'),
        ('http://metadata.aliyun.com/', 'metadata_address'),
        # AWS IPv6 IMDS
        ('http://[fd00:ec2::254]/latest/meta-data/', 'metadata_address'),
        # Link-local (IPv4, IPv6, IPv6 with zone ID)
        ('http://169.254.1.10/', 'link_local_address'),
        ('http://[fe80::1]/', 'link_local_address'),
        ('http://[fe80::1%25eth0]/', 'link_local_address'),
        # Loopback IPv4, IPv6 & localhost synonyms
        ('http://127.0.0.1:8080/', 'loopback_address'),
        ('http://[::1]:8080/', 'loopback_address'),
        ('http://localhost:3105/', 'loopback_address'),
        ('http://sub.localhost/', 'loopback_address'),
        # Non-standard IPv4 encodings (octal / hex / integer / short)
        ('http://0177.0.0.1/', 'nonstandard_ipv4'),
        ('http://0x7f000001/', 'nonstandard_ipv4'),
        ('http://2130706433/', 'nonstandard_ipv4'),
        ('http://127.1/', 'nonstandard_ipv4'),
        ('http://2852039166/latest/meta-data/', 'nonstandard_ipv4'),
        ('http://0xa9fea9fe/latest/meta-data/', 'nonstandard_ipv4'),
        ('http://0251.0376.0251.0376/latest/meta-data/', 'nonstandard_ipv4'),
        # NAT64 (well-known & local-use) and IPv4-mapped / IPv4-compatible / 6to4
        ('http://[64:ff9b::169.254.169.254]/latest/meta-data/', 'metadata_address'),
        ('http://[64:ff9b::127.0.0.1]/', 'loopback_address'),
        ('http://[64:ff9b:1::169.254.169.254]/', 'metadata_address'),
        ('http://[64:ff9b:1::10.0.0.1]/', 'restricted_address'),
        ('http://[::ffff:169.254.169.254]/latest/meta-data/', 'metadata_address'),
        ('http://[::ffff:127.0.0.1]/', 'loopback_address'),
        ('http://[::169.254.169.254]/', 'metadata_address'),
        ('http://[2002:a9fe:a9fe::]/', 'metadata_address'),
        # CGNAT, unspecified, multicast
        ('http://100.64.0.1/', 'restricted_address'),
        ('http://0.0.0.0/', 'restricted_address'),
        ('http://[::]/', 'restricted_address'),
        ('http://224.0.0.1/', 'restricted_address'),
        ('http://[ff02::1]/', 'restricted_address'),
        # Unsupported scheme & syntax injection
        ('file:///etc/passwd', 'unsupported_scheme'),
        ('ftp://example.com/file.tar.gz', 'unsupported_scheme'),
        ('gopher://127.0.0.1:6379/_INFO', 'unsupported_scheme'),
        ('https://example.com/\r\nX-Injected: 1', 'invalid_url'),
        ('http://evil.com\\@169.254.169.254/', 'invalid_url'),
    ],
)
def test_probe_egress_blocks_ssrf_vectors_even_when_private_network_enabled(
    auth_client, monkeypatch, unsafe_url, expected_reason
):
    _clear_proxy_and_policy_env(monkeypatch)
    monkeypatch.setattr(settings, 'allow_private_network', True)

    resp = auth_client.post('/api/probe-egress', json={'urls': [unsafe_url]})
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'

    data = resp.json()
    assert data['summary']['ssrfSafeCount'] == 0
    assert data['summary']['allowedCount'] == 0
    item = data['results'][0]
    assert item['ssrfSafe'] is False
    assert item['allowedByPolicy'] is False
    assert item['blockedReason'] == expected_reason


def test_probe_egress_rejects_embedded_credentials_in_targets_without_echoing_them(
    auth_client, monkeypatch
):
    _clear_proxy_and_policy_env(monkeypatch)
    urls = [
        'https://alice:TopSecret123@example.com/api?token=rawtok',
        'https://:OnlyPass99@example.com/path',
        'http://bob:MalformedSecret77@:badport/',
    ]
    resp = auth_client.post('/api/probe-egress', json={'urls': urls})
    assert resp.status_code == 200
    raw_body = resp.text

    for secret in ('alice', 'TopSecret123', 'OnlyPass99', 'bob', 'MalformedSecret77', 'rawtok'):
        assert secret not in raw_body

    data = resp.json()
    assert data['summary']['ssrfSafeCount'] == 0
    assert data['results'][0]['blockedReason'] == 'embedded_credentials'
    assert data['results'][0]['url'] == 'https://example.com/api'
    assert data['results'][1]['blockedReason'] == 'embedded_credentials'
    assert data['results'][1]['url'] == 'https://example.com/path'
    assert data['results'][2]['blockedReason'] == 'invalid_url'
    assert data['results'][2]['url'] == '<invalid-url>'


def test_probe_egress_blocks_dns_rebinding_and_fails_closed_on_live_probe(
    auth_client, monkeypatch
):
    _clear_proxy_and_policy_env(monkeypatch)
    probe_module.set_dns_resolver_fn(_public_resolver)
    monkeypatch.setattr(settings, 'allow_private_network', True)

    called: list[str] = []

    async def fake_probe(url: str, proxy_url: str | None, timeout_ms: int) -> dict:
        called.append(url)
        return {'reachable': True, 'httpStatus': 200, 'latencyMs': 1}

    probe_module.set_egress_probe_fn(fake_probe)

    resp = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': [
                'https://rebind-imds.example/',
                'https://rebind-ipv6-imds.example/',
                'https://rebind-nat64.example/',
                'https://rebind-loopback.example/',
                'https://nonexistent.invalid/',
            ],
            'dryRunPolicyOnly': False,
        },
    )
    assert resp.status_code == 200
    assert called == []  # None of these may reach the live probe function
    data = resp.json()
    assert data['summary']['ssrfSafeCount'] == 0
    assert data['summary']['probedCount'] == 0
    reasons = [item['blockedReason'] for item in data['results']]
    assert reasons == [
        'metadata_address',
        'metadata_address',
        'metadata_address',
        'loopback_address',
        'dns_resolution_failed',
    ]


def test_probe_egress_blocks_private_network_even_when_env_enabled_and_enforces_allowlist(
    auth_client, monkeypatch
):
    _clear_proxy_and_policy_env(monkeypatch)
    probe_module.set_dns_resolver_fn(_public_resolver)
    monkeypatch.setattr(settings, 'allow_private_network', False)

    # 1. Private IPv4 denied by default
    targets = [
        'http://10.0.0.1/health',
        'http://10.0.0.5:8080/health',
        'http://172.16.1.2/health',
        'http://192.168.1.20/health',
    ]
    r_off = auth_client.post('/api/probe-egress', json={'urls': targets})
    assert r_off.status_code == 200
    assert r_off.headers.get('cache-control') == 'no-store'
    d_off = r_off.json()
    assert d_off['effectivePolicy']['denyPrivateNetwork'] is True
    assert d_off['summary']['ssrfSafeCount'] == 0
    assert d_off['summary']['allowedCount'] == 0
    assert all(item['blockedReason'] == 'private_network_denied' for item in d_off['results'])

    # 2. Strict fail-closed parity with executor-node: EVEN when
    # EXECUTOR_ALLOW_PRIVATE_NETWORK=true is enabled for internal ADMIN_API_URL,
    # /api/probe-egress MUST STILL block RFC1918 targets, private-IP DNS answers,
    # and private proxyUrl!
    monkeypatch.setenv('EXECUTOR_ALLOW_PRIVATE_NETWORK', 'true')
    monkeypatch.setattr(settings, 'allow_private_network', True)

    r_on = auth_client.post('/api/probe-egress', json={'urls': targets})
    assert r_on.status_code == 200
    assert r_on.headers.get('cache-control') == 'no-store'
    d_on = r_on.json()
    assert d_on['effectivePolicy']['denyPrivateNetwork'] is True
    assert d_on['summary']['ssrfSafeCount'] == 0
    assert d_on['summary']['allowedCount'] == 0
    assert all(
        item['ssrfSafe'] is False and item['blockedReason'] == 'private_network_denied'
        for item in d_on['results']
    )

    # Private proxyUrl MUST also be rejected with 400 + Cache-Control: no-store
    r_priv_proxy = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://pypi.org/simple/'],
            'proxyUrl': 'http://10.0.0.5:3128',
        },
    )
    assert r_priv_proxy.status_code == 400
    assert r_priv_proxy.headers.get('cache-control') == 'no-store'

    # Hostname resolving to RFC1918 IP during live probe is also blocked
    r_priv_dns = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://internal.corp.local/api'],
            'dryRunPolicyOnly': False,
        },
    )
    assert r_priv_dns.status_code == 200
    d_priv_dns = r_priv_dns.json()
    assert d_priv_dns['summary']['probedCount'] == 0
    assert d_priv_dns['results'][0]['ssrfSafe'] is False
    assert d_priv_dns['results'][0]['blockedReason'] == 'private_network_denied'

    # 3. Allowlist mode via EXECUTOR_EGRESS_ALLOW_HOSTS
    monkeypatch.setenv('EXECUTOR_EGRESS_ALLOW_HOSTS', 'pypi.org, *.example.com')
    r_allow = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': [
                'https://pypi.org/simple/',
                'https://sub.example.com/v1',
                'https://evil-example.com/v1',
            ]
        },
    )
    assert r_allow.status_code == 200
    d_allow = r_allow.json()
    assert d_allow['effectivePolicy']['policyMode'] == 'allowlist'
    assert d_allow['effectivePolicy']['allowHosts'] == ['pypi.org', '*.example.com']
    assert d_allow['effectivePolicy']['denyPrivateNetwork'] is True
    assert d_allow['summary'] == {
        'total': 3,
        'ssrfSafeCount': 3,
        'allowedCount': 2,
        'probedCount': 0,
        'reachableCount': 0,
    }
    assert d_allow['results'][0]['allowedByPolicy'] is True
    assert d_allow['results'][1]['allowedByPolicy'] is True
    assert d_allow['results'][2]['ssrfSafe'] is True
    assert d_allow['results'][2]['allowedByPolicy'] is False
    assert d_allow['results'][2]['blockedReason'] == 'not_in_allowlist'


# ---------------------------------------------------------------------------
# 3. POST /api/probe-egress — proxy validation, userinfo redaction & live probe
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    'bad_proxy',
    [
        'http://proxyuser:ProxySecret99@169.254.169.254:8080',
        'http://169.254.169.254:8080',
        'http://127.0.0.1:8080',
        'http://localhost:3128',
        'http://[fd00:ec2::254]:8080',
        'http://[64:ff9b::169.254.169.254]:8080',
        'http://0x7f000001:8080',
        'http://2852039166:8080',
        'http://metadata.google.internal:8080',
        'http://[fe80::1%25eth0]:8080',
        'http://proxy.corp.example:8080?x=1',
        'http://proxy.corp.example:8080#frag',
        'ftp://proxy.corp.example:21',
        'http://10.0.0.5:3128',  # private IP while denyPrivateNetwork=True
    ],
)
def test_probe_egress_rejects_unsafe_proxy_url_and_never_echoes_creds(
    auth_client, monkeypatch, bad_proxy
):
    _clear_proxy_and_policy_env(monkeypatch)
    monkeypatch.setattr(settings, 'allow_private_network', False)

    resp = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://pypi.org/simple/'],
            'proxyUrl': bad_proxy,
        },
    )
    assert resp.status_code == 400
    assert resp.headers.get('cache-control') == 'no-store'
    assert 'proxyuser' not in resp.text
    assert 'ProxySecret99' not in resp.text


def test_probe_egress_accepts_corp_auth_proxy_without_ever_echoing_userinfo_or_basic_auth(
    auth_client, monkeypatch
):
    _clear_proxy_and_policy_env(monkeypatch)
    probe_module.set_dns_resolver_fn(_public_resolver)
    monkeypatch.setattr(settings, 'allow_private_network', False)

    proxy_url = 'http://corp-svc:SuperSecret42@proxy.corp.example:3128'
    b64_token = base64.b64encode(b'corp-svc:SuperSecret42').decode('ascii')

    async def failing_probe(url: str, used_proxy: str | None, timeout_ms: int) -> dict:
        assert used_proxy == proxy_url
        raise RuntimeError(
            f'Tunnel rejected for {used_proxy} with Proxy-Authorization: Basic {b64_token}'
        )

    probe_module.set_egress_probe_fn(failing_probe)

    resp = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://pypi.org/simple/'],
            'proxyUrl': proxy_url,
            'dryRunPolicyOnly': False,
            'timeoutMs': 1500,
        },
    )
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'

    raw = resp.text
    for leaked in ('corp-svc', 'SuperSecret42', b64_token):
        assert leaked not in raw

    data = resp.json()
    assert data['effectivePolicy']['proxyConfigured'] is True
    assert data['effectivePolicy']['proxyOrigin'] == 'http://proxy.corp.example:3128'
    assert data['summary']['probedCount'] == 1
    assert data['summary']['reachableCount'] == 0
    assert 'Basic ***' in (data['results'][0].get('error') or '')


def test_probe_egress_redacts_env_proxy_userinfo_and_honors_no_proxy_bypass(
    auth_client, monkeypatch
):
    _clear_proxy_and_policy_env(monkeypatch)
    probe_module.set_dns_resolver_fn(_public_resolver)
    monkeypatch.setenv('HTTPS_PROXY', 'http://envuser:EnvPass99@proxy.corp.example:3128/path?a=1')
    monkeypatch.setenv('NO_PROXY', 'registry.npmjs.org')

    seen: list[tuple[str, str | None, int]] = []

    async def fake_probe(url: str, used_proxy: str | None, timeout_ms: int) -> dict:
        seen.append((url, used_proxy, timeout_ms))
        return {'reachable': True, 'httpStatus': 200, 'latencyMs': 12}

    probe_module.set_egress_probe_fn(fake_probe)

    resp = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://pypi.org/simple/', 'https://registry.npmjs.org/'],
            'dryRunPolicyOnly': False,
            'timeoutMs': 2000,
        },
    )
    assert resp.status_code == 200
    assert 'envuser' not in resp.text
    assert 'EnvPass99' not in resp.text

    data = resp.json()
    assert data['effectivePolicy']['proxyConfigured'] is True
    assert data['effectivePolicy']['proxyOrigin'] == 'http://proxy.corp.example:3128'
    assert data['effectivePolicy']['noProxyConfigured'] is True
    assert data['summary'] == {
        'total': 2,
        'ssrfSafeCount': 2,
        'allowedCount': 2,
        'probedCount': 2,
        'reachableCount': 2,
    }
    assert seen == [
        ('https://pypi.org/simple/', 'http://envuser:EnvPass99@proxy.corp.example:3128/path?a=1', 2000),
        ('https://registry.npmjs.org/', None, 2000),
    ]


def test_probe_egress_live_probe_blocks_ssrf_targets_and_proxy_dns_rebinding(
    auth_client, monkeypatch
):
    _clear_proxy_and_policy_env(monkeypatch)
    probe_module.set_dns_resolver_fn(_public_resolver)
    monkeypatch.setenv('EXECUTOR_ALLOW_PRIVATE_NETWORK', 'true')
    monkeypatch.setattr(settings, 'allow_private_network', True)

    # Case A: mixed batch with public + metadata + unreachable via public corporate proxy
    seen_calls: list[tuple[str, str | None, int]] = []

    async def fake_probe(url: str, proxy_url: str | None, timeout_ms: int) -> dict:
        seen_calls.append((url, proxy_url, timeout_ms))
        if 'pypi.org' in url:
            return {'reachable': True, 'httpStatus': 200, 'latencyMs': 18}
        return {'reachable': False, 'latencyMs': 25, 'error': 'ConnectTimeout'}

    probe_module.set_egress_probe_fn(fake_probe)

    r1 = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': [
                'https://pypi.org/simple/',
                'http://169.254.169.254/latest/meta-data/',
                'https://registry.npmjs.org/',
            ],
            'proxyUrl': 'http://proxy.corp.example:3128',
            'timeoutMs': 2500,
            'dryRunPolicyOnly': False,
        },
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1['effectivePolicy']['proxyOrigin'] == 'http://proxy.corp.example:3128'
    assert d1['effectivePolicy']['denyPrivateNetwork'] is True
    assert d1['summary'] == {
        'total': 3,
        'ssrfSafeCount': 2,
        'allowedCount': 2,
        'probedCount': 2,
        'reachableCount': 1,
    }
    assert seen_calls == [
        ('https://pypi.org/simple/', 'http://proxy.corp.example:3128', 2500),
        ('https://registry.npmjs.org/', 'http://proxy.corp.example:3128', 2500),
    ]
    assert d1['results'][0]['httpStatus'] == 200
    assert d1['results'][1]['ssrfSafe'] is False
    assert d1['results'][2]['reachable'] is False

    # Case B: proxy hostname DNS-rebinds to IMDS -> blocked before live probe runs
    seen_calls.clear()
    r2 = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://pypi.org/simple/'],
            'proxyUrl': 'http://rebind-proxy.example:3128',
            'dryRunPolicyOnly': False,
        },
    )
    assert r2.status_code == 200
    assert seen_calls == []
    d2 = r2.json()
    assert d2['results'][0]['ssrfSafe'] is False
    assert d2['results'][0]['reachable'] is False
    assert d2['results'][0]['blockedReason'] == 'proxy_blocked:metadata_address'


@pytest.mark.asyncio
async def test_probe_egress_dns_pinning_prevents_rebinding_second_lookup_direct_and_proxy(
    monkeypatch,
):
    """P0-3: Stateful DNS resolver returns 93.184.216.34 on call 1 and
    169.254.169.254 on call 2; transport MUST dial strictly 93.184.216.34 with
    ZERO second DNS lookup while preserving TLS SNI and HTTP Host header."""
    _clear_proxy_and_policy_env(monkeypatch)
    monkeypatch.setattr(settings, 'allow_private_network', False)

    # Guard against any sneaky OS-level second getaddrinfo call during connect.
    def _forbid_os_dns(*args, **kwargs):
        raise AssertionError(f'Unpinned OS DNS lookup attempted: {args!r}')

    monkeypatch.setattr(socket, 'getaddrinfo', _forbid_os_dns)

    class _FakeNetworkStream(httpcore.AsyncNetworkStream):
        def __init__(self, log: list[tuple]) -> None:
            self._log = log
            self._resp = b'HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'

        async def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
            chunk, self._resp = self._resp[:max_bytes], self._resp[max_bytes:]
            return chunk

        async def write(self, buffer: bytes, timeout: float | None = None) -> None:
            if buffer:
                self._log.append(('write', buffer.decode('latin1')))

        async def aclose(self) -> None:
            return None

        async def start_tls(
            self,
            ssl_context,
            server_hostname: str | None = None,
            timeout: float | None = None,
        ) -> httpcore.AsyncNetworkStream:
            self._log.append(('start_tls', server_hostname))
            return self

        def get_extra_info(self, info: str):
            return None

    # --- Case 1: Direct HTTPS probe with stateful rebinding resolver ---
    direct_events: list[tuple] = []
    direct_dns_calls = 0

    def stateful_direct_resolver(host: str) -> list[str]:
        nonlocal direct_dns_calls
        assert host == 'rebind-target.example'
        direct_dns_calls += 1
        if direct_dns_calls == 1:
            return ['93.184.216.34']
        return ['169.254.169.254']

    async def fake_anyio_connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options=None,
    ) -> httpcore.AsyncNetworkStream:
        direct_events.append(('connect_tcp', host, port))
        return _FakeNetworkStream(direct_events)

    monkeypatch.setattr(httpcore.AnyIOBackend, 'connect_tcp', fake_anyio_connect_tcp)

    req_direct = probe_module.ProbeEgressRequest(
        urls=['https://rebind-target.example/health'],
        dryRunPolicyOnly=False,
        timeoutMs=2000,
    )
    direct_out = await probe_module.run_egress_probe(
        req_direct,
        resolver=stateful_direct_resolver,
    )

    assert direct_dns_calls == 1
    assert direct_out['summary'] == {
        'total': 1,
        'ssrfSafeCount': 1,
        'allowedCount': 1,
        'probedCount': 1,
        'reachableCount': 1,
    }
    assert direct_out['results'][0]['reachable'] is True
    assert direct_out['results'][0]['httpStatus'] == 200
    assert ('connect_tcp', '93.184.216.34', 443) in direct_events
    assert all(
        ev[1] == '93.184.216.34'
        for ev in direct_events
        if ev[0] == 'connect_tcp'
    )
    assert ('start_tls', 'rebind-target.example') in direct_events
    written_direct = ''.join(ev[1] for ev in direct_events if ev[0] == 'write')
    assert 'HEAD /health HTTP/1.1\r\n' in written_direct
    assert 'Host: rebind-target.example\r\n' in written_direct

    # --- Case 2: Proxy TCP connection with stateful rebinding resolver ---
    proxy_events: list[tuple] = []
    proxy_dns_calls = 0

    def stateful_proxy_resolver(host: str) -> list[str]:
        nonlocal proxy_dns_calls
        assert host == 'rebind-proxy-live.example'
        proxy_dns_calls += 1
        if proxy_dns_calls == 1:
            return ['93.184.216.34']
        return ['169.254.169.254']

    async def fake_anyio_connect_tcp_proxy(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options=None,
    ) -> httpcore.AsyncNetworkStream:
        proxy_events.append(('connect_tcp', host, port))
        return _FakeNetworkStream(proxy_events)

    monkeypatch.setattr(httpcore.AnyIOBackend, 'connect_tcp', fake_anyio_connect_tcp_proxy)

    req_proxy = probe_module.ProbeEgressRequest(
        urls=['http://pypi.org/simple/'],
        proxyUrl='http://corp:SecretPin99@rebind-proxy-live.example:3128',
        dryRunPolicyOnly=False,
        timeoutMs=2000,
    )
    proxy_out = await probe_module.run_egress_probe(
        req_proxy,
        resolver=stateful_proxy_resolver,
    )

    assert proxy_dns_calls == 1
    assert proxy_out['summary']['reachableCount'] == 1
    assert proxy_out['results'][0]['reachable'] is True
    assert proxy_out['results'][0]['httpStatus'] == 200
    assert proxy_out['effectivePolicy']['proxyOrigin'] == 'http://rebind-proxy-live.example:3128'
    assert ('connect_tcp', '93.184.216.34', 3128) in proxy_events
    assert all(
        ev[1] == '93.184.216.34'
        for ev in proxy_events
        if ev[0] == 'connect_tcp'
    )
    written_proxy = ''.join(ev[1] for ev in proxy_events if ev[0] == 'write')
    assert 'Host: pypi.org\r\n' in written_proxy
    assert 'SecretPin99' not in str(proxy_out)

    # --- Case 3: Direct default_egress_probe() call without pre-passed pinned_hosts ---
    standalone_events: list[tuple] = []
    standalone_dns_calls = 0

    def stateful_standalone_resolver(host: str) -> list[str]:
        nonlocal standalone_dns_calls
        standalone_dns_calls += 1
        if standalone_dns_calls == 1:
            return ['93.184.216.34']
        return ['169.254.169.254']

    async def fake_anyio_connect_tcp_standalone(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options=None,
    ) -> httpcore.AsyncNetworkStream:
        standalone_events.append(('connect_tcp', host, port))
        return _FakeNetworkStream(standalone_events)

    monkeypatch.setattr(httpcore.AnyIOBackend, 'connect_tcp', fake_anyio_connect_tcp_standalone)
    standalone_out = await probe_module.default_egress_probe(
        'https://rebind-standalone.example/ping',
        None,
        2000,
        resolver=stateful_standalone_resolver,
    )
    assert standalone_dns_calls == 1
    assert standalone_out['reachable'] is True
    assert standalone_out['httpStatus'] == 200
    assert ('connect_tcp', '93.184.216.34', 443) in standalone_events
    assert ('start_tls', 'rebind-standalone.example') in standalone_events

    # --- Case 4: _PinnedAsyncNetworkBackend fails closed on unpinned host / unix socket ---
    pinned_backend = probe_module._PinnedAsyncNetworkBackend({'pinned.example': ['93.184.216.34']})
    with pytest.raises(httpcore.ConnectError, match='unpinned'):
        await pinned_backend.connect_tcp('unpinned.example', 443)
    with pytest.raises(httpcore.ConnectError, match='Unix'):
        await pinned_backend.connect_unix_socket('/var/run/docker.sock')


def test_probe_egress_enforces_timeout_on_hanging_injected_probe(auth_client, monkeypatch):
    _clear_proxy_and_policy_env(monkeypatch)
    probe_module.set_dns_resolver_fn(_public_resolver)

    async def slow_probe(url: str, proxy_url: str | None, timeout_ms: int) -> dict:
        await asyncio.sleep(5)
        return {'reachable': True, 'httpStatus': 200}

    probe_module.set_egress_probe_fn(slow_probe)

    resp = auth_client.post(
        '/api/probe-egress',
        json={
            'urls': ['https://pypi.org/simple/'],
            'timeoutMs': 500,
            'dryRunPolicyOnly': False,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data['summary']['probedCount'] == 1
    assert data['summary']['reachableCount'] == 0
    assert data['results'][0]['reachable'] is False
    assert 'timed out' in (data['results'][0].get('error') or '')


# ---------------------------------------------------------------------------
# 4. POST /api/sandbox/self-test — auth, non-destructive checks & mount order
# ---------------------------------------------------------------------------


def test_sandbox_self_test_requires_auth_and_fails_closed(client, monkeypatch):
    assert client.post('/api/sandbox/self-test').status_code == 401

    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.delenv('EXECUTOR_ALLOW_NO_TOKEN', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    assert client.post('/api/sandbox/self-test').status_code == 503


@pytest.mark.parametrize(
    'bad_body',
    [
        [],
        ['not-an-object'],
        'bad',
        123,
        True,
        {'unknownField': True},
    ],
)
def test_sandbox_self_test_rejects_non_object_or_unknown_body_with_400_no_store(
    auth_client, bad_body
):
    resp = auth_client.post('/api/sandbox/self-test', json=bad_body)
    assert resp.status_code == 400
    assert resp.headers.get('cache-control') == 'no-store'


@pytest.mark.parametrize(
    'raw_payload',
    [
        b'null',
        b'{malformed-json',
        b'{"a": NaN}',
    ],
)
def test_sandbox_self_test_rejects_malformed_json_and_accepts_empty_object(
    auth_client, tmp_path, monkeypatch, raw_payload
):
    work_dir = tmp_path / 'work'
    work_dir.mkdir()
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))
    monkeypatch.setattr(settings, 'task_sandbox', '')

    r_bad = auth_client.post(
        '/api/sandbox/self-test',
        content=raw_payload,
        headers={'Content-Type': 'application/json'},
    )
    assert r_bad.status_code == 400
    assert r_bad.headers.get('cache-control') == 'no-store'

    r_ok = auth_client.post('/api/sandbox/self-test', json={})
    assert r_ok.status_code == 200
    assert r_ok.headers.get('cache-control') == 'no-store'
    assert r_ok.json()['overallPass'] is True


def test_sandbox_self_test_non_bwrap_mode_is_non_destructive_and_passes(
    auth_client, tmp_path, monkeypatch
):
    work_dir = tmp_path / 'work'
    work_dir.mkdir()
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))
    monkeypatch.setattr(settings, 'task_sandbox', '')
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'testsecret')
    monkeypatch.setenv('EXECUTOR_SECRET', 'super-secret-value-123')
    monkeypatch.setenv('EXECUTION_CALLBACK_SECRET', 'cb-secret-value-456')
    monkeypatch.setenv('ADMIN_API_TOKEN', 'admin-secret-value-789')

    before_entries = sorted(p.name for p in work_dir.iterdir())
    resp = auth_client.post('/api/sandbox/self-test')
    after_entries = sorted(p.name for p in work_dir.iterdir())

    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'
    assert after_entries == before_entries == []

    raw = resp.text
    for secret in ('testsecret', 'super-secret-value-123', 'cb-secret-value-456', 'admin-secret-value-789'):
        assert secret not in raw

    data = resp.json()
    assert data['runtime'] == 'python'
    assert data['platform'] == sys.platform
    assert data['configuredMode'] == 'none'
    assert isinstance(data['bwrapAvailable'], bool)
    assert 'bwrapVersion' in data
    assert data['workDirWritable'] is True
    assert data['sampleArgvValid'] is True
    assert data['envScrubbingVerified'] is True
    assert data['overallPass'] is True
    assert [c['name'] for c in data['checks']] == [
        'bwrap',
        'workDirWritable',
        'sampleArgv',
        'envScrubbing',
    ]
    assert all(c['passed'] is True for c in data['checks'])


@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap is POSIX-only')
def test_sandbox_self_test_bwrap_mode_verifies_tmpfs_before_bind_and_ro_bind(
    auth_client, tmp_path, monkeypatch
):
    work_dir = tmp_path / 'tasks'
    work_dir.mkdir()
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))
    monkeypatch.setattr(settings, 'task_sandbox', 'bwrap')
    monkeypatch.setattr(probe_module.shutil, 'which', lambda name: '/usr/bin/bwrap' if name == 'bwrap' else None)
    monkeypatch.setattr(sandbox_module.shutil, 'which', lambda name: '/usr/bin/bwrap' if name == 'bwrap' else None)
    monkeypatch.setattr(
        probe_module.subprocess,
        'run',
        lambda *a, **kw: SimpleNamespace(stdout='bubblewrap 0.8.0\n', stderr='', returncode=0),
    )

    resp = auth_client.post('/api/sandbox/self-test')
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'

    data = resp.json()
    assert data['runtime'] == 'python'
    assert data['configuredMode'] == 'bwrap'
    assert data['bwrapAvailable'] is True
    assert data['bwrapVersion'] == 'bubblewrap 0.8.0'
    assert data['workDirWritable'] is True
    assert data['sampleArgvValid'] is True
    assert data['envScrubbingVerified'] is True
    assert data['overallPass'] is True
    argv_check = next(c for c in data['checks'] if c['name'] == 'sampleArgv')
    assert argv_check['passed'] is True
    assert argv_check['detail'] == 'bwrap_mount_order_verified'
    # Confirm non-destructive: synthetic probe dirs were never created on disk
    assert list(work_dir.iterdir()) == []


@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap is POSIX-only')
def test_sandbox_self_test_bwrap_mode_fails_closed_when_bwrap_missing(
    auth_client, tmp_path, monkeypatch
):
    work_dir = tmp_path / 'tasks'
    work_dir.mkdir()
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))
    monkeypatch.setattr(settings, 'task_sandbox', 'bwrap')
    monkeypatch.setattr(probe_module.shutil, 'which', lambda _name: None)
    monkeypatch.setattr(sandbox_module.shutil, 'which', lambda _name: None)

    resp = auth_client.post('/api/sandbox/self-test')
    assert resp.status_code == 200
    data = resp.json()
    assert data['configuredMode'] == 'bwrap'
    assert data['bwrapAvailable'] is False
    assert data['bwrapVersion'] is None
    assert data['sampleArgvValid'] is False
    assert data['overallPass'] is False


@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap is POSIX-only')
def test_sandbox_self_test_detects_misordered_tmpfs_after_bind_or_ro_bind(
    auth_client, tmp_path, monkeypatch
):
    work_dir = tmp_path / 'tasks'
    work_dir.mkdir()
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))
    monkeypatch.setattr(settings, 'task_sandbox', 'bwrap')
    monkeypatch.setattr(probe_module.shutil, 'which', lambda name: '/usr/bin/bwrap' if name == 'bwrap' else None)

    def buggy_build_sandbox_cmd(cmd: list[str], wd: Path) -> list[str]:
        return [
            '/usr/bin/bwrap',
            '--die-with-parent',
            '--unshare-all',
            '--ro-bind', '/', '/',
            '--bind', str(wd), str(wd),
            '--ro-bind', str(work_dir / '.venvs' / 'selftest'), str(work_dir / '.venvs' / 'selftest'),
            '--tmpfs', '/tmp',
            '--proc', '/proc',
            '--dev', '/dev',
            '--chdir', str(wd),
            '--',
            *cmd,
        ]

    monkeypatch.setattr(sandbox_module, 'build_sandbox_cmd', buggy_build_sandbox_cmd)

    resp = auth_client.post('/api/sandbox/self-test')
    assert resp.status_code == 200
    data = resp.json()
    assert data['bwrapAvailable'] is True
    assert data['sampleArgvValid'] is False
    assert data['overallPass'] is False
    argv_check = next(c for c in data['checks'] if c['name'] == 'sampleArgv')
    assert argv_check['detail'] == 'bwrap_mount_order_invalid'


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_sandbox_self_test_refuses_symlink_workdir_and_detects_env_scrub_regression(
    auth_client, tmp_path, monkeypatch
):
    # Case 1: missing workDir
    missing_dir = tmp_path / 'does-not-exist'
    monkeypatch.setattr(settings, 'work_dir', str(missing_dir))
    monkeypatch.setattr(settings, 'task_sandbox', '')
    r1 = auth_client.post('/api/sandbox/self-test')
    assert r1.status_code == 200
    assert r1.json()['workDirWritable'] is False
    assert r1.json()['overallPass'] is False

    # Case 2: symlinked workDir refused
    real_dir = tmp_path / 'real'
    real_dir.mkdir()
    sym_dir = tmp_path / 'sym-work'
    sym_dir.symlink_to(real_dir, target_is_directory=True)
    monkeypatch.setattr(settings, 'work_dir', str(sym_dir))
    r2 = auth_client.post('/api/sandbox/self-test')
    assert r2.status_code == 200
    assert r2.json()['workDirWritable'] is False
    assert r2.json()['overallPass'] is False

    # Case 3: writable workDir, but _build_child_env leaks EXECUTOR_SHARED_TOKEN
    monkeypatch.setattr(settings, 'work_dir', str(real_dir))
    monkeypatch.setattr(
        execute_module,
        '_build_child_env',
        lambda: {'PATH': '/usr/bin', 'EXECUTOR_SHARED_TOKEN': 'leaked-token'},
    )
    r3 = auth_client.post('/api/sandbox/self-test')
    assert r3.status_code == 200
    d3 = r3.json()
    assert d3['workDirWritable'] is True
    assert d3['envScrubbingVerified'] is False
    assert d3['overallPass'] is False


def test_routes_are_mounted_on_main_app():
    openapi_paths = set(main_module.app.openapi().get('paths', {}).keys())
    assert '/api/probe-egress' in openapi_paths
    assert '/api/sandbox/self-test' in openapi_paths
