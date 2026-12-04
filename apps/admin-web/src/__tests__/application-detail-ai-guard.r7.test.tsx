// @vitest-environment jsdom
/**
 * R7 / task-32：AI 子域提级后的**序号守卫 + 复位**（页面级 hook `useAppHealthAnalysis`）。
 *
 * ## 与 R5 用例的分工（不重复、不替代）
 *
 * `app-detail-ai-report-reset.r5.test.tsx` 钉的是**渲染契约**（`<AiAnalysisTab key={app.id}>`
 * + 换应用后 A 的结论不出现）。它证不了守卫本身：那条用例里的「A 的迟到不覆盖 B」
 * 之所以绿，是因为 `PageSkeleton` 门把整棵 Tab 子树卸载了——把守卫删掉它**依然绿**。
 * 本文件直接对 hook 编排时序（`deferred` 精确控制落地顺序），删守卫立即红。
 *
 * ## 判据
 *
 *  ① A 的分析悬而未决 → 切到 B → B 落地 → **A 才落地** ⇒ 视图必须是 B；
 *  ② 同形态但 A 是**迟到失败**：A 的错误不得把 B 的正常报告打成错误态；
 *  ③ 切 appId ⇒ `loading` / `error` / `report` 三态**立即**复位（不等下一次分析）；
 *  ④ 正例控制组：单发分析正常落地（证明①②③不是因为「永远拿不到数据」才绿）；
 *  ⑤ 源码契约：`key={app.id}` 保留 + 数据面已不在 Tab 组件内（render-only）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const analyzeApp = vi.fn();

vi.mock('../api/ai', () => ({
  aiApi: { analyzeApp: (...a: unknown[]) => analyzeApp(...a) },
}));

import { useAppHealthAnalysis } from '../pages/application-detail/useAppHealthAnalysis';
import type { AppHealthReport } from '../api/ai';

/** 造一个可外部控制落地时机的 Promise（精确编排「谁先到」）。 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const report = (appId: string, marker: string): AppHealthReport => ({
  appId,
  appName: `name-${appId}`,
  analysis: marker,
  stats: {
    totalTasks: 3,
    avgSuccessRate: 50,
    avgDuration: 900,
    criticalTasks: [`${marker}-critical`],
  },
});

const renderAnalysis = (initialId: string | undefined) => renderHook(
  ({ id, enabled }: { id: string | undefined; enabled: boolean }) => useAppHealthAnalysis(id, enabled),
  { initialProps: { id: initialId, enabled: true } },
);

beforeEach(() => {
  cleanup();
  analyzeApp.mockReset();
});

afterEach(() => { cleanup(); });

describe('R7/task-32：AI 分析序号守卫（晚到的旧响应不得改写当前视图）', () => {
  it('① A 的迟到成功响应不得覆盖 B 的报告', async () => {
    const { result, rerender } = renderAnalysis('app-1');
    const a = deferred<AppHealthReport>();
    const b = deferred<AppHealthReport>();
    analyzeApp.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);

    act(() => { void result.current.runAnalysis(); });
    await waitFor(() => expect(analyzeApp).toHaveBeenCalledWith('app-1'));
    expect(result.current.loading).toBe(true);

    // 切到应用 B：三态复位（此处 loading 已回落），再发起 B 的分析
    await act(async () => { rerender({ id: 'app-2', enabled: true }); });
    expect(result.current.loading).toBe(false);
    act(() => { void result.current.runAnalysis(); });
    await waitFor(() => expect(analyzeApp).toHaveBeenCalledWith('app-2'));

    // B 先落地
    await act(async () => { b.resolve(report('app-2', 'B-MARKER')); });
    await waitFor(() => expect(result.current.report?.analysis).toBe('B-MARKER'));

    // A 的旧响应**晚到** —— 必须被丢弃（守卫失效时这里会变成 A-MARKER）
    await act(async () => { a.resolve(report('app-1', 'A-LATE-MARKER')); });

    expect(result.current.report?.analysis).toBe('B-MARKER');
    expect(result.current.report?.appId).toBe('app-2');
    expect(result.current.error).toBeNull();
  });

  it('② A 的迟到失败不得把 B 的正常报告打成错误态', async () => {
    const { result, rerender } = renderAnalysis('app-1');
    const a = deferred<AppHealthReport>();
    analyzeApp.mockReturnValueOnce(a.promise).mockResolvedValueOnce(report('app-2', 'B-MARKER'));

    act(() => { void result.current.runAnalysis(); });
    await waitFor(() => expect(analyzeApp).toHaveBeenCalledWith('app-1'));

    await act(async () => { rerender({ id: 'app-2', enabled: true }); });
    act(() => { void result.current.runAnalysis(); });
    await waitFor(() => expect(result.current.report?.analysis).toBe('B-MARKER'));

    // A 的失败晚到：错误既不许落地，也不许把 B 的 loading 打成 true/false
    await act(async () => { a.reject(new Error('A 的迟到失败')); });

    expect(result.current.error).toBeNull();
    expect(result.current.report?.analysis).toBe('B-MARKER');
    expect(result.current.loading).toBe(false);
  });

  it('③ 切换 appId ⇒ loading / error / report 三态复位', async () => {
    const { result, rerender } = renderAnalysis('app-1');

    // (a) 失败态：error 有值、report 仍为空
    analyzeApp.mockRejectedValueOnce(new Error('boom-a'));
    await act(async () => { await result.current.runAnalysis(); });
    expect(result.current.error).toBe('boom-a');
    expect(result.current.report).toBeNull();
    expect(result.current.loading).toBe(false);

    // 切应用 ⇒ error 必须立即清掉（否则 B 的页签上挂着 A 的失败横幅）
    await act(async () => { rerender({ id: 'app-2', enabled: true }); });
    expect(result.current.error).toBeNull();
    expect(result.current.report).toBeNull();
    expect(result.current.loading).toBe(false);

    // (b) 在飞态：切应用时 loading 必须回落，不许停在上一个应用的转圈
    const pending = deferred<AppHealthReport>();
    analyzeApp.mockReturnValueOnce(pending.promise);
    act(() => { void result.current.runAnalysis(); });
    await waitFor(() => expect(result.current.loading).toBe(true));

    await act(async () => { rerender({ id: 'app-3', enabled: true }); });
    expect(result.current.loading).toBe(false);
    expect(result.current.report).toBeNull();
    expect(result.current.error).toBeNull();

    // 作废之后 A 才落地：仍然不许写回
    await act(async () => { pending.resolve(report('app-2', 'STALE-AFTER-SWITCH')); });
    expect(result.current.report).toBeNull();
  });

  it('④ 正例控制组：单发分析正常落地（且判据失效时不再发起请求）', async () => {
    const { result } = renderAnalysis('app-1');
    analyzeApp.mockResolvedValueOnce(report('app-1', 'SINGLE-MARKER'));

    await act(async () => { await result.current.runAnalysis(); });
    expect(result.current.report?.analysis).toBe('SINGLE-MARKER');
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);

    // enabled=false（主实体 404 / id 为空）：不发起请求
    const { result: disabled } = renderAnalysis(undefined);
    await act(async () => { await disabled.current.runAnalysis(); });
    expect(analyzeApp).toHaveBeenCalledTimes(1);
  });
});

describe('R7/task-32：源码契约（key 保留 + Tab 退化为渲染面）', () => {
  const stripComments = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const PAGE = stripComments(readFileSync(
    join(__dirname, '..', 'pages', 'ApplicationDetailPage.tsx'), 'utf-8',
  ));

  it('⑤ AI 页签仍按 app.id 键控（R5 契约不得被本轮删掉）', () => {
    expect(PAGE).toMatch(/<AiAnalysisTab\s+key=\{app\.id\}/);
  });

  it('⑥ 数据面已提级：页面以路由 id 调用 hook，Tab 内不再持有 report state', () => {
    expect(PAGE).toMatch(/useAppHealthAnalysis\(id,/);
    // 反证：把三态留在 Tab 里（`const [report, setReport] = useState`）立即红
    expect(PAGE).not.toMatch(/const \[report, setReport\]/);
    expect(PAGE).not.toMatch(/const \[loading, setLoading\] = useState\(false\);\s*\n\s*const \[report/);
    // 页面不再直连 AI api（请求只在 hook 里发）
    expect(PAGE).not.toMatch(/aiApi\.analyzeApp/);
  });
});
