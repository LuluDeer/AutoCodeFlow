#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
# legacy 四份 Playwright e2e 全链编排（CI 与本地同一入口）
# （NETOPT-6⑦ 核对基线：49 例 test() 声明（编号 1-47 唯一 + E-3 + R5 真栈合体）+ 5 例
#   条件 test.skip() 声明；用例数以 spec 内实际声明为准，增删用例须同步本行。）
#
# 链路：PG + Redis → admin-api(:3105) → executor-node(:8002 注册在线)
#       → admin-web vite(:5176) → apps/admin-web/e2e/legacy/ 四份 spec
#         （e2e/legacy 四份 spec 共 52 例 test() 声明，chromium；其中 e2e-full.spec.js 48 例、
#         e2e-release-chain-fullstack.spec.js 1 例；NETOPT-DEBT 收编自仓库根，
#         内容零变更，由根级 playwright.e2e.config.js 精确圈定 legacy/ 目录）
#
# E-45（DEEP_REVIEW 0ef3bbe）：新增 pull/token 轮换两例（NETOPT-6⑦ 重编号后
# 为 46/47）——pull 模式协议面（register(pull)
# → 空轮询 → 触发 → 长轮询取件，ARCH-32）与 token 轮换自愈（旧 token 401 /
# 新 token 可用 / POST /executors/token 取回可用凭据，AUTH-05）。两例均注册
# 一次性执行器（随机回环地址，finally 删除），不干扰本脚本注册的在跑执行器；
# 共享 token 读 E2E_EXECUTOR_SECRET（本脚本固定 test-executor-secret），
# 不可用时 spec 侧 test.skip。
#
# 前置：bash + docker + node>=20 + apps/*/node_modules 已安装
#       （CI job 与本脚本各自保证；playwright chromium 由脚本兜底 install）
#
# 用法：
#   bash scripts/e2e-full.sh                    # docker 一次性 PG/Redis（默认，本地/CI 通用）
#   SKIP_DOCKER=1 bash scripts/e2e-full.sh      # 复用本机已有 PG/Redis（凭据用 E2E_* 覆盖）
#
# 可覆盖环境变量（SKIP_DOCKER 模式常用）：
#   E2E_DB_HOST/E2E_DB_PORT/E2E_DB_USER/E2E_DB_PASS/E2E_DB_NAME
#   E2E_REDIS_HOST/E2E_REDIS_PORT/E2E_REDIS_PASS
#   E2E_API_BASE  # admin-api 地址漂移时覆盖（默认 http://localhost:3105）
#
# 设计注记（对齐 windows-findings W-22 教训——一律真实进程环境，不依赖 .env）：
#   - 每次全新 DB：迁移链真实空库跑一遍，admin seed / 任务 / 执行记录零残留，
#     断言不漂移（docker 模式 drop+create 重建，SKIP_DOCKER 模式要求空库）。
#   - LOGIN_THROTTLE_LIMIT / THROTTLE_LIMIT 显式放大：52 例 ~62 次登录 +
#     高频 API 轮询，默认 20/60 必级联 429（Windows 首跑 W-22 同根）。
#   - EXECUTION_CALLBACK_SECRET 两端同值：显式配置消除 fallback 语义漂移。
#   - EXECUTOR_ALLOW_PRIVATE_NETWORK=true + 执行器注册到**宿主私网地址**：
#     safe-http SSRF 守卫默认阻断私网，开关的唯一效果就是放行 RFC1918；
#     而 **loopback 在任何开关状态下都被恒拒**（契约 P1a）⇒ 执行器地址
#     绝不能用 localhost（见下方 E2E_PRIVATE_IP 的注记）。
#   - 全部子进程 exec 化 + trap 清理：容器 / 三服务 / 日志不落残留。
# ═══════════════════════════════════════════════════════════════════════════
set -euo pipefail

# 本机代理（http_proxy 等）会把 curl/浏览器的 localhost 请求转发到远程代理
# 造成 502——e2e 全链都是 localhost 通信，统一绕过。CI 无代理，设置无副作用。
export no_proxy="localhost,127.0.0.1,::1"
export NO_PROXY="$no_proxy"

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

PG_PORT="${E2E_DB_PORT:-15432}"
REDIS_PORT="${E2E_REDIS_PORT:-16379}"
DB_HOST="${E2E_DB_HOST:-localhost}"
DB_USER="${E2E_DB_USER:-autoflow}"
DB_PASS="${E2E_DB_PASS:-test}"
DB_NAME="${E2E_DB_NAME:-autoflow_e2e_ci_$(date +%s)}"
REDIS_HOST="${E2E_REDIS_HOST:-localhost}"
REDIS_PASS="${E2E_REDIS_PASS:-}"

