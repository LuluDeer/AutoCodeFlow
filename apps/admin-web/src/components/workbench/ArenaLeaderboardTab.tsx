import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Alert, Button, Empty, Input, Segmented, Space, Table, Tag, Tooltip, Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckOutlined, EyeOutlined, ReloadOutlined, SendOutlined, SwapOutlined, TrophyOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { ARENA_TASK_TAG_PRESETS, getArenaLeaderboard } from '../../api/agentArena';
import { formatTraceCostMicroUsd, formatTraceLatencyMs } from '../../api/sessionDiagnostics';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { Skeleton } from '../feedback/Skeleton';
import { useReducedMotion } from '../feedback/useReducedMotion';
import type {
  ArenaCandidateStatus,
  ArenaLaneKey,
  ArenaVoteWinnerLane,
} from './MultiModelArenaModal';

const { Text } = Typography;
const H2H_MAX_MODELS = 8;
const VOTE_NOTE_MAX_LEN = 500;

// ── 投票 / 揭晓 / Elo 排行榜契约类型（api/agentArena.ts 仅做 export type 重导出）──

export interface ArenaVotePayload {
  winnerLane: ArenaVoteWinnerLane;
  taskTag?: string;
  note?: string;
}

export interface ArenaRevealedLane {
  laneKey: ArenaLaneKey;
  modelRef: string;
  requestedModelRef?: string;
  providerId: string | null;
  model: string | null;
  alias?: string | null;
  status: ArenaCandidateStatus;
  latencyMs: number;
  ttftMs?: number | null;
  costMicroUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  eloBefore?: number;
  eloAfter?: number;
  eloDelta?: number;
}

export interface ArenaEloDelta {
  modelRef: string;
  eloBefore: number;
  eloAfter: number;
  delta: number;
}

export interface ArenaVoteResponse {
  voteId: string;
  arenaRunId: string;
  winnerLane: ArenaVoteWinnerLane;
  winnerModelRef: string | null;
  loserModelRefs: string[];
  taskTag: string | null;
  note: string | null;
  revealedAt: string;
  createdAt: string;
  revealedLanes: ArenaRevealedLane[];
  eloDeltas: ArenaEloDelta[];
}

export interface ArenaRevealResponse {
  arenaRunId: string;
  blindMode: boolean;
  revealedAt: string;
  voted: boolean;
  winnerLane?: ArenaVoteWinnerLane;
  lanes: ArenaRevealedLane[];
}

export interface ArenaLeaderboardParams {
  tag?: string;
  rangeDays?: number;
}

export interface ArenaLeaderboardModel {
  rank: number;
  modelRef: string;
  elo: number;
  wins: number;
  losses: number;
  ties: number;
  matches: number;
  winRate: number;
  avgLatencyMs: number | null;
  avgCostMicroUsd: number | null;
  topTags: string[];
}

export interface ArenaHeadToHeadCell {
  modelA: string;
  modelB: string;
  wins: number;
  losses: number;
  ties: number;
  matches: number;
  winRate: number;
}

export interface ArenaTagCount {
  tag: string;
  votes: number;
}

export interface ArenaLeaderboardResponse {
  rangeDays: number;
  tag: string | null;
  baseElo: number;
  kFactor: number;
  totalVotes: number;
  totalMatches: number;
  generatedAt: string;
  models: ArenaLeaderboardModel[];
  headToHead: ArenaHeadToHeadCell[];
  availableTags: ArenaTagCount[];
}

export interface ArenaLeaderboardTabProps {
  active: boolean;
  refreshKey?: number;
  isMobile?: boolean;
}

export interface ArenaVoteBarProps {
  lanes: ArenaLaneKey[];
  blindUnrevealed: boolean;
  revealing: boolean;
  votingLane: ArenaVoteWinnerLane | null;
  voteResult: ArenaVoteResponse | null;
  voteError: string | null;
  selectedTag: string | null;
  note: string;
  canAdoptWinner: boolean;
  winnerAdopted: boolean;
  reducedMotion: boolean;
  isEn: boolean;
  onSelectTag: (tag: string | null) => void;
  onChangeNote: (note: string) => void;
  onVote: (winnerLane: ArenaVoteWinnerLane) => void;
  onReveal: () => void;
  onAdoptWinner: () => void;
  onOpenLeaderboard: () => void;
}

type RangeOption = 7 | 30 | 90;

