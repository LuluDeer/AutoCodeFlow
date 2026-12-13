import React from 'react';
import type { HistoryRecordLike } from './history-nav';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

/** HD-06：命令/工作目录/产物/环境变量；旧 meta 缺字段一律 —，不编造。 */
export default function HistoryDetailMeta({ record, t }: {
  record: HistoryRecordLike;
  t: Translate;
}) {
  const artifacts = Array.isArray(record.artifactPaths)
    ? record.artifactPaths.filter((artifact) => typeof artifact === 'string' && artifact !== '')
    : [];
  const envKeys = Array.isArray(record.envKeys)
    ? record.envKeys.filter((key) => typeof key === 'string' && key !== '')
    : [];

  return (
    <section className="historyx-section" data-testid="history-detail-meta">
      <h3 className="historyx-section-title">{t('historyx.detail.fields')}</h3>
      <dl className="historyx-fields">
        <div className="historyx-field">
          <dt>{t('historyx.detail.taskId')}</dt>
          <dd><code>{record.taskId || '—'}</code></dd>
        </div>
        <div className="historyx-field">
          <dt>{t('historyx.detail.command')}</dt>
          <dd><code>{record.command || '—'}</code></dd>
        </div>
        <div className="historyx-field">
          <dt>{t('historyx.detail.workDir')}</dt>
          <dd><code>{record.workDir || '—'}</code></dd>
        </div>
        <div className="historyx-field">
          <dt>{t('historyx.detail.artifacts')}</dt>
          <dd>
            {artifacts.length > 0 ? (
              <ul className="historyx-field-list">
                {artifacts.map((artifact) => <li key={artifact}><code>{artifact}</code></li>)}
              </ul>
            ) : '—'}
          </dd>
        </div>
        <div className="historyx-field">
          <dt>{t('historyx.detail.envKeys')}</dt>
          <dd>{envKeys.length > 0 ? <code>{envKeys.join(' · ')}</code> : '—'}</dd>
        </div>
      </dl>
    </section>
  );
}
