/**
 * DEP-HA-1 真机自检：admin-api 多副本（--scale）下 nginx 反代轮询生效。
 *
 * 验证什么：**镜像内那份** nginx 配置（apps/admin-web/nginx.conf，Dockerfile
 * COPY 进镜像的唯一物理源）的「resolver 127.0.0.11 + 变量 proxy_pass」形态
 * 在 `--scale admin-api=2` 后能轮询命中多个副本——这是 deployment.md
 * 「多副本（HA）部署」菜谱的核心机制（静态 proxy_pass 会在启动期解析并永久
 * 缓存单 IP，扩容后流量永远打一个副本）。
 *
 * 单源约束：infra/nginx/default.conf 是镜像配置的逐字镜像副本（供 nginx-sse
 * 自检挂载），本脚本先断言两者字节一致；漂移即红，避免测的是另抄的一份。
 *
 * 怎么验证（轻量、不构建 admin-api 镜像——多实例行为一致性已由
 * test:arch31-multi-instance / test:arch31-outbox-dup 真机覆盖）：
 *   ① 起一个临时 compose 项目：admin-api 服务 = nginx:alpine 桩（监听 3105
 *      返回 200）× --scale 2，proxy 服务挂镜像内配置原件；
 *   ② 经 proxy 连打 /api/health N 次（跨过 resolver valid=10s 的缓存窗），
 *      断言 X-Upstream 取证头出现 ≥2 个不同 upstream（= 轮询生效），响应体
 *      完整透传（200 "ok"）；
 *   ③ force-recreate admin-api（换 IP）后再连打 N 次，断言 0 次 5xx/超时
 *      （静态形态会钉在旧地址上全量超时）。
 *
 * 用法：
 *   npm run test:ha-compose
 *   HA_PROXY_PORT=18080 npm run test:ha-compose        # 固定 proxy 端口
 *
 * 退出码：全通过 0；任一失败 1；无 docker → 显式 skip 且 0。
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';

const REPO_ROOT = process.cwd();
// 镜像内配置（Dockerfile `COPY nginx.conf /etc/nginx/conf.d/default.conf`）：
// 本脚本直接测这份，而不是另抄的副本。
const NGINX_CONF = path.join(REPO_ROOT, 'apps', 'admin-web', 'nginx.conf');
// 逐字镜像副本（nginx-sse 自检挂载用）；漂移断言见 main() 开头。
const NGINX_CONF_MIRROR = path.join(REPO_ROOT, 'infra', 'nginx', 'default.conf');
const STAMP = Date.now();
const PROJECT = `acf-ha-${STAMP}`;
const TMP = mkdtempSync(path.join(tmpdir(), `acf-ha-${STAMP}-`));
const PROXY_PORT = Number(process.env.HA_PROXY_PORT || 0) || (15000 + Math.floor(Math.random() * 10000));

/** 取证请求数：跨过 resolver valid=10s 缓存窗（1s 间隔 × 20 ≈ 20s > 2 个窗）。 */
const REQUESTS = Number(process.env.HA_REQUESTS || 20);
const REQUEST_GAP_MS = Number(process.env.HA_REQUEST_GAP_MS || 1000);
/** 期望的不同 upstream 数下限（--scale 2 → 2）。 */
const EXPECTED_DISTINCT = 2;
/** proxy 就绪等待上限。 */
const READY_TIMEOUT_MS = 60_000;

const results = [];
let lastMirrorErr = '';
const ok = (name, passed, detail = '') => {
  results.push({ name, passed, detail });
  console.log(`${passed ? '✅' : '❌'} ${name}${detail ? `\n   ${detail}` : ''}`);
};

const compose = (args, extra = {}) =>
  spawnSync('docker', ['compose', '-p', PROJECT, '-f', path.join(TMP, 'docker-compose.yml'), ...args], {
    encoding: 'utf8',
    ...extra,
  });

const hasDocker = () =>
  spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' }).status === 0;

function getJson(port, reqPath) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: reqPath, timeout: 5000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', (e) => resolve({ error: e.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ error: 'timeout' });
    });
  });
}