interface LeaderboardCopy {
  range7d: string; range30d: string; range90d: string; refresh: string; allTags: string;
  baseMeta: (base: number, k: number) => string;
  votesMeta: (votes: number, matches: number) => string;
  colRank: string; colModel: string; colElo: string; colWlt: string;
  colWinRate: string; colLatency: string; colCost: string; colTopTags: string;
  unpriced: string; matchesTip: (matches: number) => string;
  matrixTitle: string; matrixHint: string; matrixRowHeader: string;
  matrixTooltip: (a: string, b: string, cell: ArenaHeadToHeadCell) => string;
  emptyTitle: string; emptyDesc: string; emptyFilteredDesc: (tag: string) => string;
  clearFilter: string; errorTitle: string; errorFallback: string; retry: string;
  votePrompt: string; voteLaneWin: (lane: ArenaLaneKey) => string;
  voteTie: string; voteBothBad: string; voteTagLabel: string; voteNotePlaceholder: string;
  revealButton: string; adoptedButton: string; adoptWinnerButton: string;
  viewLeaderboardButton: string;
  voteOutcomeLane: (lane: ArenaLaneKey, ref: string | null) => string;
  voteOutcomeTie: string; voteOutcomeBothBad: string;
  eloTooltip: (before: number, after: number, deltaText: string) => string;
}

const COPY_EN: LeaderboardCopy = {
  range7d: '7d', range30d: '30d', range90d: '90d', refresh: 'Refresh', allTags: 'All Tasks',
  baseMeta: (base, k) => `Base Elo ${base} · K=${k}`,
  votesMeta: (votes, matches) => `${groupDigits(votes)} votes · ${groupDigits(matches)} matches`,
  colRank: 'Rank', colModel: 'Model', colElo: 'Elo', colWlt: 'W-L-T',
  colWinRate: 'Win Rate', colLatency: 'Avg Latency', colCost: 'Avg Cost', colTopTags: 'Top Tags',
  unpriced: 'Unpriced', matchesTip: (m) => `${groupDigits(m)} pairwise matches`,
  matrixTitle: 'Head-to-Head Win Matrix',
  matrixHint: 'Row model win rate vs column opponent',
  matrixRowHeader: 'Row \\ Col',
  matrixTooltip: (a, b, c) =>
    `${a} vs ${b}: ${c.wins}W-${c.losses}L-${c.ties}T (${c.matches} matches · ${(c.winRate * 100).toFixed(1)}%)`,
  emptyTitle: 'No Arena Votes Yet',
  emptyDesc: 'Run a side-by-side comparison and cast pairwise votes to populate live Elo ratings and head-to-head statistics.',
  emptyFilteredDesc: (tag) => `No votes recorded for task tag "${tag}" in this window.`,
  clearFilter: 'Show All Tasks',
  errorTitle: 'Failed to Load Elo Leaderboard',
  errorFallback: 'Unable to fetch arena leaderboard data.',
  retry: 'Retry',
  votePrompt: 'Cast pairwise vote to update Elo & reveal models',
  voteLaneWin: (lane) => `${lane} Wins`,
  voteTie: 'Tie', voteBothBad: 'Both Bad', voteTagLabel: 'Task Tag',
  voteNotePlaceholder: 'Optional review note (≤ 500 chars)',
  revealButton: 'Reveal Models', adoptedButton: 'Adopted',
  adoptWinnerButton: 'Adopt Winner', viewLeaderboardButton: 'View Leaderboard',
  voteOutcomeLane: (lane, ref) => (ref ? `Voted: ${lane} Wins (${ref})` : `Voted: ${lane} Wins`),
  voteOutcomeTie: 'Voted: Tie', voteOutcomeBothBad: 'Voted: Both Bad',
  eloTooltip: (before, after, deltaText) => `Live Elo: ${before} → ${after} (${deltaText})`,
};

