import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppstoreOutlined, BgColorsOutlined, BookOutlined, BugOutlined,
  CaretDownOutlined, CaretRightOutlined, CheckOutlined, CodeOutlined,
  DeleteOutlined, EditOutlined, EllipsisOutlined, FolderAddOutlined,
  FolderOpenOutlined, FolderOutlined, LockOutlined, PlusOutlined,
  ProjectOutlined, ReloadOutlined, RocketOutlined, SearchOutlined,
  SlidersOutlined, StarOutlined, TeamOutlined,
} from '@ant-design/icons';
import {
  Button, Dropdown, Input, Modal, Popover, Radio, Spin, Tooltip, theme,
  type MenuProps,
} from 'antd';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  MAX_PRIVATE_SESSION_FOLDERS, SESSION_FOLDER_COLOR_PRESETS,
  SESSION_FOLDER_DRAG_MIME, SESSION_FOLDER_ICON_KEYS, SESSION_FOLDER_NAME_MAX_LENGTH,
  addSessionsToFolder, createSessionFolder, deleteSessionFolder, listSessionFolders,
  readSessionDragData, rebuildSessionFolderMap, removeSessionFromFolder,
  sessionFolderStore, updateSessionFolder,
  type AgentSessionFolderListDto, type AgentSessionFolderScope,
  type AgentSessionFolderViewDto, type FolderSessionsMutationResultDto,
  type SessionFolderScopeFilter, type SessionFoldersSnapshot,
} from '../../api/sessionFolders';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import { FolderContextBadge, FolderContextModal } from './FolderContextModal';

type BiFn = (zh: string, en: string) => string;

function useBilingual(): BiFn {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase().startsWith('zh');
  return useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);
}

function isAbortedError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'AbortError' || e.name === 'CanceledError' || e.code === 'ERR_CANCELED';
}

function hasSessionDropData(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  return types.includes(SESSION_FOLDER_DRAG_MIME) || types.includes('text/plain');
}

const ELLIPSIS: React.CSSProperties = {
  flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};
const CENTER_BTN: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, cursor: 'pointer',
};

const ICON_MAP: Record<string, React.ComponentType<{ style?: React.CSSProperties }>> = {
  project: ProjectOutlined, code: CodeOutlined, bug: BugOutlined,
  rocket: RocketOutlined, star: StarOutlined, team: TeamOutlined, book: BookOutlined,
};

function renderFolderGlyph(iconKey: string | null | undefined, active: boolean, color?: string | null) {
  const raw = iconKey?.trim() ?? '';
  const key = raw.toLowerCase();
  const style: React.CSSProperties = { fontSize: 13, lineHeight: 1, color: color || undefined, flexShrink: 0 };
  const Comp = ICON_MAP[key];
  if (Comp) return <Comp style={style} aria-hidden />;
  if (raw && key !== 'folder' && [...raw].length <= 2) {
    return <span style={{ fontSize: 12, lineHeight: 1, flexShrink: 0 }} aria-hidden>{raw}</span>;
  }
  return active ? <FolderOpenOutlined style={style} aria-hidden /> : <FolderOutlined style={style} aria-hidden />;
}

function ColorDot({ color, borderFallback }: { color: string | null; borderFallback: string }) {
  return (
    <span
      aria-hidden
      style={{
        width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
        background: color || 'transparent',
        border: color ? 'none' : `1.5px solid ${borderFallback}`,
      }}
    />
  );
}

/* ── 色板与图标快选 ────────────────────────────────────────────────────── */

