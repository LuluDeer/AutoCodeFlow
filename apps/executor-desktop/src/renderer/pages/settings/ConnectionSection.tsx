import { useState } from 'react';
import { Eye, EyeOff, Sparkles, Zap } from 'lucide-react';
import { Button, Input } from '../../ui';
import { MAX_CONCURRENT_TASKS } from '../../number-input';
import { fieldErrorProps } from '../config/agent-matrix';
import { SettingsGroup, SettingsRow } from './SettingsPrimitives';
import { ConnectionAdvancedNetwork, ConnectionTestFeedback } from './connection-section-parts';
import type { ConfigState } from './use-config-state';

/**
 * 连接与网络设置：
 * - 平台连接与节点身份（合并为干净的两张卡片，令牌支持显隐切换）
 * - 网络监听与暴露地址（默认折叠，不污染高频视野；展开即可调端口、对外地址与轮询模式）
 * - 彻底移除重复的 EffectiveCard 摘要卡与两处冗长引导折页
 */
export default function ConnectionSection({ state }: { state: ConfigState }) {
  const [showToken, setShowToken] = useState(false);
  const { t, form, fieldErrors, clampNotice } = state;

  const missingBasics =
    !String(form.adminApiUrl ?? '').trim() || !String(form.executorToken ?? '').trim();
  const canOpenWizard = typeof window.electronAPI.openWizard === 'function';

  return (
    <div className="cfg-section space-y-6">
      {missingBasics && canOpenWizard && (
        <div
          data-testid="cfg-first-time-guide"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-info/25 bg-info-soft/40 px-4 py-3 text-ui-xs text-fg-primary"
        >
          <span className="flex items-center gap-2">
            <Sparkles className="size-3.5 shrink-0 text-info" aria-hidden="true" />
            <span>{t('settings.conn.wizardBanner')}</span>
          </span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={() => { void window.electronAPI.openWizard?.(); }}
          >
            {t('settings.conn.wizardAction')}
          </Button>
        </div>
      )}

      <SettingsGroup
        title={t('cfg.conn.groupPlatform')}
        actions={
          !missingBasics && canOpenWizard ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => { void window.electronAPI.openWizard?.(); }}
            >
              {t('settings.conn.wizardAction')}
            </Button>
          ) : undefined
        }
      >
        <SettingsRow
          label={t('cfg.conn.adminApiLabel')}
          field="adminApiUrl"
          error={fieldErrors.adminApiUrl}
          hint={t('cfg.conn.adminApiHint')}
          stacked
        >
          <div className="flex items-center gap-2">
            <Input
              aria-label={t('cfg.conn.adminApiLabel')}
              invalid={Boolean(fieldErrors.adminApiUrl)}
              {...fieldErrorProps(fieldErrors, 'adminApiUrl')}
              placeholder="http://192.168.1.10:3001"
              value={String(form.adminApiUrl || '')}
              onChange={(event) => state.set('adminApiUrl', event.target.value)}
              onBlur={(event) => state.validateAdminApiUrl(event.target.value)}
            />
            <Button
              type="button"
              variant="secondary"
              onClick={() => void state.test()}
              disabled={state.testing || !state.testConnectionReady}
              loading={state.testing}
              title={!state.testConnectionReady ? t('cfg.gen.unsupported') : undefined}
            >
              {!state.testing && <Zap className="size-3.5" aria-hidden="true" />}
              {state.testing ? t('cfg.conn.testing') : t('cfg.conn.test')}
            </Button>
          </div>

          <ConnectionTestFeedback state={state} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t('cfg.conn.groupIdentity')}>
        <SettingsRow
          label={t('cfg.conn.tokenLabel')}
          field="executorToken"
          error={fieldErrors.executorToken}
          hint={t('cfg.conn.tokenHint')}
          controlWidth="wide"
          required
        >
          <div className="relative flex items-center">
            <Input
              aria-label={t('cfg.conn.tokenLabel')}
              invalid={Boolean(fieldErrors.executorToken)}
              {...fieldErrorProps(fieldErrors, 'executorToken')}
              type={showToken ? 'text' : 'password'}
              className="pr-9 font-mono"
              placeholder={t('cfg.conn.tokenPlaceholder')}
              value={String(form.executorToken || '')}
              onChange={(event) => state.set('executorToken', event.target.value)}
              onBlur={(event) => state.validateRequired('executorToken', event.target.value)}
            />
            <button
              type="button"
              onClick={() => setShowToken((prev) => !prev)}
              aria-label={showToken ? t('settings.conn.hideToken') : t('settings.conn.showToken')}
              title={showToken ? t('settings.conn.hideToken') : t('settings.conn.showToken')}
              className="absolute right-2 rounded p-1 text-fg-muted transition-colors hover:bg-subtle hover:text-fg-primary cursor-pointer"
            >
              {showToken ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
            </button>
          </div>
        </SettingsRow>

        <SettingsRow
          label={t('cfg.gen.nameLabel')}
          field="executorName"
          error={fieldErrors.executorName}
          hint={t('cfg.gen.nameHint')}
          controlWidth="wide"
          required
        >
          <Input
            aria-label={t('cfg.gen.nameLabel')}
            invalid={Boolean(fieldErrors.executorName)}
            {...fieldErrorProps(fieldErrors, 'executorName')}
            placeholder={t('cfg.gen.namePlaceholder')}
            value={String(form.executorName || '')}
            onChange={(event) => state.set('executorName', event.target.value)}
            onBlur={(event) => state.validateRequired('executorName', event.target.value)}
          />
        </SettingsRow>

        <SettingsRow
          label={t('cfg.gen.maxTasksLabel')}
          field="maxConcurrentTasks"
          hint={
            clampNotice.maxConcurrentTasks ? (
              <span role="status" className="text-warning">
                {t('cfg.error.clamped', clampNotice.maxConcurrentTasks)}
              </span>
            ) : (
              t('cfg.gen.maxTasksHint')
            )
          }
        >
          <Input
            aria-label={t('cfg.gen.maxTasksLabel')}
            type="number"
            min={1}
            max={100}
            value={state.numValue('maxConcurrentTasks', form.maxConcurrentTasks, MAX_CONCURRENT_TASKS.fallback)}
            onChange={(event) => state.numChange('maxConcurrentTasks', MAX_CONCURRENT_TASKS, event.target.value)}
            onBlur={(event) => state.numBlur('maxConcurrentTasks', MAX_CONCURRENT_TASKS, event.target.value)}
          />
        </SettingsRow>
      </SettingsGroup>

      <ConnectionAdvancedNetwork state={state} />
    </div>
  );
}
