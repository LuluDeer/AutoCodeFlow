/**
 * 连接中台后的高级操作台（第六个 Tab）。
 *
 * 状态机：未配置 adminApiUrl → 引导去设置页；已配置但无有效会话 → 登录框；
 * 已登录 → 仪表盘（审批 / 员工会话 / SOP / 我的设备 / 只读总览）+ 本机节点状态。
 *
 * 状态与处理器收口在 useConsoleActions；ready 仪表盘展示在 ConsoleReadyPanel。
 * 所有 IPC 走 acf-console/api.ts：先 typeof 守卫、信封归一，错误原位显示并
 * 带重试；页面不保存 token、不保存密码，只持有脱敏的四字段 session 视图。
 * 页面常驻挂载，非 active 不发任何中台请求。
 */
import React from 'react';
import { writeRememberedUsername } from '../acf-console/components/LoginPanel';
import PlatformIntro from '../acf-console/components/PlatformIntro';
import ConsoleHeader from '../acf-console/components/ConsoleHeader';
import PersonalNodeCard from '../acf-console/components/PersonalNodeCard';
import LoginPanel from '../acf-console/components/LoginPanel';
import ConsoleReadyPanel from '../acf-console/components/ConsoleReadyPanel';
import { useConsoleActions } from '../acf-console/use-console-actions';
import { t } from '../acf-console/components/shared';

export default function AcfConsole({ active }: { active: boolean }): React.JSX.Element {
  const actions = useConsoleActions(active);
  const {
    stage,
    session,
    config,
    sessionError,
    bridgeOk,
    deviceConfig,
    sessionLoading,
    loginBusy,
    loginError,
    username,
    password,
    rememberUsername,
  } = actions;

  if (stage !== 'ready') {
    return (
      <section
        className="flex h-full flex-col overflow-y-auto bg-panel text-fg-primary text-ui-base"
        aria-label={t('acfConsole.title')}
      >
        <div className="mx-auto my-auto w-full max-w-[1120px] px-6 py-5">
          <div className="mx-auto w-full max-w-lg space-y-5 [&_[data-slot=card]]:rounded-lg [&_[data-slot=card]]:border-border-subtle [&_[data-slot=card]]:bg-card">
            <ConsoleHeader
              stage={stage}
              session={session}
              adminApiUrl={config.adminApiUrl}
              bridgeOk={bridgeOk}
              configError={config.error}
              sessionError={sessionError}
              deviceConfig={deviceConfig}
              onRegistered={actions.registerDevice}
              onBootstrap={() => { void actions.bootstrap(); }}
              onReloadConfig={() => { void actions.loadConfig(); }}
              onReloadSession={() => { void actions.loadSession(); }}
              onLogout={() => { void actions.logout(); }}
            />
            {stage === 'login' ? (
              <>
                <LoginPanel
                  username={username}
                  password={password}
                  rememberUsername={rememberUsername}
                  onRememberChange={(checked) => {
                    actions.setRememberUsername(checked);
                    if (!checked) writeRememberedUsername('', false);
                  }}
                  submitting={loginBusy}
                  sessionLoading={sessionLoading}
                  error={loginError}
                  onUsernameChange={actions.setUsername}
                  onPasswordChange={actions.setPassword}
                  onSubmit={() => { void actions.submitLogin(); }}
                  onRetry={() => { void actions.submitLogin(); }}
                />
                <PlatformIntro />
              </>
            ) : null}
            <PersonalNodeCard active={active} authenticated={false} />
          </div>
        </div>
      </section>
    );
  }

  return <ConsoleReadyPanel actions={actions} />;
}