PORT_API=3105
PORT_WEB=5176
PORT_EXECUTOR=8002
# E-18（DEEP_REVIEW 0ef3bbe）：executor-python 并列端口（node=8002 已占）。
# python 执行器此前零 e2e 覆盖——本步骤与 executor-node 并列启动，spec
# apps/admin-web/e2e/legacy/e2e-python-executor.spec.js 覆盖注册→派发→执行→
# 回调基本链路（NETOPT-DEBT 收编自仓库根，内容零变更）。
PORT_EXECUTOR_PYTHON=8003
# Windows runner 上 `localhost` 可能先解析到 ::1，而 vite 只监听 0.0.0.0（IPv4）、
# 暴露给 Playwright 的 BASE 也走浏览器自己的解析顺序。显式钉 127.0.0.1 消除
# 这层平台差异；spec 侧 BASE/API 本就可用 E2E_BASE_URL/E2E_API_BASE 覆盖。
export E2E_BASE_URL="${E2E_BASE_URL:-http://127.0.0.1:$PORT_WEB}"
export E2E_API_BASE="${E2E_API_BASE:-http://127.0.0.1:$PORT_API}"
# Executor 任务工作目录：默认 POSIX /tmp；Windows runner 传 E2E_WORK_DIR=
# C:/tmp/... （node 在 win32 把 "/tmp" 解析为当前盘根，故须给绝对盘符路径）。
EXEC_WORK_DIR="${E2E_WORK_DIR:-/tmp/acf-e2e-tasks}"
# 日志根：ubuntu 默认 /tmp；Windows Git-Bash 的 /tmp≠MSYS 之外可见路径，
# CI windows job 显式指到 C:/tmp 与 artifacts 采集路径对齐。
LOG_ROOT="${E2E_LOG_ROOT:-/tmp}"
LOG_DIR="$(mktemp -d "$LOG_ROOT"/acf-e2e-logs.XXXXXX)"

PG_CONTAINER=acf-e2e-pg-$$
REDIS_CONTAINER=acf-e2e-redis-$$
DOCKER_MODE=1
[[ "${SKIP_DOCKER:-0}" == "1" ]] && DOCKER_MODE=0

# 与 ci.yml admin-api-test env 块逐一对齐（测试专用值，非生产机密）
E2E_ENV=(
  "NODE_ENV=development"
  "DB_HOST=$DB_HOST" "DB_PORT=$PG_PORT"
  "DB_USERNAME=$DB_USER" "DB_PASSWORD=$DB_PASS" "DB_DATABASE=$DB_NAME"
  "REDIS_HOST=$REDIS_HOST" "REDIS_PORT=$REDIS_PORT"
  ${REDIS_PASS:+"REDIS_PASSWORD=$REDIS_PASS"}
  "JWT_SECRET=test-jwt-secret-32chars-long-here"
  "JWT_REFRESH_SECRET=test-refresh-secret-32chars-long"
  "EXECUTOR_SECRET=test-executor-secret"
  "EXECUTION_CALLBACK_SECRET=test-executor-secret"
  "EXECUTOR_ALLOW_PRIVATE_NETWORK=true"
  "INITIAL_ADMIN_USERNAME=admin" "INITIAL_ADMIN_PASSWORD=admin123"
  "AI_PROVIDER=disabled"
  "LOGIN_THROTTLE_LIMIT=10000"
  "THROTTLE_LIMIT=10000"
)

