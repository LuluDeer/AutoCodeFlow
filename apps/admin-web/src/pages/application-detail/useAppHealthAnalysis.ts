/**
 * R7 / task-32：AI 健康分析的**数据面**（report / loading / error / runAnalysis）
 * 从 `ApplicationDetailPage.AiAnalysisTab` 提到**页面级 hook**。
 *
 * ## 为什么提级（不是为了洁癖）
 *
 * 此前三态住在 Tab 组件里，靠 `<AiAnalysisTab key={app.id}>` 键控重置；而「换应用
 * 必然重挂」这件事的真实保证是**骨架屏门**（`if (loading) return <PageSkeleton/>`
 * 把整棵 Tab 子树卸载）——那是**副作用，不是契约**。R6 已经把四个子域读提到页面级
 * 并与主实体并发（首屏 1 个 RTT），骨架屏门迟早要被换成本地骨架；一旦换掉，
 * Tab 不再重挂，三态跟人走、A 的迟到响应覆盖 B，而**没有任何测试会红**。
 *
 * 所以不变量改成显式两条，且都落在本 hook 里（与 Tab 是否重挂无关）：
 *
 *  ① **复位**：`appId` / `enabled` 变化 ⇒ 三态清零（不是等下一次分析成功才刷新）；
 *  ② **序号守卫**：`utils/raceGuard` 作废旧响应——「最近发出的那一发赢」。覆盖
 *     「A 的迟到成功覆盖 B」「A 的迟到失败把 B 的视图打成错误态」两种形态。
 *     与同目录 `useDeployModalData`（R171）、`useReleases`（RACE-PAGE）同一套判据。
 *
 * ## 依赖是路由 id，不是主实体
 *
 * 与 R6 的四个子域读同口径：入参 `appId` 由页面传路由 `id`。分析是**用户显式动作**
 * （按钮），所以本 hook 不在挂载时自动发请求——`enabled` 只用于「判据失效时不许
 * 再发起 / 在飞响应作废」，不用于自动触发。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { aiApi, type AppHealthReport } from '../../api/ai';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';

/** AI 页签的完整数据面：`AiAnalysisTab` 只消费，不持有。 */
export interface AppHealthAnalysisResource {
  /** null = 尚未分析过（或刚换应用被复位）。 */
  report: AppHealthReport | null;
  loading: boolean;
  /** 已本地化的失败文案（`getErrMsg` 出口，Tab 直接渲染 Alert）。 */
  error: string | null;
  /** 发起一次分析；旧的在飞响应会在落地时被判为过期而丢弃。 */
  runAnalysis: () => Promise<void>;
}

export function useAppHealthAnalysis(
  appId: string | undefined,
  enabled: boolean,
): AppHealthAnalysisResource {
  const { t } = useTranslation();
  const [report, setReport] = useState<AppHealthReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const raceGuard = useRaceGuard();

  const runAnalysis = useCallback(async () => {
    // 判据失效（id 空 / 主实体 404）⇒ 不发起。按钮侧另有 isAdmin 门控，二者独立。
    if (!appId || !enabled) return;
    const seq = raceGuard.next();
    setLoading(true);
    setError(null);
    try {
      const result = await aiApi.analyzeApp(appId);
      if (!raceGuard.isLatest(seq)) return; // 过期响应：丢弃（A 的迟到不得覆盖 B）
      setReport(result);
    } catch (err: unknown) {
      // 过期的**失败**同样不许落地：否则 A 的错误会把 B 的正常视图打成错误态。
      if (!raceGuard.isLatest(seq)) return;
      setError(getErrMsg(err, t('appDetail.ai.analyzeFail')));
    } finally {
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
  }, [appId, enabled, raceGuard, t]);

  useEffect(() => {
    // 换应用 / 判据失效：三态复位，并推高序号让**在飞**响应作废（不等它落地）。
    raceGuard.next();
    setReport(null);
    setLoading(false);
    setError(null);
  }, [appId, enabled, raceGuard]);

  return { report, loading, error, runAnalysis };
}