async function main() {
  console.log(`\n=== DEP-HA-1 ha-compose 自检（project=${PROJECT}, proxy=:${PROXY_PORT}）===\n`);

  // 单源一致性：镜像配置与 infra 副本必须逐字一致（静态断言，无 docker 也跑）。
  let mirrorOk = false;
  try {
    const canonical = readFileSync(NGINX_CONF, 'utf8');
    const mirror = readFileSync(NGINX_CONF_MIRROR, 'utf8');
    mirrorOk = canonical === mirror;
  } catch (e) {
    mirrorOk = false;
    lastMirrorErr = e.message;
  }
  ok('镜像配置与 infra/nginx/default.conf 逐字一致（单源未漂移）', mirrorOk, lastMirrorErr || '');

  if (!hasDocker()) {
    console.log('⏭️  docker 不可用 —— 显式 skip（退出 0）');
    return mirrorOk ? 0 : 1;
  }

  // 桩上游：监听 3105，返回固定 200（吃下真实 conf 的 /api/ 代理语义）
  writeFileSync(
    path.join(TMP, 'upstream.conf'),
    `server {\n  listen 3105;\n  location / { default_type text/plain; return 200 "ok\\n"; }\n}\n`,
  );
  writeFileSync(
    path.join(TMP, 'docker-compose.yml'),
    `services:
  admin-api:
    image: nginx:alpine
    volumes:
      - ${path.join(TMP, 'upstream.conf')}:/etc/nginx/conf.d/default.conf:ro
    networks: [ha-net]
  proxy:
    image: nginx:alpine
    volumes:
      - ${NGINX_CONF}:/etc/nginx/conf.d/default.conf:ro
    ports:
      - "127.0.0.1:${PROXY_PORT}:80"
    depends_on:
      - admin-api
    networks: [ha-net]
networks:
  ha-net:
`,
  );

  try {
    const up = compose(['up', '-d', '--scale', 'admin-api=2', '--quiet-pull']);
    ok('compose up --scale admin-api=2', up.status === 0, (up.stderr || up.stdout || '').slice(-600));
    if (up.status !== 0) return summary();

    // proxy 就绪等待（nginx 启动 + 副本可达）
    const readyAt = Date.now();
    let ready = false;
    while (Date.now() - readyAt < READY_TIMEOUT_MS) {
      const r = await getJson(PROXY_PORT, '/api/health');
      if (r.status === 200) {
        ready = true;
        break;
      }
      await new Promise((r2) => setTimeout(r2, 1500));
    }
    ok('proxy 就绪（经 nginx /api/health 200）', ready);
    if (!ready) return summary();

    // 取证轮询：收集 X-Upstream（$upstream_addr，形如 172.x.0.y:3105）
    const upstreams = new Map();
    let bodyOk = 0;
    let lastDetail = '';
    for (let i = 0; i < REQUESTS; i++) {
      const r = await getJson(PROXY_PORT, '/api/health');
      if (r.status === 200 && r.body.trim() === 'ok') bodyOk++;
      const up2 = r.headers?.['x-upstream'] || '(missing)';
      upstreams.set(up2, (upstreams.get(up2) || 0) + 1);
      lastDetail = `${r.status ?? 'ERR'} via ${up2}`;
      await new Promise((r2) => setTimeout(r2, REQUEST_GAP_MS));
    }
    const distinct = [...upstreams.keys()].filter((k) => k !== '(missing)');
    ok(
      `响应体透传完整（${bodyOk}/${REQUESTS} = 200 "ok"）`,
      bodyOk === REQUESTS,
      `最后一次: ${lastDetail}`,
    );
    ok(
      `多副本轮询生效：${distinct.length} 个不同 upstream（期望 ≥${EXPECTED_DISTINCT}）`,
      distinct.length >= EXPECTED_DISTINCT,
      [...upstreams.entries()].map(([k, v]) => `${k} × ${v}`).join(', '),
    );

    // ── ③ recreate 上游：换 IP 后代理不得钉在旧地址 ──
    // 静态 proxy_pass 启动期解析单 IP，容器重建换 IP 后 /api 全部 502/超时；
    // resolver 变量形态在 valid=10s 内重新解析到新副本。force-recreate
    // admin-api（--no-deps 不动 proxy），再轮询断言 0 次 5xx/超时。
    const recreate = compose(['up', '-d', '--force-recreate', '--no-deps', '--quiet-pull', 'admin-api']);
    ok('compose up -d --force-recreate admin-api', recreate.status === 0, (recreate.stderr || recreate.stdout || '').slice(-600));
    if (recreate.status === 0) {
      // 等待新副本可达。注意：resolver valid=10s 内缓存的旧 IP 仍可能命中已移除
      // 容器（连接拒绝/502）——这是已知的收敛窗口（见 09 §5 风险 #5）。先等到
      // 首个 200，再留一个 valid 周期的余量让缓存记录刷新到新副本，随后的轮询
      // 才用来判定「recreate 后不超时」。静态形态即便过了窗口也钉死旧地址，
      // 本断言对静态配置依然会红。
      const RESOLVER_VALID_MS = 10_000;
      const SETTLE_MS = Number(process.env.HA_RECREATE_SETTLE_MS || 0) || RESOLVER_VALID_MS + 1_000;
      const reAt = Date.now();
      let reReady = false;
      while (Date.now() - reAt < READY_TIMEOUT_MS) {
        const r = await getJson(PROXY_PORT, '/api/health');
        if (r.status === 200) { reReady = true; break; }
        await new Promise((r2) => setTimeout(r2, 1500));
      }
      if (reReady) await new Promise((r2) => setTimeout(r2, SETTLE_MS));
      ok('recreate 后 proxy 恢复 200（未钉死旧地址）', reReady);

      let reBodyOk = 0;
      const reStatuses = new Map();
      let reLast = '';
      for (let i = 0; i < REQUESTS; i++) {
        const r = await getJson(PROXY_PORT, '/api/health');
        if (r.status === 200 && r.body.trim() === 'ok') reBodyOk++;
        const k = r.status ?? 'ERR';
        reStatuses.set(k, (reStatuses.get(k) || 0) + 1);
        reLast = `${k} via ${r.headers?.['x-upstream'] || '(missing)'}`;
        await new Promise((r2) => setTimeout(r2, REQUEST_GAP_MS));
      }
      ok(
        `recreate 后 ${REQUESTS} 次请求 0 次 5xx/超时（${reBodyOk}/${REQUESTS} = 200 "ok"）`,
        reBodyOk === REQUESTS,
        `状态分布: ${[...reStatuses.entries()].map(([k, v]) => `${k}×${v}`).join(', ')}；最后一次: ${reLast}`,
      );
    }
    return summary();
  } finally {
    compose(['down', '-v', '--remove-orphans']);
    rmSync(TMP, { recursive: true, force: true });
  }
}

function summary() {
  const failed = results.filter((r) => !r.passed);
  console.log(`\n=== 结果：${results.length - failed.length}/${results.length} 通过 ===`);
  if (failed.length) {
    console.log('\n失败项：');
    for (const f of failed) console.log(`  ❌ ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
    return 1;
  }
  console.log('\nDEP-HA-1 ha-compose 自检全绿。');
  return 0;
}

process.exit(await main());
