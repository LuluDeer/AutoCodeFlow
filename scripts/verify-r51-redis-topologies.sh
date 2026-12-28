#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# R51 / W14-1 —— 个人自动化规则级冷却窗：Redis Sentinel / Cluster 多进程去抖验收（第 3 级）
#
# 真实环境（均独立 docker 网络 + 独立子网，不触碰既有 6379 容器，不执行 FLUSHALL/FLUSHDB）：
#   · A. Sentinel：1 master + 1 replica + 3 sentinel（宿主端口 16379/16380/26379-26381，容器内 6379/26379）
#        - 4 个独立 Node 进程（容器内跑编译后的 PersonalAutomationCooldownStore）
#          同一 startAt 屏障并发对同一 (owner, rule) 调 tryAcquire → 断言恰 1 true / 3 false，PTTL > 0；
#        - docker stop 旧 master，等 Sentinel 在 ≤40s 内选出新 master（含 SENTINEL ckquorum）；
#        - 换新 key 再跑 4 进程 → 仍恰 1 true，PTTL > 0。
#   · B. Cluster：3 master + 3 replica（6 容器，宿主端口 17000-17005，容器内 7000）
#        - `redis-cli --cluster create ... --cluster-replicas 1 --cluster-yes`，等 `cluster_state:ok`；
#        - 4 进程同 key 恰 1 赢家；再并发 3 个不同 key（落在不同槽位）断言 3 个赢家。
#
# 隔离与安全：
#   · 所有容器/网络均带 label `acf.r51.run=<RUN_ID>`，cleanup 仅按该 label 精确回收；
#   · 绝不触碰既有 Redis（如 infra-redis-1:6379），绝不执行 FLUSHALL / FLUSHDB；
#   · 总时长 watchdog（默认 290s，macOS 无 timeout 命令故用后台 watchdog + TERM），
#     trap 清理全部容器、网络与临时目录，失败 exit 非 0；
#   · 证据写入 artifacts/verification/r51-redis-topologies/evidence.json（.gitignore 已忽略 /artifacts/）。
# ═══════════════════════════════════════════════════════════════════════════════
set -euo pipefail

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

S_MASTER_PORT="${S_MASTER_PORT:-16379}"
S_REPLICA_PORT="${S_REPLICA_PORT:-16380}"
S_SENTINEL_PORTS=("${S_SENTINEL_PORT_1:-26379}" "${S_SENTINEL_PORT_2:-26380}" "${S_SENTINEL_PORT_3:-26381}")
C_HOST_PORTS=("${C_PORT_1:-17000}" "${C_PORT_2:-17001}" "${C_PORT_3:-17002}" "${C_PORT_4:-17003}" "${C_PORT_5:-17004}" "${C_PORT_6:-17005}")
COOLDOWN_MS="${R51_COOLDOWN_MS:-15000}"

RUN_ID="r51-$(date +%s)-$$"
LABEL_FILTER="label=acf.r51.run=${RUN_ID}"
S_NET="${RUN_ID}-snet"
C_NET="${RUN_ID}-cnet"

ARTIFACTS="${REPO_ROOT}/artifacts/verification/r51-redis-topologies"
mkdir -p "${ARTIFACTS}"
TMP_ROOT="$(mktemp -d /tmp/acf-r51-redis.XXXXXX)"
mkdir -p "${TMP_ROOT}/rounds" "${TMP_ROOT}/meta" "${TMP_ROOT}/sentinel-conf"

WATCHDOG_PID=""
STARTED_AT_EPOCH="$(date +%s)"
STARTED_AT_MS="$(node -e 'process.stdout.write(String(Date.now()))')"
OVERALL_OK=0

log() { echo "[r51] $*"; }
now_ms() { node -e 'process.stdout.write(String(Date.now()))'; }

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [[ -n "${WATCHDOG_PID:-}" ]]; then
    kill "${WATCHDOG_PID}" 2>/dev/null || true
    wait "${WATCHDOG_PID}" 2>/dev/null || true
  fi

  if [[ "${rc}" -ne 0 || "${OVERALL_OK}" != "1" ]]; then
    local log_dir="${ARTIFACTS}/container-logs-failed"
    rm -rf "${log_dir}"
    mkdir -p "${log_dir}"
    local ids
    ids="$(docker ps -aq --filter "${LABEL_FILTER}" 2>/dev/null || true)"
    for cid in ${ids}; do
      local cname
      cname="$(docker inspect --format '{{.Name}}' "${cid}" 2>/dev/null | sed 's#^/##' || true)"
      docker logs "${cid}" >"${log_dir}/${cname:-${cid}}.log" 2>&1 || true
    done
    cp -R "${TMP_ROOT}/rounds" "${log_dir}/rounds" 2>/dev/null || true
    cp -R "${TMP_ROOT}/meta" "${log_dir}/meta" 2>/dev/null || true
  fi

  # 仅按本 RUN_ID label 回收容器与网络（不触碰任何既有容器）
  local all_ids net_ids
  all_ids="$(docker ps -aq --filter "${LABEL_FILTER}" 2>/dev/null || true)"
  if [[ -n "${all_ids}" ]]; then
    # shellcheck disable=SC2086
    docker rm -f ${all_ids} >/dev/null 2>&1 || true
  fi
  net_ids="$(docker network ls -q --filter "${LABEL_FILTER}" 2>/dev/null || true)"
  if [[ -n "${net_ids}" ]]; then
    # shellcheck disable=SC2086
    docker network rm ${net_ids} >/dev/null 2>&1 || true
  fi
  rm -rf "${TMP_ROOT}" 2>/dev/null || true

  if [[ "${rc}" -eq 0 && "${OVERALL_OK}" == "1" ]]; then
    log "✓ 验收全部通过，清理完成（exit=0，总耗时 $(($(date +%s) - STARTED_AT_EPOCH))s）"
  else
    log "✗ 验收失败（exit=${rc}），已完成容器/网络清理；失败现场见 ${ARTIFACTS}/container-logs-failed"
  fi
  if [[ "${rc}" -ne 0 ]]; then exit "${rc}"; fi
  if [[ "${OVERALL_OK}" != "1" ]]; then exit 1; fi
  exit 0
}
trap cleanup EXIT
trap 'exit 1' INT TERM

