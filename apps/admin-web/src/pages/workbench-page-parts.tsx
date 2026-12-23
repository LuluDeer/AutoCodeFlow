import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import { MODEL_SETTINGS_PATH } from './workbench/error-guidance';

export function workbenchNoModelErrorDescription(t: TFunction, message: string) {
  return (
    <div className="cxwb-error-guide">
      <span>{t('workbench.error.noModelDesc')}</span>
      <Link className="cxwb-error-guide-link" to={MODEL_SETTINGS_PATH}>
        {t('workbench.error.noModelConfigure')}
      </Link>
      <span className="cxwb-error-guide-raw">
        {t('workbench.error.rawDetail', { message })}
      </span>
    </div>
  );
}
