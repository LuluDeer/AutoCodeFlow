/**
 * C12（Wave 22）：本机能力与本地授权状态区块的 loader 外壳。
 *
 * 只读：拉 GET /api/nodes/mine（经 acfConsole.listMyNodes 只读桥）与本机
 * personal-node 状态，映射为 NodeCapabilityView 后交给 NodeCapabilityCard。
 * personalNode 桥跨桥只露 nodeId 前 8 位，因此这里用「唯一前缀」还原
 * 完整 id；0 个或多个命中一律传 null（视图落 unknown，不猜首行）。
 * local.file.read 的授权证据本外壳没有权威来源，恒传 null（未知）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { buildNodeCapabilityView, type NodeCapabilityView } from '../node-capability-view';
import { NodeCapabilityCard } from './NodeCapabilityCard';

function nodeRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw !== null && typeof raw === 'object') {
    const inner = (raw as { data?: unknown }).data;
    if (Array.isArray(inner)) return inner;
  }
  return [];
}

/** 用本机节点状态的前 8 位前缀，在 node/mine 行里找唯一匹配的完整 id。 */
export function fullNodeIdForPrefix(raw: unknown, prefix: string | null): string | null {
  if (typeof prefix !== 'string') return null;
  const p = prefix.trim().toLowerCase();
  if (p.length < 8) return null;
  const matches = nodeRows(raw).filter((row) => {
    const id = row !== null && typeof row === 'object' ? (row as { id?: unknown }).id : null;
    return typeof id === 'string' && id.toLowerCase().startsWith(p);
  });
  if (matches.length !== 1) return null;
  const id = (matches[0] as { id?: unknown }).id;
  return typeof id === 'string' ? id : null;
}

export default function NodeCapabilitySection({
  active,
  authenticated,
}: {
  active: boolean;
  authenticated: boolean;
}): React.JSX.Element {
  const [view, setView] = useState<NodeCapabilityView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const bridge = window.electronAPI?.acfConsole;
      if (!bridge || typeof bridge.listMyNodes !== 'function') {
        setView(null);
        setError(null);
        return;
      }
      const nodes = await bridge.listMyNodes();
      let prefix: string | null = null;
      try {
        const st = await window.electronAPI.personalNode.getStatus();
        if (st.ok && st.data && typeof st.data.nodeId === 'string') prefix = st.data.nodeId;
      } catch {
        /* 本机节点状态不可用：按未知处理 */
      }
      if (!nodes.ok) {
        setView(null);
        setError(nodes.error || null);
        return;
      }
      setView(
        buildNodeCapabilityView({
          nodes: nodes.data,
          nodeId: fullNodeIdForPrefix(nodes.data, prefix),
          localCapabilities: null,
          localFileReadGranted: null,
        }),
      );
      setError(null);
    } catch (err: unknown) {
      setView(null);
      setError(err instanceof Error ? err.message : null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active || !authenticated) return;
    void load();
  }, [active, authenticated, load]);

  return <NodeCapabilityCard view={view} loading={loading} error={error} />;
}
