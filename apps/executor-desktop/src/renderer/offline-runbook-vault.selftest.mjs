#!/usr/bin/env node
/**
 * INNOV-10 · 离线应急 SOP 手册保险箱（Offline Emergency Runbook Vault）自检 —— 裸 Node ESM，零网络、零 Electron。
 *
 * 运行：
 *   cd apps/executor-desktop && node src/renderer/offline-runbook-vault.selftest.mjs
 *
 * 覆盖面：
 *   ① 纯 JS FIPS 180-4 SHA-256 与 node:crypto 逐字节一致性 + 完整性校验
 *   ② 写入脱敏（Bearer / Basic / JWT / PEM / 连接串 / acf_* / sk-* / ghp_* / AKIA / CLI flags / KV / Query）
 *      与模板占位符保留、防重复计数、读取纵深脱敏
 *   ③ 单份 ≤ 64 KB UTF-8 容量护栏（含中文多字节安全截断、不拆断 [REDACTED] 与代理对）
 *   ④ 上限 50 份与确定性淘汰策略（优先淘汰未钉选最旧 → 全钉选时淘汰最旧）、原地更新与损坏 JSON 容错
 *   ⑤ 过旧检测（默认 72h 边界与超期「建议联网刷新」、自定义 staleAfterHours 与汇总统计）
 *   ⑥ 纯本地毫秒级全文检索（中英文多词、命令命中、标题加权、过旧筛选、50×48KB 毫秒性能压测）
 *   ⑦ Markdown 步骤与代码块提取器（## 标题、编号列表、bash # 注释免疫、~~~ 围栏、高危步骤标记）
 *   ⑧ OfflineRunbookDrawer.tsx 渲染冒烟、离线徽标、一键复制、刷新/删除回调与设计系统静态守卫
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const VAULT_PATH = resolve(here, 'utils/offline-runbook-vault.ts');
const DRAWER_PATH = resolve(here, 'components/OfflineRunbookDrawer.tsx');

function loadTsModule(filePath, deps = {}) {
  const source = readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`offline-runbook-vault.selftest: uninjected dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

function makeFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    raw(key) {
      return map.get(key);
    },
  };
}

const vault = loadTsModule(VAULT_PATH);
const {
  OFFLINE_RUNBOOK_VAULT_STORAGE_KEY,
  MAX_VAULT_ENTRIES,
  MAX_ENTRY_CONTENT_BYTES,
  DEFAULT_STALE_AFTER_HOURS,
  REDACTED_PLACEHOLDER,
  utf8ByteLength,
  truncateToUtf8Bytes,
  computeSha256Hex,
  redactRunbookSecrets,
  verifyRunbookIntegrity,
  parseVaultEntriesJson,
  loadOfflineRunbooks,
  saveOfflineRunbooks,
  upsertOfflineRunbook,
  upsertOfflineRunbookInStorage,
  removeOfflineRunbook,
  removeOfflineRunbookFromStorage,
  evaluateRunbookFreshness,
  isRunbookStale,
  summarizeVault,
  extractRunbookStructure,
  extractRunbookSteps,
  extractRunbookCodeBlocks,
  searchOfflineRunbooks,
} = vault;

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const HOUR_MS = 3_600_000;
const BASE_NOW = Date.UTC(2026, 11, 26, 12, 0, 0);

// ── ① FIPS 180-4 SHA-256 与完整性校验 ────────────────────────────────────────

await test('SHA-256 与 node:crypto 逐字节一致，且 verifyRunbookIntegrity 能检出篡改', () => {
  const vectors = [
    '',
    'abc',
    'AutoCodeFlow 离线应急 SOP 保险箱 🚨',
    'a'.repeat(1000),
    '应急命令\n```bash\nkubectl get pods -A\n```\n'.repeat(1200),
  ];
  for (const input of vectors) {
    const expected = createHash('sha256').update(input, 'utf8').digest('hex');
    const actual = computeSha256Hex(input);
    assert.equal(actual, expected, `SHA-256 必须与 node:crypto 完全一致 (len=${input.length})`);
    assert.equal(utf8ByteLength(input), Buffer.byteLength(input, 'utf8'));
  }

  const res = upsertOfflineRunbook(
    [],
    {
      id: 'sop-integrity',
      title: '完整性校验测试 SOP',
      content: '## 1. 检查节点\n```bash\nkubectl get nodes\n```',
    },
    BASE_NOW,
  );
  assert.ok(res.saved);
  assert.equal(verifyRunbookIntegrity(res.saved), true);
  assert.equal(
    verifyRunbookIntegrity({ ...res.saved, content: `${res.saved.content}\n# tampered` }),
    false,
    '正文被篡改后 SHA-256 完整性校验必须返回 false',
  );
});

// ── ② 写入脱敏与模板占位符保留 ──────────────────────────────────────────────

await test('写入前强制清洗全部明文凭据，保留合法环境变量/尖括号占位符且不重复计数', () => {
  const fakeJwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzcmUtb25jYWxsIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const fakePem = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAn9fakekeymaterial1234567890abcdef',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n');

  const dirtyContent = [
    '# 数据库应急主从切换',
    '',
    '## 1. 检查接口与数据库连接',
    '```bash',
    `curl -H "Authorization: Bearer ${fakeJwt}" https://gateway.internal/health`,
    'curl -H "Authorization: Basic YWRtaW46U3VwZXJTZWNyZXQ=" https://ops.internal/status',
    'psql postgresql://sre_admin:ProdDbPass99!@pg-primary.internal:5432/orders',
    'PGPASSWORD=InlinePgSecret88 pg_isready -h pg-replica.internal',
    'kubectl --token=acf_exec_9988776655 get pods -n prod',
    'myctl login --password=CliFlagPass77 --token CliSpaceToken66',
    'curl "https://hook.internal/notify?access_token=QuerySecret55&env=prod"',
    'export OPENAI_API_KEY="sk-live1234567890abcdef"',
    'export GH_TOKEN=ghp_1234567890abcdef1234567890abcdef',
    'export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
    'export SLACK_BOT=xoxb-1234567890-abcdef123456',
    'api_key: "YamlSecretValue44"',
    'password: required',
    '# 以下合法模板占位符必须原样保留：',
    'export PGPASSWORD="${PROD_PG_PASS}"',
    'curl -H "Authorization: Bearer <YOUR_TOKEN>" https://api.internal/ready',
    'redis-cli --pass $REDIS_AUTH ping',
    'echo "{{db_secret}}"',
    '```',
    '',
    '## 2. 私钥块（不得落地）',
    fakePem,
  ].join('\n');

  const storage = makeFakeStorage();
  const res = upsertOfflineRunbookInStorage(
    {
      id: 'sop-pg-failover',
      title: 'PG 主从切换 Bearer sk-title9876543210',
      summary: '连接串 redis://default:SummaryPass99@10.0.0.8:6379 排查',
      sourceRef: 'https://ops:RefPass88@wiki.internal/sop/pg?token=RefTok77',
      tags: ['postgres', 'failover', 'token=TagSecret66'],
      content: dirtyContent,
      severity: 'sev0',
      category: 'database',
    },
    storage,
    BASE_NOW,
  );

  assert.ok(res.saved, '写入必须成功');
  assert.ok(res.redactionCount >= 16, `预期脱敏至少 16 处凭据，实际 ${res.redactionCount}`);
  assert.equal(res.saved.redactionCount, res.redactionCount);

  const rawStoredJson = storage.raw(OFFLINE_RUNBOOK_VAULT_STORAGE_KEY) || '';
  const forbiddenLeaks = [
    fakeJwt,
    'YWRtaW46U3VwZXJTZWNyZXQ=',
    'ProdDbPass99!',
    'InlinePgSecret88',
    'acf_exec_9988776655',
    'CliFlagPass77',
    'CliSpaceToken66',
    'QuerySecret55',
    'sk-live1234567890abcdef',
    'ghp_1234567890abcdef1234567890abcdef',
    'AKIAIOSFODNN7EXAMPLE',
    'xoxb-1234567890-abcdef123456',
    'YamlSecretValue44',
    'MIIEowIBAAKCAQEAn9fakekeymaterial1234567890abcdef',
    'sk-title9876543210',
    'SummaryPass99',
    'RefPass88',
    'RefTok77',
    'TagSecret66',
  ];
  for (const secret of forbiddenLeaks) {
    assert.ok(!rawStoredJson.includes(secret), `离线存储 JSON 不得泄漏明文机密: ${secret}`);
  }

  // 合法运维模板占位符和说明词必须保留
  assert.ok(res.saved.content.includes('${PROD_PG_PASS}'), '保留 ${PROD_PG_PASS}');
  assert.ok(res.saved.content.includes('<YOUR_TOKEN>'), '保留 <YOUR_TOKEN>');
  assert.ok(res.saved.content.includes('$REDIS_AUTH'), '保留 $REDIS_AUTH');
  assert.ok(res.saved.content.includes('{{db_secret}}'), '保留 {{db_secret}}');
  assert.ok(res.saved.content.includes('password: required'), '保留说明词 password: required');
  assert.ok(res.saved.content.includes(REDACTED_PLACEHOLDER), '包含标准脱敏占位标记');

  // 精确防重复计数验证：Bearer JWT 只计 1 次
  const singleBearerJwt = redactRunbookSecrets(`Authorization: Bearer ${fakeJwt}`);
  assert.equal(singleBearerJwt.redactionCount, 1);
  assert.equal(singleBearerJwt.text, 'Authorization: Bearer [REDACTED]');

  // 纵深防御：即使本地存储 JSON 被外部手动污染注入明文机密，loadOfflineRunbooks 读取时亦自动二次清洗
  storage.setItem(
    OFFLINE_RUNBOOK_VAULT_STORAGE_KEY,
    JSON.stringify([
      {
        id: 'poisoned',
        title: '手工篡改条目',
        content: 'curl -H "Authorization: Bearer sk-poisoned123456789" https://x.internal',
        syncedAt: BASE_NOW,
      },
    ]),
  );
  const reloaded = loadOfflineRunbooks(storage);
  assert.equal(reloaded.length, 1);
  assert.ok(!reloaded[0].content.includes('sk-poisoned123456789'));
  assert.ok(reloaded[0].content.includes(REDACTED_PLACEHOLDER));
  assert.equal(verifyRunbookIntegrity(reloaded[0]), true);
});

// ── ③ 单份 ≤ 64 KB UTF-8 容量护栏 ────────────────────────────────────────────

await test('单份正文严格 ≤ 64 KB UTF-8（含中文多字节截断、不拆断 [REDACTED] 且 SHA-256 自洽）', () => {
  // 1) 超大中文 SOP（每个汉字 3 字节，30,000 字 = 90,000 字节 > 65,536 字节）
  const bigCjk = `## 1. 故障排查\n${'核心网关限流降级排查指南。'.repeat(2500)}`;
  assert.ok(utf8ByteLength(bigCjk) > MAX_ENTRY_CONTENT_BYTES);

  const cjkRes = upsertOfflineRunbook(
    [],
    { id: 'sop-big-cjk', title: '超大中文 SOP', content: bigCjk },
    BASE_NOW,
  );
  assert.ok(cjkRes.saved);
  assert.equal(cjkRes.truncated, true);
  assert.equal(cjkRes.saved.truncated, true);
  assert.ok(
    utf8ByteLength(cjkRes.saved.content) <= MAX_ENTRY_CONTENT_BYTES,
    `中文截断后 UTF-8 字节数 ${utf8ByteLength(cjkRes.saved.content)} 不得超过 ${MAX_ENTRY_CONTENT_BYTES}`,
  );
  assert.equal(cjkRes.saved.contentBytes, utf8ByteLength(cjkRes.saved.content));
  assert.equal(verifyRunbookIntegrity(cjkRes.saved), true);

  // 2) 在 64 KB 边界附近放置脱敏凭据与 emoji（4 字节代理对），截断后不得出现半截 [REDACTED] 或孤立代理项
  const pad = 'a'.repeat(MAX_ENTRY_CONTENT_BYTES - 95);
  const boundaryInput = `${pad}🚨 token=acf_boundary_secret_998877 ${'x'.repeat(500)}`;
  const boundaryRes = upsertOfflineRunbook(
    [],
    { id: 'sop-boundary', title: '边界截断测试', content: boundaryInput },
    BASE_NOW,
  );
  assert.ok(boundaryRes.saved);
  assert.equal(boundaryRes.truncated, true);
  assert.ok(utf8ByteLength(boundaryRes.saved.content) <= MAX_ENTRY_CONTENT_BYTES);
  assert.ok(!boundaryRes.saved.content.includes('acf_boundary_secret_998877'));
  assert.doesNotMatch(boundaryRes.saved.content, /\[REDACT(?!ED\])/, '不得将 [REDACTED] 截断成半截');
  assert.equal(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      boundaryRes.saved.content,
    ),
    false,
    '不得截断出孤立 UTF-16 代理项',
  );

  // 3) 正常大小 SOP 不触发截断
  const smallCheck = truncateToUtf8Bytes('## 1. Ping\n```bash\nping -c 1 127.0.0.1\n```');
  assert.equal(smallCheck.truncated, false);
});

// ── ④ 上限 50 份与确定性淘汰策略 ──────────────────────────────────────────────

await test('上限 50 份淘汰策略：优先淘汰最旧未钉选，全钉选时淘汰最旧同步，原地更新不误淘汰', () => {
  assert.equal(MAX_VAULT_ENTRIES, 50);

  let entries = [];
  for (let i = 1; i <= MAX_VAULT_ENTRIES; i += 1) {
    const r = upsertOfflineRunbook(
      entries,
      {
        id: `sop-${String(i).padStart(2, '0')}`,
        title: `应急 SOP #${i}`,
        content: `## 1. 检查步骤 ${i}\n\`\`\`bash\necho step-${i}\n\`\`\``,
        pinned: true,
        syncedAt: BASE_NOW + i * 1000,
      },
      BASE_NOW + i * 1000,
    );
    entries = r.entries;
    assert.equal(r.evictedIds.length, 0);
  }
  assert.equal(entries.length, 50);

  // 原地更新已有条目不得触发淘汰
  const updateExisting = upsertOfflineRunbook(
    entries,
    {
      id: 'sop-10',
      title: '应急 SOP #10（已更新）',
      content: '## 1. 更新后的步骤\n```bash\nkubectl get pods\n```',
      syncedAt: BASE_NOW + 90_000,
    },
    BASE_NOW + 90_000,
  );
  assert.equal(updateExisting.updated, true);
  assert.equal(updateExisting.evictedIds.length, 0);
  assert.equal(updateExisting.entries.length, 50);
  entries = updateExisting.entries;

  // 全为钉选态时写入第 51 份：应淘汰 syncedAt 最老的 sop-01
  const overAllPinned = upsertOfflineRunbook(
    entries,
    {
      id: 'sop-51',
      title: '应急 SOP #51',
      content: '## 1. 新增\n```bash\ndf -h\n```',
      pinned: true,
      syncedAt: BASE_NOW + 100_000,
    },
    BASE_NOW + 100_000,
  );
  assert.equal(overAllPinned.entries.length, 50);
  assert.deepEqual(overAllPinned.evictedIds, ['sop-01']);
  assert.equal(
    overAllPinned.entries.some((e) => e.id === 'sop-01'),
    false,
  );
  assert.equal(
    overAllPinned.entries.some((e) => e.id === 'sop-51'),
    true,
  );

  // 存在未钉选条目时：即使未钉选条目比老钉选条目更新，仍优先淘汰最旧的未钉选条目
  const withUnpinned = overAllPinned.entries.map((e) =>
    e.id === 'sop-25' ? { ...e, pinned: false } : e,
  );
  const overMixed = upsertOfflineRunbook(
    withUnpinned,
    {
      id: 'sop-52',
      title: '应急 SOP #52',
      content: '## 1. 新增\n```bash\nfree -m\n```',
      pinned: true,
      syncedAt: BASE_NOW + 110_000,
    },
    BASE_NOW + 110_000,
  );
  assert.equal(overMixed.entries.length, 50);
  assert.deepEqual(overMixed.evictedIds, ['sop-25'], '应优先淘汰未钉选条目 sop-25');
  assert.equal(
    overMixed.entries.some((e) => e.id === 'sop-02'),
    true,
    '较老的钉选条目 sop-02 得以保留',
  );

  // 移除与损坏 JSON 容错
  const removed = removeOfflineRunbook(overMixed.entries, 'sop-52');
  assert.equal(removed.removed, true);
  assert.equal(removed.entries.length, 49);
  assert.deepEqual(parseVaultEntriesJson('{broken-json'), []);
  assert.deepEqual(parseVaultEntriesJson('{"not":"array"}'), []);
});

// ── ⑤ 过旧检测（默认 72h）与汇总统计 ──────────────────────────────────────────

await test('过旧检测：默认超 72h 自动标「建议联网刷新」，支持自定义 staleAfterHours 与统计', () => {
  assert.equal(DEFAULT_STALE_AFTER_HOURS, 72);

  const fresh = upsertOfflineRunbook(
    [],
    {
      id: 'sop-fresh',
      title: '新鲜缓存',
      content: '## 1. Check\n```bash\nuptime\n```',
      syncedAt: BASE_NOW - 12 * HOUR_MS,
    },
    BASE_NOW,
  ).saved;

  const exact72h = upsertOfflineRunbook(
    [],
    {
      id: 'sop-exact-72h',
      title: '恰好 72 小时边界',
      content: '## 1. Check\n```bash\nuptime\n```',
      syncedAt: BASE_NOW - 72 * HOUR_MS,
    },
    BASE_NOW,
  ).saved;

  const stale73h = upsertOfflineRunbook(
    [],
    {
      id: 'sop-stale-73h',
      title: '超过 72 小时过旧',
      content: '## 1. Check\n```bash\nuptime\n```',
      syncedAt: BASE_NOW - 73 * HOUR_MS,
    },
    BASE_NOW,
  ).saved;

  const custom24hStale = upsertOfflineRunbook(
    [],
    {
      id: 'sop-custom-24h',
      title: '自定义 24h 阈值过旧',
      content: '## 1. Check\n```bash\nuptime\n```',
      syncedAt: BASE_NOW - 25 * HOUR_MS,
      staleAfterHours: 24,
      pinned: false,
    },
    BASE_NOW,
  ).saved;

  assert.equal(isRunbookStale(fresh, BASE_NOW), false);
  assert.equal(isRunbookStale(exact72h, BASE_NOW), false, '恰好 72h 未超过阈值，不标过旧');

  const staleInfo = evaluateRunbookFreshness(stale73h, BASE_NOW);
  assert.equal(staleInfo.stale, true);
  assert.equal(staleInfo.ageHours, 73);
  assert.equal(staleInfo.overdueHours, 1);
  assert.equal(staleInfo.recommendationZh, '建议联网刷新');
  assert.match(staleInfo.recommendationEn, /Refresh online/i);

  assert.equal(isRunbookStale(custom24hStale, BASE_NOW), true);

  const summary = summarizeVault([fresh, exact72h, stale73h, custom24hStale], BASE_NOW);
  assert.equal(summary.totalCount, 4);
  assert.equal(summary.maxEntries, 50);
  assert.equal(summary.pinnedCount, 3);
  assert.equal(summary.staleCount, 2);
});

// ── ⑥ 纯本地毫秒级全文检索与性能压测 ─────────────────────────────────────────

await test('searchOfflineRunbooks 支持中英文多词、命令匹配、相关性排序、过旧筛选与毫秒级检索', () => {
  let entries = [];
  const seeds = [
    {
      id: 'sop-k8s-crashloop',
      title: 'Kubernetes Pod CrashLoopBackOff 应急回滚',
      summary: '订单网关频繁重启时的快速定位与版本回滚步骤',
      category: 'k8s',
      severity: 'sev1',
      tags: ['k8s', 'rollback', 'pod'],
      syncedAt: BASE_NOW - 2 * HOUR_MS,
      content: [
        '## 1. 查看异常 Pod 与日志',
        '```bash',
        'kubectl get pods -n prod | grep CrashLoopBackOff',
        'kubectl logs --previous -n prod deploy/order-api --tail=120',
        '```',
        '## 2. 执行紧急版本回滚',
        '```bash',
        'kubectl rollout undo deployment/order-api -n prod',
        '```',
      ].join('\n'),
    },
    {
      id: 'sop-pg-lock',
      title: 'PostgreSQL 锁等待雪崩排查',
      summary: '排查长事务阻塞连接池与查杀阻塞会话',
      category: 'database',
      severity: 'sev0',
      tags: ['postgres', 'sql', 'lock'],
      syncedAt: BASE_NOW - 96 * HOUR_MS,
      content: [
        '## 1. 查询活跃阻塞会话',
        '```sql',
        "SELECT pid, state, query FROM pg_stat_activity WHERE wait_event_type = 'Lock';",
        '```',
        '## 2. 终止异常会话',
        '```sql',
        'SELECT pg_terminate_backend(12345);',
        '```',
      ].join('\n'),
    },
    {
      id: 'sop-nginx-502',
      title: '边缘网关 502 Bad Gateway 摘流手册',
      summary: '上游节点异常时快速摘除故障 upstream 并回滚配置',
      category: 'network',
      severity: 'sev2',
      tags: ['nginx', '502', 'gateway'],
      syncedAt: BASE_NOW - 5 * HOUR_MS,
      content: '正文提及 CrashLoopBackOff 作为可能上游原因。\n```bash\nnginx -t && nginx -s reload\n```',
    },
  ];
  for (const s of seeds) {
    entries = upsertOfflineRunbook(entries, s, BASE_NOW).entries;
  }

  // 1) 标题命中排名必须高于仅正文提及
  const crashHits = searchOfflineRunbooks(entries, 'CrashLoopBackOff', { now: BASE_NOW });
  assert.equal(crashHits.length, 2);
  assert.equal(crashHits[0].entry.id, 'sop-k8s-crashloop', '标题命中排第一');
  assert.ok(crashHits[0].matchedFields.includes('title'));
  assert.ok(crashHits[0].matchedFields.includes('command'));

  // 2) 多词跨字段 AND 匹配（中文 + 英文命令关键词）
  const multiHits = searchOfflineRunbooks(entries, '回滚 kubectl rollout undo', { now: BASE_NOW });
  assert.equal(multiHits.length, 1);
  assert.equal(multiHits[0].entry.id, 'sop-k8s-crashloop');

  // 3) 大小写不敏感 SQL 命令命中 + 上下文摘录
  const sqlHits = searchOfflineRunbooks(entries, 'PG_STAT_ACTIVITY', { now: BASE_NOW });
  assert.equal(sqlHits.length, 1);
  assert.equal(sqlHits[0].entry.id, 'sop-pg-lock');
  assert.match(sqlHits[0].excerpt, /pg_stat_activity/i);

  // 4) 仅筛选过旧条目
  const staleOnly = searchOfflineRunbooks(entries, '', { onlyStale: true, now: BASE_NOW });
  assert.equal(staleOnly.length, 1);
  assert.equal(staleOnly[0].entry.id, 'sop-pg-lock');

  // 5) 50 份 × ~48 KB（约 2.4 MB）本地全文检索耗时必须保持毫秒级（< 200ms）
  const bulk = [];
  const filler = '服务监控指标延迟排查与下游连接池健康检查日志。\n'.repeat(680);
  for (let i = 0; i < MAX_VAULT_ENTRIES; i += 1) {
    const marker = i === 37 ? '\n```bash\nkubectl drain worker-node-37 --ignore-daemonsets\n```\n' : '';
    const r = upsertOfflineRunbook(
      [],
      {
        id: `perf-sop-${i}`,
        title: `压测应急 SOP #${i}`,
        content: `## 1. 概述\n${filler}${marker}`,
        syncedAt: BASE_NOW - i * 1000,
      },
      BASE_NOW,
    );
    bulk.push(r.saved);
  }
  const t0 = performance.now();
  const perfHits = searchOfflineRunbooks(bulk, 'kubectl drain worker-node-37', { now: BASE_NOW });
  const elapsedMs = performance.now() - t0;
  assert.equal(perfHits.length, 1);
  assert.equal(perfHits[0].entry.id, 'perf-sop-37');
  assert.ok(elapsedMs < 200, `50 份大体积 SOP 本地检索耗时应为毫秒级 (<200ms)，实测 ${elapsedMs.toFixed(1)}ms`);
});

// ── ⑦ Markdown 步骤与代码块提取器 ────────────────────────────────────────────

await test('extractRunbookStructure 准确提取标题/编号步骤、围栏代码块、高危提示并免疫 bash # 注释', () => {
  const md = [
    '# Redis 集群脑裂应急 SOP',
    '',
    '## 1. 检查集群健康与槽位',
    '先在只读态核对节点角色：',
    '```bash',
    '# 这是一行 bash 注释，绝不能被误拆为 Markdown 标题',
    'redis-cli --cluster check 10.0.0.11:6379',
    '```',
    '',
    '## 2. 执行节点 Failover 主从切换',
    '确认从库复制偏移量追平后执行切换：',
    '~~~sh',
    'redis-cli -h 10.0.0.12 -p 6379 CLUSTER FAILOVER',
    '~~~',
    '',
    '### 3. 核对配置快照',
    '```json',
    '{"cluster_state": "ok"}',
    '```',
  ].join('\n');

  const structure = extractRunbookStructure(md);
  assert.equal(structure.steps.length, 3, '应准确提取 3 个步骤，不被 bash # 注释误切');
  assert.equal(structure.codeBlocks.length, 3);
  assert.equal(structure.totalCommands, 2, 'bash 与 sh 标记为可执行命令，json 为非执行块');

  assert.equal(structure.steps[0].title, '检查集群健康与槽位');
  assert.equal(structure.steps[0].caution, false);
  assert.equal(structure.steps[0].codeBlocks[0].language, 'bash');
  assert.equal(structure.steps[0].codeBlocks[0].runnable, true);
  assert.ok(structure.steps[0].codeBlocks[0].code.includes('# 这是一行 bash 注释'));

  assert.equal(structure.steps[1].title, '执行节点 Failover 主从切换');
  assert.equal(structure.steps[1].caution, true, '含 failover/主从切换应标记高危提示');
  assert.equal(structure.steps[1].codeBlocks[0].language, 'sh');
  assert.equal(structure.steps[1].codeBlocks[0].stepIndex, 2);

  assert.equal(structure.steps[2].codeBlocks[0].language, 'json');
  assert.equal(structure.steps[2].codeBlocks[0].runnable, false);

  // 无 ## 标题时，支持顶层编号列表步骤提取
  const numberedMd = [
    '1. 确认端口占用',
    '```',
    'lsof -i :8080',
    '```',
    '2. 强制停止异常进程',
    '```bash',
    'kill -9 43210',
    '```',
  ].join('\n');
  const numSteps = extractRunbookSteps(numberedMd);
  const numBlocks = extractRunbookCodeBlocks(numberedMd);
  assert.equal(numSteps.length, 2);
  assert.equal(numSteps[0].title, '确认端口占用');
  assert.equal(numSteps[0].caution, false);
  assert.equal(numSteps[1].caution, true, 'kill -9 必须触发高危提示');
  assert.equal(numBlocks.length, 2);
  assert.equal(numBlocks[0].runnable, true, '无语言标识但以 lsof 开头应自动识别为可执行命令');
});

// ── ⑧ OfflineRunbookDrawer.tsx 渲染冒烟、交互与设计系统守卫 ──────────────────

function createReactRunner() {
  let hooks = [];
  let cursor = 0;
  let effects = [];

  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const flat = children
        .flat(Infinity)
        .filter((v) => v !== null && v !== undefined && v !== false && v !== true);
      if (typeof type === 'function') {
        return type({ ...(props || {}), children: flat.length <= 1 ? flat[0] : flat });
      }
      return { type: String(type), props: props || {}, children: flat };
    },
    useState(init) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init;
      return [
        hooks[i],
        (next) => {
          hooks[i] = typeof next === 'function' ? next(hooks[i]) : next;
        },
      ];
    },
    useRef(init) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: init };
      return hooks[i];
    },
    useMemo(fn) {
      const i = cursor++;
      hooks[i] = fn();
      return hooks[i];
    },
    useCallback(fn) {
      const i = cursor++;
      hooks[i] = fn;
      return fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = hooks[i];
      const changed =
        !prev ||
        !Array.isArray(deps) ||
        !Array.isArray(prev.deps) ||
        deps.length !== prev.deps.length ||
        deps.some((d, idx) => !Object.is(d, prev.deps[idx]));
      if (changed) {
        effects.push({ i, fn, deps });
      }
    },
  };
  React.default = React;

  return {
    React,
    render(Comp, props) {
      cursor = 0;
      effects = [];
      const tree = Comp(props);
      for (const eff of effects) {
        if (typeof hooks[eff.i]?.cleanup === 'function') hooks[eff.i].cleanup();
        const cleanup = eff.fn();
        hooks[eff.i] = {
          cleanup: typeof cleanup === 'function' ? cleanup : null,
          deps: eff.deps,
        };
      }
      return tree;
    },
    reset() {
      for (const h of hooks) {
        if (h && typeof h.cleanup === 'function') h.cleanup();
      }
      hooks = [];
      cursor = 0;
      effects = [];
    },
  };
}

function collectNodes(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectNodes(child, pred, out);
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return textOf(node.children);
  return '';
}

const flushMicrotasks = () => new Promise((resolveFn) => setImmediate(resolveFn));

await test('OfflineRunbookDrawer 渲染离线徽标、搜索、代码块一键复制、刷新禁用与删除二次确认', async () => {
  const runner = createReactRunner();
  const lucideStub = new Proxy(
    {},
    {
      get: (_target, name) => (props) =>
        runner.React.createElement('svg', { 'data-icon': String(name), ...props }),
    },
  );
  const uiStub = {
    cn: (...parts) => parts.flat(Infinity).filter(Boolean).join(' '),
    Badge: (p) => runner.React.createElement('span', { 'data-ui': 'badge', ...p }, p.children),
    Button: (p) => runner.React.createElement('button', { 'data-ui': 'button', ...p }, p.children),
    Dialog: (p) => (p.open ? runner.React.createElement('div', { 'data-ui': 'dialog' }, p.children) : null),
    DialogTitle: (p) => runner.React.createElement('h2', { 'data-ui': 'dialog-title', ...p }, p.children),
    DialogDescription: (p) =>
      runner.React.createElement('p', { 'data-ui': 'dialog-desc', ...p }, p.children),
    Input: (p) => runner.React.createElement('input', { 'data-ui': 'input', ...p }),
    Separator: () => runner.React.createElement('hr', { 'data-ui': 'separator' }),
    SheetContent: (p) =>
      runner.React.createElement('section', { 'data-ui': 'sheet-content', ...p }, p.children),
    StatusDot: (p) =>
      runner.React.createElement('span', {
        'data-ui': 'status-dot',
        'data-tone': p.tone,
        'data-pulse': String(Boolean(p.pulse)),
      }),
  };

  const drawerMod = loadTsModule(DRAWER_PATH, {
    react: runner.React,
    'lucide-react': lucideStub,
    '../ui': uiStub,
    '../i18n': {
      getRendererLocale: () => 'zh',
      formatLocaleDateTime: () => '12-26 12:00',
    },
    '../utils/scroll-reduced': { prefersReducedMotion: () => true },
    '../utils/offline-runbook-vault': vault,
  });

  const Drawer = drawerMod.OfflineRunbookDrawer;
  assert.equal(drawerMod.default, Drawer, '默认导出与具名导出一致');
  assert.deepEqual(
    Object.keys(drawerMod.OFFLINE_RUNBOOK_DRAWER_TEXTS.zh).sort(),
    Object.keys(drawerMod.OFFLINE_RUNBOOK_DRAWER_TEXTS.en).sort(),
    '中英文文案键位必须完全一致',
  );

  const storage = makeFakeStorage();
  upsertOfflineRunbookInStorage(
    {
      id: 'sop-k8s',
      title: 'K8s 网关紧急回滚',
      category: 'k8s',
      severity: 'sev1',
      syncedAt: BASE_NOW - 80 * HOUR_MS,
      content: [
        '## 1. 检查 Pod 状态',
        '```bash',
        'kubectl get pods -n prod',
        '```',
        '## 2. 立即回滚上线',
        '```bash',
        'kubectl rollout undo deploy/api-gw -n prod',
        '```',
      ].join('\n'),
    },
    storage,
    BASE_NOW,
  );
  upsertOfflineRunbookInStorage(
    {
      id: 'sop-redis',
      title: 'Redis 连接池打满处置',
      category: 'cache',
      severity: 'sev2',
      syncedAt: BASE_NOW - 3 * HOUR_MS,
      content: '## 1. 查看客户端数\n```bash\nredis-cli info clients\n```',
    },
    storage,
    BASE_NOW,
  );

  const copiedCalls = [];
  const refreshedEntries = [];
  let refreshedAllCount = 0;
  const deletedEntries = [];

  const baseProps = {
    open: true,
    onOpenChange: () => {},
    storage,
    isOffline: true,
    now: BASE_NOW,
    locale: 'zh',
    onCopyCommand: (code, block, entry) => {
      copiedCalls.push({ code, blockId: block.id, entryId: entry.id });
    },
    onRefreshEntry: (entry) => {
      refreshedEntries.push(entry.id);
    },
    onRefreshAll: () => {
      refreshedAllCount += 1;
    },
    onDeleteEntry: (entry) => {
      deletedEntries.push(entry.id);
    },
  };

  // 1) 离线态首次渲染：离线徽标、过旧徽标、刷新按钮禁用、reduced-motion 关闭脉冲
  const tree1 = runner.render(Drawer, baseProps);
  const netBadge = collectNodes(tree1, (n) => n.props?.['data-testid'] === 'vault-network-badge')[0];
  assert.ok(netBadge);
  assert.match(textOf(netBadge), /离线应急模式/);
  const statusDots = collectNodes(tree1, (n) => n.props?.['data-ui'] === 'status-dot');
  assert.ok(statusDots.every((d) => d.props['data-pulse'] === 'false'), 'reduced-motion 关闭脉冲');

  const refreshAllBtnOffline = collectNodes(
    tree1,
    (n) => n.props?.['data-testid'] === 'vault-refresh-all-btn',
  )[0];
  assert.equal(refreshAllBtnOffline.props.disabled, true, '离线状态下全部刷新按钮必须禁用');

  // 切换到过旧条目 sop-k8s
  const k8sItemBtn = collectNodes(
    tree1,
    (n) => n.props?.['data-testid'] === 'vault-entry-item-sop-k8s',
  )[0];
  assert.ok(k8sItemBtn);
  k8sItemBtn.props.onClick();

  const tree2 = runner.render(Drawer, baseProps);
  assert.equal(
    collectNodes(tree2, (n) => n.props?.['data-testid'] === 'vault-stale-banner').length,
    1,
    '超过 72h 的 sop-k8s 必须展示过旧提醒横幅',
  );
  assert.equal(
    collectNodes(tree2, (n) => n.props?.['data-testid'] === 'vault-step-item').length,
    2,
    'sop-k8s 预览应拆出 2 个步骤',
  );

  // 一键复制第 2 个代码块应急命令
  const copyBtn2 = collectNodes(
    tree2,
    (n) => n.props?.['data-testid'] === 'vault-copy-code-cmd-2',
  )[0];
  assert.ok(copyBtn2);
  copyBtn2.props.onClick();
  await flushMicrotasks();
  assert.equal(copiedCalls.length, 1);
  assert.equal(copiedCalls[0].code, 'kubectl rollout undo deploy/api-gw -n prod');
  assert.equal(copiedCalls[0].entryId, 'sop-k8s');

  const treeAfterCopy = runner.render(Drawer, baseProps);
  const copiedBtn2 = collectNodes(
    treeAfterCopy,
    (n) => n.props?.['data-testid'] === 'vault-copy-code-cmd-2',
  )[0];
  assert.match(textOf(copiedBtn2), /已复制/);

  // 2) 搜索框即时过滤
  const searchInput = collectNodes(
    treeAfterCopy,
    (n) => n.props?.['data-testid'] === 'vault-search-input',
  )[0];
  searchInput.props.onChange({ target: { value: 'redis-cli' } });
  const treeSearch = runner.render(Drawer, baseProps);
  assert.equal(
    collectNodes(treeSearch, (n) => n.props?.['data-testid'] === 'vault-entry-item-sop-redis').length,
    1,
  );
  assert.equal(
    collectNodes(treeSearch, (n) => n.props?.['data-testid'] === 'vault-entry-item-sop-k8s').length,
    0,
  );

  // 清空搜索
  const clearSearchBtn = collectNodes(
    treeSearch,
    (n) => n.props?.['data-testid'] === 'vault-clear-search-btn',
  )[0];
  clearSearchBtn.props.onClick();

  // 3) 切换在线态：允许单条刷新与全量刷新
  const onlineProps = { ...baseProps, isOffline: false };
  const treeOnline = runner.render(Drawer, onlineProps);
  assert.match(
    textOf(collectNodes(treeOnline, (n) => n.props?.['data-testid'] === 'vault-network-badge')[0]),
    /在线/,
  );
  const refreshAllOnline = collectNodes(
    treeOnline,
    (n) => n.props?.['data-testid'] === 'vault-refresh-all-btn',
  )[0];
  assert.equal(refreshAllOnline.props.disabled, false);
  refreshAllOnline.props.onClick();
  await flushMicrotasks();
  assert.equal(refreshedAllCount, 1);

  const refreshEntryBtn = collectNodes(
    treeOnline,
    (n) => n.props?.['data-testid'] === 'vault-refresh-entry-btn',
  )[0];
  assert.equal(refreshEntryBtn.props.disabled, false);
  refreshEntryBtn.props.onClick();
  await flushMicrotasks();
  assert.deepEqual(refreshedEntries, ['sop-k8s']);

  // 4) 删除二次确认：点击移出 → 弹出确认条 → 确认移除并同步从 storage 删除
  const deleteBtn = collectNodes(
    treeOnline,
    (n) => n.props?.['data-testid'] === 'vault-delete-entry-btn',
  )[0];
  deleteBtn.props.onClick();
  const treeConfirm = runner.render(Drawer, onlineProps);
  const confirmDeleteBtn = collectNodes(
    treeConfirm,
    (n) => n.props?.['data-testid'] === 'vault-confirm-delete-btn',
  )[0];
  assert.ok(confirmDeleteBtn, '点击删除后必须呈现二次确认按钮');
  confirmDeleteBtn.props.onClick();
  await flushMicrotasks();
  assert.deepEqual(deletedEntries, ['sop-k8s']);
  assert.equal(loadOfflineRunbooks(storage).length, 1);
  assert.equal(loadOfflineRunbooks(storage)[0].id, 'sop-redis');

  runner.reset();
});

await test('设计系统与渲染守卫静态检查：零 antd、零 transition-all、零硬编码颜色、显式 reduced-motion', () => {
  const vaultSrc = readFileSync(VAULT_PATH, 'utf8');
  const drawerSrc = readFileSync(DRAWER_PATH, 'utf8');

  for (const [label, src] of [
    ['offline-runbook-vault.ts', vaultSrc],
    ['OfflineRunbookDrawer.tsx', drawerSrc],
  ]) {
    assert.doesNotMatch(src, /\b(?:antd|@ant-design\/(?:x|icons))\b/, `${label} 严禁引入 antd`);
    assert.doesNotMatch(src, /eslint-disable/, `${label} 严禁内联 eslint-disable`);
  }

  assert.doesNotMatch(
    drawerSrc,
    /\btransition-all\b|transition\s*:\s*all\b/i,
    'OfflineRunbookDrawer 严禁使用 transition-all / transition: all',
  );
  assert.doesNotMatch(
    drawerSrc,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/,
    'OfflineRunbookDrawer 严禁硬编码颜色值，必须走桌面端语义 CSS 令牌',
  );
  assert.match(drawerSrc, /motion-reduce:/, '必须显式兼容 prefers-reduced-motion');
  assert.match(drawerSrc, /bg-elevated/, '必须使用语义表面令牌 bg-elevated');
  assert.match(drawerSrc, /text-fg-primary/, '必须使用语义前景令牌 text-fg-primary');
  assert.match(drawerSrc, /bg-warning-soft/, '必须使用语义状态令牌 bg-warning-soft');
});

console.log(`offline-runbook-vault.selftest: all ${passed} test groups passed`);
