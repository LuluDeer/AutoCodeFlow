// @vitest-environment jsdom
/**
 * UX-06（本轮体验审查）：页面直接渲染后端裸枚举。
 *
 * 具体漏点（同一张表里状态列已走 t() 显示中文，旁边列却是裸 token）：
 *  - ApplicationDetailPage 任务列表「触发方式」列：`<Tag>{r.triggerType}</Tag>`
 *  - ApplicationDetailPage 版本历史「状态」列：`<Tag>{v}</Tag>`
 *  - TaskDetailPage 任务列表「触发方式」列：`{v || '-'}`
 *  - TaskDetailPage 基本信息「触发方式」项：`<Tag>{task.triggerType}</Tag>`
 *
 * 危害：非英语用户在界面上看到 `cron` / `fixed_rate` / `deployed` 这类后端
 * token，中英混排；且各页各写一份内联映射，新增取值必然漏改几处。
 *
 * 修法：收敛到 utils/trigger-label.ts 的唯一事实源，四处分派到它。
 *
 * 反证：把任一处改回裸枚举渲染，对应的源码层断言立即变红。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import zh from '../locales/zh';
import en from '../locales/en';
import {
  triggerLabel,
  releaseStatusLabel,
  TRIGGER_T_KEYS,
  RELEASE_STATUS_T_KEYS,
} from '../utils/trigger-label';
import {
  agentStatusLabel,
  agentKindLabel,
  agentToolStatusLabel,
  agentStepRoleLabel,
  agentToolTierLabel,
  AGENT_STATUS_T_KEYS,
  AGENT_KIND_T_KEYS,
  AGENT_TOOL_STATUS_T_KEYS,
  AGENT_STEP_ROLE_T_KEYS,
  AGENT_TOOL_TIER_T_KEYS,
} from '../utils/agent-label';
import {
  sopStatusLabel,
  sopAssignmentStatusLabel,
  sopClarResolutionLabel,
  sopMediaKindLabel,
  SOP_STATUS_T_KEYS,
  SOP_ASSIGNMENT_STATUS_T_KEYS,
  SOP_CLAR_RESOLUTION_T_KEYS,
  SOP_MEDIA_KIND_T_KEYS,
} from '../utils/sop-label';

const SRC = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf-8');
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** 恒等 t：断言的是「查表命中了哪个 key」，而不是文案本身。 */
const identity = (k: string) => k;

describe('UX-06 纯函数：已知取值查表、未知取值回退原始 token', () => {
  it('四个已知 triggerType 都映射到 i18n key', () => {
    for (const v of ['manual', 'cron', 'fixed_rate', 'dependency']) {
      expect(triggerLabel(v, identity)).toBe(TRIGGER_T_KEYS[v]);
      expect(TRIGGER_T_KEYS[v]).toBeTruthy();
    }
  });

  it('未知 triggerType 回退原始 token（不显示「未知」，保留可诊断信息）', () => {
    expect(triggerLabel('some_new_trigger', identity)).toBe('some_new_trigger');
  });

  it('空值返回空串，交由调用方决定占位符', () => {
    expect(triggerLabel(null, identity)).toBe('');
    expect(triggerLabel(undefined, identity)).toBe('');
    expect(triggerLabel('', identity)).toBe('');
  });

  it('版本状态：已知查表、未知回退', () => {
    expect(releaseStatusLabel('released', identity)).toBe('appDetail.history.status.released');
    expect(releaseStatusLabel('deploying', identity)).toBe('appDetail.history.status.deploying');
    expect(releaseStatusLabel('brand_new_status', identity)).toBe('brand_new_status');
    expect(releaseStatusLabel(null, identity)).toBe('');
  });

  it('每个映射到的 i18n key 在 zh/en 两套词条里都真实存在', () => {
    const zhDict = zh as Record<string, string>;
    const enDict = en as Record<string, string>;
    const keys = [...Object.values(TRIGGER_T_KEYS), ...Object.values(RELEASE_STATUS_T_KEYS)];
    expect(keys.length).toBeGreaterThanOrEqual(11); // 有齿：映射表不能被清空
    for (const k of keys) {
      expect(zhDict[k], `${k} 缺 zh 词条`).toBeTruthy();
      expect(enDict[k], `${k} 缺 en 词条`).toBeTruthy();
    }
  });
});