const COPY_ZH: LeaderboardCopy = {
  range7d: '近 7 天', range30d: '近 30 天', range90d: '近 90 天', refresh: '刷新', allTags: '全部场景',
  baseMeta: (base, k) => `基准 Elo ${base} · K=${k}`,
  votesMeta: (votes, matches) => `有效投票 ${groupDigits(votes)} 票 · 对决 ${groupDigits(matches)} 场`,
  colRank: '排名', colModel: '模型', colElo: 'Elo 评分', colWlt: '胜-负-平',
  colWinRate: '胜率', colLatency: '平均延迟', colCost: '平均费用', colTopTags: '高频标签',
  unpriced: '未计价', matchesTip: (m) => `共 ${groupDigits(m)} 场成对交锋`,
  matrixTitle: '两两交锋胜率矩阵',
  matrixHint: '单元格显示「行模型」对阵「列模型」的胜率与胜负场次',
  matrixRowHeader: '行 \\ 列',
  matrixTooltip: (a, b, c) =>
    `${a} 对阵 ${b}：${c.wins} 胜 ${c.losses} 负 ${c.ties} 平（共 ${c.matches} 场 · 胜率 ${(c.winRate * 100).toFixed(1)}%）`,
  emptyTitle: '暂无竞技场投票数据',
  emptyDesc: '在「模型竞技」中运行多模型并行对比并提交成对投票后，这里将自动呈现确定性 Elo 排名与交锋胜率矩阵。',
  emptyFilteredDesc: (tag) => `当前时间窗口内暂无「${tag}」标签的投票记录。`,
  clearFilter: '查看全部场景',
  errorTitle: 'Elo 排行榜加载失败',
  errorFallback: '无法获取竞技场排行榜数据，请稍后重试。',
  retry: '重试',
  votePrompt: '为本次回答成对投票，自动揭晓模型并更新 Elo 评分',
  voteLaneWin: (lane) => `${lane} 胜`,
  voteTie: '平局', voteBothBad: '都不满意', voteTagLabel: '任务场景',
  voteNotePlaceholder: '可选简短评审备注（≤ 500 字）',
  revealButton: '揭晓模型', adoptedButton: '已采纳',
  adoptWinnerButton: '采用获胜回答', viewLeaderboardButton: '查看 Elo 排行榜',
  voteOutcomeLane: (lane, ref) => (ref ? `已投票：${lane} 胜（${ref}）` : `已投票：${lane} 胜`),
  voteOutcomeTie: '已投票：平局', voteOutcomeBothBad: '已投票：都不满意',
  eloTooltip: (before, after, deltaText) => `即时 Elo：${before} → ${after}（${deltaText}）`,
};

const PANEL_RAISED: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 10, padding: 12,
  borderRadius: 'var(--acf-radius-md)',
  background: 'var(--acf-color-surface-raised)',
  border: '1px solid var(--acf-color-border)',
};

const PANEL_SURFACE: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 8, padding: 12,
  borderRadius: 'var(--acf-radius-md)',
  background: 'var(--acf-color-surface)',
  border: '1px solid var(--acf-color-border)',
};

const ROW_BETWEEN: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8,
};

const CELL_MUTED: CSSProperties = {
  textAlign: 'center', padding: '6px 6px', borderRadius: 'var(--acf-radius-sm)',
  color: 'var(--acf-color-text-tertiary)',
};

function isAbortErr(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown };
    return rec.name === 'AbortError' || rec.name === 'CanceledError' || rec.code === 'ERR_CANCELED';
  }
  return false;
}

