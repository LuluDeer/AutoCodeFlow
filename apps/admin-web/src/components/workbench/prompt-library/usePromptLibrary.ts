/**
 * 指令片段库云端拉取、离线回落、渲染、编辑与版本回滚状态钩子。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  promptSnippetsApi,
  type PromptSnippet,
  type PromptSnippetQueryScope,
  type RenderPromptSnippetContext,
  type RenderPromptSnippetResponse,
  type RestorePromptSnippetVersionResponse,
} from '../../../api/promptSnippets';
import { getErrMsg, showApiError } from '../../../utils/error';
import { message } from '../../../utils/toast';
import {
  addPromptEntry,
  filterLibrary,
  loadHistory,
  loadLibrary,
  removePromptEntry,
  saveLibrary,
  updatePromptEntry,
  type PromptEntry,
} from './prompt-library';
import type { PromptLibraryTexts } from './prompt-library-texts';
import {
  extractMacroNames,
  hasSnippetVariables,
  localEntryToSnippet,
  renderSnippetLocally,
  resolveSnippetVariables,
} from './snippet-template';
import type { SnippetEditorSubmitData } from './SnippetEditorModal';

const SEARCH_DEBOUNCE_MS = 180;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; name?: unknown };
  return (
    rec.code === 'ERR_CANCELED' ||
    rec.name === 'CanceledError' ||
    rec.name === 'AbortError'
  );
}

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function buildBrowserMacroContext(
  employeeId?: string | null,
): RenderPromptSnippetContext {
  return {
    timezone: getBrowserTimezone(),
    ...(employeeId?.trim() ? { activeEmployee: employeeId.trim() } : {}),
  };
}

function resolveAutoMacroSnippet(
  snippet: PromptSnippet,
  mode: 'cloud' | 'offline',
  employeeId: string | null | undefined,
  currentUser: { id?: number; username?: string; role?: string } | null | undefined,
  texts: PromptLibraryTexts,
  onInsert: (text: string) => void,
  onBumped: (id: string) => void,
) {
  const ctx = buildBrowserMacroContext(employeeId);
  const localCtx = {
    ...ctx,
    userName: currentUser?.username ?? null,
    userRole: currentUser?.role ?? null,
  };
  if (mode === 'cloud') {
    void promptSnippetsApi
      .render(
        snippet.id,
        { values: {}, context: ctx },
        { skipGlobalToast: true, skipRetry: true },
      )
      .then((res) => {
        onInsert(res.rendered);
        onBumped(snippet.id);
      })
      .catch(() => {
        onInsert(
          renderSnippetLocally(snippet.content, [], {}, localCtx, texts)
            .rendered,
        );
      });
    return;
  }
  onInsert(
    renderSnippetLocally(snippet.content, [], {}, localCtx, texts).rendered,
  );
}

async function saveCloudSnippet(
  editingSnippet: PromptSnippet | null,
  data: SnippetEditorSubmitData,
  employeeId: string | null | undefined,
  texts: PromptLibraryTexts,
): Promise<void> {
  const shared = {
    title: data.title,
    description: data.description,
    content: data.content,
    scope: data.scope,
    category: data.category,
    slashCommand: data.slashCommand,
    variables: data.variables,
    isPinned: data.isPinned,
    ...(data.commitMessage ? { commitMessage: data.commitMessage } : {}),
  };
  if (editingSnippet) {
    await promptSnippetsApi.update(editingSnippet.id, shared, {
      skipGlobalToast: true,
    });
    message.success(texts.saveSuccess);
    return;
  }
  await promptSnippetsApi.create(
    { ...shared, ...(employeeId ? { employeeId } : {}) },
    { skipGlobalToast: true },
  );
  message.success(texts.createSuccess);
}

function sortPinnedSnippets(items: PromptSnippet[]): PromptSnippet[] {
  return [...items].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.usageCount !== b.usageCount) return b.usageCount - a.usageCount;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export interface UsePromptLibraryOptions {
  open: boolean;
  tab: 'history' | 'library';
  employeeId?: string | null;
  currentUser: { id?: number; username?: string; role?: string } | null | undefined;
  texts: PromptLibraryTexts;
  onInsert: (text: string) => void;
  onClosePopover: () => void;
  onSwitchToLibraryTab: () => void;
}

function useCloudSnippetList(
  open: boolean,
  tab: 'history' | 'library',
  localEntries: PromptEntry[],
  onFallbackLocal: (entries: PromptEntry[]) => void,
) {
  const [mode, setMode] = useState<'cloud' | 'offline'>('cloud');
  const [cloudSnippets, setCloudSnippets] = useState<PromptSnippet[]>([]);
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const [scope, setScope] = useState<PromptSnippetQueryScope>('all');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedKeyword(keyword.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const fetchCloudSnippets = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++fetchSeqRef.current;

    setLoading(true);
    try {
      const res = await promptSnippetsApi.list(
        {
          scope,
          q: debouncedKeyword || undefined,
          category: selectedCategory || undefined,
          page: 1,
          pageSize: 100,
        },
        { signal: controller.signal, skipGlobalToast: true, skipRetry: true },
      );
      if (seq !== fetchSeqRef.current) return;
      setCloudSnippets(res.items);
      setMode('cloud');
      setKnownCategories((prev) => {
        const next = new Set(prev);
        for (const item of res.items) {
          if (item.category?.trim()) next.add(item.category.trim());
        }
        return [...next];
      });
    } catch (err: unknown) {
      if (seq !== fetchSeqRef.current || isAbortError(err)) return;
      setMode('offline');
      onFallbackLocal(loadLibrary());
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [scope, debouncedKeyword, selectedCategory, onFallbackLocal]);

  useEffect(() => {
    if (!open) abortRef.current?.abort();
  }, [open]);

  useEffect(() => {
    if (!open || tab !== 'library') return;
    void fetchCloudSnippets();
  }, [open, tab, fetchCloudSnippets]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const visibleSnippets = useMemo<PromptSnippet[]>(() => {
    if (mode === 'cloud') return cloudSnippets;
    if (scope === 'team') return [];
    return filterLibrary(localEntries, keyword).map(localEntryToSnippet);
  }, [mode, cloudSnippets, scope, localEntries, keyword]);

  const categoryPills = useMemo(() => {
    if (mode !== 'cloud') return [];
    const set = new Set(knownCategories);
    if (selectedCategory) set.add(selectedCategory);
    return [...set];
  }, [mode, knownCategories, selectedCategory]);

  return {
    mode,
    setMode,
    setCloudSnippets,
    knownCategories,
    loading,
    scope,
    setScope,
    keyword,
    setKeyword,
    selectedCategory,
    setSelectedCategory,
    visibleSnippets,
    categoryPills,
    fetchCloudSnippets,
  };
}

export function usePromptLibrary({
  open,
  tab,
  employeeId,
  currentUser,
  texts,
  onInsert,
  onClosePopover,
  onSwitchToLibraryTab,
}: UsePromptLibraryOptions) {
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [localEntries, setLocalEntries] = useState<PromptEntry[]>(() =>
    loadLibrary(),
  );
  const [syncingLocal, setSyncingLocal] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSnippet, setEditingSnippet] = useState<PromptSnippet | null>(
    null,
  );
  const [editorSubmitting, setEditorSubmitting] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  const [varSnippet, setVarSnippet] = useState<PromptSnippet | null>(null);
  const [varSubmitting, setVarSubmitting] = useState(false);
  const [varError, setVarError] = useState<string | null>(null);

  const [historySnippet, setHistorySnippet] = useState<PromptSnippet | null>(
    null,
  );

  const list = useCloudSnippetList(open, tab, localEntries, setLocalEntries);
  const {
    mode,
    setMode,
    setCloudSnippets,
    knownCategories,
    loading,
    scope,
    setScope,
    keyword,
    setKeyword,
    selectedCategory,
    setSelectedCategory,
    visibleSnippets,
    categoryPills,
    fetchCloudSnippets,
  } = list;

  useEffect(() => {
    if (!open) return;
    setHistory(loadHistory());
    setLocalEntries(loadLibrary());
  }, [open]);

  const persistLocalLibrary = (next: PromptEntry[]) => {
    setLocalEntries(next);
    saveLibrary(next);
  };

  const bumpSnippetUsage = (snippetId: string) => {
    setCloudSnippets((prev) =>
      prev.map((item) =>
        item.id === snippetId
          ? { ...item, usageCount: item.usageCount + 1 }
          : item,
      ),
    );
  };

  const handleSnippetClick = (snippet: PromptSnippet) => {
    const detectedMacros = extractMacroNames(snippet.content);
    if (hasSnippetVariables(snippet) || detectedMacros.includes('CLIPBOARD')) {
      setVarError(null);
      setVarSnippet(snippet);
      onClosePopover();
      return;
    }

    if (detectedMacros.length > 0) {
      onClosePopover();
      resolveAutoMacroSnippet(
        snippet,
        mode,
        employeeId,
        currentUser,
        texts,
        onInsert,
        bumpSnippetUsage,
      );
      return;
    }

    onInsert(snippet.content);
    onClosePopover();
    if (mode === 'cloud') {
      bumpSnippetUsage(snippet.id);
      void promptSnippetsApi
        .render(
          snippet.id,
          { values: {} },
          { skipGlobalToast: true, skipRetry: true },
        )
        .catch(() => {
          // 计数失败不打扰已完成的直插操作
        });
    }
  };

  const handleRenderVariables = async (
    snippet: PromptSnippet,
    values: Record<string, string>,
    context?: RenderPromptSnippetContext,
  ): Promise<RenderPromptSnippetResponse | null> => {
    setVarSubmitting(true);
    setVarError(null);
    try {
      const result =
        mode === 'cloud'
          ? await promptSnippetsApi.render(
              snippet.id,
              context ? { values, context } : { values },
              { skipGlobalToast: true },
            )
          : renderSnippetLocally(
              snippet.content,
              resolveSnippetVariables(snippet),
              values,
              {
                ...context,
                userName: currentUser?.username ?? null,
                userRole: currentUser?.role ?? null,
              },
              texts,
            );

      if (
        result.missingRequired.length > 0 ||
        (result.validationErrors && result.validationErrors.length > 0)
      ) {
        return result;
      }

      onInsert(result.rendered);
      if (mode === 'cloud') bumpSnippetUsage(snippet.id);
      setVarSnippet(null);
      return result;
    } catch (err: unknown) {
      setVarError(getErrMsg(err, texts.renderFailed));
      return null;
    } finally {
      setVarSubmitting(false);
    }
  };

  const handleSyncLocalToCloud = async () => {
    const entries = loadLibrary();
    if (entries.length === 0 || syncingLocal) return;
    setSyncingLocal(true);
    try {
      const res = await promptSnippetsApi.importLocal(
        {
          entries: entries.map((entry) => ({
            id: entry.id,
            title: entry.title,
            content: entry.content,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          })),
        },
        { skipGlobalToast: true },
      );
      persistLocalLibrary([]);
      message.success(texts.syncSuccess(res.imported, res.skipped));
      setMode('cloud');
      if (tab !== 'library') onSwitchToLibraryTab();
      else void fetchCloudSnippets();
    } catch (err: unknown) {
      showApiError(err, texts.syncFailed);
    } finally {
      setSyncingLocal(false);
    }
  };

  const handleSaveEditor = async (data: SnippetEditorSubmitData) => {
    if (mode === 'offline') {
      persistLocalLibrary(
        editingSnippet
          ? updatePromptEntry(localEntries, editingSnippet.id, {
              title: data.title,
              content: data.content,
            })
          : addPromptEntry(localEntries, {
              title: data.title,
              content: data.content,
            }),
      );
      setEditorOpen(false);
      setEditingSnippet(null);
      return;
    }

    setEditorSubmitting(true);
    setEditorError(null);
    try {
      await saveCloudSnippet(editingSnippet, data, employeeId, texts);
      setEditorOpen(false);
      setEditingSnippet(null);
      await fetchCloudSnippets();
    } catch (err: unknown) {
      setEditorError(getErrMsg(err));
    } finally {
      setEditorSubmitting(false);
    }
  };

  const handleDelete = async (snippet: PromptSnippet) => {
    if (mode === 'offline') {
      persistLocalLibrary(removePromptEntry(localEntries, snippet.id));
      return;
    }
    try {
      await promptSnippetsApi.remove(snippet.id);
      setCloudSnippets((prev) => prev.filter((item) => item.id !== snippet.id));
      message.success(texts.deleteSuccess);
    } catch (err: unknown) {
      showApiError(err);
    }
  };

  const handleTogglePin = async (snippet: PromptSnippet) => {
    if (mode !== 'cloud') return;
    try {
      const updated = await promptSnippetsApi.update(snippet.id, {
        isPinned: !snippet.isPinned,
      });
      setCloudSnippets((prev) =>
        sortPinnedSnippets(
          prev.map((item) => (item.id === snippet.id ? updated : item)),
        ),
      );
    } catch (err: unknown) {
      showApiError(err);
    }
  };

  const handleVersionRestored = (res: RestorePromptSnippetVersionResponse) => {
    setCloudSnippets((prev) =>
      prev.map((item) => (item.id === res.snippet.id ? res.snippet : item)),
    );
    setHistorySnippet(res.snippet);
    setEditingSnippet((prev) =>
      prev && prev.id === res.snippet.id ? res.snippet : prev,
    );
  };

  return {
    history,
    localEntries,
    mode,
    knownCategories,
    loading,
    syncingLocal,
    scope,
    setScope,
    keyword,
    setKeyword,
    selectedCategory,
    setSelectedCategory,
    visibleSnippets,
    categoryPills,
    editorOpen,
    setEditorOpen,
    editingSnippet,
    setEditingSnippet,
    editorSubmitting,
    editorError,
    setEditorError,
    varSnippet,
    setVarSnippet,
    varSubmitting,
    varError,
    setVarError,
    historySnippet,
    setHistorySnippet,
    fetchCloudSnippets,
    handleSnippetClick,
    handleRenderVariables,
    handleSyncLocalToCloud,
    handleSaveEditor,
    handleDelete,
    handleTogglePin,
    handleVersionRestored,
  };
}
