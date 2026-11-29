/**
 * 中台操作台的登录态价值说明（Round3 体验修复）。
 *
 * 问题：未登录时页面只有左上 500px 登录卡，右侧大片空白，业务人员不知道
 * 「登录后到底能做什么」。这里把中台能力翻译成三项业务收益，并给两个
 * 明确的下一步入口；文案全部来自 workbench-texts.ts 的 zh/en 成对键。
 */
import React from 'react';
import { requestTabSwitch } from '../../tab-switch';
import { t } from './shared';

const VALUE_POINTS = ['point1', 'point2', 'point3'] as const;

export default function PlatformIntro(): React.JSX.Element {
  return (
    <aside className="acfc-intro" data-platform-intro="visible" aria-label={t('acfConsole.intro.title')}>
      <span className="acfc-intro-eyebrow">{t('acfConsole.title')}</span>
      <h3>{t('acfConsole.intro.title')}</h3>
      <p className="acfc-intro-desc">{t('acfConsole.intro.desc')}</p>
      <ol className="acfc-intro-points">
        {VALUE_POINTS.map((point) => (
          <li key={point} className="acfc-intro-point">
            <strong>{t(`acfConsole.intro.${point}Title`)}</strong>
            <span>{t(`acfConsole.intro.${point}Desc`)}</span>
          </li>
        ))}
      </ol>
      <div className="acfc-intro-actions">
        <button type="button" className="acfc-btn acfc-btn-primary" onClick={() => requestTabSwitch('workbench')}>
          {t('acfConsole.intro.action.workbench')}
        </button>
        <button type="button" className="acfc-btn" onClick={() => requestTabSwitch('config')}>
          {t('acfConsole.intro.action.config')}
        </button>
      </div>
      <p className="acfc-intro-note">{t('acfConsole.intro.note')}</p>
    </aside>
  );
}
