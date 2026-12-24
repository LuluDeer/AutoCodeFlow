#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# R50 / W13-4 —— 执行器 + LLM 真机链路验收编排（第 4 级）
#
# 真实进程：infra-postgres-1（PG）+ infra-redis-1（Redis）+ Nest admin-api
#           + executor-node + 可控 LLM HTTP stub（绑定宿主私网 IP）。
# 独立库：  autoflow_r50_chain（每次 DROP/CREATE + 全量迁移 271）。
# 输出证据：artifacts/verification/r50-executor-llm/evidence.json（gitignored）。
#
# 关键设计依据（与 scripts/e2e-full.sh 同口径）：
#   - SSRF 契约对 loopback 恒拒（任何开关状态），因此 stub 与执行器都必须绑定/
#     注册到宿主 RFC1918 私网 IPv4；admin-api 需
#     AI_ALLOW_PRIVATE_NETWORK=true + EXECUTOR_ALLOW_PRIVATE_NETWORK=true。
#   - JWT_EXPIRES_IN 必须以 s/m/h/d 后缀给出（.env 里的 7d 超 24h 上限）。
#   - 所有等待均为轮询上限；全局 ≤ 5 分钟；退出时清理全部子进程与临时文件。
# ═══════════════════════════════════════════════════════════════════════════════
set -euo pipefail

export no_proxy="localhost,127.0.0.1,::1"
export NO_PROXY="$no_proxy"

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

DB_NAME="${R50_DB_NAME:-autoflow_r50_chain}"
PG_CONTAINER="${R50_PG_CONTAINER:-infra-postgres-1}"
PG_USER="${R50_PG_USER:-autoflow}"
PORT_API=3176
PORT_EXECUTOR=8022
PORT_STUB=8898
API="http://127.0.0.1:$PORT_API"
WORK_DIR="/tmp/acf-r50-chain-tasks"
ARTIFACTS="$REPO_ROOT/artifacts/verification/r50-executor-llm"
LOG_DIR="$(mktemp -d /tmp/acf-r50-chain.XXXXXX)"

PRIVATE_IP="$(
  node --input-type=module -e \
    "import { pickPrivateIPv4 } from './scripts/lib/private-ip.mjs'; process.stdout.write(pickPrivateIPv4() ?? '')"
)"
if [[ -z "$PRIVATE_IP" ]]; then
  echo "✗ 本机无私网 IPv4——SSRF 契约恒拒 loopback，无法注册执行器/LLM stub" >&2
  exit 1
fi
STUB_BASE="http://$PRIVATE_IP:$PORT_STUB"

PIDS=()
WATCHDOG_PID=""
cleanup() {
  if [[ -n "$WATCHDOG_PID" ]]; then kill "$WATCHDOG_PID" 2>/dev/null || true; fi
  for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done
  sleep 1
  for p in "${PIDS[@]:-}"; do kill -9 "$p" 2>/dev/null || true; done
  # 回收子进程，避免 bash 在退出时打印 "Killed: 9" 作业通知（噪声，非失败）
  for p in "${PIDS[@]:-}"; do wait "$p" 2>/dev/null || true; done
  # 兜底清理同端口残留（仅精确匹配本脚本启动的工作目录/端口）
  pkill -f "PORT=$PORT_API node dist/main.js" 2>/dev/null || true
  pkill -f "PORT=$PORT_EXECUTOR node dist/main.js" 2>/dev/null || true
  pkill -f "verify-r50-executor-llm.mjs --stub" 2>/dev/null || true
  # 日志已复制到 artifacts 后删除本次临时日志目录（进程停止后再删，避免残留）
  if [[ -n "${LOG_DIR:-}" && -d "$LOG_DIR" ]]; then rm -rf "$LOG_DIR" 2>/dev/null || true; fi
}
trap cleanup EXIT INT TERM

# 全局时长闸（任务要求整脚本 ≤ 5 分钟）：超时即 TERM，EXIT trap 清理子进程。
( sleep 285; echo "✗ 总时长超过 285s，强制终止（≤5 分钟约束）" >&2; kill -TERM $$ 2>/dev/null || true ) &
WATCHDOG_PID=$!

fail_with_log() {
  echo "✗ $2（日志尾部如下）" >&2
  tail -35 "$1" >&2 || true
  exit 1
}

wait_http() { # wait_http <url> <轮询次数,每次0.5s> <名称> <日志>
  local url="$1" rounds="$2" name="$3" logfile="$4"
  for ((i = 0; i < rounds; i++)); do
    curl -sf -o /dev/null "$url" && return 0
    sleep 0.5
  done
  fail_with_log "$logfile" "$name 未就绪: $url"
}

echo "══ [1/6] 独立空库 $DB_NAME + 全量迁移 271 ══"
# FORCE（PG 13+）：上一轮被杀进程的连接池可能尚未及时释放，普通 DROP 会因
# "database is being accessed by other users" 失败。这里只针对本脚本专属库。
DROP_OK=0
for _ in $(seq 1 20); do
  if docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d postgres \
      -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE);" >/dev/null 2>&1; then
    DROP_OK=1
    break
  fi
  sleep 0.5
done
[[ "$DROP_OK" == "1" ]] || { echo "✗ 无法重建测试库 $DB_NAME（仍有活动连接）" >&2; exit 1; }
docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d postgres -c "CREATE DATABASE \"$DB_NAME\";" >/dev/null