(
  sleep "${R51_TIMEOUT_SECONDS:-290}"
  echo "[r51][watchdog] 超过总时长上限 ${R51_TIMEOUT_SECONDS:-290}s，强制终止" >&2
  kill -TERM "$$" 2>/dev/null || true
) &
WATCHDOG_PID=$!

container_ip() { # <container> <network>
  docker inspect --format "{{with index .NetworkSettings.Networks \"$2\"}}{{.IPAddress}}{{end}}" "$1"
}

sentinel_master_addr() { # <sentinel container> → "ip port"
  docker exec "$1" redis-cli -p 26379 SENTINEL get-master-addr-by-name mymaster 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g; s/ $//'
}

sentinel_container_for_ip() { # <ip> → 容器名
  local ip="$1" c cip
  for c in "${RUN_ID}-s-master" "${RUN_ID}-s-replica"; do
    cip="$(container_ip "${c}" "${S_NET}" 2>/dev/null || true)"
    if [[ -n "${cip}" && "${cip}" == "${ip}" ]]; then
      echo "${c}"
      return 0
    fi
  done
  return 1
}

cooldown_key_for() { # <owner> <rule>
  node -e 'process.stdout.write("acf:pa:cooldown:" + require("node:crypto").createHash("sha256").update(process.argv[1] + "\0" + process.argv[2]).digest("hex"))' "$1" "$2"
}

# 启动 1 个 worker 容器（不等待）。第 6 个参数后可选附加 --key=value 透传给 worker CLI。
spawn_worker() { # <round> <net> <workerIdx> <owner> <rule> <cooldownMs> <expectMode> [extraEnv...]
  local round="$1" net="$2" idx="$3" owner="$4" rule="$5" cooldown="$6" expect_mode="$7"
  shift 7
  local cname="${RUN_ID}-w-${round}-${idx}"
  local env_args=() kv
  for kv in "$@"; do env_args+=(-e "${kv}"); done
  docker run -d --name "${cname}" --label "acf.r51.run=${RUN_ID}" --network "${net}" \
    -v "${REPO_ROOT}/apps/admin-api/dist:/workspace/apps/admin-api/dist:ro" \
    -v "${REPO_ROOT}/apps/admin-api/node_modules:/workspace/apps/admin-api/node_modules:ro" \
    -v "${REPO_ROOT}/scripts/verify-r51-redis-topologies.mjs:/r51-worker.mjs:ro" \
    -v "${TMP_ROOT}:/r51:rw" \
    "${env_args[@]}" \
    node:24-alpine node /r51-worker.mjs worker \
      --id "w${idx}" \
      --out "/r51/rounds/${round}/w${idx}.json" \
      --ready "/r51/rounds/${round}/w${idx}.ready" \
      --start-file "/r51/rounds/${round}/start.json" \
      --owner "${owner}" --rule "${rule}" --cooldown-ms "${cooldown}" \
      --expect-mode "${expect_mode}" >/dev/null
}

# 跑一轮并发（同 key 4 进程或不同 key 多进程）→ 汇总 summary.json（含 Redis 真实 PTTL 由调用方写入 pttl.json）
run_round() { # <roundName> <net> <owner> <rulePrefix> <cooldownMs> <expectMode> <conc> <distinct:0|1> [extraEnv...]
  local round="$1" net="$2" owner="$3" rule_prefix="$4" cooldown="$5" expect_mode="$6" conc="$7" distinct="$8"
  shift 8
  local rdir="${TMP_ROOT}/rounds/${round}"
  mkdir -p "${rdir}"
  local t_start
  t_start="$(now_ms)"

  local idx
  for ((idx = 1; idx <= conc; idx += 1)); do
    local rule="${rule_prefix}"
    if [[ "${distinct}" == "1" ]]; then
      rule="${rule_prefix}-${idx}"
    fi
    spawn_worker "${round}" "${net}" "${idx}" "${owner}" "${rule}" "${cooldown}" "${expect_mode}" "$@"
  done

  # 等全部 worker 完成预热（超时 25s）
  local ready_ok=0
  for _ in $(seq 1 125); do
    local all_ready=1 i
    for ((i = 1; i <= conc; i += 1)); do
      [[ -f "${rdir}/w${i}.ready" ]] || all_ready=0
    done
    if [[ "${all_ready}" == "1" ]]; then ready_ok=1; break; fi
    sleep 0.2
  done
  if [[ "${ready_ok}" != "1" ]]; then
    echo "✗ 轮次 ${round} worker 未在 25s 内完成预热" >&2
    exit 1
  fi

  local barrier_at
  barrier_at="$(( $(now_ms) + 400 ))"
  printf '{"startAt":%s,"round":"%s"}\n' "${barrier_at}" "${round}" >"${rdir}/start.json"

  local names=()
  for ((idx = 1; idx <= conc; idx += 1)); do names+=("${RUN_ID}-w-${round}-${idx}"); done
  local codes
  codes="$(docker wait "${names[@]}" 2>/dev/null || true)"
  for c in ${codes}; do
    if [[ "${c}" != "0" ]]; then
      echo "✗ 轮次 ${round} 有 worker 非零退出：${codes}" >&2
      exit 1
    fi
  done
  local t_end
  t_end="$(now_ms)"

  node - "${round}" "${rdir}" "${conc}" "${expect_mode}" "${cooldown}" "${t_start}" "${t_end}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [round, rdir, concRaw, expectMode, cooldownRaw, tStart, tEnd] = process.argv.slice(2);
const conc = Number(concRaw);
const results = [];
for (let i = 1; i <= conc; i += 1) {
  const r = JSON.parse(fs.readFileSync(path.join(rdir, `w${i}.json`), "utf8"));
  if (r.error) throw new Error(`worker ${r.id} error: ${r.error}`);
  if (r.mode !== expectMode) throw new Error(`worker ${r.id} mode=${r.mode} != ${expectMode}`);
  if (r.hadFailOpen) throw new Error(`worker ${r.id} fail-open 告警: ${JSON.stringify(r.warnMessages)}`);
  results.push({
    id: r.id,
    pid: r.pid,
    containerId: r.containerId,
    rule: r.rule,
    cooldownKey: r.cooldownKey,
    mode: r.mode,
    acquired: r.acquired,
    secondAcquire: r.secondAcquire,
    startedAtEpochMs: r.startedAtEpochMs,
    elapsedMs: Number(r.elapsedMs.toFixed(3)),
    hadFailOpen: r.hadFailOpen,
    sentinelHosts: r.redisConfig.sentinelHosts,
    sentinelName: r.redisConfig.sentinelName,
    clusterNodes: r.redisConfig.clusterNodes,
    configuredDb: r.redisConfig.db,
    effectiveDb: r.effectiveDb,
  });
}
const winners = results.filter((r) => r.acquired === true).length;
const losers = results.filter((r) => r.acquired === false).length;
const summary = {
  round,
  mode: expectMode,
  concurrency: conc,
  cooldownMs: Number(cooldownRaw),
  winners,
  losers,
  startAtEpochMs: JSON.parse(fs.readFileSync(path.join(rdir, "start.json"), "utf8")).startAt,
  results,
  durationMs: Number(tEnd) - Number(tStart),
};
fs.writeFileSync(path.join(rdir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(`[r51] round=${round} mode=${expectMode} winners=${winners} losers=${losers} durationMs=${summary.durationMs}`);
NODE
}

assert_same_key_round() { # <round>
  local round="$1"
  node - "${TMP_ROOT}/rounds/${round}/summary.json" <<'NODE'
const fs = require("node:fs");
const s = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
if (s.winners !== 1 || s.losers !== s.concurrency - 1) {
  throw new Error(`轮次 ${s.round} 期望恰 1 赢家，实际 winners=${s.winners} losers=${s.losers}`);
}
if (s.secondAcquireTrueCount > 0 || s.results.some((r) => r.acquired && r.secondAcquire !== false)) {
  throw new Error(`轮次 ${s.round} 赢家在窗口内第二次 tryAcquire 仍返回 true`);
}
console.log(`[r51] 断言通过：${s.round} 恰 1 个 true / ${s.losers} 个 false`);
NODE
}

# 查询真实 Redis PTTL 并写入 round 的 pttl.json
record_pttl_sentinel() { # <round> <sentinelContainer>
  local round="$1" sc="$2"
  local master_ip master_port
  read -r master_ip master_port <<<"$(sentinel_master_addr "${sc}")"
  node - "${TMP_ROOT}/rounds/${round}" "${sc}" "${master_ip}" "${master_port:-6379}" <<'NODE'
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const [rdir, sc, ip, port] = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(path.join(rdir, "summary.json"), "utf8"));
const ptMap = {};
for (const key of [...new Set(s.results.map((r) => r.cooldownKey))]) {
  const out = execFileSync("docker", ["exec", sc, "redis-cli", "-h", ip, "-p", String(port), "PTTL", key], { encoding: "utf8" }).trim();
  ptMap[key] = Number(out);
}
fs.writeFileSync(path.join(rdir, "pttl.json"), JSON.stringify({ source: "sentinel-current-master", ptByKey: ptMap }, null, 2));
console.log(`[r51] PTTL（当前 master ${s.mode}）：${JSON.stringify(ptMap)}`);
for (const v of Object.values(ptMap)) {
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`PTTL 非正数：${JSON.stringify(ptMap)}`);
    process.exit(1);
  }
}
NODE
}

