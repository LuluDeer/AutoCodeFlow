// MCP stdio handshake probe: initialize + tools/list, count and sanity-check tools.
//
// Usage:
//   node scripts/mcp-tools-probe.cjs [--check] [path-to-mcp-dist-index.js]
//
//   (no flags)  print a full report (tool count, annotation/enum coverage, names)
//   --check     guard mode: assert the audited invariants and exit non-zero on
//               any drift (used by CI). See docs/MCP-AGENT-UX-AUDIT-2026-10-08.md.
//
// Flags are stripped from argv before resolving the optional server path, so
// `--check` is never mistaken for the entry file.
const { spawn } = require('node:child_process');
const path = require('node:path');

const args = process.argv.slice(2);
const CHECK_MODE = args.includes('--check');
const SELFTEST = args.includes('--selftest');
const positional = args.filter((a) => !a.startsWith('--'));
const serverEntry =
  positional[0] || path.resolve(__dirname, '../packages/mcp-server/dist/index.js');

/**
 * 构建产物缺失的前置检查。
 *
 * `--check` 驱动的是**真实** `dist/index.js`（stdio 握手 initialize + tools/list），
 * 而 `dist/` 是 gitignored 的构建产物——本地 fresh clone 必然没有它。旧行为是
 * 直接 spawn，子进程以 `MODULE_NOT_FOUND` 崩掉，探针只看到 `timeout waiting for
 * initialize`，于是失败信息指向"握手超时"这个**错误的方向**（真实原因是"没 build"）。
 *
 * 这里在 spawn **之前**判一次存在性，给出可复跑的处置命令；退出码仍是 1
 * （缺产物 = 守卫无法判定，绝不静默跳过——那是把闸关掉换绿）。
 */
if (!require('node:fs').existsSync(serverEntry)) {
  console.error(
    `PROBE FAILED: MCP server 构建产物不存在：${serverEntry}\n` +
      `  这是「需要先 build」，不是「路径解析坏了」——dist/ 是 gitignored 产物。\n` +
      `  处置：cd packages/mcp-server && npm run build   # 然后重跑本命令\n` +
      `  CI 侧同款前置：.github/workflows/ci.yml 的 mcp-server-test job 在探针之前跑 npm run build。`,
  );
  process.exit(1);
}

/**
 * 规则（6）：**required** 参数必须有非空 description。
 *
 * 抽成纯函数是为了让它能被 --selftest 喂夹具——守卫本身也要有牙：把规则写成
 * "读 tool.inputSchema.required"，一旦哪天 MCP SDK 改了字段名（或有人把 required
 * 拼成 require），这里会读空数组然后**永远绿**。selftest 就是钉这个的。
 */
function findRequiredParamsWithoutDescription(tools) {
  const out = [];
  for (const t of tools) {
    const props = (t.inputSchema && t.inputSchema.properties) || {};
    for (const key of (t.inputSchema && t.inputSchema.required) || []) {
      const d = props[key] && props[key].description;
      if (!d || !String(d).trim()) out.push(`${t.name}.${key}`);
    }
  }
  return out;
}

/** 规则（6）的自检：正例不报、反例必报、畸形 schema 不炸。 */
function runSelftest() {
  const cases = [
    {
      name: '有描述 → 不报',
      tools: [{ name: 'a', inputSchema: { type: 'object', properties: { x: { description: 'ok' } }, required: ['x'] } }],
      expect: [],
    },
    {
      name: '缺 description 字段 → 必报',
      tools: [{ name: 'a', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }],
      expect: ['a.x'],
    },
    {
      name: '空串 / 纯空白 → 必报（"" 不是描述）',
      tools: [{ name: 'a', inputSchema: { type: 'object', properties: { x: { description: '   ' } }, required: ['x'] } }],
      expect: ['a.x'],
    },
    {
      name: '可选参数缺描述 → 不报（只约束 required）',
      tools: [{ name: 'a', inputSchema: { type: 'object', properties: { y: {} }, required: [] } }],
      expect: [],
    },
    {
      name: 'required 指向不存在的 property → 必报',
      tools: [{ name: 'a', inputSchema: { type: 'object', properties: {}, required: ['z'] } }],
      expect: ['a.z'],
    },
    { name: '缺 inputSchema → 不炸、不报', tools: [{ name: 'a' }], expect: [] },
  ];
  let bad = 0;
  for (const c of cases) {
    const got = findRequiredParamsWithoutDescription(c.tools);
    const ok = JSON.stringify(got) === JSON.stringify(c.expect);
    console.log(`${ok ? '✅' : '❌'} ${c.name}${ok ? '' : ` → got ${JSON.stringify(got)} want ${JSON.stringify(c.expect)}`}`);
    if (!ok) bad++;
  }
  console.log(bad ? `\nselftest FAILED (${bad} 条)` : '\nselftest OK');
  process.exit(bad ? 1 : 0);
}

