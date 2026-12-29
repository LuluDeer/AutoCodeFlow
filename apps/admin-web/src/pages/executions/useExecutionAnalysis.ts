import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tasksApi } from '../../api/tasks';
import { hasAiAnalysis } from '../../utils/ai-analysis-result';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

interface ExecutionAnalysisOptions {
  taskId: string | undefined;
  execId: string | undefined;
  refresh: () => unknown;
  onReport: () => void;
}

interface AnalysisOwner {
  taskId: string;
  execId: string;
  pending: boolean;
}

/** 页头与诊断卡共用同一次分析；只有发起请求的那次执行访问能处理结果。 */
export function useExecutionAnalysis({ taskId, execId, refresh, onReport }: ExecutionAnalysisOptions) {
  const { t } = useTranslation();
  const [analyzing, setAnalyzing] = useState(false);
  const ownerRef = useRef<AnalysisOwner | null>(null);
  const callbacksRef = useRef({ t, refresh, onReport });

  useLayoutEffect(() => {
    // 每次提交不同执行都换对象，不能只比较 ID（A → B → A 的两个 A 不同）。
    ownerRef.current = taskId && execId ? { taskId, execId, pending: false } : null;
    setAnalyzing(false);
    return () => { ownerRef.current = null; };
  }, [taskId, execId]);

  useLayoutEffect(() => {
    // 同一执行切 Tab 不使请求失效，但报告导航必须从最新提交的 query 出发。
    callbacksRef.current = { t, refresh, onReport };
  }, [t, refresh, onReport]);

  const handleAnalyze = async () => {
    const owner = ownerRef.current;
    if (!owner || owner.pending) return;
    owner.pending = true;
    setAnalyzing(true);
    try {
      const analysis = await tasksApi.analyzeExecution(owner.taskId, owner.execId);
      if (ownerRef.current !== owner) return;

      const current = callbacksRef.current;
      // 200 也可能没有生成报告，保留警告及刷新、进入报告的原行为。
      if (hasAiAnalysis(analysis)) message.success(current.t('execDetail.aiAnalyzeDone'));
      else message.warning(current.t('aiAnalysis.notReady'));
      void current.refresh();
      current.onReport();
    } catch (err: unknown) {
      if (ownerRef.current === owner) {
        showApiError(err, callbacksRef.current.t('execDetail.aiAnalyzeFail'));
      }
    } finally {
      if (ownerRef.current === owner) {
        owner.pending = false;
        setAnalyzing(false);
      }
    }
  };

  return { analyzing, handleAnalyze };
}
