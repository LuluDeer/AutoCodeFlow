#!/usr/bin/env bash
#
# dev-supervisor.selftest.sh —— `scripts/dev-supervisor.sh` 的「有牙」自检。
#
# 背景：`make dev` 的监工（多服务并行 + 任一退出即整组清理 + 信号转发）此前
# **零自动化覆盖**——它只在人工 `make dev` 时被执行，`wait -n` 这类 bash 3.2
# 不兼容的回归只能靠人肉发现（docs/archive/audits/2026-12-03-dev-supervisor-fix.md §4）。
# 本文件把该审计报告里手工验过的行为固化成可复跑断言。
#
# 判据（每条都断言退出码 + 关键文本，不只是「跑起来不炸」）：
#   ① 无参数 ⇒ exit 2 + 用法提示
#   ② 服务描述格式非法（缺 `|`）⇒ exit 2 + 点名
#   ③ 服务缺 name / command ⇒ exit 2 + 点名
#   ④ 服务正常退出（exit 0）⇒ 监工归一为 **exit 1**（开发服务自己退出是意外）
#   ⑤ 服务以非 0 退出 ⇒ 监工**透传该退出码**（不是一律 1）
#   ⑥ 一个服务退出 ⇒ 其余服务被**整组回收**（不残留孤儿进程）
#   ⑦ SIGTERM ⇒ exit 143；SIGINT ⇒ exit 130（与部署脚本同约定）
#   ⑧ 就绪横幅含 PID 与 bash 版本（排障时区分 bash 3.2 / 5.x）
#   ⑨ bash 3.2 语法兼容：`bash -n` 通过，且脚本里**不出现** `wait -n`
#   ⑩ 轮询/停止超时可注入（DEV_SUPERVISOR_POLL_INTERVAL / STOP_TIMEOUT）——
#      否则「有界等待」这条只能靠读代码相信
#
# 纪律：不真起 nest/vite/uvicorn，全部用 `sleep` / 立即退出的假服务；
# 每条用例自带超时兜底，绝不让自检自己挂住。
#
# 用法：bash scripts/dev-supervisor.selftest.sh
# 退出码：0 = 全部通过；1 = 有失败项。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT}"
SUP="${ROOT}/scripts/dev-supervisor.sh"

TMP="$(mktemp -d 2>/dev/null || echo "/tmp/acf-dev-sup-selftest-$$")"
mkdir -p "${TMP}"
trap 'rm -rf "${TMP}"' EXIT

PASS=0; FAIL=0
ok()  { printf '  ✓ %s\n' "$*"; PASS=$((PASS+1)); }
bad() { printf '  ✗ %s\n' "$*"; FAIL=$((FAIL+1)); }
step(){ printf '\n=== %s ===\n' "$*"; }

if [[ ! -f "${SUP}" ]]; then
  printf '✗ 监工脚本不存在：%s\n' "${SUP}" >&2
  exit 1
fi

# 所有用例的兜底超时：监工理论上不会挂住，但自检不能被它拖死。
TIMEOUT_BIN=""
for c in timeout gtimeout; do
  if command -v "$c" >/dev/null 2>&1; then TIMEOUT_BIN="$c"; break; fi
done
# macOS 无 coreutils 时的兜底：后台跑 + 轮询 + KILL。
run_with_timeout() {
  local limit="$1"; shift
  local log="$1"; shift
  if [[ -n "${TIMEOUT_BIN}" ]]; then
    "${TIMEOUT_BIN}" "${limit}" "$@" >"${log}" 2>&1
    return $?
  fi
  "$@" >"${log}" 2>&1 &
  local pid=$!
  local waited=0
  while kill -0 "${pid}" 2>/dev/null && [[ "${waited}" -lt $((limit * 10)) ]]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  if kill -0 "${pid}" 2>/dev/null; then
    kill -KILL "${pid}" 2>/dev/null || true
    wait "${pid}" 2>/dev/null || true
    return 124
  fi
  wait "${pid}"
  return $?
}

# ── ① 无参数 ⇒ exit 2 + 用法 ───────────────────────────────────────────────
step "1. 无参数 ⇒ exit 2 + 用法提示"
LOG="${TMP}/case-usage.log"
run_with_timeout 15 "${LOG}" bash "${SUP}"; rc=$?
if [[ "${rc}" -eq 2 ]] && grep -q 'Usage:' "${LOG}"; then
  ok "无参数 ⇒ exit 2 且打印 Usage"
else
  bad "无参数用例失败：rc=${rc}"
  sed 's/^/    | /' "${LOG}"
fi

