/**
 * C11 员工常用语库 Popover：挂在 SessionComposer 的「最近发送历史」旁。
 *
 * 边界（有意不做的事，避免把本地小功能做成第二个事实源）：
 *  - **每员工私有**：存储 key 由 `prompt-library.ts` 的 `promptLibraryStorageKey`
 *    生成（`acf.employee.prompts.<employeeId>`），组件只透传 employeeId。
 *  - **无云端同步 / 无跨用户共享**：不碰 api.ts、不碰 IPC、不发网络请求。
 *  - **不改 composer 语义**：点选只 `onPick(body)` 把正文放进输入框，不自动发送；
 *    draft 由父组件持有，本组件不写草稿。
 *  - **存储异常不打扰对话**：模型层已 try/catch + 内存兜底，组件不额外弹错。
 */
import React, { useEffect, useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from '../ui';
import {
  addPromptEntry,
  PROMPT_LIMIT,
  readPromptLibrary,
  removePromptEntry,
  searchPromptEntries,
  summarizePromptBody,
  writePromptLibrary,
  type PromptEntry,
  type PromptStorageLike,
} from './prompt-library';
import { tPromptLibrary } from './prompt-library-texts';

export interface PromptLibraryMenuProps {
  employeeId: string;
  /** 当前输入框内容：用作「把当前输入存为常用语」的正文。 */
  draft: string;
  /** 点选常用语：把该条正文插回输入框（由父组件决定是否替换/追加）。 */
  onPick: (text: string) => void;
  /** 可选注入存储（selftest 用）；省略时走 localStorage / 内存兜底。 */
  storage?: PromptStorageLike | null;
}

export function PromptLibraryMenu({
  employeeId,
  draft,
  onPick,
  storage,
}: PromptLibraryMenuProps): React.JSX.Element {
  const [entries, setEntries] = useState<PromptEntry[]>(() => readPromptLibrary(employeeId, storage));
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 切员工重读：不同员工各有一份，不串号。
  useEffect(() => {
    setEntries(readPromptLibrary(employeeId, storage));
  }, [employeeId]);

  const persist = (next: PromptEntry[]): void => {
    setEntries(writePromptLibrary(employeeId, next, storage));
  };

  const saveDraft = (): void => {
    const body = draft.trim();
    if (!body) {
      setNotice(tPromptLibrary('prompt.library.draftEmpty'));
      return;
    }
    const result = addPromptEntry(entries, { title: titleDraft, body }, Date.now());
    if (!result.entry) {
      setNotice(tPromptLibrary('prompt.library.draftEmpty'));
      return;
    }
    persist(result.entries);
    setTitleDraft('');
    setNotice(result.evicted
      ? tPromptLibrary('prompt.library.evicted', PROMPT_LIMIT, result.evicted.title)
      : tPromptLibrary('prompt.library.saved'));
  };

  const dropEntry = (entry: PromptEntry): void => {
    persist(removePromptEntry(entries, entry.id));
    setConfirmId(null);
    setNotice(tPromptLibrary('prompt.library.deleted'));
  };

  const visible = searchPromptEntries(entries, query);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setConfirmId(null);
          setQuery('');
          setNotice(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          title={tPromptLibrary('prompt.library.button')}
          aria-label={tPromptLibrary('prompt.library.button')}
          data-testid="prompt-library-trigger"
        >
          <Bookmark className="size-3.5" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-ui-xs font-medium text-fg-primary">{tPromptLibrary('prompt.library.title')}</p>
          <span className="tabular-nums text-ui-xs text-fg-subtle">
            {tPromptLibrary('prompt.library.count', entries.length)}
          </span>
        </div>
        <p className="text-ui-xs text-fg-subtle">{tPromptLibrary('prompt.library.hint')}</p>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tPromptLibrary('prompt.library.search')}
          aria-label={tPromptLibrary('prompt.library.search')}
          data-testid="prompt-library-search"
          className="h-7 text-ui-xs"
        />
        {entries.length === 0 ? (
          <p data-testid="prompt-library-empty" className="px-2 py-3 text-ui-xs text-fg-muted">
            {tPromptLibrary('prompt.library.empty')}
          </p>
        ) : visible.length === 0 ? (
          <p data-testid="prompt-library-no-match" className="px-2 py-3 text-ui-xs text-fg-muted">
            {tPromptLibrary('prompt.library.noMatch')}
          </p>
        ) : (
          <ul className="max-h-56 overflow-y-auto">
            {visible.map((entry) => (
              <li key={entry.id} className="flex items-start gap-1 rounded-sm hover:bg-subtle">
                <button
                  type="button"
                  data-testid="prompt-library-item"
                  data-entry-id={entry.id}
                  title={entry.body}
                  className="min-w-0 flex-1 rounded-sm px-2 py-1.5 text-left"
                  onClick={() => {
                    onPick(entry.body);
                    setOpen(false);
                  }}
                >
                  <span className="block truncate text-ui-xs font-medium text-fg-primary">{entry.title}</span>
                  <span className="block truncate text-ui-xs text-fg-subtle">
                    {summarizePromptBody(entry.body)}
                  </span>
                </button>
                {confirmId === entry.id ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="xs"
                    data-testid="prompt-library-delete-confirm"
                    onClick={() => dropEntry(entry)}
                  >
                    {tPromptLibrary('prompt.library.deleteConfirm')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    title={tPromptLibrary('prompt.library.delete')}
                    aria-label={tPromptLibrary('prompt.library.delete')}
                    data-testid="prompt-library-delete"
                    data-entry-id={entry.id}
                    onClick={() => {
                      setConfirmId(entry.id);
                      setNotice(null);
                    }}
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-1 border-t border-border-subtle pt-2">
          <p className="text-ui-xs font-medium text-fg-primary">{tPromptLibrary('prompt.library.saveTitle')}</p>
          <div className="flex items-center gap-1">
            <Input
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              placeholder={tPromptLibrary('prompt.library.titlePlaceholder')}
              aria-label={tPromptLibrary('prompt.library.titlePlaceholder')}
              data-testid="prompt-library-title-input"
              className="h-7 min-w-0 flex-1 text-ui-xs"
              maxLength={80}
            />
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!draft.trim()}
              title={tPromptLibrary('prompt.library.saveHint')}
              data-testid="prompt-library-save"
              onClick={saveDraft}
            >
              {tPromptLibrary('prompt.library.save')}
            </Button>
          </div>
          <p className="text-ui-xs text-fg-subtle">
            {tPromptLibrary('prompt.library.limit', PROMPT_LIMIT)}
          </p>
          {notice ? (
            <p data-testid="prompt-library-notice" className="text-ui-xs text-fg-muted">
              {notice}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default PromptLibraryMenu;
