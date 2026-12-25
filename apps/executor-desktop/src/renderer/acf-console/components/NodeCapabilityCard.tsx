/**
 * C12：本机能力与本地授权状态（只读区块）。
 *
 * loader 负责拉取 node/mine、本机 executor capabilities 与 local.file.read 的授权证据，
 * 用 buildNodeCapabilityView() 生成 view 后通过 prop 注入。本组件不发请求、不提供任何
 * 写操作（全部是只读展示，无交互控件）。
 */
import React from 'react';
import { AlertCircle } from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Badge, Card, StatusDot } from '../../ui';
import type { NodeCapabilityView } from '../node-capability-view';
import { createNodeCapabilityTexts, shortNodeId } from '../node-capability-view';

const tx = createNodeCapabilityTexts(getRendererLocale());

export interface NodeCapabilityCardProps {
  view: NodeCapabilityView | null;
  loading?: boolean;
  /** loader 的读取错误原文；只显示，不在本组件重试（只读区块不提供操作）。 */
  error?: string | null;
}

export function NodeCapabilityCard({
  view,
  loading = false,
  error = null,
}: NodeCapabilityCardProps): React.JSX.Element {
  return (
    <Card
      data-testid="node-capability-card"
      className="overflow-hidden"
      aria-busy={loading}
      aria-label={tx('nodeCapability.title')}
    >
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 py-3.5">
        <div className="min-w-0">
          <h3 className="text-ui-base font-semibold text-fg-primary tracking-tight">
            {tx('nodeCapability.title')}
          </h3>
          <p className="mt-0.5 text-ui-caption text-fg-muted leading-relaxed">
            {tx('nodeCapability.desc')}
          </p>
        </div>
        <Badge tone="neutral" size="sm" className="shrink-0">
          {tx('nodeCapability.readOnly')}
        </Badge>
      </div>

      <div className="space-y-4 p-5">
        {error ? (
          <p
            role="alert"
            data-testid="node-capability-error"
            className="rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-caption text-fg-primary"
          >
            {error}
          </p>
        ) : loading && view === null ? (
          <p
            role="status"
            data-testid="node-capability-loading"
            className="text-ui-caption text-fg-muted"
          >
            {tx('nodeCapability.loading')}
          </p>
        ) : view === null ? (
          <p
            role="status"
            data-testid="node-capability-empty"
            className="text-ui-caption text-fg-muted"
          >
            {tx('nodeCapability.empty')}
          </p>
        ) : (
          <>
            {view.noticeKey ? (
              <p
                role="status"
                data-testid="node-capability-notice"
                className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft/50 px-3 py-2 text-ui-caption text-fg-secondary"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                <span>{tx(view.noticeKey)}</span>
              </p>
            ) : null}

            <section aria-label={tx('nodeCapability.section.node')} className="space-y-2">
              <h4 className="text-ui-caption font-semibold text-fg-primary">
                {tx('nodeCapability.section.node')}
              </h4>
              <dl className="grid gap-3 sm:grid-cols-2">
                <div data-testid="node-capability-profile" data-state={view.profile.token}>
                  <dt className="text-ui-xs text-fg-subtle">
                    {tx('nodeCapability.label.profile')}
                  </dt>
                  <dd className="mt-1 space-y-1">
                    <span className="text-ui-caption font-medium text-fg-primary">
                      {tx(view.profile.labelKey)}
                    </span>
                    <p className="text-ui-xs text-fg-muted leading-relaxed">
                      {tx(view.profile.hintKey)}
                    </p>
                  </dd>
                </div>
                <div data-testid="node-capability-status" data-state={view.status.token}>
                  <dt className="text-ui-xs text-fg-subtle">
                    {tx('nodeCapability.label.status')}
                  </dt>
                  <dd className="mt-1 space-y-1">
                    <Badge tone={view.status.tone} size="sm" className="gap-1.5">
                      <StatusDot
                        tone={view.status.tone}
                        pulse={view.status.token === 'online'}
                      />
                      <span>{tx(view.status.labelKey)}</span>
                    </Badge>
                    <p className="text-ui-xs text-fg-muted leading-relaxed">
                      {tx(view.status.hintKey)}
                    </p>
                  </dd>
                </div>
              </dl>
              {view.nodeFound && view.nodeId ? (
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-fg-subtle">
                  <span className="inline-flex items-center gap-1.5">
                    <span>{tx('nodeCapability.label.nodeId')}</span>
                    <code
                      className="font-mono text-ui-xs text-fg-secondary"
                      title={view.nodeId}
                    >
                      {shortNodeId(view.nodeId)}
                    </code>
                  </span>
                  {view.clientVersion ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span>{tx('nodeCapability.label.clientVersion')}</span>
                      <span className="text-fg-secondary tabular-nums">
                        {view.clientVersion}
                      </span>
                    </span>
                  ) : null}
                </p>
              ) : null}
            </section>

            <section aria-label={tx('nodeCapability.section.capabilities')} className="space-y-2">
              <div>
                <h4 className="text-ui-caption font-semibold text-fg-primary">
                  {tx('nodeCapability.section.capabilities')}
                </h4>
                <p className="text-ui-xs text-fg-subtle">
                  {tx('nodeCapability.section.capabilitiesHint')}
                </p>
              </div>
              {view.capabilitySnapshot === 'ready' ? (
                <ul className="flex flex-wrap gap-1.5" data-testid="node-capability-capabilities">
                  {view.capabilities.map((item) => (
                    <li key={item.key} data-recognized={item.recognized ? 'true' : 'false'}>
                      <Badge
                        tone={item.recognized ? 'neutral' : 'warning'}
                        size="sm"
                        title={
                          item.recognized
                            ? undefined
                            : tx('nodeCapability.capability.unknownHint')
                        }
                      >
                        {tx(item.labelKey)}
                        {item.count > 1 ? ` ×${item.count}` : ''}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p
                  data-testid="node-capability-capabilities-empty"
                  className="text-ui-caption text-fg-muted"
                >
                  {tx(
                    view.capabilitySnapshot === 'empty'
                      ? 'nodeCapability.capability.empty'
                      : 'nodeCapability.capability.missing',
                  )}
                </p>
              )}
            </section>

            <section aria-label={tx('nodeCapability.section.localFile')} className="space-y-2">
              <h4 className="text-ui-caption font-semibold text-fg-primary">
                {tx('nodeCapability.section.localFile')}
              </h4>
              <div
                data-testid="node-capability-local-file"
                data-state={view.localFileRead.state}
                className="space-y-1"
              >
                <Badge tone={view.localFileRead.tone} size="sm" className="gap-1.5">
                  <StatusDot tone={view.localFileRead.tone} />
                  <span>{tx(view.localFileRead.labelKey)}</span>
                </Badge>
                {view.localFileRead.reasonKey ? (
                  <p className="text-ui-xs text-fg-muted leading-relaxed">
                    {tx(view.localFileRead.reasonKey)}
                  </p>
                ) : null}
              </div>
              <p className="text-ui-xs text-fg-subtle leading-relaxed">
                {tx('nodeCapability.localFile.note')}
              </p>
            </section>
          </>
        )}
      </div>
    </Card>
  );
}

export default NodeCapabilityCard;
