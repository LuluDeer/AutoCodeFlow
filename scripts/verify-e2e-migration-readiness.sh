#!/usr/bin/env bash
#
# verify-e2e-migration-readiness.sh —— e2e 目标库的「迁移就绪」守卫（零依赖：bash + node + pg）。
#
# 背景（真 PG e2e 实证）：commit 成功后 capability_activation_log 0 条，报
# toHaveLength(1) Received []，看起来像代码回归。真因是本地 autoflow_test 库
# 迁移落后（停在 105 / 代码有 107），缺列 → record() 的 save 报 PG
# column does not exist → 被 commit 的 fail-open try/catch 吞掉 → 日志 0 条。
# 补跑 migration:run 后 e2e 即绿（E2E_EXIT=0）。CI 有固定前置（ci.yml:350），本地没有。
#
# 判据：库 migrations 台账行数 == 代码迁移文件数 ⇒ exit 0；否则 exit 1，
# 打印两个数 + 处置命令（npm run migration:run）。DB 连不上/判据不可信 ⇒ exit 2
# 并给可读报错（非栈）。让开发者一眼看到「库落后」而不是 e2e 的假断言。
#
# 口令纪律：只按 key 从 .env 抽取（整文件 source 会被 OIDC_SCOPES=openid profile email
# 炸成 command not found），值只经环境变量传给 node，全程不 echo、不落临时文件。
#
# 用法：
#   bash scripts/verify-e2e-migration-readiness.sh
#   DB_DATABASE=autoflow bash scripts/verify-e2e-migration-readiness.sh   # 反证（库落后）
#
# selftest 注入缝（生产不设）：
#   ACF_E2E_MIG_PG_STUB=<假 pg 模块路径>   ACF_E2E_MIG_CODE_COUNT=<数>
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT}"

