/**
 * R40-S8：会话行右侧轻量「更多」菜单（置顶/重命名/归档）。
 *
 * - 触发器是 `type="text"` 紧凑小图标按钮，不挤压标题宽度；
 * - 点击事件向上 stopPropagation，避免触发行选中；
 * - 菜单与重命名弹窗的文案走 `workbenchPrefs.*` 词条。
 */
import { useState, type CSSProperties } from 'react';
import { Popover, Tooltip } from 'antd';
import {
  EditOutlined,
  InboxOutlined,
  MoreOutlined,
  PushpinOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import UnitBoundary from '../../../i18n/UnitBoundary';
import RenameSessionModal from './RenameSessionModal';

export interface SessionRowMoreMenuProps {
  sessionId: string;
  pinned: boolean;
  archived: boolean;
  customTitle?: string;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onRename: (title: string) => void;
}

export default function SessionRowMoreMenu({
  pinned,
  archived,
  customTitle,
  onTogglePin,
  onToggleArchive,
  onRename,
}: SessionRowMoreMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);

  const close = () => setOpen(false);

  const handlePin = () => {
    onTogglePin();
    close();
  };

  const handleArchive = () => {
    onToggleArchive();
    close();
  };

  const handleRenameClick = () => {
    close();
    setRenameOpen(true);
  };

  const menuItemStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    padding: '6px 10px',
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    textAlign: 'left',
    fontSize: 13,
  };

  return (
    <UnitBoundary unit="workbenchPrefs">
      <span
        className="cxwb-session-prefs"
        // 阻止冒泡到外层会话行按钮，避免点开菜单时触发 onRestore。
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <Popover
          open={open}
          onOpenChange={setOpen}
          trigger="click"
          placement="bottomRight"
          destroyOnHidden
          content={
            <div className="cxwb-session-prefs-menu" role="menu">
              <button
                type="button"
                style={menuItemStyle}
                onClick={handlePin}
                data-testid="workbench-prefs-toggle-pin"
              >
                <PushpinOutlined aria-hidden />
                {pinned
                  ? t('workbenchPrefs.session.unpin')
                  : t('workbenchPrefs.session.pin')}
              </button>
              <button
                type="button"
                style={menuItemStyle}
                onClick={handleRenameClick}
                data-testid="workbench-prefs-rename"
              >
                <EditOutlined aria-hidden />
                {t('workbenchPrefs.session.rename')}
              </button>
              <button
                type="button"
                style={menuItemStyle}
                onClick={handleArchive}
                data-testid="workbench-prefs-toggle-archive"
              >
                <InboxOutlined aria-hidden />
                {archived
                  ? t('workbenchPrefs.session.unarchive')
                  : t('workbenchPrefs.session.archive')}
              </button>
            </div>
          }
        >
          <Tooltip
            title={t('workbenchPrefs.session.moreActions')}
            placement="bottom"
          >
            <span
              role="button"
              tabIndex={0}
              aria-label={t('workbenchPrefs.session.moreActions')}
              data-testid="workbench-prefs-row-more"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <MoreOutlined aria-hidden />
            </span>
          </Tooltip>
        </Popover>
        <RenameSessionModal
          open={renameOpen}
          initialValue={customTitle}
          onCancel={() => setRenameOpen(false)}
          onConfirm={(title) => {
            onRename(title);
            setRenameOpen(false);
          }}
        />
      </span>
    </UnitBoundary>
  );
}