function formatDeltaText(delta: number): string {
  const rounded = Math.round(delta * 10) / 10;
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

function buildShortModelLabels(modelRefs: readonly string[]): Map<string, string> {
  const counts = new Map<string, number>();
  const shorts = new Map<string, string>();
  for (const ref of modelRefs) {
    const idx = ref.lastIndexOf('/');
    const short = idx >= 0 && idx < ref.length - 1 ? ref.slice(idx + 1) : ref;
    shorts.set(ref, short);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const ref of modelRefs) {
    const short = shorts.get(ref) ?? ref;
    labels.set(ref, (counts.get(short) ?? 0) > 1 ? ref : short);
  }
  return labels;
}

function toneForDelta(delta: number) {
  if (delta > 0) {
    return { bg: 'var(--acf-color-success-bg)', fg: 'var(--acf-color-success-text)', border: 'var(--acf-color-success-border)' };
  }
  if (delta < 0) {
    return { bg: 'var(--acf-color-danger-bg)', fg: 'var(--acf-color-danger-text)', border: 'var(--acf-color-danger-border)' };
  }
  return { bg: 'var(--acf-color-neutral-bg)', fg: 'var(--acf-color-neutral-text)', border: 'var(--acf-color-neutral-border)' };
}

function toneForWinRate(winRate: number) {
  if (winRate >= 0.6) return toneForDelta(1);
  if (winRate <= 0.4) return toneForDelta(-1);
  return { bg: 'var(--acf-color-warning-bg)', fg: 'var(--acf-color-warning-text)', border: 'var(--acf-color-warning-border)' };
}

function rankBadgeStyle(rank: number): CSSProperties {
  if (rank === 1) {
    return { background: 'var(--acf-color-warning-bg)', color: 'var(--acf-color-warning-text)', border: '1px solid var(--acf-color-warning-border)' };
  }
  if (rank === 2) {
    return { background: 'var(--acf-color-info-bg)', color: 'var(--acf-color-info-text)', border: '1px solid var(--acf-color-info-border)' };
  }
  if (rank === 3) {
    return { background: 'var(--acf-color-success-bg)', color: 'var(--acf-color-success-text)', border: '1px solid var(--acf-color-success-border)' };
  }
  return { background: 'var(--acf-color-neutral-bg)', color: 'var(--acf-color-neutral-text)', border: '1px solid var(--acf-color-neutral-border)' };
}

/** 动画即时 Elo 增量徽章（严格响应 prefers-reduced-motion）。 */
export function EloDeltaBadge({
  before, after, delta, isEn, reducedMotion, testId,
}: {
  before: number;
  after: number;
  delta: number;
  isEn: boolean;
  reducedMotion: boolean;
  testId?: string;
}) {
  const [entered, setEntered] = useState(reducedMotion);
  useEffect(() => {
    if (reducedMotion) { setEntered(true); return; }
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(raf);
  }, [reducedMotion]);

  const copy = isEn ? COPY_EN : COPY_ZH;
  const text = formatDeltaText(delta);
  const tone = toneForDelta(delta);

  return (
    <Tooltip title={copy.eloTooltip(before, after, text)}>
      <span
        data-testid={testId}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 7px',
          borderRadius: 'var(--acf-radius-sm)', fontSize: 11.5, fontWeight: 700,
          fontVariantNumeric: 'tabular-nums',
          background: tone.bg, color: tone.fg, border: `1px solid ${tone.border}`,
          opacity: entered ? 1 : 0,
          transform: entered ? 'translateY(0)' : 'translateY(-4px)',
          transition: reducedMotion ? 'none' : 'opacity 220ms ease, transform 220ms ease',
        }}
      >
        Elo {text}
      </span>
    </Tooltip>
  );
}