# ── 1. 按 key 抽 .env（范式照抄 verify-capability-migration.sh，不整文件 source）──
# `.env` 的位置可用 `ACF_E2E_MIG_ENV_FILE` 覆盖（**仅 selftest 注入**，生产不设）：
# 用例 ⑤ 要钉「.env 里写的是 compose 服务名时宿主机怎么回落」，而真仓库的 .env
# 不该被测试依赖（不同开发者/CI 上内容不同）⇒ 用夹具 .env 让该用例自足。
ENV_FILE="${ACF_E2E_MIG_ENV_FILE:-${ROOT}/.env}"
load_env_var() {
  local key="$1" line val
  line="$(grep -m1 "^${key}=" "${ENV_FILE}" 2>/dev/null || true)"
  [[ -n "${line}" ]] || return 0
  val="${line#*=}"
  val="${val%$'\r'}"
  if [[ "${val}" == \"*\" || "${val}" == \'*\' ]]; then
    val="${val:1:${#val}-2}"
  fi
  printf '%s' "${val}"
}

# 进程 env 优先于 .env：CI job 直接注入 DB_PASSWORD=test 且没有 .env 文件，
# 若只读 .env 会把空串喂给 pg ⇒ SASL "client password must be a string"
# （run 46144200900 admin-api-e2e 实证）。.env 仅作本地开发回落。
#
# ── DB_HOST 的优先级（宿主机 vs 容器）────────────────────────────────────────
# 仓库根的 .env 写的是 `DB_HOST=postgres`——那是 **compose 内服务名**，只在
# compose 网络里有 DNS。宿主机上直接跑本守卫时它必然 `getaddrinfo ENOTFOUND
# postgres`，于是「库连不上」被误读成「迁移没跑」（两者处置完全不同）。
#
# 优先级（高 → 低）：
#   ① **进程 env 显式设置**（`DB_HOST=… bash …` / CI job 注入）——永远最高，
#      不做任何改写。这是唯一"用户说了算"的通道，容器与宿主机一视同仁。
#   ② `.env` 的 DB_HOST —— **仅当**解析不到（且本进程不在容器内）才回落；
#      在容器里原样使用（compose 网络内 `postgres` 就是正确值）。
#   ③ 缺省 127.0.0.1。
#
# 「解析不到才回落」是本条的关键：**不是**无条件把 postgres 换成 127.0.0.1
# （那会让 compose 内的正确配置失效），也**不是**把连不上吞成绿——回落目标
# 仍连不上时照旧 exit 2。判据强度一点没变，只是把「用错了名字」与「库真的
# 没起来」区分开。
is_in_container() {
  [[ -f /.dockerenv ]] && return 0
  [[ -f /run/.containerenv ]] && return 0
  [[ -n "${KUBERNETES_SERVICE_HOST:-}" ]] && return 0
  # cgroup v1/v2 的容器特征（/proc 只在 Linux 有；macOS 走上面三条）
  if [[ -r /proc/1/cgroup ]] && grep -qaE '(docker|kubepods|containerd|podman)' /proc/1/cgroup 2>/dev/null; then
    return 0
  fi
  return 1
}

# 主机名能否解析（用 node 的 dns，不额外依赖 getent/host 的跨平台差异）。
host_resolves() {
  node -e 'require("node:dns").lookup(process.argv[1], (e) => process.exit(e ? 1 : 0))' "$1" 2>/dev/null
}

DB_HOST_EXPLICIT=0
[[ -n "${DB_HOST:-}" ]] && DB_HOST_EXPLICIT=1
DB_HOST="${DB_HOST:-$(load_env_var DB_HOST)}"; DB_HOST="${DB_HOST:-127.0.0.1}"
if [[ "${DB_HOST_EXPLICIT}" -eq 0 ]] && ! is_in_container && ! host_resolves "${DB_HOST}"; then
  printf '· DB_HOST=%s 在本机解析不到（.env 的 compose 服务名），宿主机上回落到 127.0.0.1；\n' \
    "${DB_HOST}" >&2
  printf '  若你本意是连 compose 内的 PG，请显式 `DB_HOST=postgres bash %s`（显式值永不改写）。\n' \
    "$(basename "$0")" >&2
  DB_HOST="127.0.0.1"
fi
DB_PORT="${DB_PORT:-$(load_env_var DB_PORT)}"; DB_PORT="${DB_PORT:-5432}"
DB_USERNAME="${DB_USERNAME:-$(load_env_var DB_USERNAME)}"; DB_USERNAME="${DB_USERNAME:-autoflow}"
DB_PASSWORD="${DB_PASSWORD:-$(load_env_var DB_PASSWORD)}"
# e2e 目标库由环境变量决定（e2e-local.sh 会 export DB_DATABASE=autoflow_test）；
# 刻意不读 .env 的 DB_DATABASE（那是业务库 autoflow），缺省 autoflow_test。
DB_DATABASE="${DB_DATABASE:-autoflow_test}"

# ── 2. 代码迁移数：只数真迁移文件 ───────────────────────────────────────────
# TypeORM glob = migrations/*{.ts,.js}，但 migrations.spec.ts / *.d.ts / index.ts
# 不是迁移（无 @Migration class，不进台账）。用「13 位时间戳-类名.ts」精确匹配：
# 真库台账 151 行 == 151 个此类文件；若把 spec 算进来会变成 152 ⇒ 假红。
shopt -s nullglob
MIG_FILES=(apps/admin-api/src/migrations/*.ts)
CODE_COUNT=0
for f in "${MIG_FILES[@]}"; do
  b="$(basename "${f}")"
  [[ "${b}" =~ ^[0-9]{13}-.+\.ts$ ]] && CODE_COUNT=$((CODE_COUNT + 1))
done
# 下界：0 个 = glob/目录改名导致分母塌方，是判据塌方而非「库已就绪」的全绿。
if [[ "${CODE_COUNT}" -eq 0 ]]; then
  printf '✗ 代码迁移数为 0 ⇒ 迁移目录/glob 可能改名（分母塌了，不是就绪）\n' >&2
  exit 2
fi
# selftest 可控夹具：仅在注入时覆盖；生产不设。
if [[ -n "${ACF_E2E_MIG_CODE_COUNT:-}" ]]; then
  CODE_COUNT="${ACF_E2E_MIG_CODE_COUNT}"
fi

# ── 3. 查库台账行数：node + pg（驱动在 apps/admin-api/node_modules）──────────
PG_MODULE="${ROOT}/apps/admin-api/node_modules/pg"
if [[ -n "${ACF_E2E_MIG_PG_STUB:-}" ]]; then
  PG_MODULE="${ACF_E2E_MIG_PG_STUB}"
fi

DB_ERR=""
if DB_COUNT="$(
  ACF_MIG_PG_MODULE="${PG_MODULE}" \
  ACF_MIG_DB_HOST="${DB_HOST}" \
  ACF_MIG_DB_PORT="${DB_PORT}" \
  ACF_MIG_DB_USER="${DB_USERNAME}" \
  ACF_MIG_DB_PASSWORD="${DB_PASSWORD}" \
  ACF_MIG_DB_NAME="${DB_DATABASE}" \
  node - 2>&1 <<'NODE'
let c;
(async () => {
  try {
    const { Client } = require(process.env.ACF_MIG_PG_MODULE);
    c = new Client({
      host: process.env.ACF_MIG_DB_HOST,
      port: Number(process.env.ACF_MIG_DB_PORT || 5432),
      user: process.env.ACF_MIG_DB_USER,
      password: process.env.ACF_MIG_DB_PASSWORD,
      database: process.env.ACF_MIG_DB_NAME,
      connectionTimeoutMillis: 5000,
    });
    await c.connect();
    const r = await c.query("SELECT COUNT(*)::int AS n FROM migrations");
    process.stdout.write(String(r.rows[0].n));
  } catch (e) {
    // 只打一行可读错误；不打 e.stack / console.error(e)，否则栈帧淹没根因。
    const msg = e && e.message ? e.message : String(e);
    process.stderr.write("DB_QUERY_ERROR: " + msg + "\n");
    process.exitCode = 2;
  } finally {
    if (c) await c.end().catch(() => {});
  }
})();
NODE
)"; then
  :
else
  DB_ERR="${DB_COUNT}"
  DB_COUNT=""
fi

if [[ -n "${DB_ERR}" ]]; then
  printf '✗ 读取 e2e 目标库 %s 的迁移台账出错：%s\n' "${DB_DATABASE}" "${DB_ERR}" >&2
  printf '  处置：确认 PG 可达（DB_HOST=%s，DB_PORT=%s）且账号口令正确；口令来自 .env，未打印。\n' \
    "${DB_HOST}" "${DB_PORT}" >&2
  exit 2
fi
if ! [[ "${DB_COUNT}" =~ ^[0-9]+$ ]]; then
  printf '✗ 迁移台账返回非数字（判据不可信）：%s\n' "${DB_COUNT}" >&2
  exit 2
fi

printf 'e2e 迁移就绪守卫：库=%s@%s:%s，库内台账=%s 行，代码迁移=%s 个\n' \
  "${DB_DATABASE}" "${DB_HOST}" "${DB_PORT}" "${DB_COUNT}" "${CODE_COUNT}"

if [[ "${DB_COUNT}" -eq "${CODE_COUNT}" ]]; then
  printf '✓ e2e 迁移就绪：两数一致，可安全跑 e2e。\n'
  exit 0
fi

printf '✗ e2e 迁移未就绪：库 %s 的 migrations 台账 %s 行 ≠ 代码迁移 %s 个（差 %s）。\n' \
  "${DB_DATABASE}" "${DB_COUNT}" "${CODE_COUNT}" "$((CODE_COUNT - DB_COUNT))" >&2
printf '  这是「读不到 ≠ 没有」的典型：缺列让 record() 的 save 报 column does not exist，\n' >&2
printf '  再被 commit 的 fail-open try/catch 吞掉 ⇒ e2e 报 toHaveLength(1) Received [] 假回归。\n' >&2
printf '  处置：先到 apps/admin-api 目录跑 npm run migration:run，再重跑 e2e。\n' >&2
exit 1
