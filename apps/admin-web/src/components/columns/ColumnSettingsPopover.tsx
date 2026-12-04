/**
 * 列设置弹层（显隐 + 顺序 + 重置默认），任务 / 执行列表复用。
 *
 * 纯展示 + 回调：偏好状态与持久化在 useColumnPrefs；本组件只负责
 * 勾选显隐、上移 / 下移、恢复默认三个交互入口。
 * 顺序序列 = prefs.order；行内上移 / 下移交换相邻项；边界按钮禁用。
 * 最后一个可见列不可隐藏由模型层守卫，本组件不做死面判定。
 *
 * VISUAL（列表页 V5）：触发按钮与弹层同密度——32px 按钮、12px 字号、28px 行高，
 * 与 `cx-toolbar` 的 Select / 搜索框同一水平（样式在 list-pages-v5.css 的
 * `.lpx-colset*`）。尺寸 token 不在此改写，只作用于本组件内部结构。
 */
import { Button, Checkbox, Popover, Tooltip } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  ColumnWidthOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ColumnPrefs } from '../../utils/columnPrefs';

export interface ColumnOption {
  key: string;
  label: string;
}

export interface ColumnSettingsPopoverProps {
  buttonTestId: string;
  buttonLabel: string;
  options: ColumnOption[];
  prefs: ColumnPrefs;
  hidden: Set<string>;
  onToggle: (key: string) => void;
  onMove: (key: string, dir: -1 | 1) => void;
  onReset: () => void;
}

export default function ColumnSettingsPopover({
  buttonTestId,
  buttonLabel,
  options,
  prefs,
  hidden,
  onToggle,
  onMove,
  onReset,
}: ColumnSettingsPopoverProps) {
  const { t } = useTranslation();
  const optionByKey = new Map(options.map((o) => [o.key, o]));
  const rows = prefs.order
    .filter((k) => optionByKey.has(k))
    .map((key, idx) => ({ key, idx, label: optionByKey.get(key)!.label }));

  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      content={
        <div className="lpx-colset">
          <p className="lpx-colset-desc">{t('columns.settings.desc')}</p>
          <div role="listbox" aria-label={buttonLabel}>
            {rows.map(({ key, idx, label }) => (
              <div key={key} className="lpx-colset-row">
                <Checkbox
                  checked={!hidden.has(key)}
                  onChange={() => onToggle(key)}
                >
                  {label}
                </Checkbox>
                <span className="lpx-colset-spacer" />
                <Tooltip title={t('columns.moveUp')}>
                  <Button
                    type="text"
                    size="small"
                    aria-label={t('columns.moveUp')}
                    disabled={idx === 0}
                    icon={<ArrowUpOutlined />}
                    onClick={() => onMove(key, -1)}
                  />
                </Tooltip>
                <Tooltip title={t('columns.moveDown')}>
                  <Button
                    type="text"
                    size="small"
                    aria-label={t('columns.moveDown')}
                    disabled={idx === rows.length - 1}
                    icon={<ArrowDownOutlined />}
                    onClick={() => onMove(key, 1)}
                  />
                </Tooltip>
              </div>
            ))}
          </div>
          <div className="lpx-colset-foot">
            <Button icon={<ReloadOutlined />} onClick={onReset}>
              {t('columns.reset')}
            </Button>
          </div>
        </div>
      }
    >
      <Button
        className="lpx-colset-trigger"
        icon={<ColumnWidthOutlined />}
        data-testid={buttonTestId}
      >
        {buttonLabel}
      </Button>
    </Popover>
  );
}