# ── 执行器的注册地址必须用**宿主私网地址**，不能用 loopback ──────────────
#
# 契约 `networkPolicy.addresses.loopback.allowedUnderPrivateNetwork = false`
# 且 `switch.semantics` 逐字写明「loopback（打自己回环）在**任何**开关状态下都拒」
# ⇒ admin 派发任务走 `assertAndPinExecutorUrl`（executor 姿态）时，目标若是
# `localhost:<port>` 会被 **SSRF 闸恒拒**。上面 `E2E_ENV` 里的
# `EXECUTOR_ALLOW_PRIVATE_NETWORK=true` **放行不了 loopback** —— 它的唯一效果是
# 放行 RFC1918 私网。
#
# 实测（CI run 42507506519 与 develop 基线 8fac260c 完全一致）：
#   Error: 执行应成功，实际 failed: URL host localhost 在拒绝名单内
#   （私有/回环/链路本地/基准测试/CGNAT）— 已拒绝对外请求
# ⇒ 用例 26 / 29（pinned 全链）与 E-18（python 全链）恒红。
#
# 改用宿主私网地址（RFC1918 ⇒ `private-lan` ⇒ 开关开启时放行）。探测复用
# `scripts/lib/private-ip.mjs`（与各 .mjs 自检同一份判据，避免口径分叉）。
# 拿不到私网地址时**直接失败并说清原因**——不能静默退回 loopback，
# 那只会把"环境不满足"伪装成"用例失败"（正是本缺陷被掩盖的方式）。
E2E_PRIVATE_IP="$(
  node --input-type=module -e \
    "import { pickPrivateIPv4 } from './scripts/lib/private-ip.mjs'; process.stdout.write(pickPrivateIPv4() ?? '')" \
    2>/dev/null || true
)"
if [[ -z "$E2E_PRIVATE_IP" ]]; then
  echo "✗ 本机无私网 IPv4 地址（RFC1918）——执行器无从注册一个「契约允许开关放行」的地址。" >&2
  echo "  （loopback 被契约恒拒，见 scripts/e2e-full.sh 的 E2E_PRIVATE_IP 注记）" >&2
  exit 1
fi
echo "执行器注册地址将使用宿主私网 IP：$E2E_PRIVATE_IP"

PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done
  sleep 1
  for p in "${PIDS[@]:-}"; do kill -9 "$p" 2>/dev/null || true; done
  if [[ "$DOCKER_MODE" == "1" ]]; then
    docker rm -f "$PG_CONTAINER" "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  fi
  # BUG-18 私服场景：一次性 Verdaccio 容器与临时目录同样不落残留
  if [[ -n "${PRIVATE_REGISTRY_CONTAINER:-}" ]]; then
    docker rm -f "$PRIVATE_REGISTRY_CONTAINER" >/dev/null 2>&1 || true
  fi
  if [[ -n "${PRIV_TMP:-}" ]]; then
    rm -rf "$PRIV_TMP" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

fail_with_log() { # fail_with_log <日志文件> <消息>
  echo "✗ $2（日志尾部如下）" >&2
  tail -40 "$1" >&2 || true
  exit 1
}

wait_http() { # wait_http <url> <超时秒> <名称> <日志文件>
  local url="$1" timeout="$2" name="$3" logfile="$4"
  for _ in $(seq 1 "$timeout"); do
    curl -sf -o /dev/null "$url" && return 0
    sleep 1
  done
  fail_with_log "$logfile" "$name 在 ${timeout}s 内未就绪: $url"
}

echo "══ [1/6] 依赖服务：PG + Redis ══"
if [[ "$DOCKER_MODE" == "1" ]]; then
  docker rm -f "$PG_CONTAINER" "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  docker run -d --name "$PG_CONTAINER" -e POSTGRES_USER=autoflow \
    -e POSTGRES_PASSWORD=test -e POSTGRES_DB=autoflow_test \
    -p "$PG_PORT:5432" postgres:16-alpine >/dev/null
  docker run -d --name "$REDIS_CONTAINER" -p "$REDIS_PORT:6379" redis:7-alpine >/dev/null
  for _ in $(seq 1 30); do
    docker exec "$PG_CONTAINER" pg_isready -U autoflow >/dev/null 2>&1 && break
    sleep 1
  done
  docker exec "$PG_CONTAINER" pg_isready -U autoflow >/dev/null \
    || fail_with_log "$LOG_DIR/no-pg.log" "PG 容器 30s 未就绪"
  # 全新库：drop+create 幂等（时间戳库名理论不撞，drop 兜底手改 DB_NAME 的重跑）
  docker exec "$PG_CONTAINER" psql -U autoflow -d postgres \
    -c "DROP DATABASE IF EXISTS \"$DB_NAME\";" >/dev/null
  docker exec "$PG_CONTAINER" psql -U autoflow -d postgres \
    -c "CREATE DATABASE \"$DB_NAME\";" >/dev/null
  echo "PG/Redis 容器就绪，空库 $DB_NAME 已建"
