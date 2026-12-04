/**
 * 状态着色收敛的守卫（dead-code C-12 D2）。
 *
 * ## 为什么需要这个文件
 *
 * 收敛前 7 个命令文件各写一份 `statusColor(s: string)`，同一状态在不同命令里
 * 颜色不同（审计实测：`running` 在 tasks.ts = cyan、approval.ts = green；
 * `stopped` 在 approval.ts = red、apps.ts = gray）。这类漂移**不会让任何测试
 * 变红**——颜色在非 TTY 下被 chalk 关掉，断言输出文本的用例永远看不见它。
 * 所以本文件不测「输出文本」，而是把三件事钉死：
 *
 * 1. **表覆盖完整性**：每个 kind 的每个状态都返回一个 chalk 着色函数（非
 *    undefined），且未知状态回落 gray（含 `constructor` 这类原型链键）；
 * 2. **语义断言**：色板决定（running/active=green、pending/waiting=yellow、
 *    success/succeeded=cyan、failed/error/timeout=red、stopped/cancelled/offline
 *    =gray、approval.rejected=red）逐条落成断言 —— 谁把 `running` 改回 cyan，
 *    这里立刻红；
 * 3. **源码级断言**：7 个命令文件不再有本地实现 / 本地 chalk 颜色常量，调用点
 *    一律 `statusColor('<kind>', x)(x)` 且 kind 是字面量（不会退回「各命令自己
 *    map」）。
 *
 * ## 表里的状态集从哪来（不是从旧 switch 反推）
 *
 * 来源是后端枚举（见 ui.ts 的 STATUS_COLORS 头注给出的文件路径）：
 * TaskStatus / ExecutionStatus / DeploymentStatus / DeploymentApprovalStatus /
 * ApplicationStatus / application_versions.status / ExecutorStatus /
 * AGENT_SESSION_STATUSES / SOP_STATUSES。后端扩值时本文件先红：先定色，再改表
 * ——这是有意的摩擦。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import chalk from 'chalk';
import { STATUS_COLORS, statusColor, type StatusKind } from '../ui.js';

/**
 * 每个 kind 的**完整**状态集（对照后端枚举，逐条列出；改后端枚举必须改这里）。
 *
 * 注意 `error`：历史上部署/应用行出现过 `error`（旧 switch 判 red），保留为
 * 防御值，不从表里删——删了它，服务端真的回 `error` 时会静默变 gray。
 */
const DOMAIN_STATUSES: Readonly<Record<StatusKind, readonly string[]>> = {
  task: ['active', 'deleted', 'paused'],
  execution: [
    'cancelled',
    'failed',
    'killed',
    'pending',
    'running',
    'success',
    'timeout',
    'waiting',
  ],
  deployment: ['deploying', 'error', 'failed', 'pending', 'running', 'stopped', 'upgrading'],
  approval: ['approved', 'cancelled', 'pending_approval', 'rejected'],
  application: ['active', 'deploying', 'error', 'failed'],
  release: [
    'deploying',
    'error',
    'failed',
    'pending',
    'released',
    'running',
    'stopped',
    'upgrading',
  ],
  executor: ['offline', 'online'],
  agent_session: [
    'aborted',
    'budget_exceeded',
    'failed',
    'pending',
    'running',
    'succeeded',
    'waiting_input',
  ],
  sop: ['deprecated', 'draft', 'published'],
};

/** 7 个命令文件——收敛前各有一份 `statusColor(s)` + 自己的 chalk 分支。 */
const COMMAND_FILES = [
  'tasks',
  'approval',
  'apps',
  'deploy',
  'executors',
  'agent',
  'sop',
] as const;