/** 成对投票条 + 任务场景标签 + 简短备注 + 投票后 Elo 增量与一键采用获胜回答。 */
export function ArenaVoteBar(props: ArenaVoteBarProps) {
  const copy = props.isEn ? COPY_EN : COPY_ZH;
  const busy = props.votingLane !== null || props.revealing;

  if (props.voteResult) {
    const res = props.voteResult;
    const outcomeText =
      res.winnerLane === 'tie'
        ? copy.voteOutcomeTie
        : res.winnerLane === 'both_bad'
          ? copy.voteOutcomeBothBad
          : copy.voteOutcomeLane(res.winnerLane, res.winnerModelRef);

    return (
      <section
        data-testid="arena-vote-result"
        style={{
          display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px',
          borderRadius: 'var(--acf-radius-md)',
          background: 'var(--acf-color-success-bg)',
          border: '1px solid var(--acf-color-success-border)',
        }}
      >
        <div style={ROW_BETWEEN}>
          <Space size={8} wrap>
            <TrophyOutlined style={{ color: 'var(--acf-color-success-text)' }} />
            <Text strong style={{ color: 'var(--acf-color-success-text)' }}>{outcomeText}</Text>
            {res.taskTag ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>{res.taskTag}</Tag> : null}
          </Space>
          <Space size={8} wrap>
            {props.canAdoptWinner ? (
              <Button
                size="small"
                type="primary"
                icon={props.winnerAdopted ? <CheckOutlined /> : <SendOutlined />}
                data-testid="arena-adopt-winner-btn"
                onClick={props.onAdoptWinner}
              >
                {props.winnerAdopted ? copy.adoptedButton : copy.adoptWinnerButton}
              </Button>
            ) : null}
            <Button size="small" icon={<TrophyOutlined />} data-testid="arena-goto-leaderboard-btn" onClick={props.onOpenLeaderboard}>
              {copy.viewLeaderboardButton}
            </Button>
          </Space>
        </div>

        {res.eloDeltas.length > 0 ? (
          <Space size={[8, 6]} wrap>
            {res.eloDeltas.map((d) => (
              <span
                key={d.modelRef}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 8px',
                  borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface)',
                  border: '1px solid var(--acf-color-border)', fontSize: 12, fontVariantNumeric: 'tabular-nums',
                }}
              >
                <Text style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 11.5 }}>{d.modelRef}</Text>
                <Text type="secondary" style={{ fontSize: 11.5 }}>{d.eloBefore} → {d.eloAfter}</Text>
                <EloDeltaBadge before={d.eloBefore} after={d.eloAfter} delta={d.delta} isEn={props.isEn} reducedMotion={props.reducedMotion} />
              </span>
            ))}
          </Space>
        ) : null}
      </section>
    );
  }

  return (
    <section data-testid="arena-vote-bar" style={PANEL_RAISED}>
      <div style={ROW_BETWEEN}>
        <Space size={6}>
          <TrophyOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <Text strong style={{ fontSize: 13 }}>{copy.votePrompt}</Text>
        </Space>
        {props.blindUnrevealed ? (
          <Button size="small" icon={<EyeOutlined />} loading={props.revealing} disabled={busy} data-testid="arena-reveal-btn" onClick={props.onReveal}>
            {copy.revealButton}
          </Button>
        ) : null}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <Text type="secondary" style={{ fontSize: 12 }}>{copy.voteTagLabel}:</Text>
        <Space size={[6, 6]} wrap>
          {ARENA_TASK_TAG_PRESETS.map((tag) => {
            const active = props.selectedTag === tag;
            return (
              <Button
                key={tag}
                size="small"
                type={active ? 'primary' : 'default'}
                ghost={active}
                disabled={busy}
                data-testid={`arena-vote-tag-${tag}`}
                onClick={() => props.onSelectTag(active ? null : tag)}
              >
                {tag}
              </Button>
            );
          })}
        </Space>
        <Input
          size="small"
          value={props.note}
          maxLength={VOTE_NOTE_MAX_LEN}
          disabled={busy}
          placeholder={copy.voteNotePlaceholder}
          data-testid="arena-vote-note-input"
          onChange={(e) => props.onChangeNote(e.target.value)}
          style={{ flex: '1 1 220px', maxWidth: 340 }}
        />
      </div>

      <Space size={[8, 8]} wrap>
        {props.lanes.map((lane) => (
          <Button
            key={lane}
            type="primary"
            ghost
            size="small"
            loading={props.votingLane === lane}
            disabled={busy && props.votingLane !== lane}
            data-testid={`arena-vote-btn-${lane}`}
            onClick={() => props.onVote(lane)}
          >
            {copy.voteLaneWin(lane)}
          </Button>
        ))}
        <Button size="small" loading={props.votingLane === 'tie'} disabled={busy && props.votingLane !== 'tie'} data-testid="arena-vote-btn-tie" onClick={() => props.onVote('tie')}>
          {copy.voteTie}
        </Button>
        <Button size="small" danger ghost loading={props.votingLane === 'both_bad'} disabled={busy && props.votingLane !== 'both_bad'} data-testid="arena-vote-btn-both_bad" onClick={() => props.onVote('both_bad')}>
          {copy.voteBothBad}
        </Button>
      </Space>

      {props.voteError ? <Alert type="error" showIcon title={props.voteError} data-testid="arena-vote-error" /> : null}
    </section>
  );
}

