#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# R51 / Wave 14 (W14-2) —— 双 Nest admin-api 进程副本共享真 PG/Redis 的规则级去抖验收
# （第 4 级：真实进程副本 × 2 + 真 PG + 真 Redis + 真 HTTP，非单进程多实例）
#
# 链路：
#   1. DROP/CREATE 专属库 autoflow_r51_replica + 全量迁移 + 构建 admin-api
#   2. 启动两个独立 node dist/main.js 进程（PORT=3186 副本 A、PORT=3187 副本 B），
#      其余 env 完全一致（含同一 JWT_SECRET / JWT_REFRESH_SECRET），/api/health 轮询 200
#   3. 交由 scripts/verify-r51-multiprocess.mjs 走真 HTTP 完成登录、建 KB 文档、建 mention
#      规则、并发轮次 ×2、kill A 后单副本轮次，落 evidence.json
#
# 输出：artifacts/verification/r51-multiprocess/{evidence.json,api-A.log,api-B.log,...}
# 约束：总时长 ≤ 300s（后台 watchdog 285s 强杀）；退出时清理全部子进程与临时文件。
# 安全：绝不触碰 autoflow / autoflow_test / autoflow_r4* / autoflow_r50* 或 Redis 其它键空间。
# ═══════════════════════════════════════════════════════════════════════════════
set -euo pipefail

export no_proxy="localhost,127.0.0.1,::1"
export NO_PROXY="$no_proxy"

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

DB_NAME="autoflow_r51_replica"
case "$DB_NAME" in
  autoflow|autoflow_test|autoflow_r4*|autoflow_r50*)
    echo "✗ 拒绝操作受保护库名：$DB_NAME" >&2
    exit 1
    ;;
esac

PG_CONTAINER="${R51_PG_CONTAINER:-infra-postgres-1}"
PG_PORT="${R51_PG_PORT:-5432}"
REDIS_CONTAINER="${R51_REDIS_CONTAINER:-infra-redis-1}"
REDIS_PORT="${R51_REDIS_PORT:-6379}"
PORT_A=3186
PORT_B=3187
ARTIFACTS="$REPO_ROOT/artifacts/verification/r51-multiprocess"
LOG_DIR="$(mktemp -d /tmp/acf-r51-multiprocess.XXXXXX)"
# 运行时产物快照目录：nest-cli.json 配置了 deleteOutDir:true，共享工作区中其它构建
# 若在本脚本运行途中执行 `npm run build`，会清空 apps/admin-api/dist 导致副本启动失败。
# 因此构建完成后立即把 dist 快照到独立临时目录（通过软链 monorepo node_modules 解析依赖）。
RUNTIME_DIR="$(mktemp -d /tmp/acf-r51-runtime.XXXXXX)"
mkdir -p "$ARTIFACTS"

# 读取根 .env（不回显任何密码值）
read_env() {
  local key="$1"
  node -e '
    const fs = require("node:fs");
    const key = process.argv[1];
    for (const raw of fs.readFileSync(".env", "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0 || line.slice(0, eq).trim() !== key) continue;
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) v = v.slice(1, -1);
      process.stdout.write(v);
      break;
    }
  ' "$key"
}

DB_USERNAME="$(read_env DB_USERNAME)"
DB_PASSWORD="$(read_env DB_PASSWORD)"
DB_PORT_VAL="$(read_env DB_PORT)"
REDIS_PASSWORD_VAL="$(read_env REDIS_PASSWORD)"
JWT_SECRET_VAL="$(read_env JWT_SECRET)"
JWT_REFRESH_SECRET_VAL="$(read_env JWT_REFRESH_SECRET)"

DB_USERNAME="${DB_USERNAME:-autoflow}"
DB_PORT_VAL="${DB_PORT_VAL:-$PG_PORT}"
DB_PASSWORD="${DB_PASSWORD:-test}"
JWT_SECRET_VAL="${JWT_SECRET_VAL:-r51-multiprocess-jwt-secret-0123456789abcdef}"
JWT_REFRESH_SECRET_VAL="${JWT_REFRESH_SECRET_VAL:-r51-multiprocess-refresh-secret-0123456789abcdef}"

PIDS=()
WATCHDOG_PID=""
CLEANED=0

