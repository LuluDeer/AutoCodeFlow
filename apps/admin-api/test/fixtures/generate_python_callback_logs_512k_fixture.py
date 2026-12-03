"""R19/task-77：生成「python 侧 512k 截断」跨语言 e2e 夹具。

为什么需要这个脚本（而不是在 admin 侧用 node 复刻）：
  `_truncate_logs` 是 python 的真实实现，node 复刻只能证明「我们以为 python
  会这样」；本脚本直接 import `apps/executor-python/routers/execute.py` 的
  `_truncate_logs` 与 `log_stream_pusher.LogStreamPusher.add_line`，把**实际
  输出**写进 fixture。admin 的 e2e 只消费 fixture，因此不需要本机装 python
  依赖也能跑；需要更新夹具时由 executor-python owner 跑本脚本。

运行（在仓库任意目录均可，必须用 executor-python 的 .venv）：
  apps/executor-python/.venv/bin/python \
    apps/admin-api/test/fixtures/generate_python_callback_logs_512k_fixture.py

输出：同目录 `python-callback-logs-512k.fixture.json.gz`（gzip 压缩，避免把
~1MB 的重复字符明文塞进仓库）。
"""
from __future__ import annotations

import asyncio
import gzip
import hashlib
import json
import platform
import sys
from pathlib import Path

FIXTURE_DIR = Path(__file__).resolve().parent
REPO_ROOT = FIXTURE_DIR.parents[3]
EXECUTOR_PYTHON = REPO_ROOT / "apps" / "executor-python"
OUT = FIXTURE_DIR / "python-callback-logs-512k.fixture.json.gz"

# 与 admin CallbackItemDto.logs / AppendLogChunkDto.lines 的 @MaxLength 同值。
MAX_CHARS = 512_000
# 600k 字符的合法超长单行（头尾探针用于断言头尾都保留）。
INPUT = "HEAD-" + "x" * (600_000 - len("HEAD-") - len("-TAIL")) + "-TAIL"


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def old_truncate_logs_without_marker_budget(text: str) -> str:
    """R18 修复前的算法（反证用）：`half = max_length // 2` 不扣 marker。"""
    marker = f'\n...[truncated, total {len(text)} chars]...\n'
    half = MAX_CHARS // 2
    return f'{text[:half]}{marker}{text[-half:]}'


async def build() -> dict:
    sys.path.insert(0, str(EXECUTOR_PYTHON))
    from config import settings

    settings.callback_logs_max_chars = MAX_CHARS

    from routers import execute as execute_module
    from log_stream_pusher import LogStreamPusher

    callback_logs = execute_module._truncate_logs(INPUT)

    pusher = LogStreamPusher("fixture-execution")
    await pusher.add_line(INPUT)
    if len(pusher.chunks) != 1:
        raise AssertionError(f"fixture 预期 1 个 chunk，实际 {len(pusher.chunks)}")
    chunk = pusher.chunks[0]
    push_lines = list(chunk["lines"])

    old_callback_logs = old_truncate_logs_without_marker_budget(INPUT)

    return {
        "schemaVersion": 1,
        "generator": (
            "apps/executor-python/.venv/bin/python "
            "apps/admin-api/test/fixtures/generate_python_callback_logs_512k_fixture.py"
        ),
        "pythonVersion": platform.python_version(),
        "pythonFunctions": [
            "routers.execute._truncate_logs",
            "log_stream_pusher.LogStreamPusher.add_line",
        ],
        "maxChars": MAX_CHARS,
        "input": {
            "totalChars": len(INPUT),
            "headProbe": "HEAD-",
            "tailProbe": "-TAIL",
        },
        "callbackLogs": {
            "length": len(callback_logs),
            "sha256": sha256(callback_logs),
            "text": callback_logs,
        },
        "pushChunk": {
            "fromLine": chunk["fromLine"],
            "lengths": [len(line) for line in push_lines],
            "sha256": sha256("\n".join(push_lines)),
            "lines": push_lines,
        },
        "redControlOldFormula": {
            "description": "R18 修复前 `half = max_length // 2` 的 python 输出（应被 admin DTO 拒绝）",
            "length": len(old_callback_logs),
            "sha256": sha256(old_callback_logs),
            "text": old_callback_logs,
        },
    }


def main() -> None:
    fixture = asyncio.run(build())
    payload = json.dumps(fixture, ensure_ascii=False, sort_keys=True).encode("utf-8")
    OUT.write_bytes(gzip.compress(payload, compresslevel=9, mtime=0))
    print(
        f"wrote {OUT} ({OUT.stat().st_size} bytes) "
        f"callback={fixture['callbackLogs']['length']} "
        f"push={fixture['pushChunk']['lengths']} "
        f"old={fixture['redControlOldFormula']['length']}"
    )


if __name__ == "__main__":
    main()
