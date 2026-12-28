"""Unit & integration tests for streaming chunk-boundary-safe secret redaction."""
from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

import log_stream_pusher as lsp
from routers import execute as execute_module
from routers.execute import ExecuteRequest, _run_and_callback, run_task
from secret_stream_redactor import (
    MIN_SECRET_LENGTH,
    REDACTED_PLACEHOLDER,
    SecretStreamRedactor,
    collect_secret_values,
)


def test_collect_secret_values_filters_short_and_expands_url_encodings():
    patterns = collect_secret_values(
        {
            'SHORT': '12345',          # len 5 < MIN_SECRET_LENGTH (6) -> ignored
            'BOOL_VAL': True,          # bool -> ignored
            'NONE_VAL': None,          # None -> ignored
            'TOKEN': 'p@ss/w:rd+1',
            'WITH_SPACE': 'my secret val',
        },
        extra_secrets=['cb-token-abcdef123456'],
    )
    assert '12345' not in patterns
    assert 'p@ss/w:rd+1' in patterns
    assert 'p%40ss%2Fw%3Ard%2B1' in patterns
    assert 'p%40ss%2fw%3ard%2b1' in patterns
    assert 'my secret val' in patterns
    assert 'my%20secret%20val' in patterns
    assert 'my+secret+val' in patterns
    assert 'cb-token-abcdef123456' in patterns
    # Longest patterns come first
    assert list(patterns) == sorted(patterns, key=lambda s: (-len(s), s))
    assert MIN_SECRET_LENGTH == 6


def test_redactor_noop_when_no_qualifying_secrets():
    redactor = SecretStreamRedactor.from_secrets({'TINY': 'abc'})
    assert redactor.active is False
    assert redactor.redact_chunk('abc hello\n') == 'abc hello\n'
    assert redactor.flush() == ''
    assert redactor.redact_text('abc error') == 'abc error'
    assert redactor.redact_text(None) is None


def test_non_matching_lines_emit_with_zero_latency():
    redactor = SecretStreamRedactor.from_secrets({'API_KEY': 'SUPER_SECRET_VALUE'})
    assert redactor.active is True
    assert redactor.redact_chunk('step 1 completed\n') == 'step 1 completed\n'
    assert redactor.redact_chunk('step 2 completed\n') == 'step 2 completed\n'
    assert redactor.flush() == ''


@pytest.mark.parametrize('split_at', range(1, 22))
def test_stream_redactor_matches_oneshot_for_every_single_split_point(split_at):
    secret = 'SUPER_SECRET_KEY_999'
    full = f'prefix {secret} suffix\n'
    redactor = SecretStreamRedactor.from_secrets({'K': secret})
    part1 = redactor.redact_chunk(full[:split_at])
    part2 = redactor.redact_chunk(full[split_at:])
    tail = redactor.flush()
    streamed = part1 + part2 + tail
    assert streamed == f'prefix {REDACTED_PLACEHOLDER} suffix\n'
    assert secret not in streamed


def test_stream_redactor_char_by_char_with_overlapping_and_self_overlapping_secrets():
    secrets = {
        'SHORT_PREFIX': 'ABCDEF',
        'LONG_PREFIX': 'ABCDEFGHIJ',
        'SELF_OVERLAP': 'XYXYXY',
        'URL_SECRET': 'tok/a+b?c=1',
        'MULTILINE': 'BEGIN_KEY\nLINE2_SECRET\nEND_KEY',
    }
    redactor = SecretStreamRedactor.from_secrets(secrets)
    full = (
        'start ABCDEF mid ABCDEFGHIJ end XYXYXY '
        'url=tok%2Fa%2Bb%3Fc%3D1 lower=tok%2fa%2bb%3fc%3d1 '
        'pem=BEGIN_KEY\nLINE2_SECRET\nEND_KEY '
        'partial_tail=ABCDE'
    )
    expected = redactor.redact_text(full)

    # Stream 1 character at a time (worst-case chunk boundary split)
    out = ''.join(redactor.redact_chunk(ch) for ch in full) + redactor.flush()
    assert out == expected
    assert 'ABCDEFGHIJ' not in out
    assert 'ABCDEF' not in out
    assert 'XYXYXY' not in out
    assert 'tok%2Fa%2Bb%3Fc%3D1' not in out
    assert 'tok%2fa%2bb%3fc%3d1' not in out
    assert 'LINE2_SECRET' not in out
    assert out.endswith('partial_tail=ABCDE')