copy_logs() {
  cp -f "$LOG_DIR/admin-api-A.log" "$ARTIFACTS/api-A.log" 2>/dev/null || true
  cp -f "$LOG_DIR/admin-api-B.log" "$ARTIFACTS/api-B.log" 2>/dev/null || true
  cp -f "$LOG_DIR/build.log" "$ARTIFACTS/build.log" 2>/dev/null || true
  cp -f "$LOG_DIR/migration.log" "$ARTIFACTS/migration.log" 2>/dev/null || true
  cp -f "$LOG_DIR/verify.log" "$ARTIFACTS/verify.log" 2>/dev/null || true
}

print_tails() {
  echo "── admin-api A (:$PORT_A) 日志尾部 ──" >&2
  tail -40 "$LOG_DIR/admin-api-A.log" 2>/dev/null >&2 || true
  echo "── admin-api B (:$PORT_B) 日志尾部 ──" >&2
  tail -40 "$LOG_DIR/admin-api-B.log" 2>/dev/null >&2 || true
  echo "── 迁移日志尾部 ──" >&2
  tail -25 "$LOG_DIR/migration.log" 2>/dev/null >&2 || true
  echo "── 构建日志尾部 ──" >&2
  tail -25 "$LOG_DIR/build.log" 2>/dev/null >&2 || true
}

kill_children() {
  # 先回收已退出子进程（例如 .mjs 中已被 SIGKILL 的副本 A），避免 bash 作业通知噪音
  for p in "${PIDS[@]:-}"; do
    if [[ -n "$p" ]] && ! kill -0 "$p" 2>/dev/null; then
      wait "$p" 2>/dev/null || true
    fi
  done
  if [[ -n "${WATCHDOG_PID:-}" ]]; then
    kill "$WATCHDOG_PID" 2>/dev/null || true
    wait "$WATCHDOG_PID" 2>/dev/null || true
  fi
  for p in "${PIDS[@]:-}"; do
    [[ -n "$p" ]] && kill -TERM "$p" 2>/dev/null || true
  done
  local still=0 pstat
  for _ in $(seq 1 20); do
    still=0
    for p in "${PIDS[@]:-}"; do
      if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
        pstat="$(ps -o stat= -p "$p" 2>/dev/null | tr -d '[:space:]' || true)"
        [[ "$pstat" != Z* ]] && still=$((still + 1)) || true
      fi
    done
    [[ "$still" == "0" ]] && break
    sleep 0.25
  done
  for p in "${PIDS[@]:-}"; do
    [[ -n "$p" ]] && kill -9 "$p" 2>/dev/null || true
    [[ -n "$p" ]] && wait "$p" 2>/dev/null || true
  done 2>/dev/null
  # 兜底：若被孤儿化且 cwd 在本仓库 apps/admin-api，按精确端口清残留（不影响其它进程）
  for port in "$PORT_A" "$PORT_B"; do
    local stray
    for stray in $(lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true); do
      if ps -o command= -p "$stray" 2>/dev/null | grep -q "dist/main.js"; then
        kill -9 "$stray" 2>/dev/null || true
      fi
    done
  done
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ "$CLEANED" == "0" ]]; then
    CLEANED=1
    copy_logs || true
    if [[ "$rc" != "0" ]]; then
      print_tails || true
    fi
    kill_children || true
    # 本轮产生的冷却键 TTL 仅秒级，自然过期；绝不清除其它 Redis 键空间。
    if [[ -n "${LOG_DIR:-}" && -d "$LOG_DIR" ]]; then
      rm -rf "$LOG_DIR" 2>/dev/null || true
    fi
    if [[ -n "${RUNTIME_DIR:-}" && -d "$RUNTIME_DIR" ]]; then
      rm -rf "$RUNTIME_DIR" 2>/dev/null || true
    fi
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

# 全局时长闸（任务要求整脚本 ≤ 300s）：后台 watchdog 到点强杀父 shell，EXIT trap 清理子进程
(
  sleep 285
  echo "✗ 总时长超过 285s，watchdog 强制终止（≤300s 约束）" >&2
  kill -TERM "$$" 2>/dev/null || true
  sleep 5
  kill -9 "$$" 2>/dev/null || true
) &
WATCHDOG_PID=$!

psql_exec() { # psql_exec <db> <sql>
  local target_db="$1" sql="$2"
  docker exec -e "PGPASSWORD=$DB_PASSWORD" "$PG_CONTAINER" \
    psql -h 127.0.0.1 -U "$DB_USERNAME" -d "$target_db" -v ON_ERROR_STOP=1 -t -A -c "$sql"
}

