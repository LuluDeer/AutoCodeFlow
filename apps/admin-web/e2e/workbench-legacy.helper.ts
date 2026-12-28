/**
 * 工作台 e2e 公共入口（2026-12-01 单流程收口）。
 *
 * LegacyFlow 已于 2026-12-01 下线（审计 A-1 删除
 * apps/admin-web/src/pages/workbench/LegacyFlow.tsx，零生产引用）。随之消失的
 * 一切 DOM 钩子都不在本文件里再出现：
 *   · legacy 折叠开关、goal 占位符输入框、执行频率下拉、「预览方案」「确认方案」；
 *   · workbench-commit-success / workbench-approval-key / workbench-run-draft /
 *     workbench-session-panel / workbench-session-id —— 后四个的**组件**
 *     （WorkbenchSessionPanel / WorkbenchSessionAction / WorkbenchSubmitSection）
 *     仍留在仓库里供单测直接渲染，但 WorkbenchPage 已不再渲染它们。
 *
 * 现行唯一主路径（src/pages/WorkbenchPage.tsx handleSend）：
 *   Composer(data-testid="workbench-composer-input") 填入 goal
 *     → 发送(data-testid="workbench-send")
 *     → POST /api/workbench/chat-sessions
 *     → persistSessionId() 把会话号写进 URL ?session= 与 localStorage("workbench.sessionId")；
 *   会话态主栏出现 data-testid="workbench-center-timeline" 与 "workbench-timeline"；
 *   产物 / 审批摘要只在检查面板（"workbench-inspector" → "workbench-artifact" 等）。
 *
 * 本轮（B-10）后 openLegacyFlow 仅为兼容既有 import 保留：不再展开任何折叠区，
 * 语义收敛为「等新工作台就绪」（waitForWorkbench）。新代码请直接用语义化名字。
 *
 * 对应单测 helper：apps/admin-web/src/__tests__/workbench-legacy-helper.tsx
 * （只是 MemoryRouter 包裹渲染，不驱动任何 legacy 控件）。
 */
import { expect, type Page } from '@playwright/test';

/** 会话号格式与 src/hooks/useWorkbenchSession.ts 的 isSessionId 同口径。 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** 等新工作台就绪：页面画布 + Composer 都在（不含任何 legacy 折叠区）。 */
export async function waitForWorkbench(page: Page, timeout = 30_000): Promise<void> {
  await expect(page.getByTestId('workbench-page'), 'workbench page must be visible').toBeVisible({ timeout });
  await expect(page.getByTestId('workbench-composer-input'), 'workbench composer must be visible').toBeVisible({ timeout });
}

/**
 * 兼容别名（既有调用点 `import { openLegacyFlow }`）——语义已收敛为 waitForWorkbench。
 *
 * LegacyFlow 已于 2026-12-01 下线，本函数仅保留导出以兼容既有调用点，
 * 不再展开任何折叠区：它只等 data-testid="workbench-page"（及 Composer）可见。
 *
 * 幂等：不点击、不切换、不展开任何区域，因此每次 goto / reload 之后重复调用都安全。
 */
export const openLegacyFlow = waitForWorkbench;

/** 宽屏空态直接显示频率，其余布局在更多选项里；只允许一个入口。 */
export async function selectWorkbenchCadence(page: Page, label: string): Promise<void> {
  const cadence = page.getByRole('combobox', { name: '执行频率' });
  if (!(await cadence.isVisible())) await page.getByTestId('workbench-composer-more').click();
  await expect(cadence).toHaveCount(1);
  const trigger = page.getByTestId('workbench-cadence');
  await trigger.click();
  const option = page.getByRole('option', { name: label, exact: true });
  await expect(option).toBeVisible();
  await option.click();
  await expect(trigger).toHaveText(label);
  await trigger.click();
  await expect(option).toHaveAttribute('aria-selected', 'true');
  await cadence.press('Escape');
  await expect(cadence).toHaveAttribute('aria-expanded', 'false');
}

/** 等检查面板可见：宽屏是常驻第三栏，中窄屏只在抽屉里，故缺席时先点顶栏开关。 */
export async function waitForWorkbenchInspector(page: Page, timeout = 30_000): Promise<void> {
  const inspector = page.getByTestId('workbench-inspector');
  if (await inspector.isVisible().catch(() => false)) return;
  await page.getByTestId('workbench-inspector-toggle').click();
  await expect(inspector, 'workbench inspector must be visible').toBeVisible({ timeout });
}

/** 会话态主栏就绪（存在即表示已离开空态 hero）。 */
export async function waitForWorkbenchSession(page: Page, timeout = 30_000): Promise<void> {
  await expect(page.getByTestId('workbench-center-timeline'), 'session center timeline must be visible')
    .toBeVisible({ timeout });
}

/**
 * 从浏览器运行时读会话号：URL `?session=` 优先、localStorage 兜底
 * （与 hooks/useWorkbenchSession.ts 的 readSessionId 同序），不合法则 null。
 */
export async function readWorkbenchSessionId(page: Page): Promise<string | null> {
  const raw = await page.evaluate(() => {
    const fromUrl = new URL(window.location.href).searchParams.get('session');
    let fromStore: string | null;
    try {
      fromStore = window.localStorage.getItem('workbench.sessionId');
    } catch {
      fromStore = null;
    }
    return fromUrl || fromStore || null;
  }).catch(() => null);
  return raw && SESSION_ID_PATTERN.test(raw) ? raw : null;
}

export interface StartedWorkbenchSession {
  /** 真实会话号：从运行时 URL/localStorage 读出，不猜、不造。 */
  sessionId: string;
  /**
   * 单流程已无「方案卡 → 确认方案」入口，POST /api/workbench/chat-sessions 也不产
   * sopId（scope 为空），因此恒为 null。调用方必须按 null 处理，不得伪造。
   */
  sopId: string | null;
}

/**
 * 现行主路径：Composer 填 goal → 发送 → 等会话建立，返回真实 sessionId。
 *
 * 判定「新会话」用发送前的基线会话号做差集，避免命中 localStorage 里的历史会话。
 */
export async function sendWorkbenchGoal(
  page: Page,
  goal: string,
  timeout = 30_000,
): Promise<StartedWorkbenchSession> {
  await waitForWorkbench(page, timeout);
  const baseline = await readWorkbenchSessionId(page);

  const input = page.getByTestId('workbench-composer-input');
  await input.fill(goal);
  const send = page.getByTestId('workbench-send');
  await expect(send, 'composer send must be enabled after typing a goal').toBeEnabled({ timeout });
  await send.click();

  const handle = await page.waitForFunction(
    ({ pattern, previous }) => {
      const re = new RegExp(pattern);
      const fromUrl = new URL(window.location.href).searchParams.get('session');
      let fromStore: string | null;
      try {
        fromStore = window.localStorage.getItem('workbench.sessionId');
      } catch {
        fromStore = null;
      }
      const id = fromUrl || fromStore;
      return id && id !== previous && re.test(id) ? id : null;
    },
    { pattern: SESSION_ID_PATTERN.source, previous: baseline },
    { timeout },
  );
  const sessionId = String(await handle.jsonValue());

  await waitForWorkbenchSession(page, timeout);
  return { sessionId, sopId: null };
}