else
  command -v psql >/dev/null || { echo "SKIP_DOCKER 模式需要 psql 客户端"; exit 1; }
  export PGPASSWORD="$DB_PASS"
  psql -h "$DB_HOST" -p "$PG_PORT" -U "$DB_USER" -d postgres \
    -c "CREATE DATABASE \"$DB_NAME\";" >/dev/null \
    || fail_with_log "$LOG_DIR/no-pg.log" "建库失败（$DB_NAME 已存在或凭据错误）"
  echo "复用本机 PG/Redis，空库 $DB_NAME 已建"
fi

echo "══ [2/6] admin-api 构建 + 空库迁移链 ══"
(
  cd apps/admin-api
  [[ -d node_modules ]] || { echo "admin-api/node_modules 缺失，npm ci"; npm ci; }
  # 产物新鲜度兜底（同 load-test-stack.sh）：nest build 的 deleteOutDir 在带
  # 「批量删除保护」的环境里会静默失败（退出码 0 但 dist 未刷新）→ 脚本会拿旧
  # 产物继续跑。追加 tsc 兜底刷新（nest-cli.json 无 assets，产物等价）。
  npm run build >/dev/null || true
  npx tsc -p tsconfig.build.json
  env "${E2E_ENV[@]}" npm run migration:run
) >"$LOG_DIR/admin-api-build.log" 2>&1 \
  || fail_with_log "$LOG_DIR/admin-api-build.log" "admin-api 构建/迁移失败"

echo "══ [3/6] 启动 admin-api(:$PORT_API) ══"
(
  cd apps/admin-api
  exec env "${E2E_ENV[@]}" PORT=$PORT_API node dist/main.js
) >"$LOG_DIR/admin-api.log" 2>&1 &
PIDS+=($!)
wait_http "http://localhost:$PORT_API/api/health" 60 "admin-api" "$LOG_DIR/admin-api.log"
echo "admin-api /api/health OK"

# ── 可选：私服依赖场景（BUG-18 端到端；**默认关闭**）──────────────────────
# E2E_PRIVATE_REGISTRY=1 启用 / 未设或 =0 关闭。启用时起一次性 Verdaccio、建临时
# 用户/token、发布 fixture 包，并把 NPM_REGISTRY_URL/TOKEN 交给 executor-node。
#
# 已就绪：场景编排本身可用（verdaccio 起容器/发 fixture/传 env 全通）。
# **已知阻塞（用例 45 暂不绿，故默认关闭）**：`requirements` 按 admin-api DTO 设计
# 「Ignored by glue-script tasks」——用例 45 用 glueSource 载体，故依赖根本不会安装
# （executor 侧无 .node_modules，glue require 报 MODULE_NOT_FOUND）。要真正闭环，需把
# 载体换成非 glue 任务：`repoUrl` 拉取源码 + 相对 `entrypoint`（见
# examples/private-registry-deps-node/task.example.json），需要一个本地 git fixture。
# 该发现本身即 BUG-18 平台派发面此前未被覆盖的证据（先用例暴露，再换载体）。
PRIVATE_REGISTRY_MODE="${E2E_PRIVATE_REGISTRY:-0}"
PRIVATE_REGISTRY_CONTAINER=""
PRIV_TMP=""
E2E_PRIVATE_REGISTRY_ENABLED=0
PRIV_IMAGE_OK=0
if command -v docker >/dev/null 2>&1 && docker image inspect verdaccio/verdaccio:5 >/dev/null 2>&1; then
  PRIV_IMAGE_OK=1
fi
if [[ "$PRIVATE_REGISTRY_MODE" != "0" ]] && { [[ "$PRIVATE_REGISTRY_MODE" == "1" ]] || [[ "$PRIV_IMAGE_OK" == "1" ]]; }; then
  if [[ "$PRIV_IMAGE_OK" != "1" ]]; then
    echo "⚠ E2E_PRIVATE_REGISTRY=1 但本地无 verdaccio/verdaccio:5 镜像，私服场景跳过"
  else
    PRIVATE_REGISTRY_CONTAINER="acf-e2e-verdaccio-$$"
    PRIV_TMP="$(mktemp -d)"
    mkdir -p "$PRIV_TMP/storage"
    chmod 777 "$PRIV_TMP/storage"
    : > "$PRIV_TMP/storage/htpasswd"
    chmod 666 "$PRIV_TMP/storage/htpasswd"
    cat > "$PRIV_TMP/config.yaml" <<'YAML'
storage: /verdaccio/storage
auth:
  htpasswd:
    file: /verdaccio/storage/htpasswd
    max_users: 100
packages:
  '**':
    access: $authenticated
    publish: $authenticated
    unpublish: $authenticated