if (SELFTEST) runSelftest();

const child = spawn(process.execPath, [serverEntry], {
  env: {
    ...process.env,
    AUTOCODEFLOW_API_URL: 'http://127.0.0.1:9',
    AUTOCODEFLOW_API_TOKEN: 'probe-token',
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buf = '';
let stderr = '';
const replies = new Map();
let nextId = 1;

function send(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve, reject) => {
    replies.set(id, { resolve, reject });
    setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 15000);
  });
}

child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id && replies.has(msg.id)) {
      const { resolve, reject } = replies.get(msg.id);
      replies.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});
child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });

(async () => {
  try {
    const init = await send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'probe', version: '1.0.0' },
    });
    console.log('serverInfo:', JSON.stringify(init.serverInfo));

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const listed = await send('tools/list', {});
    const tools = listed.tools || [];
    console.log('TOOL COUNT:', tools.length);

    // sanity: every tool must have a name, description, and inputSchema
    const noDesc = tools.filter((t) => !t.description).map((t) => t.name);
    const noSchema = tools.filter((t) => !t.inputSchema).map((t) => t.name);
    const noOutputSchema = tools.filter((t) => !t.outputSchema).map((t) => t.name);
    const noAnnotations = tools.filter((t) => !t.annotations).map((t) => t.name);

    console.log('missing description:', noDesc.length ? noDesc.join(', ') : '(none)');
    console.log('missing inputSchema:', noSchema.length ? noSchema.join(', ') : '(none)');
    console.log('WITH outputSchema:', tools.length - noOutputSchema.length, '/', tools.length);
    console.log('WITH annotations :', tools.length - noAnnotations.length, '/', tools.length);

    // required-param count per tool (agent-facing strictness)
    let totalRequired = 0;
    const requiredByTool = {};
    for (const t of tools) {
      const req = (t.inputSchema && t.inputSchema.required) || [];
      requiredByTool[t.name] = req.length;
      totalRequired += req.length;
    }
    const zeroArg = tools.filter((t) => (requiredByTool[t.name] || 0) === 0).map((t) => t.name);
    console.log('required-param total:', totalRequired);
    console.log('tools with 0 required params:', zeroArg.length);

    // enum coverage across all schemas (property-level)
    let enumProps = 0, stringProps = 0;
    const enumSamples = [];
    const walk = (node, tool) => {
      if (!node || typeof node !== 'object') return;
      if (node.enum) { enumProps++; enumSamples.push(`${tool}`); }
      if (node.type === 'string' && !node.enum) stringProps++;
      for (const v of Object.values(node)) walk(v, tool);
    };
    for (const t of tools) walk(t.inputSchema, t.name);
    console.log('schema props with enum:', enumProps, '| plain string props:', stringProps);
    console.log('enum-bearing prop samples:', [...new Set(enumSamples)].join(', ') || '(none)');

    // ---------------------------------------------------------------------
    // --check: guard mode (CI). Asserts the invariants that
    // docs/archive/audits/mcp-agent-ux-audit-2026-10-08.md established, so a future edit
    // cannot silently drop annotation coverage or re-prose the runMode enum.
    // ---------------------------------------------------------------------
    if (CHECK_MODE) {
      const failures = [];
      const byName = new Map(tools.map((t) => [t.name, t]));

      // 57 → 63（新增 6 个高杠杆工具：create_task/delete_task/list_artifacts/
      // send_agent_message/cancel_agent_session/decide_agent_approval）；
      // 63 → 67（数字员工组 employee_list/employee_chat_start/
      // employee_sessions/employee_task_board）；
      // 67 → 76（企业运维工具组 enterprise.ts 9 个工具）；
      // 76 → 80（Wave 48 只读诊断与对比工具组 wave48-diagnostics.ts 4 个工具：
      // compare_task_executions/get_ops_briefing/preflight_employee/diff_sop_versions）；
      // 80 → 84（治理与诊断工具组 governance.ts 4 个只读工具：
      // explain_policy/simulate_change_impact/check_maintenance_windows/get_delivery_diagnostics）；
      // 84 → 88（Wave 55 企业巡检与晋升工具组 wave55-enterprise.ts 4 个只读工具：
      // run_control_plane_doctor/preview_doctor_fix/preview_env_promotion/list_orchestration_blueprints）；
      // 88 → 92（Wave 56 企业安全、错峰治理、能力权限面与 BM25 工具组 wave56-enterprise.ts 4 个只读工具：
      // classify_shell_readonly/inspect_cron_fleet_clashes/inspect_capability_surface/search_mcp_tools_bm25）；
      // 92 → 96（Wave 57 企业依赖拓扑、能力矩阵、沙箱预检与故障演练工具组 wave57-enterprise.ts 4 个只读工具：
      // get_dependency_dag_graph/get_employee_skill_matrix/preflight_tool_call_sandbox/simulate_llm_failover_chaos）；
      // 96 → 100（Wave 58 虚拟 MCP Hub、圆桌会议、知识库索引健康与流量隔离通道工具组 wave58-enterprise.ts 4 个只读工具：
      // list_mcp_hub_profiles/list_employee_roundtables/get_kb_index_health/get_traffic_lanes_status，达成 100 工具里程碑）。
      const EXPECTED_TOOLS = 100;
      if (tools.length !== EXPECTED_TOOLS) {
        failures.push(
          `tool count is ${tools.length}, expected ${EXPECTED_TOOLS} — if you added/removed a tool, ` +
            `update this constant AND its annotations/tests deliberately`,
        );
      }

      // (2) every tool must carry annotations (readOnly and/or destructive).
      const noAnn = tools.filter((t) => !t.annotations).map((t) => t.name);
      if (noAnn.length) failures.push(`tools without annotations: ${noAnn.join(', ')}`);

      // (3) the destructive set must stay explicitly flagged.
      for (const n of [
        'delete_application', 'kill_execution', 'stop_deployment',
        'reject_deployment', 'rollback_task_version',
        'deploy_application', 'deploy_app',
        'delete_mutex_group',
      ]) {
        const t = byName.get(n);
        if (!t) { failures.push(`expected tool missing: ${n}`); continue; }
        if (t.annotations?.destructiveHint !== true) {
          failures.push(`${n} must declare destructiveHint:true`);
        }
        if (t.annotations?.readOnlyHint === true) {
          failures.push(`${n} must not be readOnlyHint:true`);
        }
      }

      // (4) read-only list/get tools must be flagged readOnlyHint:true.
      for (const n of ['list_tasks', 'get_task', 'list_executors', 'list_projects', 'list_mutex_groups']) {
        if (byName.get(n)?.annotations?.readOnlyHint !== true) {
          failures.push(`${n} must declare readOnlyHint:true`);
        }
      }

      // (5) deploy runMode must remain a real enum (P0 regression lock).
      for (const n of ['deploy_application', 'deploy_app']) {
        const schema = byName.get(n)?.inputSchema ?? {};
        const props = schema.properties ?? {};
        const runMode = props.runMode ?? {};
        const vals = runMode.enum ?? [];
        if (vals.join(',') !== 'once,daemon,scheduled') {
          failures.push(
            `${n}.runMode must be an enum [once,daemon,scheduled] (got: ${JSON.stringify(runMode)})`,
          );
        }
      }

      // (6) every **required** param must carry a description.
      //
      // 由来：本轮审计（2026-10-27）复核这道门时发现，它此前只校验「工具级描述非空 /
      // annotations 齐全 / runMode 是 enum」——**参数级**描述完全没被约束。而 LLM 选
      // 参数靠的就是 property description：一个 required 参数没有描述，模型只能靠名字
      // 猜（比如 `scope`、`mode`、`strategy` 这类多义词），错误调用随后被当成
      // "工具不好用"。现状实测 0 违规（52 个 required 参数、163 个 property 全部有描述），
      // 所以这条是**防退化**而不是补债：谁新增一个没描述的必填参数，CI 立刻红。
      // 只约束 required——可选参数允许省略描述（避免为了过门而写"可选"这类废话）。
      const missingRequiredDesc = findRequiredParamsWithoutDescription(tools);
      if (missingRequiredDesc.length) {
        failures.push(
          `required params without description: ${missingRequiredDesc.join(', ')}`,
        );
      }

      if (failures.length) {
        console.error('\nMCP tool-surface guard FAILED:');
        for (const f of failures) console.error('  ✘ ' + f);
        child.kill();
        process.exit(1);
      }
      console.log(`\nMCP tool-surface guard OK: ${EXPECTED_TOOLS} tools, annotations complete, runMode enums intact.`);
    }

    // names list — report mode only (the guard's output should stay short/parsable)
    if (!CHECK_MODE) {
      console.log('\n--- TOOL NAMES ---');
      console.log(tools.map((t) => t.name).sort().join('\n'));
    }

    child.kill();
    process.exit(0);
  } catch (e) {
    console.error('PROBE FAILED:', e.message);
    if (stderr) console.error('server stderr:', stderr.slice(0, 2000));
    child.kill();
    process.exit(1);
  }
})();