record_pttl_cluster() { # <round> <clusterNodeContainer>
  local round="$1" nc="$2"
  local keys=()
  local k
  for k in $(node -e 'const s=require(process.argv[1]); console.log([...new Set(s.results.map(r=>r.cooldownKey))].join(" "))' "${TMP_ROOT}/rounds/${round}/summary.json"); do
    keys+=("${k}")
  done
  local pt_json="{}"
  for k in "${keys[@]}"; do
    local p
    p="$(docker exec "${nc}" redis-cli -c -p 7000 --raw PTTL "${k}" 2>/dev/null | tr -d '\r' | tail -1)"
    if ! [[ "${p}" =~ ^[0-9]+$ ]] || [[ "${p}" -le 0 ]]; then
      echo "✗ Cluster key ${k} PTTL 非正数：'${p}'" >&2
      exit 1
    fi
    pt_json="$(node -e 'const o=JSON.parse(process.argv[1]); o[process.argv[2]]=Number(process.argv[3]); process.stdout.write(JSON.stringify(o));' "${pt_json}" "${k}" "${p}")"
  done
  node - "${TMP_ROOT}/rounds/${round}" "${pt_json}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [rdir, raw] = process.argv.slice(2);
fs.writeFileSync(path.join(rdir, "pttl.json"), JSON.stringify({ source: "cluster-master-via-moved", ptByKey: JSON.parse(raw) }, null, 2));
console.log(`[r51] Cluster PTTL：${raw}`);
NODE
}

# ═══════════════════════════════════════════════════════════════════════════════
log "══ [0/4] 确认镜像、独立网络、编译 admin-api ══"
for img in redis:7-alpine node:24-alpine; do
  docker image inspect "${img}" >/dev/null 2>&1 || docker pull "${img}"
done

# 记录既有 6379 容器（若有）状态，证明本脚本不触碰它
docker ps --filter "publish=6379" --format '{{.Names}}\t{{.Image}}\t{{.Status}}' >"${TMP_ROOT}/meta/redis6379-before.txt" 2>/dev/null || true

docker network create --label "acf.r51.run=${RUN_ID}" "${S_NET}" >/dev/null
docker network create --label "acf.r51.run=${RUN_ID}" "${C_NET}" >/dev/null

BUILD_T0="$(now_ms)"
(cd "${REPO_ROOT}/apps/admin-api" && npm run build) >"${TMP_ROOT}/meta/build.log" 2>&1 || {
  tail -40 "${TMP_ROOT}/meta/build.log" >&2
  exit 1
}
# nest build deleteOutDir 在带批量删除保护的环境里可能静默失败：确认产物确实含本次新函数，
# 否则才用 tsc（保留 incremental）兜底重编一次。
STORE_DIST="${REPO_ROOT}/apps/admin-api/dist/modules/personal-automations/personal-automation-cooldown.store.js"
CFG_DIST="${REPO_ROOT}/apps/admin-api/dist/config/configuration.js"
if ! grep -q "resolveCooldownRedisConnection" "${STORE_DIST}" 2>/dev/null || ! grep -q "sentinelHosts" "${CFG_DIST}" 2>/dev/null; then
  (cd "${REPO_ROOT}/apps/admin-api" && npx tsc -p tsconfig.build.json) >>"${TMP_ROOT}/meta/build.log" 2>&1