(
  cd "$REPO_ROOT/apps/admin-api"
  # 产物新鲜度兜底（同 scripts/e2e-full.sh）：nest build 的 deleteOutDir 在带
  # 「批量删除保护」的环境里可能静默失败（退出码 0 但 dist 未刷新），追加 tsc 兜底。
  npm run build >"$LOG_DIR/admin-api-build.log" 2>&1 || true
  npx tsc -p tsconfig.build.json >>"$LOG_DIR/admin-api-build.log" 2>&1
) || fail_with_log "$LOG_DIR/admin-api-build.log" "admin-api 构建失败"

(
  cd "$REPO_ROOT/apps/executor-node"
  npm run build >"$LOG_DIR/executor-build.log" 2>&1
) || fail_with_log "$LOG_DIR/executor-build.log" "executor-node 构建失败"

DB_PASS="$(docker inspect "$PG_CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^POSTGRES_PASSWORD=//p')"
DB_PASS="${DB_PASS:-test}"
E2E_ENV=(
  "NODE_ENV=development"
  "DB_HOST=127.0.0.1" "DB_PORT=5432"
  "DB_USERNAME=$PG_USER" "DB_PASSWORD=$DB_PASS" "DB_DATABASE=$DB_NAME"
  "REDIS_HOST=127.0.0.1" "REDIS_PORT=6379"
  "JWT_SECRET=test-jwt-secret-32chars-long-here"
  "JWT_REFRESH_SECRET=test-refresh-secret-32chars-long"
  "JWT_EXPIRES_IN=15m"
  "EXECUTOR_SECRET=test-executor-secret"
  "EXECUTION_CALLBACK_SECRET=test-executor-secret"
  "EXECUTOR_ALLOW_PRIVATE_NETWORK=true"
  "AI_ALLOW_PRIVATE_NETWORK=true"
  "INITIAL_ADMIN_USERNAME=admin" "INITIAL_ADMIN_PASSWORD=admin123"
  "LOGIN_THROTTLE_LIMIT=10000" "THROTTLE_LIMIT=10000"
)

(
  cd "$REPO_ROOT/apps/admin-api"
  exec env "${E2E_ENV[@]}" npm run migration:run
) >"$LOG_DIR/migration.log" 2>&1 || fail_with_log "$LOG_DIR/migration.log" "全量迁移失败"
MIGRATION_ROWS="$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$DB_NAME" -t -A -c "SELECT count(*) FROM migrations;")"
echo "  迁移完成：库内共 ${MIGRATION_ROWS} 条迁移记录（全量链）"

echo "══ [2/6] 启动可控本地 LLM HTTP stub (${STUB_BASE}) ══"
mkdir -p "$ARTIFACTS"
R50_STUB_HOST="$PRIVATE_IP" R50_STUB_PORT="$PORT_STUB" \
  node "$REPO_ROOT/scripts/verify-r50-executor-llm.mjs" --stub \
  >"$LOG_DIR/llm-stub.log" 2>&1 &
PIDS+=($!)
wait_http "${STUB_BASE}/models" 40 "LLM stub" "$LOG_DIR/llm-stub.log"

echo "══ [3/6] 启动真 Nest admin-api (:${PORT_API}) ══"
(
  cd "$REPO_ROOT/apps/admin-api"
  exec env "${E2E_ENV[@]}" PORT=$PORT_API node dist/main.js
) >"$LOG_DIR/admin-api.log" 2>&1 &
PIDS+=($!)
wait_http "$API/api/health" 120 "admin-api" "$LOG_DIR/admin-api.log"

echo "══ [4/6] 启动真 executor-node (${PRIVATE_IP}:${PORT_EXECUTOR}) ══"
mkdir -p "$WORK_DIR"
(
  cd "$REPO_ROOT/apps/executor-node"
  exec env "${E2E_ENV[@]}" \
    APP_NAME=executor-node-r50-chain \
    PORT=$PORT_EXECUTOR \
    EXECUTOR_ADDRESS="$PRIVATE_IP:$PORT_EXECUTOR" \
    BIND_ADDRESS=0.0.0.0 \
    ADMIN_API_URL="$API" \
    WORK_DIR="$WORK_DIR" \
    node dist/main.js
) >"$LOG_DIR/executor-node.log" 2>&1 &
PIDS+=($!)
wait_http "http://127.0.0.1:$PORT_EXECUTOR/health" 120 "executor-node" "$LOG_DIR/executor-node.log"

echo "══ [5/6] 运行真机断言 ══"
set +e
R50_API_BASE="$API" \
R50_STUB_BASE_URL="$STUB_BASE" \
R50_STUB_CONTROL="${STUB_BASE}/__control" \
R50_DB_NAME="$DB_NAME" \
R50_PG_CONTAINER="$PG_CONTAINER" \
R50_PG_USER="$PG_USER" \
  node "$REPO_ROOT/scripts/verify-r50-executor-llm.mjs" \
  2>&1 | tee "$LOG_DIR/verify.log"
RC="${PIPESTATUS[0]}"
set -e
cp -f "$LOG_DIR/verify.log" "$ARTIFACTS/verify.log"
cp -f "$LOG_DIR/admin-api.log" "$ARTIFACTS/admin-api.log"
cp -f "$LOG_DIR/executor-node.log" "$ARTIFACTS/executor-node.log"
cp -f "$LOG_DIR/llm-stub.log" "$ARTIFACTS/llm-stub.log"
cp -f "$LOG_DIR/migration.log" "$ARTIFACTS/migration.log"

echo "══ [6/6] 清理进程与端口 ══"
cleanup
trap - EXIT INT TERM

if [[ "$RC" != "0" ]]; then
  echo "✗ 真机验收失败 exit=${RC}（证据目录：${ARTIFACTS}）" >&2
  exit "$RC"
fi
echo "✓ R50 W13-4 真机验收通过；证据：${ARTIFACTS}/evidence.json"