function ColorIconPicker({
  color, icon, onColorChange, onIconChange, bi,
}: {
  color: string | null;
  icon: string | null;
  onColorChange: (c: string | null) => void;
  onIconChange: (i: string | null) => void;
  bi: BiFn;
}) {
  const { token } = theme.useToken();
  const activeIcon = icon?.trim() || 'folder';
  const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 500, color: token.colorTextSecondary, marginBottom: 8 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <div style={labelStyle}>{bi('颜色标签', 'Color tag')}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <Tooltip title={bi('默认无色', 'Default')}>
            <button
              type="button" aria-label={bi('默认无色', 'Default')} aria-pressed={!color}
              onClick={() => onColorChange(null)}
              style={{
                ...CENTER_BTN, width: 24, height: 24, borderRadius: '50%', fontSize: 11,
                border: !color ? `2px solid ${token.colorPrimary}` : `1px dashed ${token.colorBorder}`,
                background: token.colorBgContainer, color: token.colorPrimary,
              }}
            >
              {!color ? <CheckOutlined /> : null}
            </button>
          </Tooltip>
          {SESSION_FOLDER_COLOR_PRESETS.map((preset) => {
            const selected = color?.toLowerCase() === preset.toLowerCase();
            return (
              <button
                key={preset} type="button" aria-label={preset} aria-pressed={selected}
                onClick={() => onColorChange(preset)}
                style={{
                  ...CENTER_BTN, width: 24, height: 24, borderRadius: '50%', fontSize: 11,
                  border: selected ? `2px solid ${token.colorBgContainer}` : '1px solid transparent',
                  boxShadow: selected ? `0 0 0 2px ${preset}` : 'none',
                  background: preset, color: '#ffffff',
                }}
              >
                {selected ? <CheckOutlined /> : null}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div style={labelStyle}>{bi('图标', 'Icon')}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {SESSION_FOLDER_ICON_KEYS.map((key) => {
            const selected = activeIcon === key;
            return (
              <button
                key={key} type="button" aria-label={key} aria-pressed={selected}
                onClick={() => onIconChange(key)}
                style={{
                  ...CENTER_BTN, width: 30, height: 30, borderRadius: token.borderRadiusSM,
                  border: `1px solid ${selected ? token.colorPrimary : token.colorBorderSecondary}`,
                  background: selected ? token.colorPrimaryBg : token.colorBgContainer,
                  color: selected ? token.colorPrimary : token.colorTextSecondary,
                }}
              >
                {renderFolderGlyph(key, selected, selected ? (color || token.colorPrimary) : undefined)}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ── 单行文件夹节点（颜色圆点 + 图标 + 名称 + 计数徽标 + ... 菜单 + 拖拽落点） ── */

interface FolderRowProps {
  folder: AgentSessionFolderViewDto;
  selected: boolean;
  dropTarget: boolean;
  dropBusy: boolean;
  showTeamBadge: boolean;
  editable: boolean;
  bi: BiFn;
  onSelect: (folder: AgentSessionFolderViewDto) => void;
  onAction: (folder: AgentSessionFolderViewDto, action: 'context' | 'rename' | 'color' | 'delete') => void;
  onDragOverFolder: (folderId: string) => void;
  onDragLeaveFolder: (folderId: string) => void;
  onDropSession: (folder: AgentSessionFolderViewDto, e: React.DragEvent<HTMLDivElement>) => void;
}

function FolderRow({
  folder, selected, dropTarget, dropBusy, showTeamBadge, editable, bi,
  onSelect, onAction, onDragOverFolder, onDragLeaveFolder, onDropSession,
}: FolderRowProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);

  const menu: MenuProps = useMemo(() => {
    if (!editable) {
      return {
        items: [
          { key: 'context', icon: <SlidersOutlined />, label: bi('查看上下文', 'View context') },
          { type: 'divider' },
          { key: 'ro', label: bi('仅创建者或管理员可编辑', 'Owner or admin only'), disabled: true },
        ],
        onClick: ({ key, domEvent }) => {
          domEvent.stopPropagation();
          if (key === 'context') onAction(folder, 'context');
        },
      };
    }
    return {
      items: [
        { key: 'context', icon: <SlidersOutlined />, label: bi('配置上下文', 'Context settings') },
        { type: 'divider' },
        { key: 'rename', icon: <EditOutlined />, label: bi('重命名', 'Rename') },
        { key: 'color', icon: <BgColorsOutlined />, label: bi('更改颜色与图标', 'Color & icon') },
        { type: 'divider' },
        { key: 'delete', icon: <DeleteOutlined />, label: bi('删除文件夹', 'Delete folder'), danger: true },
      ],
      onClick: ({ key, domEvent }) => {
        domEvent.stopPropagation();
        if (key === 'context' || key === 'rename' || key === 'color' || key === 'delete') onAction(folder, key);
      },
    };
  }, [editable, bi, folder, onAction]);

  const bg = dropTarget ? token.colorPrimaryBgHover : selected ? token.colorPrimaryBg : hovered ? token.colorFillTertiary : 'transparent';

  return (
    <div
      data-testid="session-folder-row"
      data-folder-id={folder.id}
      data-drop-target={dropTarget ? 'true' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDragOver={(e) => {
        if (!hasSessionDropData(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        onDragOverFolder(folder.id);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onDragLeaveFolder(folder.id);
      }}
      onDrop={(e) => onDropSession(folder, e)}
      style={{
        display: 'flex', alignItems: 'center', gap: 4, borderRadius: token.borderRadiusSM,
        border: dropTarget ? `1px dashed ${token.colorPrimary}` : '1px solid transparent',
        background: bg, transition: 'background 120ms ease, border-color 120ms ease',
      }}
    >
      <button
        type="button" aria-current={selected ? 'true' : undefined} title={folder.name}
        onClick={() => onSelect(folder)}
        style={{
          flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 6,
          padding: '4px 6px', border: 'none', background: 'transparent', cursor: 'pointer',
          textAlign: 'left', fontSize: 12, lineHeight: '18px',
          color: selected ? token.colorPrimary : token.colorText, fontWeight: selected ? 600 : 400,
        }}
      >
        <ColorDot color={folder.color} borderFallback={token.colorTextQuaternary} />
        {renderFolderGlyph(folder.icon, selected, folder.color || (selected ? token.colorPrimary : token.colorTextSecondary))}
        <span style={ELLIPSIS}>{folder.name}</span>
        <FolderContextBadge folder={folder} bi={bi} />
        {showTeamBadge ? (
          <Tooltip title={bi('团队共享', 'Team shared')} placement="top">
            <TeamOutlined style={{ fontSize: 11, color: token.colorTextTertiary, flexShrink: 0 }} />
          </Tooltip>
        ) : null}
        {dropBusy ? <Spin size="small" /> : dropTarget ? (
          <span style={{ fontSize: 10, color: token.colorPrimary, fontWeight: 500, flexShrink: 0 }}>{bi('松开归入', 'Drop here')}</span>
        ) : (
          <span
            data-testid="session-folder-count"
            style={{
              flexShrink: 0, minWidth: 18, padding: '0 5px', borderRadius: 9, textAlign: 'center',
              fontSize: 11, lineHeight: '16px', fontVariantNumeric: 'tabular-nums',
              color: selected ? token.colorPrimary : token.colorTextTertiary,
              background: selected ? token.colorBgContainer : token.colorFillQuaternary,
            }}
          >
            {folder.sessionCount}
          </span>
        )}
      </button>

      <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
        <button
          type="button" data-testid="session-folder-more"
          aria-label={`${bi('更多操作', 'More actions')} · ${folder.name}`}
          onClick={(e) => e.stopPropagation()}
          style={{
            ...CENTER_BTN, flexShrink: 0, width: 22, height: 22, marginRight: 2, border: 'none',
            borderRadius: token.borderRadiusXS, background: 'transparent',
            color: token.colorTextTertiary, opacity: hovered || selected ? 1 : 0.45,
          }}
        >
          <EllipsisOutlined style={{ fontSize: 13 }} />
        </button>
      </Dropdown>
    </div>
  );
}

/* ── 轻弹窗集合（新建 / 重命名 / 改色与图标 / 删除确认） ───────────────── */

type FolderModalState =
  | { kind: 'create'; scope: AgentSessionFolderScope; color: string | null; icon: string | null }
  | { kind: 'rename'; folder: AgentSessionFolderViewDto }
  | { kind: 'color'; folder: AgentSessionFolderViewDto }
  | { kind: 'delete'; folder: AgentSessionFolderViewDto }
  | null;

function FolderActionModals({
  modal, lockedScope, privateCount, submitting, bi,
  onClose, onCreate, onRename, onUpdateStyle, onDelete,
}: {
  modal: FolderModalState;
  lockedScope?: AgentSessionFolderScope;
  privateCount: number;
  submitting: boolean;
  bi: BiFn;
  onClose: () => void;
  onCreate: (data: { name: string; scope: AgentSessionFolderScope; color: string | null; icon: string | null }) => void;
  onRename: (folder: AgentSessionFolderViewDto, name: string) => void;
  onUpdateStyle: (folder: AgentSessionFolderViewDto, color: string | null, icon: string | null) => void;
  onDelete: (folder: AgentSessionFolderViewDto) => void;
}) {
  const { token } = theme.useToken();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<AgentSessionFolderScope>('private');
  const [color, setColor] = useState<string | null>(SESSION_FOLDER_COLOR_PRESETS[0]);
  const [icon, setIcon] = useState<string | null>('folder');

  useEffect(() => {
    if (!modal) return;
    if (modal.kind === 'create') {
      setName(''); setScope(modal.scope); setColor(modal.color); setIcon(modal.icon);
    } else if (modal.kind === 'rename') {
      setName(modal.folder.name);
    } else if (modal.kind === 'color') {
      setColor(modal.folder.color); setIcon(modal.folder.icon || 'folder');
    }
  }, [modal]);

  if (!modal) return null;

  const quotaReached = modal.kind === 'create' && scope === 'private' && privateCount >= MAX_PRIVATE_SESSION_FOLDERS;
  const titles = {
    create: bi('新建会话文件夹', 'New session folder'),
    rename: bi('重命名文件夹', 'Rename folder'),
    color: bi('更改颜色与图标', 'Color & icon'),
    delete: bi('删除文件夹', 'Delete folder'),
  };
  const okTexts = { create: bi('创建', 'Create'), rename: bi('保存', 'Save'), color: bi('保存', 'Save'), delete: bi('确认删除', 'Delete') };
  const okDisabled = ((modal.kind === 'create' || modal.kind === 'rename') && !name.trim()) || quotaReached;

  const handleOk = () => {
    if (modal.kind === 'create') onCreate({ name: name.trim(), scope, color, icon });
    else if (modal.kind === 'rename') onRename(modal.folder, name.trim());
    else if (modal.kind === 'color') onUpdateStyle(modal.folder, color, icon);
    else onDelete(modal.folder);
  };

  return (
    <Modal
      open destroyOnHidden title={titles[modal.kind]} width={modal.kind === 'create' ? 400 : 370}
      okText={okTexts[modal.kind]} cancelText={bi('取消', 'Cancel')} confirmLoading={submitting}
      okButtonProps={{ danger: modal.kind === 'delete', disabled: okDisabled }}
      onCancel={onClose} onOk={handleOk}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 6 }}>
        {modal.kind === 'create' || modal.kind === 'rename' ? (
          <div>
            <div style={{ fontSize: 12, fontWeight: 500, color: token.colorTextSecondary, marginBottom: 6 }}>
              {bi('文件夹名称', 'Folder name')}
            </div>
            <Input
              autoFocus value={name} maxLength={SESSION_FOLDER_NAME_MAX_LENGTH} showCount
              data-testid="session-folder-name-input"
              placeholder={bi('如：生产故障排查 / Q4 需求分析', 'e.g. Prod incidents / Q4 specs')}
              onChange={(e) => setName(e.target.value)}
              onPressEnter={() => { if (!okDisabled) handleOk(); }}
            />
          </div>
        ) : null}

        {modal.kind === 'create' && !lockedScope ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 500, color: token.colorTextSecondary }}>{bi('可见范围', 'Visibility')}</span>
              {scope === 'private' ? (
                <span style={{ fontSize: 11, color: quotaReached ? token.colorError : token.colorTextTertiary }}>
                  {bi(`私有 ${privateCount}/${MAX_PRIVATE_SESSION_FOLDERS}`, `Private ${privateCount}/${MAX_PRIVATE_SESSION_FOLDERS}`)}
                </span>
              ) : null}
            </div>
            <Radio.Group
              value={scope} onChange={(e) => setScope(e.target.value as AgentSessionFolderScope)}
              optionType="button" buttonStyle="solid" size="small"
              style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' }}
            >
              <Radio.Button value="private" style={{ textAlign: 'center' }}><LockOutlined style={{ marginRight: 4 }} />{bi('私有', 'Private')}</Radio.Button>
              <Radio.Button value="team" style={{ textAlign: 'center' }}><TeamOutlined style={{ marginRight: 4 }} />{bi('团队', 'Team')}</Radio.Button>
            </Radio.Group>
            <div style={{ marginTop: 4, fontSize: 11, color: token.colorTextTertiary }}>
              {scope === 'private' ? bi('仅自己可见与管理', 'Only visible and editable by you') : bi('团队成员共享查看', 'Shared with team members')}
            </div>
          </div>
        ) : null}

        {modal.kind === 'color' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: token.borderRadiusSM, background: token.colorFillQuaternary, fontSize: 12 }}>
            <span style={{ fontSize: 11, color: token.colorTextTertiary }}>{bi('预览', 'Preview')}</span>
            <ColorDot color={color} borderFallback={token.colorTextQuaternary} />
            {renderFolderGlyph(icon, false, color || token.colorTextSecondary)}
            <span style={{ fontWeight: 500 }}>{modal.folder.name}</span>
          </div>
        ) : null}

        {modal.kind === 'create' || modal.kind === 'color' ? (
          <ColorIconPicker color={color} icon={icon} onColorChange={setColor} onIconChange={setIcon} bi={bi} />
        ) : null}

        {modal.kind === 'delete' ? (
          <p style={{ margin: 0, fontSize: 13, color: token.colorTextSecondary }}>
            {bi(
              `确定删除文件夹「${modal.folder.name}」？此操作仅解除会话归类关联，绝不会删除任何会话本体。`,
              `Delete folder "${modal.folder.name}"? Only folder associations are removed; sessions will never be deleted.`,
            )}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/* ── 主组件：SessionFoldersPanel ───────────────────────────────────────── */

export interface SessionFoldersPanelProps {
  /** 当前选中的文件夹 ID；`null` 表示「全部会话」 */
  selectedFolderId: string | null;
  /** 选中文件夹或该文件夹内会话变化时回调；「全部会话」回调 `(null, null)` */
  onSelectFolder: (folderId: string | null, sessionIds: string[] | null) => void;
  /** 可选项目过滤 ID（透传至 `GET /api/agent/session-folders?projectId=`） */
  projectId?: string;
  /** 可选锁定可见范围（缺省展示全部并提供「全部 / 私有 / 团队」切换） */
  scope?: AgentSessionFolderScope;
  /** 可选：全部会话总数，用于在「全部会话」行展示计数徽标 */
  totalSessionCount?: number;
  /** 可选：文件夹列表或反向映射变化时回调 */
  onFoldersChange?: (data: AgentSessionFolderListDto) => void;
  /** 是否默认折叠（默认 false） */
  defaultCollapsed?: boolean;
  /** 外部容器附加 className */
  className?: string;
}

export function SessionFoldersPanel({
  selectedFolderId, onSelectFolder, projectId, scope, totalSessionCount,
  onFoldersChange, defaultCollapsed = false, className,
}: SessionFoldersPanelProps) {
  const { token } = theme.useToken();
  const bi = useBilingual();
  const currentUser = useAuthStore((s) => s.user);

  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [scopeFilter, setScopeFilter] = useState<SessionFolderScopeFilter>(scope ?? 'all');
  const [folders, setFolders] = useState<AgentSessionFolderViewDto[]>(() => sessionFolderStore.getSnapshot().items);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [mutatingDropId, setMutatingDropId] = useState<string | null>(null);
  const [modal, setModal] = useState<FolderModalState>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [contextFolder, setContextFolder] = useState<AgentSessionFolderViewDto | null>(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onSelectRef = useRef(onSelectFolder);
  const onChangeRef = useRef(onFoldersChange);
  const selectedIdRef = useRef(selectedFolderId);
  const emittedSigRef = useRef<string | null>(null);
  onSelectRef.current = onSelectFolder;
  onChangeRef.current = onFoldersChange;
  selectedIdRef.current = selectedFolderId;

  useEffect(() => { if (scope) setScopeFilter(scope); }, [scope]);

  useEffect(() => {
    const found = selectedFolderId ? folders.find((f) => f.id === selectedFolderId) : null;
    emittedSigRef.current = found ? `${found.id}:${found.sessionIds.join(',')}` : null;
  }, [selectedFolderId, folders]);

  const syncSelection = useCallback((items: AgentSessionFolderViewDto[]) => {
    const activeId = selectedIdRef.current;
    if (!activeId) return;
    const found = items.find((item) => item.id === activeId);
    if (!found) { emittedSigRef.current = null; onSelectRef.current(null, null); return; }
    const sig = `${found.id}:${found.sessionIds.join(',')}`;
    if (sig !== emittedSigRef.current) {
      emittedSigRef.current = sig;
      onSelectRef.current(found.id, found.sessionIds);
    }
  }, []);

  const fetchFolders = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listSessionFolders({ scope, projectId }, { signal: controller.signal, skipGlobalToast: true });
      if (seq !== reqSeqRef.current) return;
      const snap = sessionFolderStore.publish(res.items, res.sessionFolderMap);
      setFolders(snap.items);
      onChangeRef.current?.({ items: snap.items, sessionFolderMap: snap.sessionFolderMap });
      syncSelection(snap.items);
    } catch (err) {
      if (seq !== reqSeqRef.current || isAbortedError(err)) return;
      setLoadError(getErrMsg(err, bi('文件夹加载失败', 'Failed to load folders')));
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [scope, projectId, syncSelection, bi]);

  useEffect(() => {
    void fetchFolders();
    return () => { abortRef.current?.abort(); };
  }, [fetchFolders]);

  useEffect(() => sessionFolderStore.subscribe((snap) => {
    setFolders(snap.items);
    onChangeRef.current?.({ items: snap.items, sessionFolderMap: snap.sessionFolderMap });
    syncSelection(snap.items);
  }), [syncSelection]);

  const privateFolders = useMemo(() => folders.filter((f) => f.scope === 'private'), [folders]);
  const teamFolders = useMemo(() => folders.filter((f) => f.scope === 'team'), [folders]);
  const visibleFolders = scopeFilter === 'private' ? privateFolders : scopeFilter === 'team' ? teamFolders : folders;
  const selectedFolder = useMemo(
    () => (selectedFolderId ? folders.find((f) => f.id === selectedFolderId) ?? null : null),
    [selectedFolderId, folders],
  );

  const canManage = useCallback(
    (f: AgentSessionFolderViewDto) => !currentUser || f.ownerUserId === currentUser.id || (f.scope === 'team' && isAdminUser(currentUser)),
    [currentUser],
  );

  const openCreate = () => setModal({
    kind: 'create',
    scope: scope ?? (scopeFilter === 'team' ? 'team' : 'private'),
    color: SESSION_FOLDER_COLOR_PRESETS[folders.length % SESSION_FOLDER_COLOR_PRESETS.length],
    icon: 'folder',
  });

  const runModalMutation = async (task: () => Promise<void>) => {
    setModalBusy(true);
    try { await task(); setModal(null); } catch (err) { showApiError(err); } finally { setModalBusy(false); }
  };

  const handleDropSession = useCallback(async (folder: AgentSessionFolderViewDto, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation(); setDropTargetId(null);
    const drag = readSessionDragData(e.dataTransfer);
    if (!drag) return;
    const moveFrom = drag.fromFolderId && drag.fromFolderId !== folder.id ? drag.fromFolderId : null;
    if (folder.sessionIds.includes(drag.sessionId) && !moveFrom) {
      message.info(bi(`该会话已在「${folder.name}」中`, `Already in "${folder.name}"`));
      return;
    }
    setMutatingDropId(folder.id);
    try {
      const res = await addSessionsToFolder(folder.id, { sessionIds: [drag.sessionId], moveFromFolderId: moveFrom });
      sessionFolderStore.applyAddOrMove(res, [drag.sessionId], folders);
      message.success(moveFrom ? bi(`已移动至「${folder.name}」`, `Moved to "${folder.name}"`) : bi(`已归入「${folder.name}」`, `Added to "${folder.name}"`));
    } catch (err) { showApiError(err); } finally { setMutatingDropId(null); }
  }, [folders, bi]);

  const handleAction = useCallback((folder: AgentSessionFolderViewDto, action: 'context' | 'rename' | 'color' | 'delete') => {
    if (action === 'context') {
      setContextFolder(folder);
      return;
    }
    setModal({ kind: action, folder });
  }, []);

  const renderRow = (folder: AgentSessionFolderViewDto) => (
    <FolderRow
      key={folder.id} folder={folder} selected={selectedFolderId === folder.id}
      dropTarget={dropTargetId === folder.id} dropBusy={mutatingDropId === folder.id}
      showTeamBadge={folder.scope === 'team' && scopeFilter === 'all'} editable={canManage(folder)} bi={bi}
      onSelect={(f) => { emittedSigRef.current = `${f.id}:${f.sessionIds.join(',')}`; onSelectFolder(f.id, f.sessionIds); }}
      onAction={handleAction} onDragOverFolder={setDropTargetId}
      onDragLeaveFolder={(id) => setDropTargetId((p) => (p === id ? null : p))}
      onDropSession={(f, e) => void handleDropSession(f, e)}
    />
  );

  const showGrouped = scopeFilter === 'all' && privateFolders.length > 0 && teamFolders.length > 0;
  const scopeTabs: Array<{ value: SessionFolderScopeFilter; label: string }> = [
    { value: 'all', label: bi('全部', 'All') },
    { value: 'private', label: bi('私有', 'Private') },
    { value: 'team', label: bi('团队', 'Team') },
  ];

  return (
    <section
      className={className} data-testid="session-folders-panel" aria-label={bi('文件夹', 'Folders')}
      style={{
        display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 8px', marginBottom: 6,
        borderRadius: token.borderRadiusSM, border: `1px solid ${token.colorBorderSecondary}`, background: token.colorBgContainer,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, minHeight: 22 }}>
        <button
          type="button" data-testid="session-folders-toggle" aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, border: 'none', background: 'transparent', padding: '2px 0', cursor: 'pointer', color: token.colorTextSecondary, fontSize: 12, fontWeight: 600 }}
        >
          {collapsed ? <CaretRightOutlined style={{ fontSize: 10, color: token.colorTextTertiary }} /> : <CaretDownOutlined style={{ fontSize: 10, color: token.colorTextTertiary }} />}
          <FolderOutlined style={{ fontSize: 12, color: token.colorPrimary }} />
          <span>{bi('文件夹', 'Folders')}</span>
          {folders.length > 0 ? <span style={{ fontSize: 11, fontWeight: 400, color: token.colorTextTertiary }}>{folders.length}</span> : null}
        </button>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
          {selectedFolder ? (
            <Tooltip
              title={
                canManage(selectedFolder)
                  ? bi(`配置「${selectedFolder.name}」上下文`, `Context settings · ${selectedFolder.name}`)
                  : bi(`查看「${selectedFolder.name}」上下文`, `View context · ${selectedFolder.name}`)
              }
              placement="top"
            >
              <Button
                type="text" size="small" data-testid="session-folders-context-btn"
                aria-label={canManage(selectedFolder) ? bi('配置上下文', 'Context settings') : bi('查看上下文', 'View context')}
                icon={<SlidersOutlined style={{ fontSize: 12 }} />}
                onClick={() => setContextFolder(selectedFolder)}
                style={{
                  width: 22, height: 22, padding: 0,
                  color: selectedFolder.hasContextOverrides ? 'var(--acf-color-primary)' : 'var(--acf-color-text-tertiary)',
                  background: selectedFolder.hasContextOverrides ? 'var(--acf-color-accent-soft)' : 'transparent',
                }}
              />
            </Tooltip>
          ) : null}
          <Tooltip title={bi('刷新文件夹', 'Refresh folders')} placement="top">
            <Button type="text" size="small" aria-label={bi('刷新文件夹', 'Refresh folders')} icon={<ReloadOutlined spin={loading} style={{ fontSize: 12 }} />} onClick={() => void fetchFolders()} style={{ width: 22, height: 22, padding: 0, color: token.colorTextTertiary }} />
          </Tooltip>
          <Tooltip title={bi('新建文件夹', 'New folder')} placement="top">
            <Button type="text" size="small" aria-label={bi('新建文件夹', 'New folder')} data-testid="session-folders-create-btn" icon={<PlusOutlined style={{ fontSize: 12 }} />} onClick={openCreate} style={{ width: 22, height: 22, padding: 0, color: token.colorPrimary }} />
          </Tooltip>
        </div>
      </div>

      {!collapsed ? (
        <>
          {!scope ? (
            <div role="tablist" aria-label={bi('可见范围', 'Visibility')} style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 2, padding: 2, borderRadius: token.borderRadiusSM, background: token.colorFillTertiary }}>
              {scopeTabs.map((tab) => {
                const active = scopeFilter === tab.value;
                return (
                  <button
                    key={tab.value} type="button" role="tab" aria-selected={active}
                    data-testid={`session-folders-scope-${tab.value}`} onClick={() => setScopeFilter(tab.value)}
                    style={{
                      border: 'none', borderRadius: token.borderRadiusXS, padding: '2px 4px', fontSize: 11, lineHeight: '18px',
                      fontWeight: active ? 600 : 400, cursor: 'pointer',
                      color: active ? token.colorText : token.colorTextSecondary,
                      background: active ? token.colorBgContainer : 'transparent',
                      boxShadow: active ? token.boxShadowTertiary : 'none',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 224, overflowY: 'auto' }}>
            <button
              type="button" data-testid="session-folder-all" aria-current={selectedFolderId === null ? 'true' : undefined}
              onClick={() => { emittedSigRef.current = null; onSelectFolder(null, null); }}
              style={{
                display: 'flex', alignItems: 'center', gap: 6, width: '100%', padding: '4px 6px',
                border: '1px solid transparent', borderRadius: token.borderRadiusSM, cursor: 'pointer',
                textAlign: 'left', fontSize: 12, lineHeight: '18px',
                background: selectedFolderId === null ? token.colorPrimaryBg : 'transparent',
                color: selectedFolderId === null ? token.colorPrimary : token.colorText,
                fontWeight: selectedFolderId === null ? 600 : 400,
              }}
            >
              <AppstoreOutlined style={{ fontSize: 13, flexShrink: 0, color: selectedFolderId === null ? token.colorPrimary : token.colorTextSecondary }} />
              <span style={ELLIPSIS}>{bi('全部会话', 'All sessions')}</span>
              {typeof totalSessionCount === 'number' ? (
                <span style={{ flexShrink: 0, minWidth: 18, padding: '0 5px', borderRadius: 9, textAlign: 'center', fontSize: 11, lineHeight: '16px', fontVariantNumeric: 'tabular-nums', color: selectedFolderId === null ? token.colorPrimary : token.colorTextTertiary, background: selectedFolderId === null ? token.colorBgContainer : token.colorFillQuaternary }}>
                  {totalSessionCount}
                </span>
              ) : null}
            </button>

            {loading && folders.length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 4px', fontSize: 12, color: token.colorTextTertiary }}>
                <Spin size="small" /><span>{bi('加载文件夹…', 'Loading folders…')}</span>
              </div>
            ) : loadError ? (
              <div role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '6px 8px', borderRadius: token.borderRadiusSM, fontSize: 11, background: token.colorErrorBg, border: `1px solid ${token.colorErrorBorder}`, color: token.colorErrorText }}>
                <span style={ELLIPSIS}>{loadError}</span>
                <Button type="link" size="small" data-testid="session-folders-retry" onClick={() => void fetchFolders()} style={{ padding: 0, height: 'auto', fontSize: 11 }}>{bi('重试', 'Retry')}</Button>
              </div>
            ) : visibleFolders.length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '6px 6px 2px', fontSize: 11, color: token.colorTextTertiary }}>
                <span>{bi('暂无会话文件夹', 'No session folders yet')}</span>
                <Button type="link" size="small" icon={<PlusOutlined style={{ fontSize: 10 }} />} onClick={openCreate} style={{ padding: 0, height: 'auto', fontSize: 11 }}>{bi('新建文件夹', 'New folder')}</Button>
              </div>
            ) : showGrouped ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 6px 1px', fontSize: 10, fontWeight: 600, color: token.colorTextTertiary }}><LockOutlined style={{ fontSize: 10 }} /><span>{bi('私有文件夹', 'Private folders')}</span></div>
                {privateFolders.map(renderRow)}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 6px 1px', fontSize: 10, fontWeight: 600, color: token.colorTextTertiary }}><TeamOutlined style={{ fontSize: 10 }} /><span>{bi('团队共享', 'Team shared')}</span></div>
                {teamFolders.map(renderRow)}
              </>
            ) : visibleFolders.map(renderRow)}
          </div>
        </>
      ) : null}

      <FolderActionModals
        modal={modal} lockedScope={scope} privateCount={privateFolders.length} submitting={modalBusy} bi={bi}
        onClose={() => setModal(null)}
        onCreate={(d) => void runModalMutation(async () => {
          const created = await createSessionFolder({ ...d, projectId: projectId ?? null });
          sessionFolderStore.upsert(created);
          if (scopeFilter !== 'all' && scopeFilter !== created.scope) setScopeFilter(created.scope);
          if (collapsed) setCollapsed(false);
          message.success(bi(`已创建文件夹「${created.name}」`, `Folder "${created.name}" created`));
        })}
        onRename={(f, n) => void runModalMutation(async () => {
          if (!n || n === f.name) return;
          sessionFolderStore.upsert(await updateSessionFolder(f.id, { name: n }));
          message.success(bi('文件夹已重命名', 'Folder renamed'));
        })}
        onUpdateStyle={(f, c, i) => void runModalMutation(async () => {
          sessionFolderStore.upsert(await updateSessionFolder(f.id, { color: c, icon: i }));
          message.success(bi('文件夹样式已更新', 'Folder appearance updated'));
        })}
        onDelete={(f) => void runModalMutation(async () => {
          await deleteSessionFolder(f.id);
          sessionFolderStore.removeFolder(f.id);
          if (selectedIdRef.current === f.id) { emittedSigRef.current = null; onSelectFolder(null, null); }
          message.success(bi(`已删除文件夹「${f.name}」（会话未受影响）`, `Folder "${f.name}" deleted (sessions preserved)`));
        })}
      />
      <FolderContextModal
        folder={contextFolder}
        editable={contextFolder ? canManage(contextFolder) : false}
        bi={bi}
        onClose={() => setContextFolder(null)}
      />
    </section>
  );
}

/* ── 便携组件：SessionMoveToFolderMenu（任意会话行一键移入/移出文件夹） ─── */

export interface SessionMoveToFolderMenuProps {
  /** 目标会话 ID（UUID） */
  sessionId: string;
  /** 可选：当前所在文件夹 ID（存在时提供「移至此」与「移出当前文件夹」快捷操作） */
  currentFolderId?: string | null;
  /** 可选：外部直接传入的文件夹列表；缺省自动同步共享快照并在打开时按需拉取 */
  folders?: AgentSessionFolderViewDto[];
  /** 可选：外部传入的 sessionId → folderIds 映射 */
  sessionFolderMap?: Record<string, string[]>;
  /** 可选：按需拉取时的项目过滤 ID */
  projectId?: string;
  /** 归类/移动/移出完成后的回调 */
  onChanged?: (result?: FolderSessionsMutationResultDto) => void;
  /** 自定义触发元素；缺省渲染紧凑文件夹图标按钮 */
  children?: React.ReactNode;
  size?: 'small' | 'middle';
  placement?: 'bottomRight' | 'bottomLeft' | 'rightTop' | 'topRight';
  className?: string;
}

export function SessionMoveToFolderMenu({
  sessionId, currentFolderId = null, folders: propFolders, sessionFolderMap: propMap,
  projectId, onChanged, children, size = 'small', placement = 'bottomRight', className,
}: SessionMoveToFolderMenuProps) {
  const { token } = theme.useToken();
  const bi = useBilingual();

  const [open, setOpen] = useState(false);
  const [shared, setShared] = useState<SessionFoldersSnapshot>(() => sessionFolderStore.getSnapshot());
  const [fetching, setFetching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);

  useEffect(() => (propFolders ? undefined : sessionFolderStore.subscribe(setShared)), [propFolders]);

  const effectiveFolders = propFolders ?? shared.items;
  const effectiveMap = useMemo(
    () => propMap ?? (propFolders ? rebuildSessionFolderMap(propFolders) : shared.sessionFolderMap),
    [propMap, propFolders, shared.sessionFolderMap],
  );
  const assignedSet = useMemo(() => {
    const ids = effectiveMap[sessionId];
    if (Array.isArray(ids)) return new Set(ids);
    return new Set(effectiveFolders.filter((f) => f.sessionIds.includes(sessionId)).map((f) => f.id));
  }, [effectiveMap, effectiveFolders, sessionId]);
  const assignedNames = useMemo(
    () => effectiveFolders.filter((f) => assignedSet.has(f.id)).map((f) => f.name),
    [effectiveFolders, assignedSet],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) return;
    setSearch(''); setQuickOpen(false); setQuickName('');
    if (!propFolders && !sessionFolderStore.getSnapshot().loaded) {
      setFetching(true);
      void listSessionFolders({ projectId }, { skipGlobalToast: true })
        .then((res) => sessionFolderStore.publish(res.items, res.sessionFolderMap))
        .catch((err) => showApiError(err, bi('文件夹加载失败', 'Failed to load folders')))
        .finally(() => setFetching(false));
    }
  };

  const handleToggle = async (folder: AgentSessionFolderViewDto, moveFromId?: string | null) => {
    setBusyId(folder.id);
    try {
      if (assignedSet.has(folder.id) && !moveFromId) {
        await removeSessionFromFolder(folder.id, sessionId);
        sessionFolderStore.removeSession(folder.id, sessionId, effectiveFolders);
        message.success(bi(`已移出「${folder.name}」`, `Removed from "${folder.name}"`));
        onChanged?.();
        return;
      }
      const moveFrom = moveFromId && moveFromId !== folder.id ? moveFromId : null;
      const result = await addSessionsToFolder(folder.id, { sessionIds: [sessionId], moveFromFolderId: moveFrom });
      sessionFolderStore.applyAddOrMove(result, [sessionId], effectiveFolders);
      message.success(moveFrom ? bi(`已移动至「${folder.name}」`, `Moved to "${folder.name}"`) : bi(`已归入「${folder.name}」`, `Added to "${folder.name}"`));
      onChanged?.(result);
      if (moveFrom) setOpen(false);
    } catch (err) { showApiError(err); } finally { setBusyId(null); }
  };

  const handleRemoveCurrent = async () => {
    if (!currentFolderId) return;
    const target = effectiveFolders.find((f) => f.id === currentFolderId);
    setBusyId(currentFolderId);
    try {
      await removeSessionFromFolder(currentFolderId, sessionId);
      sessionFolderStore.removeSession(currentFolderId, sessionId, effectiveFolders);
      message.success(bi(`已移出「${target?.name ?? ''}」`, `Removed from "${target?.name ?? ''}"`));
      onChanged?.(); setOpen(false);
    } catch (err) { showApiError(err); } finally { setBusyId(null); }
  };

  const handleQuickCreate = async () => {
    const trimmed = quickName.trim();
    if (!trimmed) return;
    setQuickBusy(true);
    try {
      const created = await createSessionFolder({
        name: trimmed, scope: 'private', projectId: projectId ?? null,
        color: SESSION_FOLDER_COLOR_PRESETS[effectiveFolders.length % SESSION_FOLDER_COLOR_PRESETS.length],
        icon: 'folder',
      });
      const snap = sessionFolderStore.upsert(created);
      const result = await addSessionsToFolder(created.id, { sessionIds: [sessionId] });
      sessionFolderStore.applyAddOrMove(result, [sessionId], snap.items);
      setQuickName(''); setQuickOpen(false);
      message.success(bi(`已归入「${created.name}」`, `Added to "${created.name}"`));
      onChanged?.(result);
    } catch (err) { showApiError(err); } finally { setQuickBusy(false); }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? effectiveFolders.filter((f) => f.name.toLowerCase().includes(q)) : effectiveFolders;
  }, [effectiveFolders, search]);

  const zhListSep = '\u3001';
  const tooltip = assignedNames.length > 0
    ? bi(`所属文件夹：${assignedNames.join(zhListSep)}`, `Folders: ${assignedNames.join(', ')}`)
    : bi('归类到文件夹', 'Assign to folder');

  const content = (
    <div data-testid="session-move-folder-popover" onClick={(e) => e.stopPropagation()} style={{ width: 236, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, color: token.colorText }}>
        <span>{bi('归类到文件夹', 'Assign to folders')}</span>
        {assignedSet.size > 0 ? <span style={{ fontSize: 11, fontWeight: 400, color: token.colorPrimary }}>{assignedSet.size}</span> : null}
      </div>
      {effectiveFolders.length > 6 ? (
        <Input size="small" allowClear value={search} prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />} placeholder={bi('筛选文件夹…', 'Filter folders…')} onChange={(e) => setSearch(e.target.value)} />
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 204, overflowY: 'auto' }}>
        {fetching && effectiveFolders.length === 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '12px 0', fontSize: 12, color: token.colorTextTertiary }}><Spin size="small" /><span>{bi('加载文件夹…', 'Loading folders…')}</span></div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: '10px 4px', fontSize: 12, color: token.colorTextTertiary, textAlign: 'center' }}>{bi('还没有文件夹，可在下方快速新建', 'No folders yet — create one below')}</div>
        ) : filtered.map((folder) => {
          const checked = assignedSet.has(folder.id);
          const busy = busyId === folder.id;
          return (
            <div key={folder.id} style={{ display: 'flex', alignItems: 'center', gap: 4, borderRadius: token.borderRadiusSM, background: checked ? token.colorPrimaryBg : 'transparent' }}>
              <button
                type="button" disabled={busy} data-testid={`session-move-folder-option-${folder.id}`}
                onClick={() => void handleToggle(folder)}
                style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '5px 6px', border: 'none', background: 'transparent', cursor: busy ? 'wait' : 'pointer', textAlign: 'left', fontSize: 12, color: checked ? token.colorPrimary : token.colorText, fontWeight: checked ? 500 : 400 }}
              >
                <span style={{ ...CENTER_BTN, width: 14, height: 14, borderRadius: 3, flexShrink: 0, fontSize: 10, border: `1px solid ${checked ? token.colorPrimary : token.colorBorder}`, background: checked ? token.colorPrimary : token.colorBgContainer, color: '#ffffff' }}>
                  {busy ? <Spin size="small" /> : checked ? <CheckOutlined /> : null}
                </span>
                <ColorDot color={folder.color} borderFallback={token.colorTextQuaternary} />
                {renderFolderGlyph(folder.icon, checked, folder.color || token.colorTextSecondary)}
                <span style={ELLIPSIS} title={folder.name}>{folder.name}</span>
                {folder.scope === 'team' ? <TeamOutlined style={{ fontSize: 11, color: token.colorTextTertiary }} /> : null}
              </button>
              {currentFolderId && currentFolderId !== folder.id ? (
                <Button type="link" size="small" disabled={busy} onClick={() => void handleToggle(folder, currentFolderId)} style={{ padding: '0 6px', height: 22, fontSize: 11 }}>{bi('移至此', 'Move')}</Button>
              ) : null}
            </div>
          );
        })}
      </div>
      <div style={{ borderTop: `1px solid ${token.colorBorderSecondary}`, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {currentFolderId && assignedSet.has(currentFolderId) ? (
          <Button type="text" danger size="small" block loading={busyId === currentFolderId} onClick={() => void handleRemoveCurrent()} style={{ justifyContent: 'flex-start', paddingInline: 6, fontSize: 12 }}>{bi('移出当前文件夹', 'Remove from current folder')}</Button>
        ) : null}
        {quickOpen ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Input autoFocus size="small" maxLength={SESSION_FOLDER_NAME_MAX_LENGTH} value={quickName} disabled={quickBusy} placeholder={bi('输入新文件夹名并回车', 'New folder name, press Enter')} onChange={(e) => setQuickName(e.target.value)} onPressEnter={() => void handleQuickCreate()} />
            <Button type="primary" size="small" loading={quickBusy} disabled={!quickName.trim()} onClick={() => void handleQuickCreate()}>{bi('创建', 'Create')}</Button>
          </div>
        ) : (
          <Button type="text" size="small" block icon={<PlusOutlined style={{ fontSize: 11 }} />} onClick={() => setQuickOpen(true)} style={{ justifyContent: 'flex-start', paddingInline: 6, fontSize: 12, color: token.colorPrimary }}>{bi('新建并归入文件夹', 'New folder & assign')}</Button>
        )}
      </div>
    </div>
  );

  return (
    <span className={className} onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center' }}>
      <Popover open={open} onOpenChange={handleOpenChange} trigger="click" placement={placement} destroyOnHidden content={content}>
        {children ?? (
          <Tooltip title={tooltip} placement="top">
            <Button
              type="text" size={size} data-testid="session-move-folder-trigger" aria-label={tooltip} aria-expanded={open}
              icon={<FolderAddOutlined style={{ fontSize: size === 'small' ? 13 : 14, color: assignedSet.size > 0 ? token.colorPrimary : token.colorTextTertiary }} />}
              style={{ ...CENTER_BTN, width: size === 'small' ? 24 : 28, height: size === 'small' ? 24 : 28 }}
            />
          </Tooltip>
        )}
      </Popover>
    </span>
  );
}

export default SessionFoldersPanel;