fi
grep -q "resolveCooldownRedisConnection" "${STORE_DIST}"
grep -q "sentinelHosts" "${CFG_DIST}"
BUILD_MS="$(( $(now_ms) - BUILD_T0 ))"
echo "${BUILD_MS}" >"${TMP_ROOT}/meta/build-ms.txt"
[[ -f "${REPO_ROOT}/apps/admin-api/dist/modules/personal-automations/personal-automation-cooldown.store.js" ]] || {
  echo "✗ 未找到编译后的 cooldown store" >&2
  exit 1
}
log "admin-api build 完成（${BUILD_MS}ms）"

# ═══════════════════════════════════════════════════════════════════════════════
log "══ [1/4] Sentinel：1 master + 1 replica + 3 sentinel ══"
S_MASTER="${RUN_ID}-s-master"
S_REPLICA="${RUN_ID}-s-replica"

docker run -d --name "${S_MASTER}" --label "acf.r51.run=${RUN_ID}" --network "${S_NET}" \
  -p "127.0.0.1:${S_MASTER_PORT}:6379" \
  redis:7-alpine redis-server --port 6379 --bind 0.0.0.0 --protected-mode no --save "" --appendonly no >/dev/null

# Sentinel 默认 sentinel-resolve-hostnames=no，monitor 需用 master 在独立网络内的 IP
S_MASTER_IP=""
for _ in $(seq 1 30); do
  S_MASTER_IP="$(container_ip "${S_MASTER}" "${S_NET}" 2>/dev/null || true)"
  [[ -n "${S_MASTER_IP}" ]] && break
  sleep 0.2
done
[[ -n "${S_MASTER_IP}" ]] || { echo "✗ 无法获取 master 容器内网 IP" >&2; exit 1; }

docker run -d --name "${S_REPLICA}" --label "acf.r51.run=${RUN_ID}" --network "${S_NET}" \
  -p "127.0.0.1:${S_REPLICA_PORT}:6379" \
  redis:7-alpine redis-server --port 6379 --bind 0.0.0.0 --protected-mode no --save "" --appendonly no \
  --replicaof "${S_MASTER_IP}" 6379 >/dev/null

S_SENTINELS=()
for idx in 1 2 3; do
  sc="${RUN_ID}-s-sentinel-${idx}"
  port="${S_SENTINEL_PORTS[$((idx - 1))]}"
  S_SENTINELS+=("${sc}")
  # Sentinel 启动时要求配置文件可写（回写运行时状态），故挂载整个可写目录而非 :ro 文件。
  conf_dir="${TMP_ROOT}/sentinel-conf/s${idx}"
  mkdir -p "${conf_dir}"
  chmod 0777 "${conf_dir}"
  conf="${conf_dir}/sentinel.conf"
  cat >"${conf}" <<EOF
port 26379
bind 0.0.0.0
protected-mode no
dir /tmp
sentinel monitor mymaster ${S_MASTER_IP} 6379 2
sentinel down-after-milliseconds mymaster 1000
sentinel failover-timeout mymaster 5000
sentinel parallel-syncs mymaster 1
EOF
  chmod 0666 "${conf}"
  docker run -d --name "${sc}" --label "acf.r51.run=${RUN_ID}" --network "${S_NET}" \
    -p "127.0.0.1:${port}:26379" \
    -v "${conf_dir}:/r51-sentinel:rw" \
    --entrypoint redis-server \
    redis:7-alpine /r51-sentinel/sentinel.conf --sentinel >/dev/null
done

S1="${S_SENTINELS[0]}"
sent_ready=0
for _ in $(seq 1 60); do
  m_ping="$(docker exec "${S1}" redis-cli -h "${S_MASTER}" -p 6379 PING 2>/dev/null || true)"
  r_ping="$(docker exec "${S1}" redis-cli -h "${S_REPLICA}" -p 6379 PING 2>/dev/null || true)"
  n_replicas="$(docker exec "${S1}" redis-cli -h "${S_MASTER}" -p 6379 INFO replication 2>/dev/null | tr -d '\r' | sed -n 's/^connected_slaves://p' || true)"
  quorum_ok=1
  a0="$(sentinel_master_addr "${S_SENTINELS[0]}")"
  for sc in "${S_SENTINELS[@]}"; do
    [[ "$(docker exec "${sc}" redis-cli -p 26379 PING 2>/dev/null || true)" == "PONG" ]] || quorum_ok=0
    [[ -n "${a0}" && "$(sentinel_master_addr "${sc}")" == "${a0}" ]] || quorum_ok=0
  done
  known_s="$(docker exec "${S1}" redis-cli -p 26379 SENTINEL sentinels mymaster 2>/dev/null | grep -c '^ip$' || true)"
  if [[ "${m_ping}" == "PONG" && "${r_ping}" == "PONG" && "${n_replicas:-0}" -ge 1 && "${quorum_ok}" == "1" && "${known_s:-0}" -ge 2 ]]; then
    sent_ready=1
    break
  fi
  sleep 0.5
done
[[ "${sent_ready}" == "1" ]] || { echo "✗ Sentinel 拓扑 30s 内未就绪" >&2; exit 1; }

docker exec "${S1}" redis-cli -p 26379 SENTINEL get-master-addr-by-name mymaster >"${TMP_ROOT}/meta/sent-get-master-before.txt"
docker exec "${S1}" redis-cli -p 26379 SENTINEL masters >"${TMP_ROOT}/meta/sent-masters-before.txt"
docker exec "${S1}" redis-cli -p 26379 SENTINEL sentinels mymaster >"${TMP_ROOT}/meta/sent-sentinels-before.txt"
docker exec "${S1}" redis-cli -p 26379 SENTINEL ckquorum mymaster >"${TMP_ROOT}/meta/sent-ckquorum-before.txt"
docker exec "${S_MASTER}" redis-cli -p 6379 INFO replication >"${TMP_ROOT}/meta/sent-master-info-before.txt"
S_INITIAL_MASTER_IP="$(head -1 "${TMP_ROOT}/meta/sent-get-master-before.txt" | tr -d '\r')"
log "Sentinel 就绪：get-master-addr-by-name => $(tr '\n' ' ' <"${TMP_ROOT}/meta/sent-get-master-before.txt")"

