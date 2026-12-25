/**
 * C2 员工会话产物预览对话框：有界文本预览（loading / error / truncated 三态）
 * + 「保存到本机」入口（保存状态与提示由父级 SessionArtifactsSection 统一持有，
 * 行内按钮与对话框共用同一份 saving / notice，不会两处各说各话）。
 *
 * C14 跟进：保存成功后，保存提示旁同处给「在本机定位」（复用 revealSavedArtifact
 * 与 artifact-reveal-texts 的文案）。保存取消/失败不给定位入口；成功与失败都只回
 * 一行短提示，不展示绝对路径。
 *
 * 只读展示：文本来自 main 的 employeeArtifactPreview（后端 preview JSON，
 * 仅 text/* 才有 content）；本组件不做任何网络/文件访问。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FolderOpen } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui';
import { formatArtifactSize, type EmployeeArtifactView } from './model';
import { tArtifact } from './artifact-texts';
import {
  describePreviewFailure,
  previewSessionArtifact,
  revealSavedArtifact,
  type ArtifactNotice,
  type ArtifactPreviewOutcome,
} from './artifact-actions';
import { describeRevealOutcome, tArtifactReveal } from './artifact-reveal-texts';

export interface ArtifactPreviewDialogProps {
  sessionId: string;
  artifact: EmployeeArtifactView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave?: (artifact: EmployeeArtifactView) => void;
  saving?: boolean;
  saveEnabled?: boolean;
  saveDisabledReason?: string | null;
  /**
   * 保存结果提示：父级已按 artifactId 只把「属于当前产物」的那一条传进来；
   * 这里仍接受可选 artifactId，用于在对话框内再兜底一次匹配。
   */
  saveNotice?: (ArtifactNotice & { artifactId?: string }) | null;
}

export function ArtifactPreviewDialog({
  sessionId,
  artifact,
  open,
  onOpenChange,
  onSave,
  saving = false,
  saveEnabled = true,
  saveDisabledReason = null,
  saveNotice = null,
}: ArtifactPreviewDialogProps): React.JSX.Element {
  const [loading, setLoading] = useState(false);
  const [outcome, setOutcome] = useState<ArtifactPreviewOutcome | null>(null);
  const seqRef = useRef(0);
  /** C14 跟进：定位请求中标记（防重复点击）与一行结果提示。 */
  const [revealing, setRevealing] = useState(false);
  const [revealNotice, setRevealNotice] = useState<ArtifactNotice | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!artifact) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setOutcome(null);
    const result = await previewSessionArtifact({
      sessionId,
      executionId: artifact.executionId,
      name: artifact.name,
      sizeBytes: artifact.sizeBytes,
    });
    if (seq !== seqRef.current) return;
    setOutcome(result);
    setLoading(false);
  }, [artifact, sessionId]);

  useEffect(() => {
    if (!open) {
      seqRef.current += 1;
      setOutcome(null);
      setLoading(false);
      setRevealNotice(null);
      return;
    }
    if (!artifact) return;
    // 换产物就收掉上一个产物的定位提示，别让提示串号。
    setRevealNotice(null);
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [open, artifact, load]);

  const failure = outcome !== null && !outcome.ok ? outcome : null;
  const success = outcome !== null && outcome.ok ? outcome : null;

  // 定位入口：只有「保存成功」且提示确实属于当前产物时才出现——取消/失败一律不给。
  const revealable =
    artifact !== null &&
    saveNotice?.tone === 'success' &&
    (saveNotice.artifactId === undefined || saveNotice.artifactId === artifact.id);

  /** 与产物行同一条桥、同一套文案：只送标识，结果归一一行为提示。 */
  const onReveal = async (): Promise<void> => {
    if (revealing || !artifact) return;
    setRevealing(true);
    setRevealNotice(null);
    try {
      const outcome = await revealSavedArtifact({
        sessionId,
        executionId: artifact.executionId,
        name: artifact.name,
      });
      setRevealNotice(describeRevealOutcome(outcome));
    } finally {
      setRevealing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl" closeLabel={tArtifact('artifact.preview.close')}>
        <DialogHeader>
          <DialogTitle className="break-all">
            {artifact ? artifact.name : tArtifact('artifact.preview.title')}
          </DialogTitle>
          <DialogDescription>
            {artifact
              ? `${artifact.contentType} · ${formatArtifactSize(artifact.sizeBytes)}`
              : ''}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <p className="flex items-center gap-2 text-ui-xs text-fg-muted" role="status">
            <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
            {tArtifact('artifact.preview.loading')}
          </p>
        ) : failure ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
          >
            <span className="min-w-0">{describePreviewFailure(failure)}</span>
            <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
              {tArtifact('artifact.preview.retry')}
            </Button>
          </div>
        ) : success ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-x-2 text-ui-xs text-fg-subtle">
              <span className="font-mono">{success.mime}</span>
              <span className="tabular-nums">{formatArtifactSize(success.sizeBytes)}</span>
            </div>
            {success.truncated ? (
              <p
                className="rounded-md border border-border-subtle bg-subtle px-3 py-2 text-ui-xs text-fg-muted"
                role="status"
              >
                {tArtifact('artifact.preview.truncated', success.text.length)}
              </p>
            ) : null}
            {success.text ? (
              <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-card border border-border-subtle bg-subtle p-3 font-mono text-ui-xs leading-relaxed text-fg-primary">
                {success.text}
              </pre>
            ) : (
              <p className="text-ui-xs text-fg-muted">{tArtifact('artifact.preview.empty')}</p>
            )}
            <p className="text-ui-xs text-fg-subtle">{tArtifact('artifact.preview.hint')}</p>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {saveNotice ? (
            <p
              role={saveNotice.tone === 'error' ? 'alert' : 'status'}
              className={
                saveNotice.tone === 'error'
                  ? 'mr-auto min-w-0 text-ui-xs text-danger'
                  : 'mr-auto min-w-0 text-ui-xs text-fg-muted'
              }
            >
              {saveNotice.message}
            </p>
          ) : null}
          {revealable ? (
            <ArtifactPreviewReveal
              busy={revealing}
              notice={revealNotice}
              onReveal={() => void onReveal()}
            />
          ) : null}
          {artifact && onSave ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving || !saveEnabled}
              title={!saveEnabled ? (saveDisabledReason ?? undefined) : undefined}
              onClick={() => onSave(artifact)}
            >
              <Download className="size-3" aria-hidden="true" />
              {saving ? tArtifact('artifact.action.saving') : tArtifact('artifact.action.save')}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {tArtifact('artifact.preview.close')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export interface ArtifactPreviewRevealProps {
  /** 定位请求进行中：禁用按钮，避免同一产物重复请求。 */
  busy: boolean;
  notice: ArtifactNotice | null;
  onReveal: () => void;
}

/**
 * 「在本机定位」入口 + 一行结果提示（纯展示：busy / notice 由对话框持有，
 * 因此两态都能按 props 直接核对）。文案与产物行同口径，提示里不含任何路径。
 */
export function ArtifactPreviewReveal({
  busy,
  notice,
  onReveal,
}: ArtifactPreviewRevealProps): React.JSX.Element {
  return (
    <>
      {notice ? (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={
            notice.tone === 'error'
              ? 'mr-auto min-w-0 text-ui-xs text-danger'
              : 'mr-auto min-w-0 text-ui-xs text-fg-muted'
          }
        >
          {notice.message}
        </p>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        data-testid="artifact-preview-reveal"
        onClick={onReveal}
      >
        <FolderOpen className="size-3" aria-hidden="true" />
        {tArtifactReveal('artifact.reveal.action')}
      </Button>
    </>
  );
}