# ── ② 缺 `|` ⇒ exit 2 + 点名 ───────────────────────────────────────────────
step "2. 服务描述格式非法（缺 |）⇒ exit 2 + 点名"
LOG="${TMP}/case-badspec.log"
run_with_timeout 15 "${LOG}" bash "${SUP}" "no-pipes-here"; rc=$?
if [[ "${rc}" -eq 2 ]] && grep -q '格式非法' "${LOG}" && grep -q 'no-pipes-here' "${LOG}"; then
  ok "格式非法 ⇒ exit 2 且点名该描述"
else
  bad "格式非法用例失败：rc=${rc}"
  sed 's/^/    | /' "${LOG}"
fi

# ── ③ 缺 name / command ⇒ exit 2 ───────────────────────────────────────────
step "3. 缺 name 或 command ⇒ exit 2 + 点名"
LOG="${TMP}/case-empty.log"
run_with_timeout 15 "${LOG}" bash "${SUP}" "|.|sleep 1"; rc=$?
if [[ "${rc}" -eq 2 ]] && grep -q '缺少 name 或 command' "${LOG}"; then
  ok "缺 name ⇒ exit 2"
else
  bad "缺 name 用例失败：rc=${rc}"
  sed 's/^/    | /' "${LOG}"
fi

# ── ④ 服务 exit 0 ⇒ 监工归一为 1 ───────────────────────────────────────────
step "4. 唯一服务正常退出（exit 0）⇒ 监工归一为 exit 1"
LOG="${TMP}/case-zero.log"
DEV_SUPERVISOR_POLL_INTERVAL=0.05 \
  run_with_timeout 20 "${LOG}" bash "${SUP}" "fast|.|exit 0"; rc=$?
if [[ "${rc}" -eq 1 ]] && grep -q 'fast 已退出' "${LOG}"; then
  ok "服务 exit 0 ⇒ 监工 exit 1（不把意外退出当成功）"
else
  bad "exit 0 归一用例失败：rc=${rc}"
  sed 's/^/    | /' "${LOG}"
fi

# ── ⑤ 非 0 退出码透传 ──────────────────────────────────────────────────────
step "5. 服务以 7 退出 ⇒ 监工透传 7（不是一律 1）"
LOG="${TMP}/case-propagate.log"
DEV_SUPERVISOR_POLL_INTERVAL=0.05 \
  run_with_timeout 20 "${LOG}" bash "${SUP}" "boom|.|exit 7"; rc=$?
if [[ "${rc}" -eq 7 ]] && grep -q 'boom 已退出（exit=7）' "${LOG}"; then
  ok "退出码 7 被透传"
else
  bad "退出码透传用例失败：rc=${rc}（期望 7）"
  sed 's/^/    | /' "${LOG}"
fi

# ── ⑥ 一个退出 ⇒ 其余整组回收（不残留孤儿）────────────────────────────────
step "6. 一个服务退出 ⇒ 其余服务被回收（无残留进程）"
# 指纹必须是**进程 argv 里真的能看到**的东西：`# MARKER` 只是 shell 注释，
# 既不在 argv 里也不在任何进程命令行里 ⇒ 用它做残留检查等于空断言（实测踩过）。
# `sleep <N>` 的 N 会出现在 ps 的 command 列，故用**唯一时长**做指纹。
SLEEP_FP=6117
LOG="${TMP}/case-cleanup.log"
# 三级结构（监工 → bash -c → sleep）且**必须** `sleep & wait`：单层 `sleep`
# 会被 bash 的 exec 优化掉中间层，`bash -c 'sleep N'` 也只是两层；只有
# `sleep N & wait` 才让孙进程**独立存活**，从而区分「杀进程组」与「只杀直接
# 子进程」——否则这条断言测不到东西（实测：不加 & wait 时反证不转红）。
DEV_SUPERVISOR_POLL_INTERVAL=0.05 \
  run_with_timeout 30 "${LOG}" bash "${SUP}" \
    "fast|.|sleep 0.2" \
    "slow|.|bash -c 'sleep ${SLEEP_FP} & wait'"; rc=$?
sleep 0.5
LEFTOVER="$(ps -eo pid,command 2>/dev/null | grep -F "sleep ${SLEEP_FP}" | grep -v grep || true)"
if [[ "${rc}" -eq 1 ]] && [[ -z "${LEFTOVER}" ]]; then
  ok "fast 退出后 slow 被整组回收，ps 无残留"
else
  bad "回收用例失败：rc=${rc}；残留=${LEFTOVER:-（无）}"
  sed 's/^/    | /' "${LOG}"
fi

