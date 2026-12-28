import { useId, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import { BookOutlined, DownOutlined, UpOutlined } from '@ant-design/icons';
import './task-list.css';

/** 保持筛选首屏可达。视图改名/保存时即使临时收起也不丢输入。 */
export default function TaskListToolbar({ children, tools, views, activeView, label, note }: {
  children: ReactNode;
  tools: ReactNode;
  views: ReactNode;
  activeView?: string;
  label: string;
  note: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const viewsId = useId();
  return (
    <div className="cx-toolbar lpx-task-toolbar" data-testid="tasklist-toolbar">
      <div className="cx-toolbar-row lpx-task-toolbar-row">
        {children}
        <Button
          className="task-list-views-trigger"
          icon={<BookOutlined aria-hidden />}
          aria-expanded={expanded}
          aria-controls={viewsId}
          aria-label={activeView ? `${label} · ${activeView}` : label}
          onClick={() => setExpanded((open) => !open)}
        >
          <span className="lpx-ellipsis" title={activeView}>{activeView || label}</span>
          {expanded ? <UpOutlined aria-hidden /> : <DownOutlined aria-hidden />}
        </Button>
        {tools && <div className="lpx-task-tools-group">{tools}</div>}
      </div>
      <div className="task-list-views" id={viewsId} hidden={!expanded}>{views}</div>
      {note}
    </div>
  );
}
