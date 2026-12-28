import { useEffect, useState } from 'react';
import { Check, CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react';
import { Badge, Button, cn } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

interface SourceProbeResult {
  ok: boolean;
  ms: number;
  detail: string;
}

/** 把后端/ mock 返回的任意形状归一成结构化条目；缺字段或形状异常返回 null。 */
function toEntry(raw: unknown): SourceProbeResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const ok = typeof r.ok === 'boolean' ? r.ok : null;
  const ms = typeof r.ms === 'number' ? r.ms : null;
  const detail = typeof r.detail === 'string' ? r.detail : '';
  if (ok === null) return null;
  return { ok, ms: ms ?? 0, detail };
}

type SourceProbeMap = { official: SourceProbeResult | null; mirror: SourceProbeResult | null };

/**
 * 解释器下载源（第 4 步）：把「官方源 vs 国内镜像」的选择交给用户。
 * 探测结果缺字段或异常时显示「探测不可用」，不阻断进入下一步。
 */
export function StepSourceView({
  value,
  onChange,
  onBack,
  onNext,
  mirrorSource,
  probe,
}: {
  value: string;
  onChange: (v: string) => void;
  onBack: () => void;
  onNext: () => void;
  /** 镜像 base URL（Wizard.tsx 持有字面量，与 ipc-handlers 两侧一致）。 */
  mirrorSource: string;
  /** 探测 IPC（由 Wizard.tsx 注入，保持 testInterpreterSource 接线锚点）。 */
  probe: () => Promise<unknown>;
}) {
  const [probing, setProbing] = useState(false);
  const [results, setResults] = useState<SourceProbeMap | null>(null);
  const [autoSelected, setAutoSelected] = useState(false);

  async function runProbe() {
    setProbing(true);
    try {
      const raw = await probe();
      const map = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const next: SourceProbeMap = { official: toEntry(map.official), mirror: toEntry(map.mirror) };
      setResults(next);
      if (next.official && !next.official.ok && next.mirror && next.mirror.ok && value === '') {
        onChange(mirrorSource);
        setAutoSelected(true);
      }
    } catch {
      setResults({ official: null, mirror: null });
    } finally {
      setProbing(false);
    }
  }

  // 仅挂载时自动探测一次（value/onChange 有意不入依赖，重跑走测试按钮）
  useEffect(() => {
    runProbe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function probeBadge(key: 'official' | 'mirror') {
    if (!results) {
      return probing ? (
        <span className="text-xs text-fg-muted">{t('wizard.source.testing')}</span>
      ) : null;
    }
    const r = results[key];
    if (!r) {
      return (
        <Badge tone="neutral" className="source-probe shrink-0">
          {t('wizard.source.unavailable')}
        </Badge>
      );
    }
    return (
      <Badge
        tone={r.ok ? 'success' : 'danger'}
        className={cn('source-probe shrink-0', r.ok ? 'ok' : 'fail')}
      >
        {r.ok ? <Check className="size-3" aria-hidden="true" /> : <X className="size-3" aria-hidden="true" />}
        {r.ok ? `${t('wizard.source.reachable')} · ${r.ms}ms` : `${t('wizard.source.unreachable')} · ${r.detail}`}
      </Badge>
    );
  }

  const selected = value === '' ? 'official' : 'mirror';

  function selectOption(next: 'official' | 'mirror') {
    onChange(next === 'official' ? '' : mirrorSource);
    setAutoSelected(false);
  }

  return (
    <>
      <div className="wizard-scroll">
        <div>
          <h1 className="wizard-title text-ui-xl font-semibold tracking-tight text-fg-primary outline-none" tabIndex={-1}>
            {t('wizard.source.title')}
          </h1>
          <p className="wizard-subtitle mt-1.5 text-ui-caption text-fg-muted leading-relaxed">
            {t('wizard.source.subtitle')}
          </p>
        </div>

        <div className="wizard-body flex flex-col gap-3.5">
          <div role="radiogroup" aria-label={t('wizard.source.title')} className="wizard-source-options flex flex-col gap-2.5">
            {(
              [
                {
                  key: 'official' as const,
                  title: t('wizard.source.optionOfficial'),
                  desc: t('wizard.source.optionOfficialDesc'),
                },
                {
                  key: 'mirror' as const,
                  title: t('wizard.source.optionMirror'),
                  desc: t('wizard.source.optionMirrorDesc'),
                },
              ] as const
            ).map((opt) => {
              const isSelected = selected === opt.key;
              return (
                <label
                  key={opt.key}
                  className={cn(
                    'wizard-source-option flex cursor-pointer items-center gap-3.5 rounded-xl border px-4 py-3.5 transition-colors',
                    isSelected
                      ? 'selected border-accent bg-subtle/60 shadow-2xs'
                      : 'border-border-subtle bg-surface hover:border-border-default hover:bg-subtle/40',
                  )}
                >
                  <input
                    type="radio"
                    name="interpreter-source"
                    value={opt.key}
                    checked={isSelected}
                    onChange={() => selectOption(opt.key)}
                    className="sr-only"
                  />
                  <span
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      isSelected ? 'border-accent bg-accent' : 'border-border-strong bg-surface',
                    )}
                    aria-hidden="true"
                  >
                    {isSelected && <span className="size-1.5 rounded-full bg-accent-fg" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-fg-primary">{opt.title}</div>
                    <div className="mt-0.5 text-xs text-fg-muted leading-relaxed">{opt.desc}</div>
                    {probeBadge(opt.key)}
                  </div>
                </label>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={runProbe} disabled={probing} loading={probing}>
              {!probing && <RefreshCw className="size-3.5" aria-hidden="true" />}
              {probing ? t('wizard.source.testing') : t('wizard.source.test')}
            </Button>
          </div>

          {autoSelected && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-lg border border-success/25 bg-success-soft/70 px-3 py-2 text-xs text-fg-primary"
            >
              <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
              <span>{t('wizard.source.autoSelected')}</span>
            </div>
          )}

          <p className="text-xs text-fg-muted leading-relaxed">{t('wizard.source.hint')}</p>
        </div>
      </div>
      <div className="wizard-actions flex items-center justify-between gap-2 border-t border-border-subtle">
        <Button variant="secondary" onClick={onBack}>
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t('wizard.back')}
        </Button>
        <Button variant="primary" onClick={onNext}>
          {t('wizard.next')}
          <ChevronRight className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}