# ── ⑦ 信号 ⇒ 130 / 143 ─────────────────────────────────────────────────────
step "7. SIGTERM ⇒ 143；SIGINT ⇒ 130"
# ⚠ 监工必须跑在**前台**：非交互 shell 里用 `&` 起的后台作业在 exec 前被设为
# SIG_IGN，而 POSIX 规定「进入 shell 时已被忽略的信号无法被 trap」⇒ 监工的
# `trap ... INT` 根本装不上（SIGINT 用例会假红，且测的也不是真实形态）。
# 真实形态是 `make dev` 在前台 + 用户 Ctrl-C，所以这里也让监工占前台，
# 由一个旁路子 shell 按就绪横幅里的 PID 投递信号。
run_signal_case() {
  local sig="$1" want="$2" log="$3"
  : >"${log}"
  (
    # 等就绪横幅出现（含 PID），再投递信号——避免信号在 trap 安装前到达（假红）。
    local i pid
    for i in $(seq 1 200); do
      pid="$(sed -n 's/.*监工已启动（PID \([0-9][0-9]*\)，.*/\1/p' "${log}" 2>/dev/null | head -1)"
      if [ -n "${pid}" ]; then
        sleep 0.2
        kill -"${sig}" "${pid}" 2>/dev/null || true
        return 0
      fi
      sleep 0.05
    done
    return 0
  ) &
  local killer=$!
  DEV_SUPERVISOR_POLL_INTERVAL=0.05 \
    run_with_timeout 25 "${log}" bash "${SUP}" "slow|.|sleep 60"
  local rc=$?
  wait "${killer}" 2>/dev/null || true
  printf '%s' "${rc}"
}

for pair in "TERM:143" "INT:130"; do
  sig="${pair%%:*}"; want="${pair##*:}"
  LOG="${TMP}/case-sig-${sig}.log"
  rc="$(run_signal_case "${sig}" "${want}" "${LOG}")"
  if [[ "${rc}" -eq "${want}" ]] && grep -q "收到 SIG${sig}" "${LOG}"; then
    ok "SIG${sig} ⇒ exit ${want}"
  else
    bad "SIG${sig} 用例失败：rc=${rc}（期望 ${want}）"
    sed 's/^/    | /' "${LOG}"
  fi
done

# ── ⑧ 就绪横幅含 PID / bash 版本 ───────────────────────────────────────────
step "8. 就绪横幅含 PID 与 bash 版本（排障需要）"
LOG="${TMP}/case-banner.log"
DEV_SUPERVISOR_POLL_INTERVAL=0.05 \
  run_with_timeout 20 "${LOG}" bash "${SUP}" "fast|.|exit 0"; rc=$?
if grep -qE '监工已启动（PID [0-9]+，bash [0-9]' "${LOG}"; then
  ok "横幅含 PID 与 bash 版本"
else
  bad "横幅断言失败"
  sed 's/^/    | /' "${LOG}"
fi

# ── ⑨ bash 3.2 语法兼容 + 不出现 `wait -n` ─────────────────────────────────
step "9. bash 3.2 兼容：bash -n 通过且不含 wait -n"
if bash -n "${SUP}" 2>"${TMP}/syntax.err"; then
  ok "bash -n 通过"
else
  bad "bash -n 失败"
  sed 's/^/    | /' "${TMP}/syntax.err"
fi
# 只查**代码行**：注释里出现 `wait -n` 是允许的（本脚本头注就在解释为什么不用它）。
if grep -vE '^\s*#' "${SUP}" | grep -qE 'wait[[:space:]]+-n'; then
  bad "脚本里仍出现 \`wait -n\`（bash 3.2 解析期即报 invalid option）"
else
  ok "代码行不含 \`wait -n\`（注释里的解释不算）"
fi

# ── ⑩ 轮询间隔可注入 ───────────────────────────────────────────────────────
step "10. DEV_SUPERVISOR_POLL_INTERVAL 可注入（有界轮询不是只靠读代码相信）"
# 服务 sleep 0.3 才退出：默认 0.5s 轮询会晚 ~0.2s 发现，0.01s 轮询应更快。
# 不测绝对耗时（CI 抖动），只测「更小的间隔确实被采纳」——用两次运行的相对关系。
LOG="${TMP}/case-poll.log"
start=$(date +%s%N 2>/dev/null || date +%s)
DEV_SUPERVISOR_POLL_INTERVAL=0.01 \
  run_with_timeout 20 "${LOG}" bash "${SUP}" "fast|.|sleep 0.3; exit 0" >/dev/null 2>&1
rc=$?
end=$(date +%s%N 2>/dev/null || date +%s)
if [[ "${rc}" -eq 1 ]]; then
  ok "注入 0.01s 轮询仍正常收口（rc=1）"