function buildLeaderboardColumns(
  copy: LeaderboardCopy,
  baseElo: number,
  reducedMotion: boolean,
  selectedTag: string | null,
  onToggleTag: (tag: string) => void,
): ColumnsType<ArenaLeaderboardModel> {
  return [
    {
      title: copy.colRank, dataIndex: 'rank', key: 'rank', width: 68, align: 'center',
      render: (rank: number) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 28, height: 22, padding: '0 6px', borderRadius: 'var(--acf-radius-sm)', fontSize: 12, fontWeight: 700, fontVariantNumeric: 'tabular-nums', ...rankBadgeStyle(rank) }}>
          {rank === 1 ? <TrophyOutlined style={{ marginInlineEnd: 3, fontSize: 11 }} /> : null}#{rank}
        </span>
      ),
    },
    {
      title: copy.colModel, dataIndex: 'modelRef', key: 'modelRef', ellipsis: true,
      render: (ref: string) => (
        <Tooltip title={ref}>
          <Text strong style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 12.5 }}>{ref}</Text>
        </Tooltip>
      ),
    },
    {
      title: copy.colElo, dataIndex: 'elo', key: 'elo', width: 112, align: 'right',
      render: (elo: number) => {
        const diff = elo - baseElo;
        const tone = toneForDelta(diff);
        return (
          <Space size={4} style={{ fontVariantNumeric: 'tabular-nums' }}>
            <Text strong style={{ fontSize: 13.5 }}>{groupDigits(elo)}</Text>
            <span style={{ fontSize: 11, fontWeight: 600, color: tone.fg }}>{formatDeltaText(diff)}</span>
          </Space>
        );
      },
    },
    {
      title: copy.colWlt, key: 'wlt', width: 104, align: 'center',
      render: (_: unknown, row: ArenaLeaderboardModel) => (
        <Tooltip title={copy.matchesTip(row.matches)}>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 12.5 }}>
            <span style={{ color: 'var(--acf-color-success-text)', fontWeight: 600 }}>{row.wins}</span>
            <span style={{ color: 'var(--acf-color-text-tertiary)' }}>-</span>
            <span style={{ color: 'var(--acf-color-danger-text)', fontWeight: 600 }}>{row.losses}</span>
            <span style={{ color: 'var(--acf-color-text-tertiary)' }}>-</span>
            <span style={{ color: 'var(--acf-color-text-secondary)' }}>{row.ties}</span>
          </span>
        </Tooltip>
      ),
    },
    {
      title: copy.colWinRate, dataIndex: 'winRate', key: 'winRate', width: 132,
      render: (rate: number) => {
        const pct = Math.max(0, Math.min(100, rate * 100));
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ flex: 1, height: 6, borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-neutral-bg)', overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', borderRadius: 'var(--acf-radius-sm)', background: pct >= 55 ? 'var(--acf-color-success)' : 'var(--acf-color-primary)', transition: reducedMotion ? 'none' : 'width 180ms ease' }} />
            </div>
            <Text style={{ fontSize: 12, minWidth: 42, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{pct.toFixed(1)}%</Text>
          </div>
        );
      },
    },
    {
      title: copy.colLatency, dataIndex: 'avgLatencyMs', key: 'avgLatencyMs', width: 98, align: 'right',
      render: (ms: number | null) => <Text style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{formatTraceLatencyMs(ms)}</Text>,
    },
    {
      title: copy.colCost, dataIndex: 'avgCostMicroUsd', key: 'avgCostMicroUsd', width: 102, align: 'right',
      render: (cost: number | null) => <Text style={{ fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }}>{formatTraceCostMicroUsd(cost, copy.unpriced)}</Text>,
    },
    {
      title: copy.colTopTags, dataIndex: 'topTags', key: 'topTags', width: 170,
      render: (tags: string[]) =>
        tags.length > 0 ? (
          <Space size={[4, 4]} wrap>
            {tags.slice(0, 3).map((tag) => (
              <Tag key={tag} color={selectedTag === tag ? 'blue' : 'default'} onClick={() => onToggleTag(tag)} style={{ marginInlineEnd: 0, fontSize: 11, cursor: 'pointer' }}>
                {tag}
              </Tag>
            ))}
          </Space>
        ) : <Text type="secondary">—</Text>,
    },
  ];
}