echo "══ [1/5] 独立专属库 $DB_NAME + 全量迁移 + 构建 admin-api ══"
DROP_OK=0
for _ in $(seq 1 20); do
  if docker exec -e "PGPASSWORD=$DB_PASSWORD" "$PG_CONTAINER" \
      psql -h 127.0.0.1 -U "$DB_USERNAME" -d postgres -v ON_ERROR_STOP=1 \
      -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE);" >/dev/null 2>&1; then
    DROP_OK=1
    break
  fi
  sleep 0.5
done
[[ "$DROP_OK" == "1" ]] || { echo "✗ 无法 DROP 专属库 $DB_NAME" >&2; exit 1; }
docker exec -e "PGPASSWORD=$DB_PASSWORD" "$PG_CONTAINER" \
  psql -h 127.0.0.1 -U "$DB_USERNAME" -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$DB_NAME\";" >/dev/null

(
  cd "$REPO_ROOT/apps/admin-api"
  npm run build >"$LOG_DIR/build.log" 2>&1 || true
  # 同 scripts/verify-r50-executor-llm.sh：防止 nest build 的 deleteOutDir 批量保护导致 dist 未刷新；
  # 使用全新临时 tsBuildInfoFile（无历史增量状态），确保完整 emit 全部生产文件。
  npx tsc -p tsconfig.build.json --incremental --tsBuildInfoFile "$LOG_DIR/verify.tsbuildinfo" \
    >>"$LOG_DIR/build.log" 2>&1
) || { echo "✗ admin-api 构建失败" >&2; exit 1; }

[[ -f "$REPO_ROOT/apps/admin-api/dist/main.js" ]] || { echo "✗ 构建后缺 dist/main.js" >&2; exit 1; }
cp -R "$REPO_ROOT/apps/admin-api/dist" "$RUNTIME_DIR/dist"
ln -s "$REPO_ROOT/apps/admin-api/node_modules" "$RUNTIME_DIR/node_modules"

# 严格只跑编译产物迁移（与运行时 dist/main.js 一致，不受 ts-node src 版本漂移影响）
(
  cd "$RUNTIME_DIR"
  exec env \
    SELFTEST_SKIP_ENV_FILE=1 \
    NODE_ENV=test \
    JWT_EXPIRES_IN=15m \
    DB_HOST=127.0.0.1 \
    DB_PORT="$PG_PORT" \
    DB_USERNAME="$DB_USERNAME" \
    DB_PASSWORD="$DB_PASSWORD" \
    DB_DATABASE="$DB_NAME" \
    node dist/migration-lock-cli.js up
) >"$LOG_DIR/migration.log" 2>&1 || { echo "✗ 全量迁移失败" >&2; exit 1; }

MIGRATION_ROWS="$(psql_exec "$DB_NAME" 'SELECT count(*) FROM migrations;')"
echo "  迁移完成：库内共 ${MIGRATION_ROWS} 条迁移记录"
if [[ "$MIGRATION_ROWS" != "271" ]]; then
  echo "✗ 迁移条数预期 271，实测 ${MIGRATION_ROWS}" >&2
  exit 1
fi

# 共享环境（两个进程除 PORT 外完全一致）
export SELFTEST_SKIP_ENV_FILE=1
export NODE_ENV=test
export DB_HOST=127.0.0.1
export DB_PORT="$PG_PORT"
export DB_USERNAME
export DB_PASSWORD
export DB_DATABASE="$DB_NAME"
export DB_SYNCHRONIZE=false
export REDIS_HOST=127.0.0.1
export REDIS_PORT
if [[ -n "$REDIS_PASSWORD_VAL" ]]; then
  export REDIS_PASSWORD="$REDIS_PASSWORD_VAL"
fi
# 显式保持单节点 Redis 拓扑（W14-1 新增拓扑 env 不干扰本切片的同机双进程拓扑）
unset REDIS_CLUSTER_NODES REDIS_SENTINEL_HOSTS || true
export JWT_SECRET="$JWT_SECRET_VAL"
export JWT_REFRESH_SECRET="$JWT_REFRESH_SECRET_VAL"
export JWT_EXPIRES_IN=15m
export EXECUTOR_SECRET="r51-multiprocess-executor-secret"
export EXECUTION_CALLBACK_SECRET="r51-multiprocess-callback-secret"
export INITIAL_ADMIN_USERNAME=admin
export INITIAL_ADMIN_PASSWORD=admin123
export CORS_ALLOWED_ORIGINS="http://localhost:5176"
export LOGIN_THROTTLE_LIMIT=10000
export THROTTLE_LIMIT=10000