describe('UX-06 源码层：调用点不得再渲染裸枚举', () => {
  const APP = stripComments(read('pages/ApplicationDetailPage.tsx'));
  // R157：`TaskDetailPage` 的「执行记录」Tab 在 R151 被**外提**到
  // `pages/task-detail/ExecutionsTab.tsx`（该页体量棘轮顶格）⇒ 触发方式列
  // 的那处 `triggerLabel(v, t)` 跟着搬了家。本断言读的是**源码文本**，
  // 所以必须把两处**一起**读 —— **判据强度不变、覆盖面扩大**（照 R139 对
  // `install-wizard-env-vars` 同类外提的处理方式，而不是把断言改弱）。
  const TASK = [
    stripComments(read('pages/TaskDetailPage.tsx')),
    stripComments(read('pages/task-detail/ExecutionsTab.tsx')),
  ].join('\n');
  // P1-17（UX 审计）：执行记录页触发方式列此前 `{v || '-'}` 直接输出后端 token
  // （cron/manual/fixed_rate），是排查失败最常落地的页面。现收敛到同一事实源。
  const EXEC = stripComments(read('pages/ExecutionsPage.tsx'));

  it('ApplicationDetailPage 任务列表触发方式列：不再 <Tag>{r.triggerType}</Tag>', () => {
    expect(APP).not.toMatch(/<Tag>\{r\.triggerType\}<\/Tag>/);
    expect(APP).toContain('triggerLabel(r.triggerType, t)');
  });

  it('ApplicationDetailPage 版本历史状态列：不再直接渲染 {v}', () => {
    expect(APP).toContain('releaseStatusLabel(v, t)');
    // 旧形态是 colorMap 后直接 `>{v}<`，钉住它不回来
    expect(APP).not.toMatch(/\}\[v\] \|\| 'default'\}>\{v\}</);
  });

  it('TaskDetailPage 两处：列表列与基本信息项都走 triggerLabel', () => {
    expect(TASK).not.toMatch(/<Tag>\{task\.triggerType\}<\/Tag>/);
    expect(TASK).toContain('triggerLabel(v, t)');
    expect(TASK).toContain('triggerLabel(task.triggerType, t)');
  });

  it('两页都从 utils/trigger-label 导入（唯一事实源，不再各写内联映射）', () => {
    for (const [name, src] of [
      ['ApplicationDetailPage', APP],
      ['TaskDetailPage', TASK],
    ] as const) {
      expect(src, `${name} 未从 utils/trigger-label 导入`).toContain("from '../utils/trigger-label'");
    }
  });

  it('P1-17 ExecutionsPage 触发方式列走 triggerLabel，不再渲染 {v || \'-\'} 裸枚举', () => {
    expect(EXEC, 'ExecutionsPage 未从 utils/trigger-label 导入').toContain(
      "from '../utils/trigger-label'",
    );
    expect(EXEC).toContain('triggerLabel(v, t)');
    // 旧形态是触发列 `render: (v) => <Text>{v || '-'}</Text>`——钉住它不回来。
    // （该文件内触发列是唯一 `{v || '-'}` 直出处。）
    expect(EXEC).not.toContain("{v || '-'}");
  });
});

