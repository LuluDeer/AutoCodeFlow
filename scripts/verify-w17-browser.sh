#!/usr/bin/env bash
# ═════════════════════════════════════════════════════════════════════════════
# W17-11 · Wave 16 新页面第 4 级浏览器真栈验收（W17-11）
#
# 一次性编排（不动仓库默认库）：
#   - 专属 PG 库 autoflow_w17_browser（DROP/CREATE）→ 286 条迁移（编译产物跑）
#   - 构建 admin-api（nest build + tsc 全量）与 admin-web（npm run build 真静态产物）
#   - 起真 Nest admin-api(:3105) + `vite preview`(:5176) 真静态产物
#   - psql 播成本台账/旧 audit_logs 真行（无写 API 的夹具）
#   - 真 Chromium 跑 apps/admin-web/e2e/wave16-pages-real-stack.spec.ts
#   - 证据落 artifacts/verification/wave17-browser/（JSON + PNG + 日志）
#
# 用法：bash scripts/verify-w17-browser.sh
# 可选环境：W17_API_PORT=3105 W17_WEB_PORT=5176 W17_DB_NAME=autoflow_w17_browser
#           W17_PG_CONTAINER=infra-postgres-1 W17_SKIP_BUILD=1（复用已有 dist）
# ═════════════════════════════════════════════════════════════════════════════
set -uo pipefail

export no_proxy="localhost,127.0.0.1,::1"
export NO_PROXY="$no_proxy"

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"
TS="$(date +%Y%m%d-%H%M%S)"
SUITE_RUN_ID="${TS}-$$"
ART_DIR="$REPO_ROOT/artifacts/verification/wave17-browser"
LOG_DIR="$ART_DIR/logs"
mkdir -p "$LOG_DIR" "$REPO_ROOT/artifacts/wave17"

API_PORT="${W17_API_PORT:-3105}"
WEB_PORT="${W17_WEB_PORT:-5176}"
DB_NAME="${W17_DB_NAME:-autoflow_w17_browser}"
PG_CONTAINER="${W17_PG_CONTAINER:-infra-postgres-1}"
REDIS_CONTAINER="${W17_REDIS_CONTAINER:-infra-redis-1}"
PG_PORT="${W17_PG_PORT:-5432}"
REDIS_PORT="${W17_REDIS_PORT:-6379}"
case "$DB_NAME" in
  autoflow|autoflow_test|autoflow_r4*|autoflow_r5*)
    echo "✗ 拒绝操作受保护库名：$DB_NAME" >&2; exit 1 ;;
esac

read_env() {
  node -e '
    const fs = require("node:fs");
    const key = process.argv[1];
    for (const raw of fs.readFileSync(".env", "utf8").split(/\r?\n/)) {
      const l = raw.trim();
      if (!l || l.startsWith("#")) continue;
      const i = l.indexOf("=");
      if (i <= 0 || l.slice(0, i).trim() !== key) continue;
      let v = l.slice(i + 1).trim();
      if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\x27") && v.endsWith("\x27"))) v = v.slice(1, -1);
      process.stdout.write(v); break;
    }
  ' "$1"
}

DB_USERNAME="${W17_DB_USERNAME:-$(read_env DB_USERNAME)}"; DB_USERNAME="${DB_USERNAME:-autoflow}"
DB_PASSWORD="${W17_DB_PASSWORD:-$(read_env DB_PASSWORD)}"
REDIS_PASSWORD_VAL="${W17_REDIS_PASSWORD:-$(read_env REDIS_PASSWORD)}"
JWT_SECRET_VAL="${W17_JWT_SECRET:-$(read_env JWT_SECRET)}"
JWT_REFRESH_SECRET_VAL="${W17_JWT_REFRESH_SECRET:-$(read_env JWT_REFRESH_SECRET)}"
JWT_SECRET_VAL="${JWT_SECRET_VAL:-w17-browser-jwt-secret-0123456789abcdef01234567}"
JWT_REFRESH_SECRET_VAL="${JWT_REFRESH_SECRET_VAL:-w17-browser-refresh-secret-0123456789abcdef0123}"

PIDS=()
CLEANED=0
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ "$CLEANED" == "0" ]]; then
    CLEANED=1
    for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill "$p" 2>/dev/null || true; done
    sleep 1
    for p in "${PIDS[@]:-}"; do [[ -n "$p" ]] && kill -9 "$p" 2>/dev/null || true; done
    echo "[verify-w17] exit=$rc ; evidence: $ART_DIR"
  fi
  exit "$rc"
}
trap cleanup EXIT INT TERM

psql_exec() { # psql_exec <sql>
  docker exec -e "PGPASSWORD=$DB_PASSWORD" "$PG_CONTAINER" psql -h 127.0.0.1 -p "$PG_PORT" -U "$DB_USERNAME" -d "$DB_NAME" -v ON_ERROR_STOP=1 -t -A -c "$1"
}

