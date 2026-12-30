import ConfigPage from '../../pages/ConfigPage';
import LocalWorkbench from '../../pages/LocalWorkbench';
import EmployeeModule from '../../employee/EmployeeModule';
import AcfConsole from '../../pages/AcfConsole';
import OverviewPage from '../../pages/executor/OverviewPage';
import LogsPage from '../../pages/executor/LogsPage';
import HistoryPageV2 from '../../pages/executor/HistoryPageV2';
import AppsPageV2 from '../../pages/executor/AppsPageV2';
import { createCfgTexts, getRendererLocale } from '../../i18n';
import type { Tab } from './nav';

export interface ShellContentProps {
  tab: Tab;
  onFocusSessionSeen: (sessionId: string) => void;
  sidebarWidth?: number;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
}

export function ShellContent({
  tab, onFocusSessionSeen, sidebarWidth, onSidebarWidthResize, onSidebarWidthReset,
}: ShellContentProps) {
  const t = createCfgTexts(getRendererLocale());
  return (
    <>
      <div
        id="workbench-panel"
        role="region"
        aria-label={t('shell.tab.workbench')}
        tabIndex={-1}
        hidden={tab !== 'workbench'}
        className={tab === 'workbench' ? 'flex h-full w-full min-h-0 min-w-0 flex-col' : 'hidden'}
      >
        <LocalWorkbench
          active={tab === 'workbench'}
          onFocusSessionSeen={onFocusSessionSeen}
          sidebarWidth={sidebarWidth}
          onSidebarWidthResize={onSidebarWidthResize}
          onSidebarWidthReset={onSidebarWidthReset}
        />
      </div>
      <div
        id="employee-panel"
        role="region"
        aria-label={t('shell.tab.employee')}
        tabIndex={-1}
        hidden={tab !== 'employee'}
        className={tab === 'employee' ? 'flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden' : 'hidden'}
      >
        <EmployeeModule active={tab === 'employee'} />
      </div>
      <div
        id="status-panel"
        role="tabpanel"
        aria-labelledby="status-tab"
        hidden={tab !== 'status'}
        className={tab === 'status' ? 'flex h-full w-full min-h-0 min-w-0 flex-col overflow-y-auto' : 'hidden'}
      >
        <OverviewPage active={tab === 'status'} />
      </div>
      <div
        id="history-panel"
        role="tabpanel"
        aria-labelledby="history-tab"
        hidden={tab !== 'history'}
        className={tab === 'history' ? 'flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden' : 'hidden'}
      >
        <HistoryPageV2 active={tab === 'history'} />
      </div>
      <div
        id="logs-panel"
        role="tabpanel"
        aria-labelledby="logs-tab"
        hidden={tab !== 'logs'}
        className={tab === 'logs' ? 'flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden' : 'hidden'}
      >
        <LogsPage active={tab === 'logs'} />
      </div>
      <div
        id="apps-panel"
        role="tabpanel"
        aria-labelledby="apps-tab"
        hidden={tab !== 'apps'}
        className={tab === 'apps' ? 'flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden' : 'hidden'}
      >
        <AppsPageV2 active={tab === 'apps'} />
      </div>
      <div
        id="console-panel"
        role="tabpanel"
        aria-labelledby="console-tab"
        hidden={tab !== 'console'}
        className={tab === 'console' ? 'flex h-full w-full min-h-0 min-w-0 flex-col overflow-y-auto' : 'hidden'}
      >
        <AcfConsole active={tab === 'console'} />
      </div>
      <div
        id="config-panel"
        role="region"
        aria-label={t('cfg.page.title')}
        tabIndex={-1}
        hidden={tab !== 'config'}
        className={tab === 'config' ? 'flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden' : 'hidden'}
      >
        <ConfigPage
          active={tab === 'config'}
          sidebarWidth={sidebarWidth}
          onSidebarWidthResize={onSidebarWidthResize}
          onSidebarWidthReset={onSidebarWidthReset}
        />
      </div>
    </>
  );
}
