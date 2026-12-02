#!/bin/bash
# dev-supervisor.sh — AutoCodeFlow `make dev` 多服务真监工（bash 3.2 / macOS 兼容）。
#
# Usage:
#   bash scripts/dev-supervisor.sh "name|cwd|command" ["name|cwd|command" ...]
#
# command 由 bash -c 执行；cwd 相对仓库根（本脚本会把工作目录切到仓库根）。
#
# 语义：
#   - 并行启动所有服务，每个服务放入独立进程组（set -m）；
#   - 每 0.5s 轮询 kill -0：任一服务退出 -> 清理其余服务 -> 以该退出码退出
#     （退出码 0 归一为 1，因为开发服务"自己正常退出"仍是意外）；
#   - 收到 INT/TERM -> 同一清理路径，分别以 130/143 退出；
#   - 清理：先向服务进程组发 TERM，最多等 DEV_SUPERVISOR_STOP_TIMEOUT 秒
#     （默认 10），仍有存活则 KILL 整个进程组，最后 wait 回收。
#
# 为什么不用 `wait -n`：macOS 自带 /bin/bash 3.2.57 不支持（wait -n 需
# bash >= 4.3），解析期即报 "wait: -n: invalid option"，四个服务都起不来。
# 背景：docs/audit/mac-fullstack-2026-12-03.md §4 / §8-B1。

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR" || exit 1

STOP_TIMEOUT="${DEV_SUPERVISOR_STOP_TIMEOUT:-10}"
POLL_INTERVAL="${DEV_SUPERVISOR_POLL_INTERVAL:-0.5}"

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 \"name|cwd|command\" [\"name|cwd|command\" ...]" >&2
  exit 2
fi

names=()
pids=()

cleanup() {
  trap - INT TERM
  local i=0 pid alive waited limit
  # 1) TERM 每个服务的整个进程组（负 PID 为进程组；组不存在时回退单 PID）。
  while [ "$i" -lt "${#pids[@]}" ]; do
    pid="${pids[$i]:-}"
    if [ -n "$pid" ]; then
      kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    fi
    i=$((i + 1))
  done
  # 2) 有界等待，避免服务忽略 TERM 时 make dev 永久挂住。
  limit=$((STOP_TIMEOUT * 10))
  waited=0
  while [ "$waited" -lt "$limit" ]; do
    alive=0
    i=0
    while [ "$i" -lt "${#pids[@]}" ]; do
      pid="${pids[$i]:-}"
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        alive=1
      fi
      i=$((i + 1))
    done
    [ "$alive" -eq 0 ] && break
    sleep 0.1
    waited=$((waited + 1))
  done
  # 3) KILL 残留（含同组孙进程），再 wait 回收僵尸。
  i=0
  while [ "$i" -lt "${#pids[@]}" ]; do
    pid="${pids[$i]:-}"
    if [ -n "$pid" ]; then
      kill -KILL -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    fi
    i=$((i + 1))
  done
  wait 2>/dev/null || true
}

on_signal() {
  local sig="$1" code="$2"
  echo "" >&2
  echo "==> 收到 SIG${sig}，正在停止所有开发服务..." >&2
  cleanup 2>/dev/null
  exit "$code"
}

trap 'on_signal INT 130' INT
trap 'on_signal TERM 143' TERM

# 启用作业控制：每个后台服务成为独立进程组组长，清理时可整组回收孙进程
# （npm -> node/nest、uvicorn --reload -> reloader/worker 等）。
set -m

for spec in "$@"; do
  case "$spec" in
    *'|'*'|'*) ;;
    *)
      echo "!! 服务描述格式非法（应为 name|cwd|command）：$spec" >&2
      cleanup 2>/dev/null
      exit 2
      ;;
  esac
  name="${spec%%|*}"
  rest="${spec#*|}"
  dir="${rest%%|*}"
  cmd="${rest#*|}"
  if [ -z "$name" ] || [ -z "$cmd" ]; then
    echo "!! 服务描述缺少 name 或 command：$spec" >&2
    cleanup 2>/dev/null
    exit 2
  fi
  [ -n "$dir" ] || dir="."
  names+=("$name")
  ( cd "$dir" && exec bash -c "$cmd" ) &
  pids+=("$!")
done

echo "==> 监工已启动（PID $$，bash ${BASH_VERSION}）：共 ${#pids[@]} 个服务，任一退出将整体清理。" >&2

while :; do
  i=0
  while [ "$i" -lt "${#pids[@]}" ]; do
    pid="${pids[$i]}"
    if ! kill -0 "$pid" 2>/dev/null; then
      wait "$pid"
      rc=$?
      echo "" >&2
      echo "!! 服务 ${names[$i]} 已退出（exit=${rc}），正在清理其余服务..." >&2
      cleanup 2>/dev/null
      if [ "$rc" -eq 0 ]; then
        rc=1
      fi
      exit "$rc"
    fi
    i=$((i + 1))
  done
  sleep "$POLL_INTERVAL"
done
