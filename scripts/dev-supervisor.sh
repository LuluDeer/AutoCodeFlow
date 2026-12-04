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
# ⚠ SIGINT 的**边界**（F4，2026-12-03）：
#   只有**前台 pty**（`make dev` + 用户 Ctrl-C）才保证 INT ⇒ exit 130。
#   以**后台作业**方式启动时（`make dev &`、CI 包装脚本、非交互 shell 的 `&`），
#   POSIX 要求父 shell 先把 SIGINT/SIGQUIT 设为 SIG_IGN 再 exec，而
#   「exec 时已被忽略的信号进入 shell 后不可再 trap」——于是 `kill -INT` 静默
#   无效（TERM 不受影响）。不引入 setsid/pty 依赖无法恢复（那要在**父进程**
#   一侧改起法）。故：**后台作业请用 SIGTERM 回收**（exit 143）；脚本检测到该
#   形态时会在启动横幅旁打印一行说明，不静默。用例见
#   `scripts/dev-supervisor.selftest.sh` ⑪（含「INT 确实无效」的边界事实断言）。
#
# 为什么不用 `wait -n`：macOS 自带 /bin/bash 3.2.57 不支持（wait -n 需
# bash >= 4.3），解析期即报 "wait: -n: invalid option"，四个服务都起不来。
# 背景：docs/archive/audits/2026-12-03-mac-fullstack.md §4 / §8-B1。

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

# ── F4：后台作业形态下 SIGINT 会被继承为「忽略」，`trap INT` 静默失效 ────────
#
# POSIX：进程 exec 时**已被设为 SIG_IGN 的信号**，进入 shell 后无法再被 trap
# （`trap` 命令会成功返回，但信号永远不投递）。而非交互 shell 用 `&` 起后台
# 作业时，正是先把 SIGINT/SIGQUIT 设为 SIG_IGN 再 exec —— 于是
# `make dev &` / CI 包装脚本里 `kill -INT <pid>` 毫无反应，**而 TERM 正常**
# （TERM 不被这条规则影响）。owner-quality 已实测复现。
#
# 不引入 setsid/pty 依赖就无法真正恢复 INT（那需要在**父进程**一侧改起法，
# 不是本脚本能决定的）。所以这里**如实声明边界**而不是假装能处理：
#   · 前台 pty（`make dev` + 用户 Ctrl-C）⇒ INT ⇒ exit 130，语义完整；
#   · 后台作业（`&` / CI 包装）⇒ INT 被忽略 ⇒ **用 TERM 回收**，exit 143。
# 检测手段是 `trap -p INT`：trap 装上了才会有输出，没装上就是被继承了忽略。
# 这样后台形态会在启动时就打印一行可操作提示，而不是等人 kill -INT 才发现没反应。
if [ -z "$(trap -p INT)" ]; then
  echo "==> 注意：本进程的 SIGINT 在启动时已被忽略（后台作业/非交互 shell 的 & 形态），" >&2
  echo "    trap INT 无法恢复（POSIX：exec 时已忽略的信号不可再 trap）。" >&2
  echo "    停止请用 SIGTERM：kill -TERM $$   （exit 143；前台 Ctrl-C 仍是 130）" >&2
fi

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