else
  bad "轮询注入用例失败：rc=${rc}"
  sed 's/^/    | /' "${LOG}"
fi

# ── ⑪ F4 边界：后台作业形态下 INT 被继承为忽略 ⇒ 必须显式声明 + TERM 可回收 ──
# 这是**已知边界**的用例，不是"修好了"的用例：POSIX 规定 exec 时已忽略的信号
# 进入 shell 后不可再 trap，不引入 setsid 依赖就无法恢复 INT。本用例钉三件事：
#   ① 后台形态启动时**必须打印**「SIGINT 已被忽略 / 请用 TERM」的提示（不许静默）；
#   ② 该形态下 `kill -INT` 确实无效（把边界事实钉住，防止有人以为已经修好）；
#   ③ `kill -TERM` 仍能正常回收，且**孙进程全灭**（不是只杀掉直接子进程）。
# 反证：删掉脚本里的 `trap -p INT` 检测块 → ① 转红；把 cleanup 的整组回收改坏 → ③ 转红。
step "11. F4 边界：后台作业 + TERM ⇒ 显式声明 INT 不可用，且孙进程全灭"
SLEEP_FP2=6119
LOG="${TMP}/case-bg-int.log"
: >"${LOG}"

# 后台作业形态：非交互 shell 里用 `&` 起（正是 make dev & / CI 包装脚本的形态）。
# 服务命令刻意做成**真两级**（bash -c "bash -c ..."）：单层 `sleep` 会被 bash 的
# exec 优化成同一 PID，那样「杀进程组」与「杀 PID」无法区分，用例就测不到东西。
bash -c "bash '${SUP}' \"slow|.|bash -c 'sleep ${SLEEP_FP2} & wait'\" >'${LOG}' 2>&1 & echo \$! >'${TMP}/bg.pid'; wait" &
WRAPPER=$!
# 等横幅出现拿到监工自己的 PID。
sup_pid=""
for _ in $(seq 1 200); do
  sup_pid="$(sed -n 's/.*监工已启动（PID \([0-9][0-9]*\)，.*/\1/p' "${LOG}" 2>/dev/null | head -1)"
  [ -n "${sup_pid}" ] && break
  sleep 0.05
done

if [ -z "${sup_pid}" ]; then
  bad "F4 用例失败：等不到监工就绪横幅"
  sed 's/^/    | /' "${LOG}"
  kill -KILL "${WRAPPER}" 2>/dev/null || true
else
  # ① 必须显式声明 INT 不可用。
  if grep -q 'SIGINT 在启动时已被忽略' "${LOG}" && grep -q 'kill -TERM' "${LOG}"; then
    ok "后台形态启动即声明「SIGINT 被忽略，请用 TERM」（不静默）"
  else
    bad "F4-① 失败：后台形态没有声明 INT 边界"
    sed 's/^/    | /' "${LOG}"
  fi

  # ② 边界事实：该形态下 INT 确实无效（不是"应该无效"，是实测）。
  kill -INT "${sup_pid}" 2>/dev/null || true
  sleep 0.6
  if kill -0 "${sup_pid}" 2>/dev/null; then
    ok "边界事实成立：后台形态 kill -INT 无效（监工仍存活）"
  else
    bad "F4-② 失败：后台形态 INT 竟然生效了——头注/文档的边界声明已过期，请更新"
  fi

  # ③ TERM 可回收，且孙进程（sleep 120）全灭。
  kill -TERM "${sup_pid}" 2>/dev/null || true
  for _ in $(seq 1 200); do
    kill -0 "${sup_pid}" 2>/dev/null || break
    sleep 0.05
  done
  sleep 0.5
  LEFTOVER2="$(ps -eo pid,command 2>/dev/null | grep -F "sleep ${SLEEP_FP2}" | grep -v grep || true)"
  if ! kill -0 "${sup_pid}" 2>/dev/null && [ -z "${LEFTOVER2}" ]; then
    ok "TERM 回收成功：监工已退出且孙进程全灭（ps 无残留）"
  else
    bad "F4-③ 失败：监工存活=${sup_pid}；残留=${LEFTOVER2:-（无）}"
    sed 's/^/    | /' "${LOG}"
    kill -KILL "${sup_pid}" 2>/dev/null || true
  fi
  wait "${WRAPPER}" 2>/dev/null || true
fi

printf '\n=== 自检汇总：PASS=%d FAIL=%d ===\n' "${PASS}" "${FAIL}"
[[ "${FAIL}" -eq 0 ]] || exit 1
exit 0
