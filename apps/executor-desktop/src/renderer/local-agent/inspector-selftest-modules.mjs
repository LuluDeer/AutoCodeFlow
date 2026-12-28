/**
 * SessionInspector 拆分后的 selftest 依赖注入装配。
 * 仅供直接加载 SessionInspector.tsx 的 selftest 复用；缺依赖仍由各自的 loader 抛错。
 */
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

export function loadInspectorModules({
  loadTsModule,
  react,
  createElement,
  vm,
  T,
  baseDir,
  ctxNumber = String,
  codePreviewModule = null,
}) {
  const ui = createUiStub(createElement);
  const lucide = createLucideStub(createElement);
  const stateModule = loadTsModule(resolve(baseDir, 'state/workbenchSidePane.ts'));
  const subagentsModule = loadTsModule(resolve(baseDir, 'conversation/subagents.ts'));
  const refreshModule = loadTsModule(resolve(baseDir, 'refresh-on-focus.ts'));
  const api = {
    exportMarkdown: () => ({ ok: true }),
    getWorkspaceGitStatus: async () => ({ isGitRepo: false, branch: '', dirtyCount: 0, entries: [] }),
    hasRevealBridge: () => true,
    revealWorkspacePath: async () => ({ ok: true }),
  };
  const shared = {
    t: T,
    StatusChip: () => createElement('span', null),
    useDialogFocus: () => ({ onKeyDown() {} }),
    formatFileSize: (size) => `${size} B`,
  };
  const texts = { lt: T };
  const textsResult = { tResult: T };
  const textsCtx = { tCtx: T, ctxNumber, ctxCost: String };
  const textsRevert = { tRevert: T };
  const sideTexts = { tSidePane: (key) => key };
  const shellContext = { useShellChrome: () => null, ShellWindowButtons: () => null };
  const executionStub = { __esModule: true, default: function SessionInspectorExecution() { return null; } };
  const artifactsStub = { __esModule: true, default: function SessionInspectorArtifacts() { return null; } };
  const gitReviewStub = { __esModule: true, default: function GitChangeReviewPane() { return null; } };
  const fullViewStub = { __esModule: true, default: function FullViewToggle() { return null; } };
  const menuStub = { __esModule: true, default: function TabActionsMenu() { return null; } };
  const subagentsContentStub = { __esModule: true, default: function InspectorSubagentsContent() { return null; } };
  const previewModule = codePreviewModule ?? { CodePreviewPane: () => null };
  const injectedContext = {
    useInjectedContextSnapshot: () => ({ sessionId: null, files: [], totalChars: 0, lastSent: null }),
  };

  const inspectorFiles = loadTsModule(resolve(baseDir, 'components/InspectorFilesContent.tsx'), {
    react,
    'lucide-react': lucide,
    '../../ui': ui,
    '../view-model': vm,
    '../types': {},
    '../api': api,
    '../texts': texts,
    '../texts-result': textsResult,
    '../texts-context': textsCtx,
    '../texts-revert': textsRevert,
    '../refresh-on-focus': refreshModule,
    './GitChangeReviewPane': gitReviewStub,
    './BinaryPreviewPane': { BinaryPreviewPane: () => null, isBinaryPreviewablePath: () => false },
    './CodePreviewPane': previewModule,
    './DiffPreviewPane': { DiffPreviewPane: () => null },
    './GitStatusPane': { GitStatusPane: () => null },
    './WorkspaceFileTreeView': { WorkspaceFileTreeView: () => null },
  });

  const inspectorStatic = loadTsModule(resolve(baseDir, 'components/InspectorStaticContent.tsx'), {
    react,
    'lucide-react': lucide,
    '../../ui': ui,
    '../view-model': vm,
    '../types': {},
    './shared': shared,
    '../texts': texts,
    '../texts-context': textsCtx,
    '../texts-revert': textsRevert,
  });

  const inspectorShell = loadTsModule(resolve(baseDir, 'components/InspectorShell.tsx'), {
    react,
    'lucide-react': lucide,
    '../../ui': ui,
    '../../components/shell/ShellChromeContext': shellContext,
    '../view-model': vm,
    '../types': {},
    '../api': api,
    './shared': shared,
    '../texts': texts,
    '../texts-result': textsResult,
    './useWorkspaceFileContext': injectedContext,
    './InspectorFilesContent': inspectorFiles,
    './InspectorStaticContent': inspectorStatic,
    './InspectorSubagentsContent': subagentsContentStub,
    './SessionInspectorExecution': executionStub,
    './SessionInspectorArtifacts': artifactsStub,
    '../state/workbenchSidePane': stateModule,
    '../side-pane-full-view/texts': sideTexts,
    '../side-pane-full-view/FullViewToggle': fullViewStub,
    '../side-pane-full-view/TabActionsMenu': menuStub,
  });

  return {
    inspectorFiles,
    inspectorStatic,
    inspectorShell,
    sessionInspectorDeps: {
      './InspectorFilesContent': inspectorFiles,
      './InspectorStaticContent': inspectorStatic,
      '../conversation/subagents': subagentsModule,
      './InspectorShell': inspectorShell,
    },
  };
}
