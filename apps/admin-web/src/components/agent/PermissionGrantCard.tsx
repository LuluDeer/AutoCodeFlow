/**
 * R93-G3 · 权限卡（R8 permission-grant 同型，纯展示）。
 *
 * 结构：capability（工具/能力名）+ requester（请求方）+ reach 可触达清单 +
 * 三档授权范围（once 仅本次 / session 本会话同参免审 / denied 拒绝）。
 *
 * 口径：
 *   · 文案由调用方 t() 解析后经 labels 传入，组件内不引 i18n、不写死中文；
 *   · reach 为空 → **不渲染该段**（拿不到就不显示，不补空）；
 *   · scope === 'pending' 且传了 onGrant → 渲染三档按钮并回调 onGrant(scope)；
 *     已决（once/session/denied）→ 只显示范围标签，不给按钮。
 */
import type { ReactElement } from 'react';
import { Button, Space, Tag, Typography } from 'antd';
import type { GrantScope } from '../../utils/grantScope';

export interface PermissionGrantCardLabels {
  requesterPrefix: string;
  grants: string;
  grantOnce: string;
  grantSession: string;
  deny: string;
  scopeOnce: string;
  scopeSession: string;
  scopeDenied: string;
  pending: string;
}

export interface PermissionGrantCardProps {
  capability: string;
  requester: string;
  reach?: readonly string[];
  scope: GrantScope | 'pending';
  labels: PermissionGrantCardLabels;
  onGrant?: (scope: GrantScope) => void;
  busy?: boolean;
}

function scopeLabel(scope: GrantScope | 'pending', labels: PermissionGrantCardLabels): string {
  if (scope === 'once') return labels.scopeOnce;
  if (scope === 'session') return labels.scopeSession;
  if (scope === 'denied') return labels.scopeDenied;
  return labels.pending;
}

export default function PermissionGrantCard({
  capability,
  requester,
  reach,
  scope,
  labels,
  onGrant,
  busy,
}: PermissionGrantCardProps): ReactElement {
  const reachItems = Array.isArray(reach) ? reach.filter((item) => typeof item === 'string' && item) : [];
  return (
    <div
      data-testid="permission-grant-card"
      style={{ border: '1px solid rgba(0,0,0,0.08)', borderRadius: 8, padding: 12 }}
    >
      <div>
        <Typography.Text strong data-testid="permission-grant-capability">
          {capability}
        </Typography.Text>
        <div>
          <Typography.Text
            type="secondary"
            style={{ fontSize: 12 }}
            data-testid="permission-grant-requester"
          >
            {`${labels.requesterPrefix} ${requester}`}
          </Typography.Text>
        </div>
      </div>
      {reachItems.length > 0 ? (
        <div data-testid="permission-grant-reach" style={{ marginTop: 8 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {labels.grants}
          </Typography.Text>
          <ul style={{ margin: '4px 0 0', paddingLeft: 16 }}>
            {reachItems.map((item) => (
              <li key={item} style={{ fontSize: 12 }}>
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {scope === 'pending' && onGrant ? (
        <Space size={8} style={{ marginTop: 8 }}>
          <Button
            size="small"
            type="primary"
            data-testid="permission-grant-once"
            disabled={busy === true}
            onClick={() => onGrant('once')}
          >
            {labels.grantOnce}
          </Button>
          <Button
            size="small"
            data-testid="permission-grant-session"
            disabled={busy === true}
            onClick={() => onGrant('session')}
          >
            {labels.grantSession}
          </Button>
          <Button
            size="small"
            danger
            data-testid="permission-grant-denied"
            disabled={busy === true}
            onClick={() => onGrant('denied')}
          >
            {labels.deny}
          </Button>
        </Space>
      ) : (
        <div style={{ marginTop: 8 }}>
          <Tag data-testid="permission-grant-scope">{scopeLabel(scope, labels)}</Tag>
        </div>
      )}
    </div>
  );
}
