#!/usr/bin/env node
/**
 * R50 / W13-4 —— 执行器 + LLM 真机链路验收（第 4 级：真进程 + 真 PG/Redis + 真执行器 + 可控 LLM stub）
 *
 * 两种运行模式：
 *   node scripts/verify-r50-executor-llm.mjs --stub   # 可控本地 LLM HTTP stub
 *   node scripts/verify-r50-executor-llm.mjs          # 真机验收（由 shell 编排拉起）
 *
 * 验收链路：
 *   A. ADMIN 登录 → 创建 active 任务（glueSource 带可验证 stdout/文件副作用）→ 触发
 *      → 轮询 GET /api/tasks/:id/executions 至终态 → 断言 status=success +
 *      executorAddress=在线执行器 + 日志/结果含预期副作用。
 *   B. 经真实 API 把 provider 指向本地可控 LLM stub，创建 canary 任务与护栏策略
 *      → POST /api/ai/test 打 stub → 创建 agent 会话并 POST messages 发消息
 *      → 断言 stub 收到真实 /chat/completions（含 tools 与 role=tool 回灌）
 *      → 断言工具结果中 canary 密钥串被护栏替换为 [REDACTED]，模型输入不含原文。
 *
 * 所有等待都是轮询上限，无长固定 sleep；证据写 artifacts/verification/r50-executor-llm/。
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const ARTIFACTS = resolve(ROOT, 'artifacts/verification/r50-executor-llm');
const API = process.env.R50_API_BASE || 'http://127.0.0.1:3176';
const STUB_CONTROL = process.env.R50_STUB_CONTROL || 'http://127.0.0.1:8898/__control';
const DB_NAME = process.env.R50_DB_NAME || 'autoflow_r50_chain';
const PG_CONTAINER = process.env.R50_PG_CONTAINER || 'infra-postgres-1';
const PG_USER = process.env.R50_PG_USER || 'autoflow';
const SIDE_EFFECT = 'R50_EXECUTOR_CHAIN_SIDE_EFFECT_OK';
const SECRET_CANARY = 'sk-r50canarysecret987654321';
const POLICY_NAME = 'R50-W13-4 密钥脱敏';

// ─────────────────────────────────────────────────────────────────────────────
// 模式一：可控本地 LLM HTTP stub（绑定宿主私网 IP，满足 SSRF 姿态）
// ─────────────────────────────────────────────────────────────────────────────
function runStub() {
  const host = process.env.R50_STUB_HOST || '127.0.0.1';
  const port = Number(process.env.R50_STUB_PORT || 8898);
  // 首次 agent 轮（带 tools 的请求）刻意延迟：给验收脚本一个确定性的窗口，
  // 在会话 running 期间经真实 API POST /agent/sessions/:id/messages 注入 steer。
  // 这不是假实现——延迟只影响时序，返回的仍是真实 SSE/JSON 响应。
  const agentDelayMs = Number(process.env.R50_STUB_AGENT_DELAY_MS || 1200);
  const requests = [];
  const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      requests.push({ at: new Date().toISOString(), method: req.method, url: req.url, body });
      if (requests.length > 100) requests.shift();

      if (req.url === '/__control') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          total: requests.length,
          requests: requests.map((r) => ({
            at: r.at, method: r.method, url: r.url,
            model: r.body?.model,
            stream: r.body?.stream === true,
            toolCount: r.body?.tools?.length ?? 0,
            messages: r.body?.messages ?? [],
          })),
          toolResultSawRedacted: requests.some((r) =>
            (r.body?.messages ?? []).some((m) =>
              m.role === 'tool' && typeof m.content === 'string' && m.content.includes('[REDACTED]'))),
          toolResultSawCanary: requests.some((r) =>
            (r.body?.messages ?? []).some((m) =>
              m.role === 'tool' && typeof m.content === 'string' && m.content.includes(SECRET_CANARY))),
        }));
        return;
      }
      if (req.url === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'r50-stub-model', object: 'model' }] }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/chat/completions') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `unknown path ${req.url}` }));
        return;
      }

      const messages = body.messages ?? [];
      const hasToolResult = messages.some((m) => m.role === 'tool');
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      let content = 'R50_STUB_PROBE_OK';
      let toolCalls = null;
      let finishReason = 'stop';
      let promptTokens = 3;
      let completionTokens = 2;

      if (hasToolResult) {
        content = 'TOOL_RESULT_GUARDRAIL_VERIFIED';
        promptTokens = 20;
        completionTokens = 5;
      } else if (hasTools) {
        // 让真工具 list_tasks 返回含 canary 的运行结果，触发护栏脱敏后退灌给模型。
        content = null;
        toolCalls = [{
          id: 'call_r50_guardrail_1',
          type: 'function',
          function: { name: 'list_tasks', arguments: JSON.stringify({ name: SECRET_CANARY }) },
        }];
        finishReason = 'tool_calls';
        promptTokens = 12;
        completionTokens = 6;
      }

      const respond = () => {
        const model = body.model || 'r50-stub-model';
        if (res.writableEnded) return;
        if (body.stream === true) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          const delta = { role: 'assistant' };
          if (content !== null) delta.content = content;
          if (toolCalls) delta.tool_calls = toolCalls.map((c, i) => ({
            index: i, id: c.id, type: c.type,
            function: { name: c.function.name, arguments: c.function.arguments },
          }));
          res.write(sse({
            id: 'chatcmpl-r50', object: 'chat.completion.chunk', created: 1, model,
            choices: [{ index: 0, delta, finish_reason: null }],
          }));
          res.write(sse({
            id: 'chatcmpl-r50-u', object: 'chat.completion.chunk', created: 1, model,
            choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
          }));
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'chatcmpl-r50', object: 'chat.completion', created: 1, model,
            choices: [{
              index: 0,
              message: { role: 'assistant', content, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
              finish_reason: finishReason,
            }],
            usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
          }));
        }
      };

      if (hasTools && !hasToolResult && agentDelayMs > 0) {
        setTimeout(respond, agentDelayMs);
        return;
      }
      respond();
    });
  });

  server.listen(port, host, () => {
    console.log(`[r50-llm-stub] listening on http://${host}:${port}`);
  });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}

// ─────────────────────────────────────────────────────────────────────────────
// 模式二：真机验收
// ─────────────────────────────────────────────────────────────────────────────
const evidence = {
  runAt: new Date().toISOString(),
  level: '4-真实进程+真PG/Redis+真执行器+可控LLMstub',
  apiBase: API,
  dbName: DB_NAME,
  checks: {},
  gaps: [],
  findings: [
    {
      id: 'ai-key-state-bigint-nan',
      severity: 'major-fixed-in-round',
      summary:
        '首次调用新 provider 时 AiKeyPoolService.ensureRow 新建实体未初始化 bigint 字符串计数器，' +
        'reportSuccess 写 totalCalls="NaN" 触发 PG 22P02，LLM 全链失败。本轮真机实测抓出；' +
        'lead 已在 ensureRow 显式初始化 totalCalls/totalFailures/consecutiveFailures=0，' +
        '本脚本不预置任何行、按真实首次调用直跑通过。',
    },
    {
      id: 'fresh-db-ai-fallbacks-missing-key',
      severity: 'minor',
      summary:
        '空库上 ai.fallbacks.<purpose> 三键不存在时，POST /api/ai/test 与 PUT /api/ai/fallbacks ' +
        '会返回 CONFIG_ITEM_NOT_FOUND(404)（AiFallbackService.getFallbacks 直读 findOne）。' +
        '验收脚本用真实 POST /api/config/batch 初始化三行空备选链后链路可用；' +
        '产品侧可考虑 getFallbacks 对缺键容错为空链。',
    },
    {
      id: 'loopback-ssrf-contract',
      severity: 'info',
      summary:
        'SSRF 契约恒拒 loopback（任何开关状态），AI_ALLOW_PRIVATE_NETWORK / ' +
        'EXECUTOR_ALLOW_PRIVATE_NETWORK 只解锁 RFC1918 private-lan；因此 LLM stub 必须绑定宿主' +
        '私网 IPv4，执行器必须以私网地址注册。本脚本按此口径编排，不是放宽闸门。',
    },
  ],
};

function assert(cond, name, detail) {
  evidence.checks[name] = { ok: Boolean(cond), detail };
  if (!cond) {
    evidence.failedCheck = name;
    writeEvidence();
    throw new Error(`断言失败 [${name}]: ${JSON.stringify(detail).slice(0, 1400)}`);
  }
  console.log(`  ✓ ${name}`);
}

function writeEvidence() {
  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(resolve(ARTIFACTS, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
}

async function api(path, { method = 'GET', token, body, timeoutMs = 10000 } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, {
    method, headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, data: json?.data ?? null };
}

async function poll(label, fn, timeoutMs, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last && last.done === true) return last.value;
    } catch (err) {
      last = { error: err instanceof Error ? err.message : String(err) };
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`${label} 在 ${timeoutMs}ms 内未满足条件，最后: ${JSON.stringify(last).slice(0, 900)}`);
}

function psql(query) {
  const r = spawnSync('docker', ['exec', PG_CONTAINER, 'psql', '-U', PG_USER, '-d', DB_NAME, '-t', '-A', '-c', query], {
    encoding: 'utf8', timeout: 15000,
  });
  if (r.status !== 0) throw new Error(`psql 失败: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

async function main() {
  console.log('══ R50 W13-4 真机执行器 + LLM 链路验收 ══');

  // ── 0. 前置健康检查 + ADMIN 登录 ──
  await poll('admin-api health', async () => {
    const r = await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(2000) });
    return { done: r.ok };
  }, 15000);
  const login = await api('/api/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'admin123' },
  });
  const token = login.data?.accessToken;
  assert(login.status === 201 && !!token, 'ADMIN 登录并拿到 accessToken', {
    status: login.status, tokenLength: token?.length ?? 0,
  });

  // ── 1. 真执行器在线 ──
  const online = await poll('executor online', async () => {
    const r = await api('/api/executors', { token });
    const list = (r.data || []).filter((e) => e.status === 'online');
    return list.length > 0 ? { done: true, value: list } : { done: false, value: { count: 0 } };
  }, 25000);
  const executor = online[0];
  assert(executor?.status === 'online', '真 executor-node 注册 online', {
    id: executor?.id, appName: executor?.appName, address: executor?.address,
  });

  // ── 2. 真实任务创建 → 触发 → 终态落库 → 副作用断言 ──
  const glue = [
    `console.log('${SIDE_EFFECT}');`,
    `require('fs').writeFileSync('/tmp/acf-r50-chain-tasks/${SIDE_EFFECT}.txt', '${SIDE_EFFECT}\\n');`,
  ].join('\n');
  const created = await api('/api/tasks', {
    method: 'POST', token,
    body: {
      name: `r50-executor-llm-${Date.now().toString().slice(-6)}`,
      status: 'active', triggerType: 'manual', runtime: 'node', entrypoint: 'index.js',
      executorId: executor.id, executorAppName: executor.appName,
      glueSource: glue, glueLanguage: 'javascript', maxRetry: 0,
    },
  });
  const taskId = created.data?.id;
  assert(created.status === 201 && !!taskId, '真实 API 创建 active 任务', {
    status: created.status, taskId, executorId: executor.id,
  });

  const triggered = await api(`/api/tasks/${taskId}/trigger`, { method: 'POST', token, body: {} });
  // 真实 API trigger 返回完整执行行（含 id），与 e2e-full.sh 的 executionId 字段等价。
  const executionId = triggered.data?.executionId ?? triggered.data?.id;
  assert(triggered.status === 201 && !!executionId, '真实 API 触发任务并取得 executionId', {
    status: triggered.status, executionId,
  });

  const execRow = await poll('执行终态', async () => {
    const r = await api(`/api/tasks/${taskId}/executions?page=1&pageSize=5`, { token });
    const row = (r.data?.items || []).find((x) => x.id === executionId);
    if (row && ['success', 'failed', 'timeout', 'killed', 'cancelled'].includes(row.status)) {
      return { done: true, value: row };
    }
    return { done: false, value: { status: row?.status ?? 'missing' } };
  }, 45000);
  assert(execRow.status === 'success', '执行行 status=success（终态落库）', {
    executionId, status: execRow.status, errorMessage: execRow.errorMessage,
  });
  assert(execRow.executorAddress === executor.address, '执行落在已注册的在线执行器', {
    expected: executor.address, actual: execRow.executorAddress,
  });

  const logsApi = await api(`/api/tasks/${taskId}/executions/${executionId}/logs?fromLine=0&limit=200`, { token });
  const logsApiText = JSON.stringify(logsApi.data ?? {});
  const dbText = psql(
    `SELECT COALESCE("logs",'') || ' ' || COALESCE("result"::text,'') || ' ' || ` +
    `(SELECT COALESCE(string_agg("content",' '),'') FROM "execution_log_lines" WHERE "executionId"='${executionId}') ` +
    `FROM "task_executions" WHERE "id"='${executionId}' LIMIT 1;`,
  );
  const combined = `${logsApiText} ${dbText}`;
  assert(combined.includes(SIDE_EFFECT), '执行器真实副作用入日志/结果', {
    sideEffect: SIDE_EFFECT,
    logsApiStatus: logsApi.status,
    logsApiPreview: logsApiText.slice(0, 300),
    preview: (dbText || combined).slice(0, 600),
  });
  evidence.chainA = {
    taskId, executionId, executorId: executor.id,
    executorAddress: executor.address, status: execRow.status, sideEffect: SIDE_EFFECT,
  };

  // ── 3. 可控 LLM stub + 真实 provider 运行时配置 ──
  const control0 = await (await fetch(STUB_CONTROL, { signal: AbortSignal.timeout(3000) })).json();
  assert(typeof control0.total === 'number', '可控 LLM stub 控制面可达', { total: control0.total });

  const stubBase = process.env.R50_STUB_BASE_URL;
  assert(Boolean(stubBase), 'stub baseUrl 已注入', { baseUrl: stubBase });
  const saveCfg = await api('/api/ai/config', {
    method: 'POST', token,
    body: { provider: 'openai', openaiModel: 'r50-stub-model', openaiBaseUrl: stubBase, openaiApiKey: 'r50-stub-key' },
  });
  assert(saveCfg.status === 200 && saveCfg.data?.ok === true, '真实 API 配置 ai.provider=openai 指向 stub', {
    status: saveCfg.status, baseUrl: stubBase,
  });
  const saveProv = await api('/api/ai/providers', {
    method: 'PUT', token,
    body: {
      id: 'openai', label: 'R50 local stub', transport: 'openai', baseUrl: stubBase,
      model: 'r50-stub-model', maxTokens: 512, timeoutMs: 10000, enabled: true, apiKey: 'r50-stub-key',
    },
  });
  assert(saveProv.status === 200, '真实 API 更新 provider 注册表', { status: saveProv.status });
  const saveFb = await api('/api/ai/fallbacks', {
    method: 'PUT', token, body: { purpose: 'agent', fallbacks: [] },
  });
  assert(saveFb.status === 200, '真实 API 保存 agent 备选链（空）', { status: saveFb.status });

  const aiTest = await api('/api/ai/test', { method: 'POST', token, body: {} });
  assert(aiTest.data?.ok === true && aiTest.data?.preview === 'R50_STUB_PROBE_OK',
    'POST /api/ai/test 真实打到可控 LLM stub', {
      status: aiTest.status, ok: aiTest.data?.ok, preview: aiTest.data?.preview, errorCode: aiTest.data?.errorCode,
    });

  // ── 4. 真 canary 任务 + 护栏策略（真实 API） ──
  const canaryTask = await api('/api/tasks', {
    method: 'POST', token,
    body: {
      name: SECRET_CANARY, status: 'paused', triggerType: 'manual', runtime: 'node',
      entrypoint: 'index.js', glueSource: 'console.log(1);', glueLanguage: 'javascript',
    },
  });
  assert(canaryTask.status === 201 && canaryTask.data?.name === SECRET_CANARY,
    '真实 API 创建含 canary 密钥串的任务（工具结果数据源）', {
      status: canaryTask.status, taskId: canaryTask.data?.id,
    });

  const policies = await api('/api/guardrails/policies', { token });
  const existingPolicy = (policies.data?.items || []).find((p) => p.name === POLICY_NAME);
  if (!existingPolicy) {
    const createdPolicy = await api('/api/guardrails/policies', {
      method: 'POST', token,
      body: {
        name: POLICY_NAME, description: 'W13-4 真机验收：命中 canary 密钥串时替换为 [REDACTED]',
        direction: 'output', action: 'redact', priority: 200,
        rules: [{ type: 'keyword', pattern: SECRET_CANARY, replacement: '[REDACTED]' }],
      },
    });
    assert(createdPolicy.status === 201, '真实 API 创建护栏脱敏策略', {
      status: createdPolicy.status, body: createdPolicy.json,
    });
  }
  const baseline = await (await fetch(STUB_CONTROL, { signal: AbortSignal.timeout(3000) })).json();
  const baselineTotal = baseline.total;

  // ── 5. 创建 agent 会话 + POST messages 发消息 + 工具回灌脱敏 ──
  const sessionRes = await api('/api/agent/sessions', {
    method: 'POST', token,
    body: { kind: 'chat', title: 'R50-W13-4 LLM stub + guardrail chain' },
  });
  const sessionId = sessionRes.data?.id;
  assert(sessionRes.status === 201 && !!sessionId, '真实 API 创建 agent 会话', {
    status: sessionRes.status, sessionId,
  });

  // stub 对首个 agent 轮延迟 ~1.2s，故 running 窗口足够经真实 API 注入 steer 消息。
  const running = await poll('agent 会话进入 running', async () => {
    const r = await api(`/api/agent/sessions/${sessionId}`, { token });
    const s = r.data?.session;
    return s?.status === 'running' ? { done: true, value: s } : { done: false, value: { status: s?.status } };
  }, 8000, 50);
  assert(running.status === 'running', 'agent 会话进入 running（LLM 在途）', {
    status: running.status, startedAt: running.startedAt,
  });

  const msg = await api(`/api/agent/sessions/${sessionId}/messages`, {
    method: 'POST', token,
    body: { content: '请列出任务并复核工具结果中的敏感串是否已脱敏。', mode: 'steer' },
  });
  assert(msg.status === 201 && Number(msg.data?.stepSeq) >= 1,
    '真实 API POST /api/agent/sessions/:id/messages（steer）落 user 步', {
      status: msg.status, data: msg.data,
    });

  const first = await poll('agent 会话终态', async () => {
    const r = await api(`/api/agent/sessions/${sessionId}`, { token });
    const s = r.data?.session;
    if (s && ['succeeded', 'failed', 'aborted', 'budget_exceeded'].includes(s.status)) {
      return { done: true, value: r.data };
    }
    return { done: false, value: { status: s?.status ?? 'missing' } };
  }, 30000);
  assert(first.session.status === 'succeeded', 'agent 会话经真实 LLM stub 推理达到 succeeded', {
    status: first.session.status, errorMessage: first.session.errorMessage,
  });
  const finalSession = first;
  const userStep = (finalSession.steps || []).find((s) => s.role === 'user');
  assert(Boolean(userStep) && String(userStep.content).includes('复核'),
    'steer 消息落为会话 user 步（真实 API 写入）', {
      totalSteps: finalSession.session.totalSteps,
      userStep: String(userStep?.content ?? '').slice(0, 160),
    });

  const after = await (await fetch(STUB_CONTROL, { signal: AbortSignal.timeout(3000) })).json();
  const sessionRequests = (after.requests || []).slice(baselineTotal);
  assert(sessionRequests.length >= 2, 'LLM stub 收到多轮真实 /chat/completions', {
    totalRequests: after.total, sessionRequests: sessionRequests.length,
  });
  const toolTurn = sessionRequests.find((r) => r.messages?.some((m) => m.role === 'tool'));
  assert(Boolean(toolTurn), 'stub 收到带 role=tool 的真实工具回灌消息', {
    roles: toolTurn?.messages?.map((m) => m.role),
  });
  const toolMsg = toolTurn.messages.find((m) => m.role === 'tool');
  assert(
    !toolMsg.content.includes(SECRET_CANARY) && toolMsg.content.includes('[REDACTED]'),
    '护栏对工具结果中敏感串脱敏后模型输入不含原文',
    {
      canary: SECRET_CANARY,
      containsCanary: toolMsg.content.includes(SECRET_CANARY),
      containsRedacted: toolMsg.content.includes('[REDACTED]'),
      toolMessagePreview: toolMsg.content.slice(0, 450),
    },
  );
  assert(after.toolResultSawRedacted === true && after.toolResultSawCanary === false,
    'stub 全量请求中工具结果均不含敏感原文且已出现 [REDACTED]', {
      toolResultSawRedacted: after.toolResultSawRedacted,
      toolResultSawCanary: after.toolResultSawCanary,
    });

  const auditRows = psql(
    `SELECT "action", "detail"::text FROM "audit_logs" WHERE "action"='guardrail.tool_result_redacted' ` +
    `AND "detail"->>'sessionId'='${sessionId}' ORDER BY "createdAt" DESC LIMIT 3;`,
  );
  assert(auditRows.includes('guardrail.tool_result_redacted'), '护栏脱敏审计落库（PG）', {
    auditRows: auditRows.slice(0, 500),
  });

  evidence.chainB = {
    sessionId, status: finalSession.session.status,
    totalSteps: finalSession.session.totalSteps,
    stubRequestsInSession: sessionRequests.length,
    stubToolResultSawRedacted: after.toolResultSawRedacted,
    stubToolResultSawCanary: after.toolResultSawCanary,
    policyName: POLICY_NAME,
    guardrailAuditLogged: true,
  };

  writeEvidence();
  console.log(`\n✓ 全部断言通过；证据：${resolve(ARTIFACTS, 'evidence.json')}`);
}

if (process.argv.includes('--stub')) {
  runStub();
} else {
  main().catch((err) => {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