web:
  enabled: false
listen: 0.0.0.0:4873
log: { type: stdout, format: pretty, level: warn }
YAML
    if docker run -d --rm --user "$(id -u):$(id -g)" --name "$PRIVATE_REGISTRY_CONTAINER" \
        -p 127.0.0.1:0:4873 \
        -v "$PRIV_TMP/storage:/verdaccio/storage" \
        -v "$PRIV_TMP/config.yaml:/verdaccio/conf/config.yaml:ro" \
        verdaccio/verdaccio:5 >"$PRIV_TMP/docker-run.log" 2>&1; then
      # 端口映射在容器创建后可能尚未就绪：等待 docker port 有输出再取
      PRIV_PORT=""
      for _ in $(seq 1 30); do
        PRIV_PORT="$(docker port "$PRIVATE_REGISTRY_CONTAINER" 4873/tcp 2>/dev/null | head -1 | sed 's/.*://')"
        [[ -n "$PRIV_PORT" ]] && break
        sleep 1
      done
      PRIV_REGISTRY="http://127.0.0.1:$PRIV_PORT/"
      PRIV_READY=0
      for _ in $(seq 1 60); do
        if curl -sf "${PRIV_REGISTRY}-/ping" >/dev/null 2>&1; then PRIV_READY=1; break; fi
        sleep 1
      done
      PRIV_USER_RESP="$(curl -sS -X PUT "${PRIV_REGISTRY}-/user/org.couchdb.user:e2e" \
        -H 'Content-Type: application/json' \
        -d '{"name":"e2e","password":"e2e-private-pass","email":"e2e@example.invalid"}' 2>&1 || true)"
      # Verdaccio 返回美化 JSON（"token": "..."，冒号后有空格），故正则容忍空白
      PRIV_TOKEN="$(printf '%s' "$PRIV_USER_RESP" | sed -n 's/.*"token":[[:space:]]*"\([^"]*\)".*/\1/p')"
      if [[ -n "${PRIV_TOKEN:-}" ]]; then
        PRIV_RC="$PRIV_TMP/auth.npmrc"
        printf 'registry=%s\n@autoflow:registry=%s\n//127.0.0.1:%s/:_authToken=%s\n' \
          "$PRIV_REGISTRY" "$PRIV_REGISTRY" "$PRIV_PORT" "$PRIV_TOKEN" > "$PRIV_RC"
        mkdir -p "$PRIV_TMP/pkg"
        echo '{ "name": "@autoflow/e2e-private-dep", "version": "1.0.0", "main": "index.js" }' > "$PRIV_TMP/pkg/package.json"
        echo 'module.exports = { source: "e2e-private-registry" };' > "$PRIV_TMP/pkg/index.js"
        ( cd "$PRIV_TMP/pkg" && HOME="$PRIV_TMP/home" npm pack --silent --pack-destination "$PRIV_TMP" >/dev/null 2>&1 ) || true
        if HOME="$PRIV_TMP/home" npm publish "$PRIV_TMP/autoflow-e2e-private-dep-1.0.0.tgz" \
             --userconfig "$PRIV_RC" --registry "$PRIV_REGISTRY" --ignore-scripts >/dev/null 2>&1; then
          # 源码 fixture：本地 bare 仓库（executor 用 git clone 拉取，无需起 git 服务）。
          # 载体必须是「非 glue 任务」——admin-api DTO 明确 requirements 对 glue-script
          # 任务无效，故以 gitRepo + 相对 entrypoint 承载（对齐 examples/private-registry-deps-node）。
          PRIV_SRC="$PRIV_TMP/repo-src"
          mkdir -p "$PRIV_SRC"
          cat > "$PRIV_SRC/index.js" <<'JS'
const dep = require('@autoflow/e2e-private-dep');
console.log('PRIVATE_DEP_SOURCE=' + dep.source);
JS
          printf '{"name":"e2e-private-registry-fixture","version":"1.0.0"}\n' > "$PRIV_SRC/package.json"
          (
            cd "$PRIV_SRC"
            git init -q
            git -c user.email=e2e@example.invalid -c user.name=e2e add -A >/dev/null 2>&1
            git -c user.email=e2e@example.invalid -c user.name=e2e commit -q -m fixture >/dev/null 2>&1
          ) || true
          git clone -q --bare "$PRIV_SRC" "$PRIV_TMP/repo.git" >/dev/null 2>&1 || true
          if [[ -d "$PRIV_TMP/repo.git" ]]; then
            export E2E_PRIVATE_DEP_REPO_URL="file://$PRIV_TMP/repo.git"
          fi
          E2E_PRIVATE_REGISTRY_ENABLED=1
          export E2E_NPM_REGISTRY_URL="$PRIV_REGISTRY"
          export E2E_NPM_REGISTRY_TOKEN="$PRIV_TOKEN"
          export E2E_PRIVATE_DEP_NAME='@autoflow/e2e-private-dep'
          export E2E_PRIVATE_DEP_SPEC='@autoflow/e2e-private-dep@1.0.0'
          echo "私服场景已启用：${PRIV_REGISTRY}（fixture 已发布；git 源码 fixture=${E2E_PRIVATE_DEP_REPO_URL:-未就绪}）"
        else
          echo "⚠ 私服 fixture 发布失败，场景跳过（npm publish 退出码非 0）"
        fi
      else
        echo "⚠ 私服临时用户创建失败（token 为空；ready=$PRIV_READY port=${PRIV_PORT:-空} resp=$(printf '%s' "$PRIV_USER_RESP" | head -c 160 | tr '\n' ' ')），场景跳过"
      fi
    else
      echo "⚠ 私服 Verdaccio 容器启动失败，场景跳过：$(tail -2 "$PRIV_TMP/docker-run.log" 2>/dev/null | tr '\n' ' ')"
    fi
  fi
fi
[[ "$E2E_PRIVATE_REGISTRY_ENABLED" == "1" ]] || echo "私服场景未启用（E2E_PRIVATE_REGISTRY=${PRIVATE_REGISTRY_MODE}；用例 45 将跳过）"

echo "══ [4/6] 启动 executor-node(:$PORT_EXECUTOR) ══"
(
  cd apps/executor-node
  [[ -d node_modules ]] || { echo "executor-node/node_modules 缺失，npm ci"; npm ci; }
  npm run build >/dev/null
  exec env "${E2E_ENV[@]}" \
    APP_NAME=executor-node-e2e \
    PORT=$PORT_EXECUTOR \
    EXECUTOR_ADDRESS=$E2E_PRIVATE_IP:$PORT_EXECUTOR \
    BIND_ADDRESS=0.0.0.0 \
    ADMIN_API_URL=http://localhost:$PORT_API \
    WORK_DIR=$EXEC_WORK_DIR \
    ${E2E_NPM_REGISTRY_URL:+NPM_REGISTRY_URL=$E2E_NPM_REGISTRY_URL} \
    ${E2E_NPM_REGISTRY_TOKEN:+NPM_REGISTRY_TOKEN=$E2E_NPM_REGISTRY_TOKEN} \
    node dist/main.js
) >"$LOG_DIR/executor-node.log" 2>&1 &
PIDS+=($!)
wait_http "http://localhost:$PORT_EXECUTOR/health" 60 "executor-node" "$LOG_DIR/executor-node.log"
echo "executor-node /health OK"

# 注册 online 轮询：/health 只证明进程在，getFirstOnlineExecutor 要的是
# admin-api 侧 status=online（注册+首跳心跳异步完成，30s 窗口兜底）
mkdir -p "$EXEC_WORK_DIR"
REG_OK=0
for _ in $(seq 1 30); do
  TOK=$(curl -sf -X POST "http://localhost:$PORT_API/api/auth/login" \
    -H 'Content-Type: application/json' \
    -d '{"username":"admin","password":"admin123"}' \
    | grep -o '"accessToken":"[^"]*"' | head -1 | cut -d'"' -f4 || true)
  if [[ -n "${TOK:-}" ]] && curl -sf "http://localhost:$PORT_API/api/executors" \
      -H "Authorization: Bearer $TOK" | grep -q '"status":"online"'; then
    REG_OK=1
    break
  fi
  sleep 1
done
[[ $REG_OK == 1 ]] || fail_with_log "$LOG_DIR/executor-node.log" "执行器 30s 内未注册 online"
echo "executor-node 已注册 online"

# ── E-18：启动 executor-python（与 executor-node 并列；可选，python 不可用时跳过）──
# 检测 .venv（Windows .venv/Scripts/python.exe / POSIX .venv/bin/python）；
# CI e2e-full job 尚未装 python deps——此时跳过并打印提示，spec 侧 test.skip 兜底。
# 完整链路覆盖路线：在 CI e2e-full job 中加 setup-python + pip install -r
# requirements.txt，本步骤即自动生效（无需改 spec）。
PYTHON_BIN=""
if [[ -x "apps/executor-python/.venv/bin/python" ]]; then
  PYTHON_BIN="apps/executor-python/.venv/bin/python"
elif [[ -x "apps/executor-python/.venv/Scripts/python.exe" ]]; then
  PYTHON_BIN="apps/executor-python/.venv/Scripts/python.exe"
elif command -v python3 >/dev/null 2>&1 && python3 -c "import fastapi, uvicorn, httpx" >/dev/null 2>&1; then
  PYTHON_BIN="python3"
fi

# 把 venv 的解释器路径转成**绝对路径**再使用。
# 为什么必须转：下面启动时会 `cd apps/executor-python`（uvicorn 需要以该目录
# 为 cwd 才能 import main:app），而上面三个分支测出来的都是**相对当前目录**
# 的路径——cd 之后它们立刻失效。Windows 上的表现是 env 直接报
#   env: 'apps/executor-python/.venv/Scripts/python.exe': No such file or directory
# 于是 executor-python 永远起不来、wait_http 60s 超时 → e2e-full-windows 全红。
# 这不是"venv 没装"：CI 的 L-5 步骤确实建了 venv 并装了依赖（日志可见
# Collecting fastapi…），是**路径在 cd 之后失效**。对照 executor-node 分支：
# 它用 `node dist/main.js`（命令名，与 cwd 无关）所以从不踩这个坑。
# `python3` 是命令名而非路径，realpath 会解析失败——保留原值。
if [[ -n "$PYTHON_BIN" && "$PYTHON_BIN" != "python3" ]]; then
  PYTHON_BIN="$(cd "$(dirname "$PYTHON_BIN")" && pwd)/$(basename "$PYTHON_BIN")"
  # 启动前断言：上面的转换必须在**转换之后**仍然可执行。真出问题时这里
  # 立刻指出"解释器路径不可用"，而不是等 wait_http 60s 超时后只报含糊的
  # "未就绪"——那会把人引向"服务起得慢"的错误方向（本缺陷就是这么被
  # 掩盖的：日志里真正的原因只有一行 env: No such file or directory，
  # 埋在 60s 超时之后）。
  [[ -x "$PYTHON_BIN" ]] || {
    echo "✗ executor-python 解释器不可用：$PYTHON_BIN" >&2
    exit 1
  }
fi

if [[ -n "$PYTHON_BIN" ]]; then
  echo "── E-18：启动 executor-python(:$PORT_EXECUTOR_PYTHON) ──"
  (
    cd apps/executor-python
    exec env "${E2E_ENV[@]}" \
      APP_NAME=executor-python-e2e \
      PORT=$PORT_EXECUTOR_PYTHON \
      EXECUTOR_ADDRESS=$E2E_PRIVATE_IP:$PORT_EXECUTOR_PYTHON \
      ADMIN_API_URL=http://localhost:$PORT_API \
      EXECUTOR_SECRET=test-executor-secret \
      WORK_DIR=$EXEC_WORK_DIR \
      ALLOW_PRIVATE_NETWORK=true \
      "$PYTHON_BIN" -m uvicorn main:app --host 0.0.0.0 --port $PORT_EXECUTOR_PYTHON
  ) >"$LOG_DIR/executor-python.log" 2>&1 &
  PIDS+=($!)
  wait_http "http://localhost:$PORT_EXECUTOR_PYTHON/health" 60 "executor-python" "$LOG_DIR/executor-python.log"
  echo "executor-python /health OK"

  # 注册 online 轮询（与 executor-node 同逻辑）。NETOPT-6⑦：在线判定改
  # node 真实 JSON 解析——旧 grep '"type":"python".*"status":"online"' 依赖
  # 两个键挤在同一行且 type 先于 status 出现，键序/换行一变即静默判负。
  PY_REG_OK=0
  for _ in $(seq 1 30); do
    TOK=$(curl -sf -X POST "http://localhost:$PORT_API/api/auth/login" \
      -H 'Content-Type: application/json' \
      -d '{"username":"admin","password":"admin123"}' \
      | grep -o '"accessToken":"[^"]*"' | head -1 | cut -d'"' -f4 || true)
    if [[ -n "${TOK:-}" ]] && curl -sf "http://localhost:$PORT_API/api/executors" \
        -H "Authorization: Bearer $TOK" \
        | node -e "let s='';process.stdin.on('data',(d)=>{s+=d});process.stdin.on('end',()=>{try{const list=JSON.parse(s).data||[];process.exitCode=list.some((e)=>e.type==='python'&&e.status==='online')?0:1}catch{process.exitCode=1}})"; then
      PY_REG_OK=1
      break
    fi
    sleep 1
  done
  if [[ $PY_REG_OK == 1 ]]; then
    echo "executor-python 已注册 online（type=python）"
    export E2E_PYTHON_EXECUTOR_AVAILABLE=1
  else
    echo "⚠ executor-python 进程在但 30s 内未注册 online（见 $LOG_DIR/executor-python.log）——python e2e 用例将 skip"
    export E2E_PYTHON_EXECUTOR_AVAILABLE=0
  fi
else
  echo "── E-18：未找到 python venv / fastapi deps，executor-python 跳过（spec 侧 skip 兜底）──"
  export E2E_PYTHON_EXECUTOR_AVAILABLE=0
fi

echo "══ [5/6] 启动 admin-web vite(:$PORT_WEB) ══"
(
  cd apps/admin-web
  [[ -d node_modules ]] || { echo "admin-web/node_modules 缺失，npm ci"; npm ci; }
  # F-H1（R5 真栈验收）：真浏览器必须走 admin-api 的 /api 全局前缀。首轮实测时
  # 本机 .env 的 VITE_API_URL_INTERNAL 是裸 http://localhost:3105（无 /api），
  # 而 Vite proxy 只代理 /api ⇒ 浏览器 axios client 真请求 404（全 52 例登录超时）。
  # 第 80 轮已把两个 .env.example 模板改为 /api，但本机 .env 可能仍是旧值；
  # 这里显式钉死 /api + 同源 Origin 改写（admin-api .env 的 CORS_ORIGINS 只含
  # localhost:5176，proxy 默认改写到 demo 栈 8088 会被 403），进程 env 优先级高于
  # dotenv，故本机 .env 形态无论如何都不影响真栈口径；CI 无 .env 时同样生效。
  # 这些变量用 export（子 shell 内生效）而不是 `env VAR=/api ...` 的位置参数：
  # 后者在 Git Bash 下会被 MSYS 把 /api 改写成 C:/...，前端 axios 直接抛
  # "Unsupported protocol c:"（run 47324810190 的根因）。client.ts 侧另有
  # normalizeApiBaseUrl 兜底，双保险。
  export VITE_PORT=$PORT_WEB
  export VITE_API_URL_INTERNAL=/api
  export VITE_API_URL_EXTERNAL=
  export VITE_API_PROXY_TARGET=http://127.0.0.1:$PORT_API
  export VITE_API_PROXY_ORIGIN_REWRITE=http://localhost:$PORT_WEB
  # 仅对 vite 进程禁用 MSYS 参数路径转换，避免影响 psql/git/node 的 POSIX 参数。
  export MSYS_NO_PATHCONV=1
  export MSYS2_ARG_CONV_EXCL='*'
  exec node_modules/.bin/vite --port $PORT_WEB --strictPort
) >"$LOG_DIR/admin-web.log" 2>&1 &
PIDS+=($!)
wait_http "http://localhost:$PORT_WEB/" 60 "admin-web" "$LOG_DIR/admin-web.log"
echo "vite OK"

echo "══ [6/6] Playwright 52 例声明（legacy 四份 spec；根级 config 不在本脚本内）══"
cd apps/admin-web
npx playwright install chromium >/dev/null 2>&1 || true
set +e
# E-45：把执行器共享 token 传给 spec（46/47 两例注册一次性执行器要用）；
# 与上面启动 executor-node 时的 EXECUTOR_SECRET 同值，避免两处漂移。
E2E_EXECUTOR_SECRET="${E2E_EXECUTOR_SECRET:-test-executor-secret}" \
NODE_PATH="$(pwd)/node_modules" npx playwright test \
  --config=../../playwright.e2e.config.js \
  "$@"
RC=$?
set -e
cd "$REPO_ROOT"

echo ""
if [[ $RC == 0 ]]; then
  echo "✓ e2e 全部通过（日志目录：${LOG_DIR}）"
else
  echo "✗ e2e 失败 exit=${RC}（日志目录：${LOG_DIR}）" >&2
  echo "── admin-api 日志尾部 ──" >&2
  tail -30 "$LOG_DIR/admin-api.log" >&2 || true
  echo "── executor-node 日志尾部 ──" >&2
  tail -30 "$LOG_DIR/executor-node.log" >&2 || true
fi
exit $RC