SENTINEL_HOSTS_INTERNAL=""
for sc in "${S_SENTINELS[@]}"; do
  ip="$(container_ip "${sc}" "${S_NET}")"
  if [[ -z "${SENTINEL_HOSTS_INTERNAL}" ]]; then SENTINEL_HOSTS_INTERNAL="${ip}:26379"
  else SENTINEL_HOSTS_INTERNAL="${SENTINEL_HOSTS_INTERNAL},${ip}:26379"; fi
done

# 宿主端口连通性（Sentinel 拓扑，在 stop master 之前检查）
node - "${TMP_ROOT}/meta/host-ports-sentinel.json" "${S_MASTER_PORT}" "${S_REPLICA_PORT}" "${S_SENTINEL_PORTS[@]}" <<'NODE'
const fs = require("node:fs");
const net = require("node:net");
const [outFile, ...ports] = process.argv.slice(2);
const check = (port) => new Promise((resolve) => {
  const sock = net.connect({ host: "127.0.0.1", port: Number(port) });
  const done = (v) => { sock.destroy(); resolve([String(port), v]); };
  sock.setTimeout(1000, () => done(false));
  sock.once("connect", () => done(true));
  sock.once("error", () => done(false));
});
Promise.all(ports.map(check)).then((pairs) => {
  fs.writeFileSync(outFile, JSON.stringify(Object.fromEntries(pairs), null, 2) + "\n");
});
NODE

OWNER_S="r51-owner-sentinel"
RULE_S_BEFORE="rule-failover-before"

# 故意混入非法条目 bad-entry 与 :99999，验证真实 configuration.ts 丢弃逻辑
run_round "sentinel-before-failover" "${S_NET}" "${OWNER_S}" "${RULE_S_BEFORE}" "${COOLDOWN_MS}" "sentinel" 4 0 \
  "REDIS_SENTINEL_HOSTS=bad-entry,:99999,${SENTINEL_HOSTS_INTERNAL}" \
  "REDIS_SENTINEL_NAME=mymaster"
assert_same_key_round "sentinel-before-failover"
record_pttl_sentinel "sentinel-before-failover" "${S1}"

# ── Failover：docker stop 旧 master，最多 40s 等 Sentinel 选出新 master ──────────
log "执行 failover：docker stop ${S_MASTER} ..."
FAILOVER_T0="$(now_ms)"
docker stop "${S_MASTER}" >/dev/null

NEW_MASTER_ADDR=""
failover_done=0
for _ in $(seq 1 160); do # 160 * 0.25s = 40s 上限
  cand="$(sentinel_master_addr "${S1}")"
  cand_ip="${cand%% *}"
  cand_port="${cand##* }"
  if [[ -n "${cand_ip}" && "${cand_ip}" != "${S_INITIAL_MASTER_IP}" && "${cand_port}" == "6379" ]]; then
    # 多 sentinel 达成一致 + 新 master 可写 PING + ckquorum 通过
    agree=1
    for sc in "${S_SENTINELS[@]}"; do
      [[ "$(sentinel_master_addr "${sc}")" == "${cand}" ]] || agree=0
    done
    ping_new="$(docker exec "${S1}" redis-cli -h "${cand_ip}" -p 6379 PING 2>/dev/null || true)"
    ck="$(docker exec "${S1}" redis-cli -p 26379 SENTINEL ckquorum mymaster 2>/dev/null || true)"
    if [[ "${agree}" == "1" && "${ping_new}" == "PONG" && "${ck}" == OK* ]]; then
      NEW_MASTER_ADDR="${cand}"
      failover_done=1
      break
    fi
  fi
  sleep 0.25
done
FAILOVER_DURATION_MS="$(( $(now_ms) - FAILOVER_T0 ))"
if [[ "${failover_done}" != "1" ]]; then
  echo "✗ 40s 内 Sentinel 未完成 failover（最后 addr=${NEW_MASTER_ADDR}）" >&2
  exit 1
fi

NEW_MASTER_IP="${NEW_MASTER_ADDR%% *}"
NEW_MASTER_C="$(sentinel_container_for_ip "${NEW_MASTER_IP}")"
if [[ -z "${NEW_MASTER_C}" || "${NEW_MASTER_IP}" == "${S_INITIAL_MASTER_IP}" ]]; then
  echo "✗ 未能确认新 master 容器或新旧 master 未切换（old=${S_INITIAL_MASTER_IP} new=${NEW_MASTER_IP}）" >&2
  exit 1
fi
echo "${FAILOVER_DURATION_MS}" >"${TMP_ROOT}/meta/failover-duration-ms.txt"
echo "${NEW_MASTER_ADDR}" >"${TMP_ROOT}/meta/sent-get-master-after.txt"
docker exec "${S1}" redis-cli -p 26379 SENTINEL masters >"${TMP_ROOT}/meta/sent-masters-after.txt"
docker exec "${S1}" redis-cli -p 26379 SENTINEL ckquorum mymaster >"${TMP_ROOT}/meta/sent-ckquorum-after.txt"
docker exec "${S1}" redis-cli -h "${NEW_MASTER_IP}" -p 6379 INFO replication >"${TMP_ROOT}/meta/sent-new-master-info-after.txt"
log "failover 完成（${FAILOVER_DURATION_MS}ms）：master ${S_INITIAL_MASTER_IP} → ${NEW_MASTER_IP}（容器 ${NEW_MASTER_C}）"

RULE_S_AFTER="rule-failover-after-${FAILOVER_T0}"
run_round "sentinel-after-failover" "${S_NET}" "${OWNER_S}" "${RULE_S_AFTER}" "${COOLDOWN_MS}" "sentinel" 4 0 \
  "REDIS_SENTINEL_HOSTS=${SENTINEL_HOSTS_INTERNAL}" \
  "REDIS_SENTINEL_NAME=mymaster"
assert_same_key_round "sentinel-after-failover"
record_pttl_sentinel "sentinel-after-failover" "${S1}"

# ═══════════════════════════════════════════════════════════════════════════════
log "══ [2/4] Cluster：3 master + 3 replica（6 容器，端口 17000-17005）══"
C_NODES=()
for i in 1 2 3 4 5 6; do
  nc="${RUN_ID}-n${i}"
  hp="${C_HOST_PORTS[$((i - 1))]}"
  C_NODES+=("${nc}")
  docker run -d --name "${nc}" --label "acf.r51.run=${RUN_ID}" --network "${C_NET}" \
    -p "127.0.0.1:${hp}:7000" \
    redis:7-alpine redis-server \
      --port 7000 --bind 0.0.0.0 --protected-mode no \
      --cluster-enabled yes --cluster-config-file nodes.conf \
      --cluster-node-timeout 2000 --appendonly no --save "" >/dev/null
