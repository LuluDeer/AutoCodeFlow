import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button, Field, Input } from '../../ui';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { lt } from '../../local-agent/texts';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

/**
 * 第 3 步的 Token 字段（WZ-09）。
 *
 * 重跑向导时 `config:get` 回的是掩码哨兵 '******'：原样回传 = 保留已存密钥。
 * 这里把「不修改即保持原值」写在字段旁，并禁用无意义的「显示密钥」——掩码
 * 本身没有可揭示的内容，输入新值后眼睛按钮恢复可用。
 */
export function ExecutorTokenField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const [showToken, setShowToken] = useState(false);
  const tokenMasked = value === '******';

  return (
    <Field
      label={t('wizard.machine.tokenLabel')}
      htmlFor="wizard-executor-token"
      hint={
        tokenMasked ? (
          <span id="wizard-executor-token-hint">{lt('localWb3.wizardFix.tokenMaskHint')}</span>
        ) : undefined
      }
    >
      <div className="flex items-center gap-2">
        <Input
          id="wizard-executor-token"
          aria-label={t('wizard.machine.tokenLabel')}
          className="input flex-1"
          type={showToken ? 'text' : 'password'}
          aria-describedby={tokenMasked ? 'wizard-executor-token-hint' : undefined}
          placeholder={t('wizard.machine.tokenPlaceholder')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <Button
          type="button"
          variant="secondary"
          size="icon"
          onClick={() => setShowToken((v) => !v)}
          disabled={tokenMasked}
          aria-label={showToken ? t('wizard.machine.hideToken') : t('wizard.machine.showToken')}
          title={
            tokenMasked
              ? lt('localWb3.wizardFix.tokenMaskHint')
              : showToken
                ? t('wizard.machine.hideToken')
                : t('wizard.machine.showToken')
          }
        >
          {showToken ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
        </Button>
      </div>
    </Field>
  );
}