describe('UX-06 AgentSessionsPage：会话/工具/步骤枚举收敛到 utils/agent-label', () => {
  // R6-工具列外提：toolColumns 已搬到 pages/agent-sessions/ToolColumns.tsx，
  // 与同文件下方 SopsPage 的 R151 先例同型——按旧路径只读页面会误判“枚举收敛回退”，
  // 因此拼接两文件，断言本身一字不改。
  const AGENT = stripComments(
    read('pages/AgentSessionsPage.tsx') + '\n'
      + read('pages/agent-sessions/SessionDetailDrawer.tsx') + '\n'
      + read('pages/agent-sessions/ToolColumns.tsx') + '\n'
      + read('pages/agent-sessions/SessionColumns.tsx') + '\n'
      + read('pages/agent-sessions/DetailColumns.tsx'),
  );

  it('七个已知会话状态都映射到 i18n key', () => {
    for (const v of [
      'pending',
      'running',
      'waiting_input',
      'succeeded',
      'failed',
      'aborted',
      'budget_exceeded',
    ]) {
      expect(agentStatusLabel(v, identity)).toBe(AGENT_STATUS_T_KEYS[v]);
      expect(AGENT_STATUS_T_KEYS[v]).toBeTruthy();
    }
  });

  it('六个已知会话类型都映射到 i18n key', () => {
    for (const v of ['ops_watch', 'incident', 'sop_authoring', 'sop_review', 'app_scaffold', 'chat']) {
      expect(agentKindLabel(v, identity)).toBe(AGENT_KIND_T_KEYS[v]);
      expect(AGENT_KIND_T_KEYS[v]).toBeTruthy();
    }
  });

  it('工具状态/步骤角色/工具层级：已知查表命中、未知回退原始 token', () => {
    expect(agentToolStatusLabel('denied', identity)).toBe('agents.toolStatus.denied');
    expect(agentToolStatusLabel('circuit_open', identity)).toBe('agents.toolStatus.circuitOpen');
    expect(agentStepRoleLabel('assistant', identity)).toBe('agents.role.assistant');
    expect(agentToolTierLabel('dangerous', identity)).toBe('agents.tier.dangerous');
    expect(agentToolStatusLabel('brand_new_tool_status', identity)).toBe('brand_new_tool_status');
    expect(agentStepRoleLabel('brand_new_role', identity)).toBe('brand_new_role');
    expect(agentToolTierLabel(null, identity)).toBe('');
  });

  it('agent 全部枚举 key 在 zh/en 两套词条里都真实存在（7+6+7+4+3=27 个）', () => {
    const zhDict = zh as Record<string, string>;
    const enDict = en as Record<string, string>;
    const keys = [
      ...Object.values(AGENT_STATUS_T_KEYS),
      ...Object.values(AGENT_KIND_T_KEYS),
      ...Object.values(AGENT_TOOL_STATUS_T_KEYS),
      ...Object.values(AGENT_STEP_ROLE_T_KEYS),
      ...Object.values(AGENT_TOOL_TIER_T_KEYS),
    ];
    expect(keys.length).toBe(27); // 有齿：映射表不能被清空
    for (const k of keys) {
      expect(zhDict[k], `${k} 缺 zh 词条`).toBeTruthy();
      expect(enDict[k], `${k} 缺 en 词条`).toBeTruthy();
    }
  });

  it('状态 Tag 不再裸渲染 {status}/{c.status}，kind 不再裸渲染', () => {
    expect(AGENT, 'AgentSessionsPage 未从 utils/agent-label 导入').toContain(
      "from '../utils/agent-label'",
    );
    expect(AGENT).toContain('agentStatusLabel(status, t)');
    expect(AGENT).not.toMatch(/\{status\}<\/Tag>/);
    expect(AGENT).not.toContain('<Tag>{c.status}</Tag>');
    expect(AGENT).toContain('agentToolStatusLabel(c.status, t)');
    expect(AGENT).not.toContain('<Tag>{detail.kind}</Tag>');
    expect(AGENT).toContain('agentKindLabel(detail.kind, t)');
    // 列表/子会话行的 kind 列与标题兜底也走词表
    expect(AGENT).toContain('agentKindLabel(v, t)');
    expect(AGENT).not.toContain('{s.title ?? s.kind}');
  });

  it('列题不再是原始串（kind/role/tok/ms/tier/args → agents.col.*）', () => {
    expect(AGENT).toContain("t('agents.col.kind')");
    expect(AGENT).toContain("t('agents.col.role')");
    expect(AGENT).toContain("t('agents.col.tok')");
    expect(AGENT).toContain("t('agents.col.latency')");
    expect(AGENT).toContain("t('agents.col.duration')");
    expect(AGENT).toContain("t('agents.col.tier')");
    expect(AGENT).toContain("t('agents.col.args')");
    // 旧形态钉住不回来：列题直接写后端 token/原始缩写
    expect(AGENT).not.toMatch(/title: '(kind|role|tok|ms|tier|args)'/);
  });
});

