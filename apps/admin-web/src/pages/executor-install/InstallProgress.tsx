import { CheckOutlined } from '@ant-design/icons';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

/** 仅已走过且允许返回的步骤可操作；进入新步骤仍须通过正文中的检查。 */
export function InstallProgress({ current, busy, finished, onBack }: {
  current: number; busy: boolean; finished: boolean; onBack: (index: number) => void;
}) {
  const { t } = useTranslation();
  const labels = [t('install.step1'), t('install.step2'), t('install.step3'), t('install.step4'), t('install.step5')];
  const short = [t('install.check'), t('install.package'), t('install.token'), t('install.run'), t('install.verify')];
  const previous = useRef(current);
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (previous.current === current) return;
    previous.current = current;
    active.current?.focus({ preventScroll: true });
    // 长步骤底部点下一步时，不能让用户落在下一屏的末尾。
    active.current?.closest('.cdp-wizard')?.scrollIntoView?.({ block: 'start' });
  }, [current]);

  return (
    <nav className="cdp-wizard-steps install-progress" aria-label={t('install.breadcrumbWizard')}>
      <ol>
        {labels.map((label, index) => {
          const selected = current === index;
          const done = index < current || (selected && finished);
          const canReturn = !finished && index < current && (current !== 4 || index === 3);
          const content = (
            <>
              <span className="install-marker" aria-hidden="true">{done ? <CheckOutlined /> : index + 1}</span>
              <span className="install-long">{label}</span>
              <span className="install-short">{short[index]}</span>
            </>
          );
          return (
            <li key={index} ref={selected ? active : undefined} tabIndex={selected ? -1 : undefined}
              aria-current={selected ? 'step' : undefined} className={done ? 'is-done' : undefined}
              aria-label={canReturn ? undefined : `${index + 1} / ${labels.length} · ${label}`}>
              {canReturn ? (
                <button type="button" disabled={busy} aria-label={t('install.returnTo', { label })}
                  title={label} onClick={() => onBack(index)}>{content}</button>
              ) : <span>{content}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