echo "══ [2/5] 启动两个独立 Nest 进程副本 A(:$PORT_A) / B(:$PORT_B) ══"
(
  cd "$RUNTIME_DIR"
  exec env PORT="$PORT_A" node dist/main.js
) >"$LOG_DIR/admin-api-A.log" 2>&1 &
PID_A=$!
PIDS+=("$PID_A")

(
  cd "$RUNTIME_DIR"
  exec env PORT="$PORT_B" node dist/main.js
) >"$LOG_DIR/admin-api-B.log" 2>&1 &
PID_B=$!
PIDS+=("$PID_B")

wait_health() { # wait_health <port> <name> <logfile>
  local port="$1" name="$2" logf="$3"
  for ((i = 0; i < 120; i++)); do
    if curl -sf -o /dev/null --max-time 2 "http://127.0.0.1:${port}/api/health"; then
      echo "  ${name} /api/health 200 OK"
      return 0
    fi
    if ! kill -0 "${PID_A}" 2>/dev/null && [[ "$name" == *"A"* ]]; then break; fi
    if ! kill -0 "${PID_B}" 2>/dev/null && [[ "$name" == *"B"* ]]; then break; fi
    sleep 0.5
  done
  echo "✗ ${name} 未在 60s 内就绪" >&2
  exit 1
}

wait_health "$PORT_A" "副本 A" "$LOG_DIR/admin-api-A.log"
wait_health "$PORT_B" "副本 B" "$LOG_DIR/admin-api-B.log"

# 确认 admin 种子已落库（onModuleInit 完成后才允许并发播种完成）
ADMIN_COUNT="$(psql_exec "$DB_NAME" "SELECT count(*) FROM users WHERE username = 'admin';")"
echo "  users 表 admin 行数：${ADMIN_COUNT}（两个副本共享同一用户库）"

echo "══ [3/5] 运行双进程真 HTTP 并发验收 ══"
set +e
R51_API_A="http://127.0.0.1:${PORT_A}" \
R51_API_B="http://127.0.0.1:${PORT_B}" \
R51_DB_NAME="$DB_NAME" \
R51_PG_CONTAINER="$PG_CONTAINER" \
R51_PG_USER="$DB_USERNAME" \
R51_PG_PORT="$PG_PORT" \
R51_REDIS_CONTAINER="$REDIS_CONTAINER" \
R51_REDIS_HOST=127.0.0.1 \
R51_REDIS_PORT="$REDIS_PORT" \
R51_REDIS_PASSWORD="$REDIS_PASSWORD_VAL" \
R51_PID_A="$PID_A" \
R51_PID_B="$PID_B" \
R51_RUNTIME_DIR="$RUNTIME_DIR" \
R51_LOG_A="$LOG_DIR/admin-api-A.log" \
R51_LOG_B="$LOG_DIR/admin-api-B.log" \
  node "$REPO_ROOT/scripts/verify-r51-multiprocess.mjs" \
  2>&1 | tee "$LOG_DIR/verify.log"
RC="${PIPESTATUS[0]}"
set -e
# 回收 .mjs 中已被 SIGKILL 的副本 A，静默消除 bash 的 "Killed: 9" 作业通知
{ wait "$PID_A" 2>/dev/null || true; } 2>/dev/null

cp -f "$LOG_DIR/verify.log" "$ARTIFACTS/verify.log" 2>/dev/null || true
copy_logs

echo "══ [4/5] 停止两个 API 进程 ══"
CLEANED=0
kill_children
PIDS=()

echo "══ [5/5] 收尾（专属库 $DB_NAME 保留作证据复核；临时日志与运行时快照目录清理）══"
if [[ -n "${LOG_DIR:-}" && -d "$LOG_DIR" ]]; then
  rm -rf "$LOG_DIR" 2>/dev/null || true
fi
if [[ -n "${RUNTIME_DIR:-}" && -d "$RUNTIME_DIR" ]]; then
  rm -rf "$RUNTIME_DIR" 2>/dev/null || true
fi
CLEANED=1
trap - EXIT INT TERM

if [[ "$RC" != "0" ]]; then
  echo "✗ W14-2 双进程验收失败 exit=${RC}（证据目录：${ARTIFACTS}）" >&2
  exit "$RC"
fi
echo "✓ W14-2 双 Nest 进程副本规则级去抖验收通过；证据：${ARTIFACTS}/evidence.json（专属库 $DB_NAME 已保留）"