done

C_N1="${C_NODES[0]}"
cluster_pong=0
for _ in $(seq 1 60); do
  all_ok=1
  for nc in "${C_NODES[@]}"; do
    [[ "$(docker exec "${nc}" redis-cli -p 7000 PING 2>/dev/null || true)" == "PONG" ]] || all_ok=0
  done
  if [[ "${all_ok}" == "1" ]]; then cluster_pong=1; break; fi
  sleep 0.5
done
[[ "${cluster_pong}" == "1" ]] || { echo "✗ Cluster 节点 30s 内未全部 PONG" >&2; exit 1; }

CREATE_ENDPOINTS=()
for nc in "${C_NODES[@]}"; do
  CREATE_ENDPOINTS+=("$(container_ip "${nc}" "${C_NET}"):7000")
done

set +e
docker exec "${C_N1}" redis-cli --cluster create "${CREATE_ENDPOINTS[@]}" --cluster-replicas 1 --cluster-yes \
  >"${TMP_ROOT}/meta/cluster-create.txt" 2>&1
CREATE_RC=$?
set -e
if [[ "${CREATE_RC}" -ne 0 ]]; then
  cat "${TMP_ROOT}/meta/cluster-create.txt" >&2
  exit 1
fi
cat "${TMP_ROOT}/meta/cluster-create.txt"

c_state_ok=0
for _ in $(seq 1 60); do
  cinfo="$(docker exec "${C_N1}" redis-cli -p 7000 CLUSTER INFO 2>/dev/null | tr -d '\r' || true)"
  if echo "${cinfo}" | grep -q "^cluster_state:ok$"; then
    all_nodes_ok=1
    for nc in "${C_NODES[@]}"; do
      ci="$(docker exec "${nc}" redis-cli -p 7000 CLUSTER INFO 2>/dev/null | tr -d '\r' || true)"
      echo "${ci}" | grep -q "^cluster_state:ok$" || all_nodes_ok=0
    done
    if [[ "${all_nodes_ok}" == "1" ]]; then c_state_ok=1; break; fi
  fi
  sleep 0.5
done
[[ "${c_state_ok}" == "1" ]] || { echo "✗ Cluster 未进入 cluster_state:ok" >&2; exit 1; }

docker exec "${C_N1}" redis-cli -p 7000 CLUSTER INFO >"${TMP_ROOT}/meta/cluster-info.txt"
docker exec "${C_N1}" redis-cli -p 7000 CLUSTER NODES >"${TMP_ROOT}/meta/cluster-nodes.txt"
docker exec "${C_N1}" redis-cli -p 7000 --cluster info 127.0.0.1:7000 >"${TMP_ROOT}/meta/cluster-cli-info.txt" 2>&1 || true
log "Cluster 就绪：cluster_state:ok（3 master + 3 replica）"

CLUSTER_HOSTS_INTERNAL=""
for i in 1 2 3; do
  ip="$(container_ip "${C_NODES[$((i - 1))]}" "${C_NET}")"
  if [[ -z "${CLUSTER_HOSTS_INTERNAL}" ]]; then CLUSTER_HOSTS_INTERNAL="${ip}:7000"
  else CLUSTER_HOSTS_INTERNAL="${CLUSTER_HOSTS_INTERNAL},${ip}:7000"; fi
done

# 宿主端口连通性（Cluster 拓扑，cluster_state:ok 之后检查）
node - "${TMP_ROOT}/meta/host-ports-cluster.json" "${C_HOST_PORTS[@]}" <<'NODE'
const fs = require("node:fs");
const net = require("node:net");
const [outFile, ...ports] = process.argv.slice(2);
const check = (port) => new Promise((resolve) => {
  const sock = net.connect({ host: "127.0.0.1", port: Number(port) });
  const done = (v) => { sock.destroy(); resolve([String(port), v]); };
  sock.setTimeout(1000, () => done(false));
  sock.once("connect", () => done(true));
  sock.once("error", () => done(false));
});
Promise.all(ports.map(check)).then((pairs) => {
  fs.writeFileSync(outFile, JSON.stringify(Object.fromEntries(pairs), null, 2) + "\n");
});
NODE

# Round C1：4 进程同一 (owner, rule)；故意给 REDIS_DB=5 验证 Cluster 模式强制 db=0
OWNER_C="r51-owner-cluster"
run_round "cluster-same-key" "${C_NET}" "${OWNER_C}" "rule-cluster-same" "${COOLDOWN_MS}" "cluster" 4 0 \
  "REDIS_CLUSTER_NODES=${CLUSTER_HOSTS_INTERNAL},not-an-endpoint" \
  "REDIS_SENTINEL_HOSTS=${SENTINEL_HOSTS_INTERNAL}" \
  "REDIS_DB=5"
assert_same_key_round "cluster-same-key"
record_pttl_cluster "cluster-same-key" "${C_N1}"

# Round C2：并发 3 个不同 key（先验证槽位互不相同），断言 3 个赢家
C2_DIR="${TMP_ROOT}/rounds/cluster-distinct-keys"
mkdir -p "${C2_DIR}"
C2_RULES=("rule-slot-a-${RUN_ID}" "rule-slot-b-${RUN_ID}" "rule-slot-c-${RUN_ID}")
OWNER_C2="r51-owner-cluster-distinct"
# 计算 3 个 key 的 Redis Cluster 槽位（CRC16-CCITT % 16384），确认落在不同槽位
node - "${OWNER_C2}" "${C2_RULES[@]}" <<'NODE' >"${C2_DIR}/slots.json"
const crypto = require("node:crypto");
const fs = require("node:fs");
const [owner, ...rules] = process.argv.slice(2);
function crc16(buf) {
  let crc = 0;
  for (const b of buf) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i += 1) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