function ArenaHeadToHeadMatrix({
  models, cells, copy,
}: {
  models: ArenaLeaderboardModel[];
  cells: ArenaHeadToHeadCell[];
  copy: LeaderboardCopy;
}) {
  const matrixModels = useMemo(() => models.slice(0, H2H_MAX_MODELS), [models]);
  const shortLabels = useMemo(() => buildShortModelLabels(matrixModels.map((m) => m.modelRef)), [matrixModels]);
  const cellLookup = useMemo(() => {
    const map = new Map<string, ArenaHeadToHeadCell>();
    for (const c of cells) map.set(`${c.modelA}\0${c.modelB}`, c);
    return map;
  }, [cells]);

  if (matrixModels.length < 2 || cells.length === 0) return null;

  return (
    <section data-testid="arena-h2h-matrix" style={PANEL_SURFACE}>
      <div style={ROW_BETWEEN}>
        <Space size={6}>
          <SwapOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <Text strong style={{ fontSize: 13 }}>{copy.matrixTitle}</Text>
        </Space>
        <Text type="secondary" style={{ fontSize: 12 }}>{copy.matrixHint}</Text>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 4, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '6px 8px', color: 'var(--acf-color-text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                {copy.matrixRowHeader}
              </th>
              {matrixModels.map((col) => (
                <th key={`h2h-col-${col.modelRef}`} style={{ textAlign: 'center', padding: '6px 6px', color: 'var(--acf-color-text-secondary)', fontWeight: 600, maxWidth: 132, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <Tooltip title={col.modelRef}><span>{shortLabels.get(col.modelRef) ?? col.modelRef}</span></Tooltip>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrixModels.map((row) => (
              <tr key={`h2h-row-${row.modelRef}`}>
                <th scope="row" style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600, color: 'var(--acf-color-text)', maxWidth: 168, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <Tooltip title={row.modelRef}><span>#{row.rank} {shortLabels.get(row.modelRef) ?? row.modelRef}</span></Tooltip>
                </th>
                {matrixModels.map((col) => {
                  if (row.modelRef === col.modelRef) {
                    return <td key={`h2h-${row.modelRef}-${col.modelRef}`} style={{ ...CELL_MUTED, background: 'var(--acf-color-neutral-bg)' }}>—</td>;
                  }
                  const cell = cellLookup.get(`${row.modelRef}\0${col.modelRef}`);
                  if (!cell || cell.matches <= 0) {
                    return <td key={`h2h-${row.modelRef}-${col.modelRef}`} style={{ ...CELL_MUTED, background: 'var(--acf-color-surface-raised)' }}>·</td>;
                  }
                  const tone = toneForWinRate(cell.winRate);
                  const record = cell.ties > 0 ? `${cell.wins}-${cell.losses}-${cell.ties}` : `${cell.wins}-${cell.losses}`;
                  return (
                    <td key={`h2h-${row.modelRef}-${col.modelRef}`} style={{ textAlign: 'center', padding: '5px 6px', borderRadius: 'var(--acf-radius-sm)', background: tone.bg, color: tone.fg, border: `1px solid ${tone.border}` }}>
                      <Tooltip title={copy.matrixTooltip(row.modelRef, col.modelRef, cell)}>
                        <div style={{ lineHeight: 1.25 }}>
                          <div style={{ fontWeight: 700 }}>{Math.round(cell.winRate * 100)}%</div>
                          <div style={{ fontSize: 11, opacity: 0.88 }}>{record}</div>
                        </div>
                      </Tooltip>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function ArenaLeaderboardTab({
  active, refreshKey = 0, isMobile = false,
}: ArenaLeaderboardTabProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = isEn ? COPY_EN : COPY_ZH;
  const reducedMotion = useReducedMotion();

  const [rangeDays, setRangeDays] = useState<RangeOption>(30);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [manualNonce, setManualNonce] = useState<number>(0);
  const [data, setData] = useState<ArenaLeaderboardResponse | null>(null);
  const [discoveredTags, setDiscoveredTags] = useState<ArenaTagCount[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getArenaLeaderboard({ rangeDays, ...(selectedTag ? { tag: selectedTag } : {}) }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res);
        if (!selectedTag) {
          setDiscoveredTags(res.availableTags ?? []);
        } else if (res.availableTags?.length) {
          setDiscoveredTags((prev) => {
            const merged = new Map(prev.map((item) => [item.tag, item.votes]));
            for (const item of res.availableTags) merged.set(item.tag, item.votes);
            return Array.from(merged.entries()).map(([tag, votes]) => ({ tag, votes }));
          });
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && !isAbortErr(err)) setError(getErrMsg(err, copy.errorFallback));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, rangeDays, selectedTag, refreshKey, manualNonce, copy.errorFallback]);

  const handleToggleTag = useCallback((tag: string) => {
    setSelectedTag((cur) => (cur === tag ? null : tag));
  }, []);

  const tagPills = useMemo(() => {
    const countMap = new Map(discoveredTags.map((i) => [i.tag, i.votes]));
    const ordered: Array<{ tag: string; votes: number | null }> = [];
    const seen = new Set<string>();
    for (const item of discoveredTags) {
      if (seen.has(item.tag)) continue;
      seen.add(item.tag);
      ordered.push({ tag: item.tag, votes: item.votes });
    }
    for (const preset of ARENA_TASK_TAG_PRESETS) {
      if (seen.has(preset)) continue;
      seen.add(preset);
      ordered.push({ tag: preset, votes: countMap.get(preset) ?? null });
    }
    if (selectedTag && !seen.has(selectedTag)) {
      ordered.unshift({ tag: selectedTag, votes: countMap.get(selectedTag) ?? null });
    }
    return ordered;
  }, [discoveredTags, selectedTag]);

  const columns = useMemo(
    () => buildLeaderboardColumns(copy, data?.baseElo ?? 1000, reducedMotion, selectedTag, handleToggleTag),
    [copy, data?.baseElo, reducedMotion, selectedTag, handleToggleTag],
  );

  const pillTransition = reducedMotion ? 'none' : 'border-color 140ms ease, background-color 140ms ease';

  return (
    <div data-testid="arena-leaderboard-tab" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={PANEL_RAISED}>
        <div style={ROW_BETWEEN}>
          <Space size={8} wrap>
            <Segmented<RangeOption>
              size="small"
              data-testid="arena-lb-range"
              value={rangeDays}
              onChange={(val) => { setRangeDays(val); setDiscoveredTags([]); }}
              options={[
                { label: copy.range7d, value: 7 },
                { label: copy.range30d, value: 30 },
                { label: copy.range90d, value: 90 },
              ]}
            />
            <Button size="small" icon={<ReloadOutlined />} loading={loading} data-testid="arena-lb-refresh" onClick={() => setManualNonce((n) => n + 1)}>
              {copy.refresh}
            </Button>
          </Space>
          {data ? (
            <Space size={6} wrap style={{ fontVariantNumeric: 'tabular-nums' }}>
              <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11.5 }}>{copy.baseMeta(data.baseElo, data.kFactor)}</Tag>
              <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11.5 }}>{copy.votesMeta(data.totalVotes, data.totalMatches)}</Tag>
            </Space>
          ) : null}
        </div>

        <Space size={[6, 6]} wrap data-testid="arena-lb-tags">
          <Button size="small" type={selectedTag === null ? 'primary' : 'default'} ghost={selectedTag === null} data-testid="arena-lb-tag-all" style={{ transition: pillTransition }} onClick={() => setSelectedTag(null)}>
            {copy.allTags}
          </Button>
          {tagPills.map((item) => {
            const isSel = selectedTag === item.tag;
            return (
              <Button key={item.tag} size="small" type={isSel ? 'primary' : 'default'} ghost={isSel} data-testid={`arena-lb-tag-${item.tag}`} style={{ transition: pillTransition, fontVariantNumeric: 'tabular-nums' }} onClick={() => handleToggleTag(item.tag)}>
                {item.votes !== null && item.votes > 0 ? `${item.tag} (${item.votes})` : item.tag}
              </Button>
            );
          })}
        </Space>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          data-testid="arena-lb-error"
          title={copy.errorTitle}
          description={error}
          action={<Button size="small" type="primary" danger ghost onClick={() => setManualNonce((n) => n + 1)}>{copy.retry}</Button>}
        />
      ) : null}

      {loading && !data ? (
        <div data-testid="arena-lb-loading" style={PANEL_SURFACE}>
          <Skeleton type="line" rows={1} height={28} animate={!reducedMotion} />
          <Skeleton type="line" rows={5} animate={!reducedMotion} />
        </div>
      ) : data && data.models.length > 0 ? (
        <>
          <div data-testid="arena-lb-table" style={{ borderRadius: 'var(--acf-radius-md)', overflow: 'hidden', border: '1px solid var(--acf-color-border)', background: 'var(--acf-color-surface)' }}>
            <Table<ArenaLeaderboardModel> size="small" rowKey="modelRef" columns={columns} dataSource={data.models} loading={loading} pagination={false} scroll={isMobile ? { x: 760 } : { x: 'max-content' }} />
          </div>
          <ArenaHeadToHeadMatrix models={data.models} cells={data.headToHead} copy={copy} />
        </>
      ) : !loading ? (
        <div data-testid="arena-lb-empty" style={{ padding: '28px 16px', borderRadius: 'var(--acf-radius-md)', border: '1px dashed var(--acf-color-border-strong)', background: 'var(--acf-color-surface-raised)', textAlign: 'center' }}>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Text strong style={{ fontSize: 13.5 }}>{copy.emptyTitle}</Text>
                <Text type="secondary" style={{ fontSize: 12.5, maxWidth: 520, margin: '0 auto' }}>
                  {selectedTag ? copy.emptyFilteredDesc(selectedTag) : copy.emptyDesc}
                </Text>
                {selectedTag ? <div style={{ marginTop: 6 }}><Button size="small" onClick={() => setSelectedTag(null)}>{copy.clearFilter}</Button></div> : null}
              </div>
            }
          />
        </div>
      ) : null}
    </div>
  );
}
