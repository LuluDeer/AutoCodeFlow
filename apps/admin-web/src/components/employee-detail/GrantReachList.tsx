/**
 * R93-G3 · 授权可触达清单（R8 permission-grant 的 reach 段）。
 *
 * 数据来自授权行：capabilitySubset / scopeJson.projects / scopeJson.resources /
 * deviceBinding（见 utils/grantScope.deriveGrantReach）。**拿不到（空数组）就不渲染**。
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { deriveGrantReach, type GrantReachFacts, type GrantReachKind } from '../../utils/grantScope';

function kindLabel(kind: GrantReachKind, t: (key: string) => string): string {
  if (kind === 'capability') return t('empDetail.grants.reach.capability');
  if (kind === 'project') return t('empDetail.grants.reach.project');
  if (kind === 'resource') return t('empDetail.grants.reach.resource');
  return t('empDetail.grants.reach.device');
}

export default function GrantReachList({ facts }: { facts: GrantReachFacts }): ReactElement | null {
  const { t } = useTranslation();
  const items = deriveGrantReach(facts);
  if (items.length === 0) return null;
  return (
    <ul
      data-testid="grant-reach-list"
      style={{ margin: '4px 0 0', paddingLeft: 16, fontSize: 12 }}
    >
      {items.map((item) => (
        <li key={`${item.kind}:${item.value}`} data-reach-kind={item.kind}>
          {`${kindLabel(item.kind, t)}: ${item.value}`}
        </li>
      ))}
    </ul>
  );
}
