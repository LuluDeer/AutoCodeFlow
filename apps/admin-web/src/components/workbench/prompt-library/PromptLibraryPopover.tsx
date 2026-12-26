/**
 * R40-S8：输入框「常用语 / 发送历史」弹层。
 *
 * - 两个 Tab：发送历史（一键填入草稿）、常用语（新建 / 编辑 / 删除 / 填入）；
 * - 数据持久化在 localStorage（纯函数层容错）；插入只填草稿，不自动发送；
 * - 文案走 `workbenchPrefs.*` 词条，单元由 UnitBoundary 预载。
 */
import { useEffect, useState } from 'react';
import { Button, Empty, Input, Modal, Popover, Tabs } from 'antd';
import {
  BookOutlined,
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import UnitBoundary from '../../../i18n/UnitBoundary';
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
import './PromptLibraryPopover.css';

export interface PromptLibraryPopoverProps {
  /** 把文本填入当前草稿（光标处/末尾由 Composer 负责）；不自动发送。 */
  onInsert: (text: string) => void;
}

export default function PromptLibraryPopover({
  onInsert,
}: PromptLibraryPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'history' | 'library'>('history');
  const [entries, setEntries] = useState<PromptEntry[]>(() => loadLibrary());
  const [history, setHistory] = useState<string[]>(() => loadHistory());
  const [keyword, setKeyword] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [titleValue, setTitleValue] = useState('');
  const [contentValue, setContentValue] = useState('');

  // 每次打开弹层时重读历史（Composer 发送后会刷新落盘）。
  useEffect(() => {
    if (open) {
      setEntries(loadLibrary());
      setHistory(loadHistory());
    }
  }, [open]);

  const persistLibrary = (next: PromptEntry[]) => {
    setEntries(next);
    saveLibrary(next);
  };

  const handleInsert = (text: string) => {
    onInsert(text);
    setOpen(false);
  };

  const openCreate = () => {
    setEditingId(undefined);
    setTitleValue('');
    setContentValue('');
    setModalOpen(true);
  };

  const openEdit = (entry: PromptEntry) => {
    setEditingId(entry.id);
    setTitleValue(entry.title);
    setContentValue(entry.content);
    setModalOpen(true);
  };

  const handleSave = () => {
    const content = contentValue.trim();
    if (!content) return;
    if (editingId) {
      persistLibrary(
        updatePromptEntry(entries, editingId, { title: titleValue, content }),
      );
    } else {
      persistLibrary(addPromptEntry(entries, { title: titleValue, content }));
    }
    setModalOpen(false);
    setEditingId(undefined);
    setTitleValue('');
    setContentValue('');
  };

  const handleDelete = (id: string) => {
    persistLibrary(removePromptEntry(entries, id));
  };

  const visibleEntries = filterLibrary(entries, keyword);

  const historyPanel = (
    <div
      className="cxwb-prompt-history"
      data-testid="workbench-prefs-history-tab"
    >
      {history.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('workbenchPrefs.library.emptyHistory')}
        />
      ) : (
        history.map((item, index) => (
          <button
            key={`${index}-${item}`}
            type="button"
            className="cxwb-prompt-row"
            onClick={() => handleInsert(item)}
            data-testid="workbench-prefs-history-item"
          >
            <HistoryOutlined aria-hidden />
            <span className="cxwb-prompt-row-text" title={item}>
              {item}
            </span>
          </button>
        ))
      )}
    </div>
  );

  const libraryPanel = (
    <div
      className="cxwb-prompt-library"
      data-testid="workbench-prefs-library-tab"
    >
      <div className="cxwb-prompt-toolbar">
        <Input
          size="small"
          allowClear
          aria-label={t('workbenchPrefs.library.searchPlaceholder')}
          placeholder={t('workbenchPrefs.library.searchPlaceholder')}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          prefix={<BookOutlined aria-hidden />}
        />
        <Button
          size="small"
          type="dashed"
          icon={<PlusOutlined aria-hidden />}
          onClick={openCreate}
          data-testid="workbench-prefs-library-add"
        >
          {t('workbenchPrefs.library.add')}
        </Button>
      </div>
      {visibleEntries.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('workbenchPrefs.library.emptyLibrary')}
        />
      ) : (
        visibleEntries.map((entry) => (
          <div
            key={entry.id}
            className="cxwb-prompt-row cxwb-prompt-row--group"
          >
            <button
              type="button"
              className="cxwb-prompt-row-main"
              onClick={() => handleInsert(entry.content)}
              data-testid="workbench-prefs-library-item"
            >
              <span className="cxwb-prompt-row-title" title={entry.title}>
                {entry.title}
              </span>
              <span className="cxwb-prompt-row-text" title={entry.content}>
                {entry.content}
              </span>
            </button>
            <span className="cxwb-prompt-row-actions">
              <Button
                type="text"
                size="small"
                aria-label={t('workbenchPrefs.library.edit')}
                icon={<EditOutlined aria-hidden />}
                onClick={() => openEdit(entry)}
                data-testid="workbench-prefs-library-edit"
              />
              <Button
                type="text"
                size="small"
                danger
                aria-label={t('workbenchPrefs.library.delete')}
                icon={<DeleteOutlined aria-hidden />}
                onClick={() => handleDelete(entry.id)}
                data-testid="workbench-prefs-library-delete"
              />
            </span>
          </div>
        ))
      )}
    </div>
  );

  return (
    <UnitBoundary unit="workbenchPrefs">
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger="click"
        placement="top"
        destroyOnHidden
        content={
          <div className="cxwb-prompt-panel">
            <Tabs
              size="small"
              activeKey={tab}
              onChange={(key) => setTab(key as 'history' | 'library')}
              items={[
                {
                  key: 'history',
                  label: t('workbenchPrefs.library.tabHistory'),
                  children: historyPanel,
                },
                {
                  key: 'library',
                  label: t('workbenchPrefs.library.tabLibrary'),
                  children: libraryPanel,
                },
              ]}
            />
          </div>
        }
      >
        <Button
          type="text"
          size="small"
          icon={<BookOutlined aria-hidden />}
          aria-label={t('workbenchPrefs.library.button')}
          data-testid="workbench-prefs-library-button"
        >
          <span className="cxwb-prompt-library-label">
            {t('workbenchPrefs.library.button')}
          </span>
        </Button>
      </Popover>
      <Modal
        open={modalOpen}
        title={
          editingId
            ? t('workbenchPrefs.library.editTitle')
            : t('workbenchPrefs.library.add')
        }
        onCancel={() => setModalOpen(false)}
        destroyOnHidden
        width={420}
        footer={[
          <Button
            key="cancel"
            data-testid="workbench-prefs-library-cancel"
            onClick={() => setModalOpen(false)}
          >
            {t('workbenchPrefs.library.cancel')}
          </Button>,
          <Button
            key="ok"
            type="primary"
            data-testid="workbench-prefs-library-save"
            onClick={handleSave}
          >
            {t('workbenchPrefs.library.save')}
          </Button>,
        ]}
      >
        <div style={{ marginBottom: 8 }}>
          {t('workbenchPrefs.library.titleLabel')}
        </div>
        <Input
          aria-label={t('workbenchPrefs.library.titleLabel')}
          placeholder={t('workbenchPrefs.library.titlePlaceholder')}
          maxLength={40}
          value={titleValue}
          onChange={(event) => setTitleValue(event.target.value)}
          style={{ marginBottom: 12 }}
        />
        <div style={{ marginBottom: 8 }}>
          {t('workbenchPrefs.library.contentLabel')}
        </div>
        <Input.TextArea
          aria-label={t('workbenchPrefs.library.contentLabel')}
          placeholder={t('workbenchPrefs.library.contentPlaceholder')}
          rows={4}
          maxLength={4000}
          value={contentValue}
          onChange={(event) => setContentValue(event.target.value)}
        />
      </Modal>
    </UnitBoundary>
  );
}