describe('UX-06 SopsPage：SOP 域枚举收敛到 utils/sop-label', () => {
  // UX-06 落地后澄清处置/附件类型已外提到独立子组件 AssignmentClarificationsList，
  // 按旧路径只读 SopsPage.tsx 会读不到那些调用（R151 同类坑：测试路径过期，功能并未回退）。
  // 读两个文件拼接，断言一字不改。
  const SOPS = stripComments(
    read('pages/SopsPage.tsx') + '\n' + read('pages/sops/SopsPageParts.tsx') + '\n' + read('pages/sops/AssignmentClarificationsList.tsx'),
  );

  it('三个已知 SOP 状态都映射到 i18n key（sop.entity.ts SOP_STATUSES）', () => {
    for (const v of ['draft', 'published', 'deprecated']) {
      expect(sopStatusLabel(v, identity)).toBe(SOP_STATUS_T_KEYS[v]);
      expect(SOP_STATUS_T_KEYS[v]).toBeTruthy();
    }
  });

  it('七个已知工单状态都映射到 i18n key（sop-assignment.entity.ts 状态机）', () => {
    for (const v of [
      'assigned',
      'in_progress',
      'blocked',
      'completed',
      'failed',
      'cancelled',
      'stalled',
    ]) {
      expect(sopAssignmentStatusLabel(v, identity)).toBe(SOP_ASSIGNMENT_STATUS_T_KEYS[v]);
      expect(SOP_ASSIGNMENT_STATUS_T_KEYS[v]).toBeTruthy();
    }
  });

  it('澄清处置/附件类型：已知查表命中、未知回退原始 token、空值回空串', () => {
    expect(sopClarResolutionLabel('answered', identity)).toBe('sops.clarResolution.answered');
    expect(sopClarResolutionLabel('sop_amended', identity)).toBe('sops.clarResolution.sopAmended');
    expect(sopClarResolutionLabel('escalated_to_human', identity)).toBe(
      'sops.clarResolution.escalatedToHuman',
    );
    expect(sopClarResolutionLabel('brand_new_resolution', identity)).toBe('brand_new_resolution');
    expect(sopClarResolutionLabel(null, identity)).toBe('');
    expect(sopMediaKindLabel('video', identity)).toBe('sops.mediaKind.video');
    expect(sopMediaKindLabel('screenshot', identity)).toBe('sops.mediaKind.screenshot');
    expect(sopMediaKindLabel('other', identity)).toBe('sops.mediaKind.other');
    expect(sopMediaKindLabel('brand_new_kind', identity)).toBe('brand_new_kind');
    expect(sopStatusLabel('brand_new_status', identity)).toBe('brand_new_status');
    expect(sopAssignmentStatusLabel(null, identity)).toBe('');
  });

  it('sop 全部枚举 key 在 zh/en 两套词条里都真实存在（3+7+3+3=16 表内 + 1 直接 t 键）', () => {
    const zhDict = zh as Record<string, string>;
    const enDict = en as Record<string, string>;
    const keys = [
      ...Object.values(SOP_STATUS_T_KEYS),
      ...Object.values(SOP_ASSIGNMENT_STATUS_T_KEYS),
      ...Object.values(SOP_CLAR_RESOLUTION_T_KEYS),
      ...Object.values(SOP_MEDIA_KIND_T_KEYS),
    ];
    expect(keys.length).toBe(16); // 有齿：映射表不能被清空
    for (const k of keys) {
      expect(zhDict[k], `${k} 缺 zh 词条`).toBeTruthy();
      expect(enDict[k], `${k} 缺 en 词条`).toBeTruthy();
    }
    // NULL 澄清的前端伪态「待复核」是页面直接 t() 的键（不在表内）——一并钉住
    expect(zhDict['sops.clarResolution.pending'], 'sops.clarResolution.pending 缺 zh 词条').toBeTruthy();
    expect(enDict['sops.clarResolution.pending'], 'sops.clarResolution.pending 缺 en 词条').toBeTruthy();
  });

  it('状态/工单状态 Tag 不再裸渲染，澄清处置与附件类型走词表', () => {
    expect(SOPS, 'SopsPage 未从 utils/sop-label 导入').toContain("utils/sop-label");
    expect(SOPS).toContain('sopStatusLabel(status, t)');
    expect(SOPS).toContain('sopAssignmentStatusLabel(status, t)');
    // 旧形态钉住不回来：两个渲染器直接 `>{status}<` 输出后端 token
    expect(SOPS).not.toMatch(/\{status\}<\/Tag>/);
    // 澄清处置：不再 `?? 'pending'` 裸串兜底（NULL 态走 sops.clarResolution.pending）
    expect(SOPS).not.toContain("c.resolution ?? 'pending'");
    expect(SOPS).toContain('sopClarResolutionLabel(c.resolution, t)');
    expect(SOPS).toContain("t('sops.clarResolution.pending')");
    // 附件类型：不再裸渲染 {ref.kind}
    expect(SOPS).not.toContain('{ref.kind}');
    expect(SOPS).toContain('sopMediaKindLabel(ref.kind, t)');
  });
});