const keys = rules.map((r) => "acf:pa:cooldown:" + crypto.createHash("sha256").update(`${owner}\0${r}`).digest("hex"));
const slots = keys.map((k) => crc16(Buffer.from(k)) % 16384);
process.stdout.write(JSON.stringify({ keys, slots }) + "\n");
NODE
# 用 Redis 权威 CLUSTER KEYSLOT 交叉校验本地 CRC16 计算（两者必须一致且 3 个槽位互不相同）
node - "${C2_DIR}" "${C_N1}" <<'NODE'
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const [rdir, nodeContainer] = process.argv.slice(2);
const info = JSON.parse(fs.readFileSync(path.join(rdir, "slots.json"), "utf8"));
const actual = info.keys.map((k) => Number(execFileSync("docker", ["exec", nodeContainer, "redis-cli", "-p", "7000", "CLUSTER", "KEYSLOT", k], { encoding: "utf8" }).trim()));
for (let i = 0; i < actual.length; i += 1) {
  if (!Number.isInteger(actual[i]) || actual[i] !== info.slots[i]) {
    throw new Error(`CLUSTER KEYSLOT 与本地 CRC16 不一致: key=${info.keys[i]} local=${info.slots[i]} redis=${actual[i]}`);
  }
}
const distinct = new Set(actual).size;
if (distinct !== 3) throw new Error(`3 个 key 未落在 3 个不同槽位: ${actual}`);
fs.writeFileSync(path.join(rdir, "slots.json"), JSON.stringify({ ...info, clusterKeyslots: actual, distinctSlots: distinct }, null, 2));
console.log(`[r51] CLUSTER KEYSLOT 校验通过，3 个槽位：${actual}`);
NODE
log "Cluster 3 个不同 key 槽位：$(cat "${C2_DIR}/slots.json")"

# 手工拉起 3 个不同 rule 的 worker 共用同一个 startAt 屏障
C2_T0="$(now_ms)"
for idx in 1 2 3; do
  spawn_worker "cluster-distinct-keys" "${C_NET}" "${idx}" "${OWNER_C2}" "${C2_RULES[$((idx - 1))]}" "${COOLDOWN_MS}" "cluster" \
    "REDIS_CLUSTER_NODES=${CLUSTER_HOSTS_INTERNAL}"
done
for _ in $(seq 1 125); do
  if [[ -f "${C2_DIR}/w1.ready" && -f "${C2_DIR}/w2.ready" && -f "${C2_DIR}/w3.ready" ]]; then break; fi
  sleep 0.2
done
BARRIER_AT="$(( $(now_ms) + 400 ))"
printf '{"startAt":%s,"round":"cluster-distinct-keys"}\n' "${BARRIER_AT}" >"${C2_DIR}/start.json"
C2_CODES="$(docker wait "${RUN_ID}-w-cluster-distinct-keys-1" "${RUN_ID}-w-cluster-distinct-keys-2" "${RUN_ID}-w-cluster-distinct-keys-3")"
for c in ${C2_CODES}; do
  [[ "${c}" == "0" ]] || { echo "✗ cluster-distinct-keys worker 退出码异常：${C2_CODES}" >&2; exit 1; }
done

