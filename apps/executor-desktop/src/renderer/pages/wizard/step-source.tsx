import { useEffect, useState } from 'react';
import Icon from '../../components/Icon';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

interface SourceProbeResult {
  ok: boolean;
  ms: number;
  detail: string;
}

/**
 * 解释器下载源（第 4 步）：把「官方源 vs 国内镜像」的选择交给用户。
 *
 * 背景（desktop v1.8.1 真机实证）：国内网络 GitHub 直连经常超时/重置，官方源
 * 首次下载 CPython 直接 download_failed；默认值仍保持官方源（通用产品的中性
 * 解），但进本步自动探测一轮——官方不可达而镜像可达时**自动改选镜像**（只改
 * 未保存的表单状态，用户可见可改，完成页也会如实展示所选）。探测失败不阻塞
 * 下一步：选择可以盲选，运行期真失败仍有 executor-node 的结构化报错兜底。
 */
export function StepSourceView({
  value, onChange, onBack, onNext, mirrorSource, probe,
}: {
  value: string;
  onChange: (v: string) => void;
  onBack: () => void;
  onNext: () => void;
  /** 镜像 base URL（Wizard.tsx 持有字面量，与 ipc-handlers 两侧一致）。 */
  mirrorSource: string;
  /** 探测 IPC（由 Wizard.tsx 注入，保持 testInterpreterSource 接线锚点）。 */
  probe: () => Promise<{ official: SourceProbeResult; mirror: SourceProbeResult }>;
}) {
  const [probing, setProbing] = useState(false);
  const [results, setResults] = useState<{ official: SourceProbeResult; mirror: SourceProbeResult } | null>(null);
  const [autoSelected, setAutoSelected] = useState(false);

  async function runProbe() {
    setProbing(true);
    try {
      const r = await probe();
      setResults(r);
      // 推荐逻辑（进页自动跑一轮，测试按钮可重跑）：官方源不可达且镜像可达、
      // 且用户尚未手动改过选择（仍是默认官方）时，自动改选镜像。
      if (r.official && !r.official.ok && r.mirror && r.mirror.ok && value === '') {
        onChange(mirrorSource);
        setAutoSelected(true);
      }
    } catch {
      // IPC 失败静默回落：徽标不显示，按钮可重试，选择仍可手改。
      setResults(null);
    } finally {
      setProbing(false);
    }
  }

  // 仅挂载时自动探测一次（value/onChange 有意不入依赖，重跑走测试按钮）
  useEffect(() => {
    runProbe();
  }, []);

  function probeBadge(key: 'official' | 'mirror') {
    if (!results) {
      return probing
        ? <span className="hint">{t('wizard.source.testing')}</span>
        : null;
    }
    const r = results[key];
    return (
      <span className={`source-probe ${r.ok ? 'ok' : 'fail'}`}>
        <Icon name={r.ok ? 'check' : 'close'} className="icon-xs" />
        {r.ok ? `${t('wizard.source.reachable')} · ${r.ms}ms` : `${t('wizard.source.unreachable')} · ${r.detail}`}
      </span>
    );
  }

  return (
    <>
      <h1 className="wizard-title" tabIndex={-1}>{t('wizard.source.title')}</h1>
      <div className="wizard-subtitle">{t('wizard.source.subtitle')}</div>
      <div className="wizard-body">
        <div className="field">
          <div className="wizard-source-options">
            <label className={`wizard-source-option${value === '' ? ' selected' : ''}`}>
              <input
                type="radio"
                name="interpreter-source"
                checked={value === ''}
                onChange={() => { onChange(''); setAutoSelected(false); }}
              />
              <span className="wizard-source-option-main">
                <strong>{t('wizard.source.optionOfficial')}</strong>
                <span>{t('wizard.source.optionOfficialDesc')}</span>
              </span>
              {probeBadge('official')}
            </label>
            <label className={`wizard-source-option${value !== '' ? ' selected' : ''}`}>
              <input
                type="radio"
                name="interpreter-source"
                checked={value !== ''}
                onChange={() => { onChange(mirrorSource); setAutoSelected(false); }}
              />
              <span className="wizard-source-option-main">
                <strong>{t('wizard.source.optionMirror')}</strong>
                <span>{t('wizard.source.optionMirrorDesc')}</span>
              </span>
              {probeBadge('mirror')}
            </label>
          </div>
          <button className="btn wizard-inline-button" onClick={runProbe} disabled={probing}>
            {probing ? t('wizard.source.testing') : t('wizard.source.test')}
          </button>
          {autoSelected && (
            <div className="test-result ok" role="status">
              <Icon name="check" className="icon-xs" /> {t('wizard.source.autoSelected')}
            </div>
          )}
          <span className="hint">{t('wizard.source.hint')}</span>
        </div>
      </div>
      <div className="wizard-actions">
        <button className="btn" onClick={onBack}><Icon name="chevron-right" className="icon-xs icon-flip-h" /> {t('wizard.back')}</button>
        <button className="btn btn-primary" onClick={onNext}>{t('wizard.next')} <Icon name="chevron-right" className="icon-xs" /></button>
      </div>
    </>
  );
}