def test_stream_redactor_flushes_pending_short_secret_at_eof():
    redactor = SecretStreamRedactor.from_secrets({'A': 'ABCDEF', 'B': 'ABCDEFGHIJ'})
    first = redactor.redact_chunk('value=ABCDEF')
    # Deferred because 'ABCDEF' is a proper prefix of 'ABCDEFGHIJ'
    assert first == 'value='
    tail = redactor.flush()
    assert tail == REDACTED_PLACEHOLDER


def test_run_task_scrubs_secrets_callback_token_and_url_encoded_across_all_sinks(
    tmp_path, monkeypatch
):
    """Secret values (raw + URL-encoded) and AUTOFLOW_CALLBACK_TOKEN are redacted
    across chunk boundaries BEFORE BoundedLogBuffer, log file, LogStreamPusher,
    and errorMessage."""
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    secret_val = 's3cr3t/val+with?chars'
    url_encoded = 's3cr3t%2Fval%2Bwith%3Fchars'
    cb_token = 'cb-tok-1234567890abcdef'

    monkeypatch.setattr(
        execute_module,
        'create_execution_callback_token',
        lambda *_a, **_kw: cb_token,
    )

    pushed_lines: list[str] = []

    class _FakePusher:
        def __init__(self, execution_id: str):
            self.execution_id = execution_id
            self.buf = ''

        async def add_output(self, chunk: str) -> None:
            self.buf += chunk

        async def final_flush(self) -> None:
            if self.buf:
                pushed_lines.append(self.buf)

    monkeypatch.setattr(execute_module, 'LogStreamPusher', _FakePusher)

    # Fake stdout yielding chunks that split BOTH the secret and callback token
    # right across chunk boundaries!
    raw_chunks = [
        b'boot ok\n',
        b'leaked raw=' + secret_val[:8].encode(),
        secret_val[8:].encode() + b'\n',
        b'leaked url=' + url_encoded[:10].encode(),
        url_encoded[10:].encode() + b'\n',
        b'leaked cb=' + cb_token[:7].encode(),
        cb_token[7:].encode() + b'\n',
        b'short=12345\n',
    ]

    class _FakeStdout:
        def __init__(self, items):
            self._items = list(items)

        def __aiter__(self):
            return self

        async def __anext__(self):
            if not self._items:
                raise StopAsyncIteration
            return self._items.pop(0)

    class _FakeProc:
        pid = None
        returncode = 0

        def __init__(self):
            self.stdout = _FakeStdout(raw_chunks)

        async def wait(self):
            return 0

    async def fake_spawn(*_args, **_kwargs):
        return _FakeProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    req = ExecuteRequest(
        executionId='exec-redact-1',
        task={'runtime': 'python', 'entrypoint': 'main.py'},
        secrets={'MY_SECRET': secret_val, 'TINY': '12345'},
    )
    res = asyncio.run(run_task(req))

    assert res['success'] is True
    # 1) Callback logs (BoundedLogBuffer)
    assert secret_val not in res['logs']
    assert url_encoded not in res['logs']
    assert cb_token not in res['logs']
    assert res['logs'].count(REDACTED_PLACEHOLDER) == 3
    assert 'short=12345' in res['logs']

    # 2) On-disk log file
    disk_log = (tmp_path / 'exec-redact-1' / 'exec-redact-1.log').read_text(encoding='utf-8')
    assert secret_val not in disk_log
    assert url_encoded not in disk_log
    assert cb_token not in disk_log
    assert disk_log.count(REDACTED_PLACEHOLDER) == 3

    # 3) Real-time LogStreamPusher
    streamed = ''.join(pushed_lines)
    assert secret_val not in streamed
    assert url_encoded not in streamed
    assert cb_token not in streamed
    assert streamed.count(REDACTED_PLACEHOLDER) == 3


def test_run_and_callback_scrubs_secrets_from_error_message(tmp_path, monkeypatch):
    """Secrets leaking into exception/errorMessage are scrubbed before callback."""
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module, '_get_admin_api_url', lambda: 'http://admin.test')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value='tok'))
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', AsyncMock(return_value=[]))

    secret_val = 'top-secret-db-pass-9876'

    async def boom_run_task(req, entry=None):
        raise RuntimeError(f'connection failed with password={secret_val}')

    captured: list[dict] = []

    async def fake_send(url, payload, token):
        captured.append(payload)
        return True

    monkeypatch.setattr(execute_module, 'run_task', boom_run_task)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', fake_send)

    req = ExecuteRequest(
        executionId='exec-redact-err',
        task={'runtime': 'python', 'entrypoint': 'main.py'},
        secrets={'DB_PASS': secret_val},
    )
    asyncio.run(_run_and_callback(req))

    assert len(captured) == 1
    assert secret_val not in captured[0]['errorMessage']
    assert REDACTED_PLACEHOLDER in captured[0]['errorMessage']