const commandSource = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../commands/${name}.ts`, import.meta.url)), 'utf8');

describe('statusColor 表（单一事实源）', () => {
  it('a) 覆盖完整性：每个 kind 的每个状态都返回一个 chalk 着色函数，且与表里那一项同一引用', () => {
    for (const [kind, table] of Object.entries(STATUS_COLORS)) {
      const statuses = Object.keys(table);
      // 空 kind = 死表项（一个状态都没有的 kind 没有任何意义）。
      expect(statuses.length, `kind "${kind}" 的表为空`).toBeGreaterThan(0);
      for (const status of statuses) {
        const color = statusColor(kind as StatusKind, status);
        // 非 undefined，且是可直接调用的 chalk 函数（旧实现返回 string，调用即抛）。
        expect(typeof color, `${kind}.${status} 没有颜色函数`).toBe('function');
        // 同一个函数引用：解析走表，而不是绕过表另建一份映射。
        expect(color, `${kind}.${status} 未取自 STATUS_COLORS`).toBe(
          (table as Record<string, unknown>)[status],
        );
        // 应用一次必须得到字符串原文（只上色，不改文本）。
        expect(color(status)).toContain(status);
      }
    }
  });

  it('a) 对照表：每个 kind 的状态集与后端枚举逐条一致（后端扩值先红，先定色再改表）', () => {
    expect(Object.keys(STATUS_COLORS).sort()).toEqual(Object.keys(DOMAIN_STATUSES).sort());
    for (const [kind, expected] of Object.entries(DOMAIN_STATUSES)) {
      expect(
        Object.keys(STATUS_COLORS[kind as StatusKind]).sort(),
        `kind "${kind}" 的状态集与后端枚举不一致`,
      ).toEqual([...expected].sort());
    }
  });

  it('a) 未知状态回落 gray，且原型链键不会被穿透成颜色', () => {
    expect(statusColor('execution', 'no-such-status')).toBe(chalk.gray);
    expect(statusColor('execution', '')).toBe(chalk.gray);
    // `in` 判断会在这里命中 Object.prototype.constructor ⇒ 返回函数而非 gray。
    expect(statusColor('execution', 'constructor')).toBe(chalk.gray);
    expect(statusColor('execution', 'toString')).toBe(chalk.gray);
    // 大小写不做归一：后端枚举全小写，`Running` 属未知值。
    expect(statusColor('execution', 'Running')).toBe(chalk.gray);
  });

  it('b) 语义：running / active ⇒ green（「健康在跑」）', () => {
    expect(statusColor('execution', 'running')).toBe(chalk.green);
    expect(statusColor('deployment', 'running')).toBe(chalk.green);
    expect(statusColor('agent_session', 'running')).toBe(chalk.green);
    expect(statusColor('release', 'running')).toBe(chalk.green);
    expect(statusColor('task', 'active')).toBe(chalk.green);
    expect(statusColor('application', 'active')).toBe(chalk.green);
    expect(statusColor('executor', 'online')).toBe(chalk.green);
    expect(statusColor('approval', 'approved')).toBe(chalk.green);
  });

  it('b) 语义：pending / waiting / waiting_input ⇒ yellow（「在等」）', () => {
    expect(statusColor('execution', 'pending')).toBe(chalk.yellow);
    expect(statusColor('execution', 'waiting')).toBe(chalk.yellow);
    expect(statusColor('deployment', 'pending')).toBe(chalk.yellow);
    expect(statusColor('agent_session', 'waiting_input')).toBe(chalk.yellow);
    expect(statusColor('approval', 'pending_approval')).toBe(chalk.yellow);
    expect(statusColor('task', 'paused')).toBe(chalk.yellow);
    expect(statusColor('sop', 'draft')).toBe(chalk.yellow);
  });

  it('b) 语义：success / succeeded / released ⇒ cyan（完成 ≠ 在跑，两者必须可分）', () => {
    expect(statusColor('execution', 'success')).toBe(chalk.cyan);
    expect(statusColor('agent_session', 'succeeded')).toBe(chalk.cyan);
    expect(statusColor('release', 'released')).toBe(chalk.cyan);
    // 反证：完成色与运行色必须是两个颜色，否则这次收敛就丢了「在跑 vs 跑完」。
    expect(statusColor('execution', 'success')).not.toBe(statusColor('execution', 'running'));
  });

  it('b) 语义：failed / error / timeout ⇒ red', () => {
    expect(statusColor('execution', 'failed')).toBe(chalk.red);
    expect(statusColor('execution', 'timeout')).toBe(chalk.red);
    expect(statusColor('deployment', 'failed')).toBe(chalk.red);
    expect(statusColor('deployment', 'error')).toBe(chalk.red);
    expect(statusColor('application', 'failed')).toBe(chalk.red);
    expect(statusColor('release', 'failed')).toBe(chalk.red);
    expect(statusColor('agent_session', 'failed')).toBe(chalk.red);
    expect(statusColor('agent_session', 'budget_exceeded')).toBe(chalk.red);
    expect(statusColor('sop', 'deprecated')).toBe(chalk.red);
  });

  it('b) 语义：stopped / cancelled / killed / aborted / offline ⇒ gray（人停的 ≠ 炸了）', () => {
    expect(statusColor('deployment', 'stopped')).toBe(chalk.gray);
    expect(statusColor('release', 'stopped')).toBe(chalk.gray);
    expect(statusColor('execution', 'cancelled')).toBe(chalk.gray);
    expect(statusColor('execution', 'killed')).toBe(chalk.gray);
    expect(statusColor('agent_session', 'aborted')).toBe(chalk.gray);
    expect(statusColor('executor', 'offline')).toBe(chalk.gray);
    expect(statusColor('task', 'deleted')).toBe(chalk.gray);
    expect(statusColor('approval', 'cancelled')).toBe(chalk.gray);
  });

  it('b) 语义：逐 kind 覆写不丢语义 —— approval.rejected=red（被否）而 cancel=gray（自己撤的）', () => {
    expect(statusColor('approval', 'rejected')).toBe(chalk.red);
    expect(statusColor('approval', 'rejected')).not.toBe(statusColor('approval', 'cancelled'));
    // deploying/upgrading 保留 cyan：既不是「排队等」也不是「健康在跑」。
    expect(statusColor('deployment', 'deploying')).toBe(chalk.cyan);
    expect(statusColor('deployment', 'upgrading')).toBe(chalk.cyan);
  });

  it('b) 反证锁：running 不得是 cyan（改回 cyan ⇒ 本文件红）', () => {
    // 这正是 C-12 D2 审计里 tasks.ts 的旧实现：`if (s === 'running') return chalk.cyan(s)`。
    // 一旦有人把表里的 running 改回 cyan，这条断言立刻失败，且上面 b) 的第一条同时红。
    for (const kind of ['execution', 'deployment', 'release', 'agent_session'] as const) {
      expect(statusColor(kind, 'running'), `${kind}.running 被改回了 cyan`).not.toBe(chalk.cyan);
    }
    // 前提校验：green 与 cyan 确实是两个不同的 chalk 函数（否则上面的反证无意义）。
    expect(chalk.green).not.toBe(chalk.cyan);
  });
});

describe('7 个命令文件已无本地着色实现（源码级）', () => {
  it('c) 不再各自定义 statusColor / 本地 chalk 状态常量', () => {
    for (const name of COMMAND_FILES) {
      const src = commandSource(name);
      // 旧实现的三种落地形态：function 声明、const 箭头、以及 export。
      expect(src, `${name}.ts 仍有本地 statusColor 定义`).not.toMatch(
        /(?:function|const|let|var)\s+statusColor\b/,
      );
      expect(src, `${name}.ts 仍导出本地 statusColor`).not.toMatch(/export\s+.*statusColor/);
      // 旧实现的特征：把裸状态变量直接喂给 chalk（`return chalk.red(s)`，
      // s 恒为 status 形参）。这类行是「各命令自己 map」的指纹。
      expect(src, `${name}.ts 仍有本地 status→chalk 映射`).not.toMatch(
        /chalk\.(?:red|green|cyan|yellow|gray)\(\s*(?:s|status)\s*\)/,
      );
      // 旧条件分支指纹：`if (s === 'running') return chalk...`
      expect(src, `${name}.ts 仍有本地状态 switch`).not.toMatch(
        /if\s*\(\s*(?:s|status)\s*===\s*'[a-z_]+'\s*\)\s*return\s+chalk/,
      );
    }
  });

  it('c) 从 ui.js 引入 statusColor，且每个调用点都带 kind 字面量并已应用', () => {
    for (const name of COMMAND_FILES) {
      const src = commandSource(name);
      expect(src, `${name}.ts 没有从 ../ui.js 引入 statusColor`).toMatch(
        /import\s*\{[^}]*\bstatusColor\b[^}]*\}\s*from\s*'\.\.\/ui\.js'/,
      );
      const callLines = src
        .split('\n')
        .map((line, i) => ({ line, no: i + 1 }))
        .filter(({ line }) => line.includes('statusColor('));
      expect(callLines.length, `${name}.ts 没有调用 statusColor`).toBeGreaterThan(0);
      for (const { line, no } of callLines) {
        // `statusColor('<kind>', x)(x)`：kind 是字面量（不是变量，不会退回各命令
        // 自算），且返回值被立即调用（漏掉第二次调用会把函数本身打进表格）。
        expect(line, `${name}.ts:${no} 调用形态不对：${line.trim()}`).toMatch(
          /statusColor\('[a-z_]+', [^;]+\)\(\S/,
        );
      }
    }
  });

  it('c) 7 个文件各自消费的 kind 与渲染域一致（tasks 两个域、apps 三个域）', () => {
    const kindsIn = (name: string): string[] =>
      [...commandSource(name).matchAll(/statusColor\('([a-z_]+)'/g)].map((m) => m[1]);
    expect([...new Set(kindsIn('tasks'))].sort()).toEqual(['execution', 'task']);
    expect([...new Set(kindsIn('apps'))].sort()).toEqual(['application', 'deployment', 'release']);
    expect([...new Set(kindsIn('approval'))].sort()).toEqual(['approval', 'deployment']);
    expect([...new Set(kindsIn('deploy'))]).toEqual(['deployment']);
    expect([...new Set(kindsIn('executors'))]).toEqual(['executor']);
    expect([...new Set(kindsIn('agent'))]).toEqual(['agent_session']);
    expect([...new Set(kindsIn('sop'))]).toEqual(['sop']);
    // 所有 kind 都必须在表里（拼错 kind ⇒ 运行期 undefined，表里查不到就测出来）。
    for (const name of COMMAND_FILES) {
      for (const kind of kindsIn(name)) {
        expect(Object.keys(STATUS_COLORS), `${name}.ts 用了不存在的 kind "${kind}"`).toContain(kind);
      }
    }
  });
});
