/**
 * SOP 交互运行器与版本对比弹窗的状态编排与纯函数工具。
 *
 * 与 `SopToolModals.tsx` 分离以保持 React Fast Refresh 干净，并把所有
 * open/close 回调稳定为 `useCallback`，保证 `SopsPage` 表格列 `useMemo` 稳定。
 */
import { useCallback, useState } from 'react';
import type { Sop, SopVersion } from '../../api/sops';
import { assembleSopMarkdown } from '../../api/sopValidate';
import type { SopDiffDraftPreview } from '../../components/sop/SopRevisionDiffModal';
import { useSopToolsCopy } from './sop-tools-copy';

export interface SopDiffLaunchTarget {
  sop: Sop;
  /** 已预取的版本列表；传 `undefined` 时由弹窗内部自动拉取 `sopsApi.versions(sopId)`。 */
  versions?: SopVersion[];
  initialFromVersion?: string | null;
  initialToVersion?: string | null;
  draftPreview?: SopDiffDraftPreview | null;
}

export function hasSopWorkingCopyContent(
  sop: Pick<Sop, 'frontMatterJson' | 'bodyMarkdown'>,
): boolean {
  const hasFrontMatter = Boolean(
    sop.frontMatterJson && Object.keys(sop.frontMatterJson).length > 0,
  );
  const hasBody = Boolean(sop.bodyMarkdown && sop.bodyMarkdown.trim().length > 0);
  return hasFrontMatter || hasBody;
}

/** 构造「最新已发布版本 vs 当前工作副本」的只读预览 diff 载荷。 */
export function buildWorkingCopyDiffPreview(
  sop: Pick<Sop, 'frontMatterJson' | 'bodyMarkdown'>,
  baseVersion: Pick<SopVersion, 'version' | 'frontMatterJson' | 'bodyMarkdown'>,
  labels: { baseLabel: string; targetLabel: string },
): SopDiffDraftPreview {
  return {
    baseMarkdown: assembleSopMarkdown({
      frontMatterJson: baseVersion.frontMatterJson,
      bodyMarkdown: baseVersion.bodyMarkdown,
    }),
    targetMarkdown: assembleSopMarkdown({
      frontMatterJson: sop.frontMatterJson,
      bodyMarkdown: sop.bodyMarkdown,
    }),
    baseLabel: labels.baseLabel,
    targetLabel: labels.targetLabel,
  };
}

/** 选出最新已发布版本（兼容服务端倒序或正序返回）。 */
export function pickLatestSopVersion(versions: SopVersion[]): SopVersion | null {
  if (versions.length === 0) return null;
  if (versions.length === 1) return versions[0];
  const firstTs = versions[0].publishedAt ? Date.parse(versions[0].publishedAt) : Number.NaN;
  const lastTs = versions[versions.length - 1].publishedAt
    ? Date.parse(versions[versions.length - 1].publishedAt)
    : Number.NaN;
  if (Number.isFinite(firstTs) && Number.isFinite(lastTs) && firstTs < lastTs) {
    return versions[versions.length - 1];
  }
  return versions[0];
}

export interface UseSopToolModalsContext {
  detail: Sop | null;
  versions: SopVersion[];
  detailLoading: boolean;
  detailError: unknown;
}

export interface SopToolModalsState {
  runnerTarget: Sop | null;
  diffTarget: SopDiffLaunchTarget | null;
  debugTarget: Sop | null;
  openRunner: (sop: Sop) => void;
  closeRunner: () => void;
  openDebugger: (sop: Sop) => void;
  closeDebugger: () => void;
  openRowDiff: (sop: Sop) => void;
  openDetailDiff: () => void;
  openDetailVersionCompare: (fromVersion?: string | null, toVersion?: string | null) => void;
  openDetailWorkingCopyDiff: (baseVersion: SopVersion) => void;
  closeDiff: () => void;
}

export function useSopToolModals({
  detail,
  versions,
  detailLoading,
  detailError,
}: UseSopToolModalsContext): SopToolModalsState {
  const copy = useSopToolsCopy();
  const [runnerTarget, setRunnerTarget] = useState<Sop | null>(null);
  const [diffTarget, setDiffTarget] = useState<SopDiffLaunchTarget | null>(null);
  const [debugTarget, setDebugTarget] = useState<Sop | null>(null);

  const openRunner = useCallback((sop: Sop) => {
    setRunnerTarget(sop);
  }, []);

  const closeRunner = useCallback(() => {
    setRunnerTarget(null);
  }, []);

  const openDebugger = useCallback((sop: Sop) => {
    setDebugTarget(sop);
  }, []);

  const closeDebugger = useCallback(() => {
    setDebugTarget(null);
  }, []);

  const openRowDiff = useCallback((sop: Sop) => {
    // 从列表行打开时不透传空 versions 数组，交由 SopRevisionDiffModal 自动拉取最新版本列表。
    setDiffTarget({ sop });
  }, []);

  const openDetailWorkingCopyDiff = useCallback(
    (baseVersion: SopVersion) => {
      if (!detail) return;
      setDiffTarget({
        sop: detail,
        draftPreview: buildWorkingCopyDiffPreview(detail, baseVersion, {
          baseLabel: copy.publishedVersionLabel(baseVersion.version),
          targetLabel: copy.workingCopyLabel,
        }),
      });
    },
    [copy, detail],
  );

  const openDetailVersionCompare = useCallback(
    (fromVersion?: string | null, toVersion?: string | null) => {
      if (!detail) return;
      setDiffTarget({
        sop: detail,
        versions:
          !detailLoading && detailError === null && versions.length > 0
            ? versions
            : undefined,
        initialFromVersion: fromVersion,
        initialToVersion: toVersion,
      });
    },
    [detail, detailError, detailLoading, versions],
  );

  const openDetailDiff = useCallback(() => {
    if (!detail) return;
    if (
      versions.length === 1 &&
      !detailLoading &&
      detailError === null &&
      hasSopWorkingCopyContent(detail)
    ) {
      openDetailWorkingCopyDiff(versions[0]);
      return;
    }
    openDetailVersionCompare();
  }, [
    detail,
    detailError,
    detailLoading,
    openDetailVersionCompare,
    openDetailWorkingCopyDiff,
    versions,
  ]);

  const closeDiff = useCallback(() => {
    setDiffTarget(null);
  }, []);

  return {
    runnerTarget,
    diffTarget,
    debugTarget,
    openRunner,
    closeRunner,
    openDebugger,
    closeDebugger,
    openRowDiff,
    openDetailDiff,
    openDetailVersionCompare,
    openDetailWorkingCopyDiff,
    closeDiff,
  };
}