node - "${C2_DIR}" "${C2_T0}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [rdir, tStartRaw] = process.argv.slice(2);
const results = [1, 2, 3].map((i) => JSON.parse(fs.readFileSync(path.join(rdir, `w${i}.json`), "utf8")));
for (const r of results) {
  if (r.error || r.hadFailOpen || !r.acquired || r.secondAcquire !== false) {
    throw new Error(`cluster-distinct-keys worker ${r.id} 结果异常: ${JSON.stringify(r)}`);
  }
}
const winners = results.filter((r) => r.acquired === true).length;
const losers = results.filter((r) => r.acquired === false).length;
const summary = {
  round: "cluster-distinct-keys",
  mode: "cluster",
  concurrency: 3,
  winners,
  losers,
  startAtEpochMs: JSON.parse(fs.readFileSync(path.join(rdir, "start.json"), "utf8")).startAt,
  durationMs: Date.now() - Number(tStartRaw),
  results: results.map((r) => ({
    id: r.id, pid: r.pid, containerId: r.containerId, rule: r.rule, cooldownKey: r.cooldownKey,
    acquired: r.acquired, secondAcquire: r.secondAcquire, startedAtEpochMs: r.startedAtEpochMs,
    elapsedMs: Number(r.elapsedMs.toFixed(3)),
    configuredDb: r.redisConfig.db, effectiveDb: r.effectiveDb,
  })),
};
fs.writeFileSync(path.join(rdir, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`[r51] 断言通过：cluster-distinct-keys winners=${winners} losers=${losers}（不同槽位互不阻塞）`);
NODE
record_pttl_cluster "cluster-distinct-keys" "${C_N1}"

# ═══════════════════════════════════════════════════════════════════════════════
log "══ [3/4] 汇总证据并做最终交叉断言 ══"
docker ps --filter "publish=6379" --format '{{.Names}}\t{{.Image}}\t{{.Status}}' >"${TMP_ROOT}/meta/redis6379-after.txt" 2>/dev/null || true



node - "${TMP_ROOT}" "${ARTIFACTS}/evidence.json" "${RUN_ID}" "${STARTED_AT_MS}" "${BUILD_MS}" "${FAILOVER_DURATION_MS}" \
  "${S_INITIAL_MASTER_IP}" "${NEW_MASTER_IP}" "${S_MASTER}" "${NEW_MASTER_C}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const [tmpRoot, evidencePath, runId, startMsRaw, buildMsRaw, failoverMsRaw, oldMasterIp, newMasterIp, oldMasterContainer, newMasterContainer] = process.argv.slice(2);
const read = (p) => {
  const full = path.join(tmpRoot, p);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8").trim() : "";
};
const readJson = (p) => JSON.parse(read(p));
const roundNames = ["sentinel-before-failover", "sentinel-after-failover", "cluster-same-key", "cluster-distinct-keys"];
const rounds = {};
for (const name of roundNames) {
  const s = readJson(`rounds/${name}/summary.json`);
  const pt = readJson(`rounds/${name}/pttl.json`);
  s.pttlMsByKey = pt.ptByKey;
  s.pttlSource = pt.source;
  rounds[name] = s;
}
const rdbInfoBefore = read("meta/sent-master-info-before.txt");
const rdbInfoAfter = read("meta/sent-new-master-info-after.txt");
const slotsInfo = readJson("rounds/cluster-distinct-keys/slots.json");

const evidence = {
  schemaVersion: 1,
  slice: "W14-1 / R51 — PersonalAutomationCooldownStore Redis Sentinel + Cluster",
  verifiedAt: new Date().toISOString(),
  runId,
  verificationLevel: "真实 docker 多容器拓扑 + 4 个独立 Node 进程（编译后产物）跨进程原子窗（第 3 级：真实进程内集成）",
  timings: {
    adminApiBuildMs: Number(buildMsRaw),
    sentinelFailoverMs: Number(failoverMsRaw),
    totalElapsedMs: Date.now() - Number(startMsRaw),
  },
  isolation: {
    redis6379ContainersBefore: read("meta/redis6379-before.txt"),
    redis6379ContainersAfter: read("meta/redis6379-after.txt"),
    flushedAnyDatabase: false,
    networks: [
      { name: `${runId}-snet`, purpose: "sentinel master/replica/sentinels" },
      { name: `${runId}-cnet`, purpose: "cluster 3 master + 3 replica" },
    ],
  },
  sentinel: {
    topology: "1 master + 1 replica + 3 sentinel (image redis:7-alpine)",
    hostPorts: { master: 16379, replica: 16380, sentinels: [26379, 26380, 26381] },
    masterName: "mymaster",
    commands: {
      "SENTINEL get-master-addr-by-name mymaster (before)": read("meta/sent-get-master-before.txt"),
      "SENTINEL masters (before)": read("meta/sent-masters-before.txt"),
      "SENTINEL sentinels mymaster (before)": read("meta/sent-sentinels-before.txt"),
      "SENTINEL ckquorum mymaster (before)": read("meta/sent-ckquorum-before.txt"),
      "INFO replication (initial master)": rdbInfoBefore.split("\n").filter((l) => /^(role|connected_slaves|master_replid):/.test(l)).join("\n"),
      "SENTINEL get-master-addr-by-name mymaster (after failover)": read("meta/sent-get-master-after.txt"),
      "SENTINEL masters (after failover)": read("meta/sent-masters-after.txt"),
      "SENTINEL ckquorum mymaster (after failover)": read("meta/sent-ckquorum-after.txt"),
      "INFO replication (new master after failover)": rdbInfoAfter.split("\n").filter((l) => /^(role|connected_slaves|master_replid):/.test(l)).join("\n"),
    },
    failover: {
      action: "docker stop <initial master>",
      timeoutBudgetMs: 40000,
      durationMs: Number(failoverMsRaw),
      oldMaster: { ip: oldMasterIp, port: 6379, container: oldMasterContainer },
      newMaster: { ip: newMasterIp, port: 6379, container: newMasterContainer },
      switchedToDifferentNode: oldMasterIp !== newMasterIp,
    },
  },
  cluster: {
    topology: "3 master + 3 replica (6 containers redis:7-alpine)",
    hostPorts: [17000, 17001, 17002, 17003, 17004, 17005],
    commands: {
      create: read("meta/cluster-create.txt"),
      "CLUSTER INFO": read("meta/cluster-info.txt"),
      "CLUSTER NODES": read("meta/cluster-nodes.txt"),
      "redis-cli --cluster info": read("meta/cluster-cli-info.txt"),
    },
    distinctKeySlots: slotsInfo,
  },
  rounds,
  hostPortChecks: {
    sentinel: JSON.parse(read("meta/host-ports-sentinel.json")),
    cluster: JSON.parse(read("meta/host-ports-cluster.json")),
  },
  assertions: [],
  ok: false,
};

// 同一轮 4 进程必须使用同一 Redis key；failover 前后必须是不同 key。
const sameKeyRounds = ["sentinel-before-failover", "sentinel-after-failover", "cluster-same-key"];
for (const name of sameKeyRounds) {
  const uniq = new Set(rounds[name].results.map((r) => r.cooldownKey));
  if (uniq.size !== 1) throw new Error(`${name} 的 worker 使用了不同 Redis key: ${[...uniq].join(",")}`);
}
if (rounds["sentinel-before-failover"].results[0].cooldownKey === rounds["sentinel-after-failover"].results[0].cooldownKey) {
  throw new Error("failover 前后未使用新 key");
}
evidence.assertions.push("同一轮 4 进程使用同一 (owner, rule) 与同一 Redis key");
evidence.assertions.push("failover 前后使用不同 Redis key");

// 最终交叉断言
if (rounds["sentinel-before-failover"].winners !== 1) throw new Error("sentinel before winners != 1");
if (rounds["sentinel-after-failover"].winners !== 1) throw new Error("sentinel after winners != 1");
if (rounds["cluster-same-key"].winners !== 1) throw new Error("cluster same-key winners != 1");
if (rounds["cluster-distinct-keys"].winners !== 3) throw new Error("cluster distinct-key winners != 3");
// Cluster db 固定为 0（即使配置了 REDIS_DB=5）
for (const r of rounds["cluster-same-key"].results) { if (r.effectiveDb !== 0) throw new Error("Cluster effectiveDb != 0: " + r.effectiveDb); }
if (oldMasterIp === newMasterIp || !newMasterIp) throw new Error("failover 后 master 未切换");
for (const name of roundNames) {
  for (const [k, v] of Object.entries(rounds[name].pttlMsByKey)) {
    if (!(v > 0)) throw new Error(`${name} key ${k} PTTL 非正数：${v}`);
  }
}

evidence.assertions.push(
  "Sentinel failover 前：4 独立进程同 key 恰 1 true / 3 false 且 PTTL > 0",
  "Sentinel failover（docker stop master）：≤40s 内切换 master 并 SENTINEL ckquorum=OK",
  "Sentinel failover 后：新 key 4 独立进程恰 1 true / 3 false 且 PTTL > 0",
  "Cluster 同 key：4 独立进程恰 1 true / 3 false 且 PTTL > 0",
  "Cluster 3 个不同 key（3 个不同槽位）并发：3 个赢家、互不阻塞且 PTTL > 0",
  "Cluster 模式强制 db=0（配置 REDIS_DB=5 时 effectiveDb=0）",
  "worker 无 fail-open 告警（true 来自真实 Lua SET NX，不是降级放行）",
);
evidence.ok = true;

fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
console.log(`[r51] evidence written: ${evidencePath}`);
console.log(`[r51] totalElapsedMs=${evidence.timings.totalElapsedMs} failoverMs=${evidence.timings.sentinelFailoverMs} buildMs=${evidence.timings.adminApiBuildMs}`);
NODE

OVERALL_OK=1