echo "══ [1/7] 建专属库 $DB_NAME ══"
docker exec -e "PGPASSWORD=$DB_PASSWORD" "$PG_CONTAINER" psql -h 127.0.0.1 -p "$PG_PORT" -U "$DB_USERNAME" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE);" >/dev/null || { echo "✗ DROP 失败" >&2; exit 1; }
docker exec -e "PGPASSWORD=$DB_PASSWORD" "$PG_CONTAINER" psql -h 127.0.0.1 -p "$PG_PORT" -U "$DB_USERNAME" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DB_NAME\";" >/dev/null

if [[ "${W17_SKIP_BUILD:-0}" != "1" ]]; then
  echo "══ [2/7] 构建 admin-api / admin-web ══"
  ( cd "$REPO_ROOT/apps/admin-api" && npm run build ) >"$LOG_DIR/admin-api-build.log" 2>&1 || {
    echo "✗ admin-api build 失败，日志尾部：" >&2; tail -30 "$LOG_DIR/admin-api-build.log" >&2; exit 1; }
  # 同 verify-r51-multiprocess：用全新 tsBuildInfoFile 确保全量 emit（nest deleteOutDir 防抖）
  ( cd "$REPO_ROOT/apps/admin-api" && npx tsc -p tsconfig.build.json --incremental --tsBuildInfoFile "$LOG_DIR/verify.tsbuildinfo" ) >>"$LOG_DIR/admin-api-build.log" 2>&1 || {
    echo "✗ admin-api tsc 失败" >&2; tail -20 "$LOG_DIR/admin-api-build.log" >&2; exit 1; }
  ( cd "$REPO_ROOT/apps/admin-web" && npm run build ) >"$LOG_DIR/admin-web-build.log" 2>&1 || {
    echo "✗ admin-web build 失败，日志尾部：" >&2; tail -30 "$LOG_DIR/admin-web-build.log" >&2; exit 1; }
  [[ -f "$REPO_ROOT/apps/admin-api/dist/main.js" ]] || { echo "✗ 缺 admin-api dist/main.js" >&2; exit 1; }
  [[ -f "$REPO_ROOT/apps/admin-web/dist/index.html" ]] || { echo "✗ 缺 admin-web dist/index.html" >&2; exit 1; }
fi

echo "══ [3/7] 全量迁移（编译产物 migration-lock-cli） ══"
DB_ENV=(
  "SELFTEST_SKIP_ENV_FILE=1" "NODE_ENV=test"
  "DB_HOST=127.0.0.1" "DB_PORT=$PG_PORT" "DB_USERNAME=$DB_USERNAME" "DB_PASSWORD=$DB_PASSWORD" "DB_DATABASE=$DB_NAME"
  "DB_SYNCHRONIZE=false"
  "REDIS_HOST=127.0.0.1" "REDIS_PORT=$REDIS_PORT"
  "JWT_SECRET=$JWT_SECRET_VAL" "JWT_REFRESH_SECRET=$JWT_REFRESH_SECRET_VAL" "JWT_EXPIRES_IN=15m"
)
[[ -n "$REDIS_PASSWORD_VAL" ]] && DB_ENV+=("REDIS_PASSWORD=$REDIS_PASSWORD_VAL")
( cd "$REPO_ROOT/apps/admin-api" && env "${DB_ENV[@]}" node dist/migration-lock-cli.js up ) >"$LOG_DIR/migration.log" 2>&1 || {
  echo "✗ 迁移失败" >&2; tail -30 "$LOG_DIR/migration.log" >&2; exit 1; }
MIGRATION_ROWS="$(psql_exec 'SELECT count(*) FROM migrations;')"
MIGRATION_FILES="$(ls "$REPO_ROOT"/apps/admin-api/src/migrations/*.ts | grep -vE '\.spec\.ts$' | wc -l | tr -d ' ')"
echo "  迁移：DB=$MIGRATION_ROWS 条 / 源码 $MIGRATION_FILES 个文件"
if [[ "$MIGRATION_ROWS" != "$MIGRATION_FILES" ]]; then echo "✗ 迁移条数不一致" >&2; exit 1; fi

echo "══ [4/7] 起真 admin-api :${API_PORT}（编译产物 node dist/main.js） ══"
API_ENV=(
  "${DB_ENV[@]}" "PORT=$API_PORT"
  "EXECUTOR_SECRET=w17-browser-executor-secret" "EXECUTION_CALLBACK_SECRET=w17-browser-callback-secret"
  "INITIAL_ADMIN_USERNAME=admin" "INITIAL_ADMIN_PASSWORD=admin123" "INITIAL_ADMIN_EMAIL=admin@autoflow.local"
  "CORS_ALLOWED_ORIGINS=http://localhost:$WEB_PORT,http://127.0.0.1:$WEB_PORT"
  "LOGIN_THROTTLE_LIMIT=10000" "THROTTLE_LIMIT=10000" "LOG_LEVEL=warn" "AI_PROVIDER=disabled"
)
( cd "$REPO_ROOT/apps/admin-api" && exec env "${API_ENV[@]}" node dist/main.js ) >"$LOG_DIR/api.log" 2>&1 &
API_PID=$!
PIDS+=("$API_PID")
for i in $(seq 1 120); do curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$API_PORT/api/health" && break; sleep 0.5; done
curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$API_PORT/api/health" || { echo "✗ admin-api 未就绪" >&2; tail -30 "$LOG_DIR/api.log" >&2; exit 1; }
for i in $(seq 1 60); do [[ "$(psql_exec "SELECT count(*) FROM users WHERE username='admin'")" == "1" ]] && break; sleep 0.5; done
ADMIN_ID="$(psql_exec "SELECT id FROM users WHERE username='admin' LIMIT 1")"
echo "  admin seed id=$ADMIN_ID"

echo "══ [5/7] psql 播种成本台账 + 旧 audit_logs 行 ══"
SFX="$(date +%s)"
PROJECT_NAME="W17 成本项目 $SFX"
psql_exec "INSERT INTO projects (name) VALUES ('$PROJECT_NAME');" >/dev/null
PID_PROJ="$(psql_exec "SELECT id FROM projects WHERE name='$PROJECT_NAME' LIMIT 1;")"
psql_exec "INSERT INTO project_members (\"projectId\",\"userId\",role) VALUES ('$PID_PROJ', $ADMIN_ID, 'owner');" >/dev/null
KEY_HASH="$(node -e "process.stdout.write(require('node:crypto').createHash('sha256').update('w17-cost-$SFX').digest('hex'))")"
psql_exec "INSERT INTO api_keys (\"userId\", name, \"keyPrefix\", \"keyHash\") VALUES ($ADMIN_ID, 'W17 Cost Key $SFX', 'w17cost', '$KEY_HASH');" >/dev/null
KID="$(psql_exec "SELECT id FROM api_keys WHERE name='W17 Cost Key $SFX' LIMIT 1;")"
psql_exec "INSERT INTO model_prices (provider, model, \"inputMicroUsdPer1k\", \"outputMicroUsdPer1k\") VALUES ('w17', 'w17-cost-model', 1000, 2000) ON CONFLICT (provider, model) DO NOTHING;" >/dev/null
psql_exec "INSERT INTO llm_gateway_call_logs (\"apiKeyId\",\"modelRequested\",\"modelResolved\",status,\"promptTokens\",\"completionTokens\",\"latencyMs\") VALUES ($KID,'w17-cost-model','w17-cost-model','ok',1200,300,10),($KID,'w17-cost-model','w17-cost-model','ok',1200,300,12),($KID,'w17-unknown-model','w17-unknown-model','ok',200,100,20),($KID,'w17-cost-model','w17-cost-model','error',5000,5000,30);" >/dev/null
psql_exec "INSERT INTO audit_logs (\"userId\", username, action, resource, \"resourceId\", detail, result, \"createdAt\") VALUES ($ADMIN_ID, 'admin', 'w17.verify.seed', 'w17-verify', 'old-audit-1', '{}'::jsonb, 'success', now() - interval '400 days');" >/dev/null
echo "  seeded project=$PROJECT_NAME apiKeyId=$KID + 4 call logs + 1 old audit_log"

echo "══ [6/7] 起 admin-web 真静态构建 vite preview :$WEB_PORT ══"
( cd "$REPO_ROOT/apps/admin-web" && exec env VITE_PORT="$WEB_PORT" VITE_API_PROXY_TARGET="http://127.0.0.1:$API_PORT" VITE_API_PROXY_ORIGIN_REWRITE="http://localhost:$WEB_PORT" npx vite preview --host 127.0.0.1 --port "$WEB_PORT" --strictPort ) >"$LOG_DIR/web.log" 2>&1 &
WEB_PID=$!
PIDS+=("$WEB_PID")
for i in $(seq 1 120); do curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$WEB_PORT/" && break; sleep 0.5; done
curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$WEB_PORT/data-retention" || { echo "✗ admin-web 未就绪" >&2; tail -30 "$LOG_DIR/web.log" >&2; exit 1; }

echo "══ [7/7] 真 Chromium 跑 wave16-pages-real-stack.spec.ts ══"
set +e
( cd "$REPO_ROOT/apps/admin-web" && env \
  ACF_API_BASE="http://127.0.0.1:$API_PORT" \
  PLAYWRIGHT_BASE_URL="http://127.0.0.1:$WEB_PORT" \
  ACF_ADMIN_USERNAME=admin ACF_ADMIN_PASSWORD=admin123 \
  W17_SUITE_RUN_ID="$SUITE_RUN_ID" \
  W17_PG_CONTAINER="$PG_CONTAINER" W17_DB_NAME="$DB_NAME" W17_PG_USER="$DB_USERNAME" W17_PG_PASSWORD="$DB_PASSWORD" \
  npx playwright test e2e/wave16-pages-real-stack.spec.ts --project=chromium --workers=1 --reporter=line ) 2>&1 | tee "$LOG_DIR/playwright.log"
RC=${PIPESTATUS[0]}
set -e
echo "$RC" > "$ART_DIR/playwright.exitcode"
echo "SUITE_RUN_ID=$SUITE_RUN_ID" > "$ART_DIR/suite-run-id.txt"
echo "PLAYWRIGHT_EXIT=$RC"
exit "$RC"
