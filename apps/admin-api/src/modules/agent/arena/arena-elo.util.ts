import { randomInt } from "crypto";

import type {
  AgentArenaLaneRecord,
  ArenaLaneKey,
} from "./entities/agent-arena-run.entity";
import type { ArenaVoteWinnerLane } from "./entities/agent-arena-vote.entity";

/** 企业竞技场 Elo 基准分（所有模型从 1000 分起步）。 */
export const ARENA_ELO_BASE = 1000;

/** 标准 Elo K 因子（首场势均力敌对决 ±16 分）。 */
export const ARENA_ELO_K = 32;

/** 单模型榜单最多展示的高频任务标签数。 */
export const ARENA_TOP_TAGS_LIMIT = 5;

export interface ArenaVoteReplayRecord {
  id: string;
  arenaRunId: string;
  winnerLane: ArenaVoteWinnerLane;
  winnerModelRef: string | null;
  loserModelRefsJson: string[];
  taskTag: string | null;
  createdAt: Date | string;
}

export interface ArenaRunReplayRecord {
  id: string;
  lanesJson: AgentArenaLaneRecord[];
}

export interface ArenaComputedModelRating {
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

export interface ArenaComputedHeadToHeadCell {
  modelA: string;
  modelB: string;
  wins: number;
  losses: number;
  ties: number;
  matches: number;
  winRate: number;
}

export interface ArenaComputedTagCount {
  tag: string;
  votes: number;
}

export interface ArenaComputedLeaderboard {
  baseElo: number;
  kFactor: number;
  totalVotes: number;
  totalMatches: number;
  models: ArenaComputedModelRating[];
  headToHead: ArenaComputedHeadToHeadCell[];
  availableTags: ArenaComputedTagCount[];
}

export interface ArenaComputedEloDelta {
  modelRef: string;
  eloBefore: number;
  eloAfter: number;
  delta: number;
}

interface InternalModelStats {
  modelRef: string;
  rating: number;
  wins: number;
  losses: number;
  ties: number;
  matches: number;
  latencySum: number;
  latencyCount: number;
  costSum: number;
  costCount: number;
  tagCounts: Map<string, number>;
}

interface InternalPairStats {
  wins: number;
  losses: number;
  ties: number;
}

function toTimestampMs(value: Date | string): number {
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 严格按 `created_at ASC, id ASC` 排序投票，保证任意批次重放结果完全确定。 */
export function compareArenaVotesDeterministically(
  a: Pick<ArenaVoteReplayRecord, "id" | "createdAt">,
  b: Pick<ArenaVoteReplayRecord, "id" | "createdAt">,
): number {
  const diff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
  if (diff !== 0) return diff;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * 使用密码学安全随机数（`crypto.randomInt`）执行 Fisher-Yates 洗牌，
 * 用于盲测模式随机分配 A/B/C/D 通道顺序，消除位置与品牌偏见。
 */
export function shuffleLanesWithCryptoRandom<T>(
  items: readonly T[],
  rng: (min: number, max: number) => number = randomInt,
): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = rng(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 盲测模式下对失败/超时错误文案再做一次模型标识脱敏，
 * 避免上游错误或策略拒绝文案意外暴露 Provider / 模型品牌名。
 */
export function redactBlindErrorMessage(
  errorMessage: string,
  laneKey: ArenaLaneKey,
  identities: readonly (string | null | undefined)[],
): string {
  const placeholder = `Model ${laneKey}`;
  const tokens = Array.from(
    new Set(
      identities
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter((s) => s.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);

  let output = errorMessage;
  for (const token of tokens) {
    const re = new RegExp(escapeRegExp(token), "gi");
    output = output.replace(re, placeholder);
  }
  return output;
}

function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

function roundRatio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeRefList(
  refs: readonly unknown[] | null | undefined,
): string[] {
  if (!Array.isArray(refs)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of refs) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function extractParticipants(vote: ArenaVoteReplayRecord): {
  mode: "win" | "draw";
  winner: string | null;
  losers: string[];
  participants: string[];
} {
  const winnerRef =
    typeof vote.winnerModelRef === "string" && vote.winnerModelRef.trim()
      ? vote.winnerModelRef.trim()
      : null;
  const rawLosers = normalizeRefList(vote.loserModelRefsJson);

  if (
    vote.winnerLane !== "tie" &&
    vote.winnerLane !== "both_bad" &&
    winnerRef
  ) {
    const losers = rawLosers.filter((ref) => ref !== winnerRef);
    return {
      mode: "win",
      winner: winnerRef,
      losers,
      participants: [winnerRef, ...losers],
    };
  }

  const participants = normalizeRefList([
    ...(winnerRef ? [winnerRef] : []),
    ...rawLosers,
  ]);
  return {
    mode: "draw",
    winner: null,
    losers: participants,
    participants,
  };
}

function getOrCreateStats(
  map: Map<string, InternalModelStats>,
  modelRef: string,
  baseRating: number,
): InternalModelStats {
  let entry = map.get(modelRef);
  if (!entry) {
    entry = {
      modelRef,
      rating: baseRating,
      wins: 0,
      losses: 0,
      ties: 0,
      matches: 0,
      latencySum: 0,
      latencyCount: 0,
      costSum: 0,
      costCount: 0,
      tagCounts: new Map<string, number>(),
    };
    map.set(modelRef, entry);
  }
  return entry;
}

function getOrCreatePair(
  matrix: Map<string, Map<string, InternalPairStats>>,
  modelA: string,
  modelB: string,
): InternalPairStats {
  let row = matrix.get(modelA);
  if (!row) {
    row = new Map<string, InternalPairStats>();
    matrix.set(modelA, row);
  }
  let cell = row.get(modelB);
  if (!cell) {
    cell = { wins: 0, losses: 0, ties: 0 };
    row.set(modelB, cell);
  }
  return cell;
}

function applySingleVote(
  statsByModel: Map<string, InternalModelStats>,
  pairMatrix: Map<string, Map<string, InternalPairStats>>,
  vote: ArenaVoteReplayRecord,
  run: ArenaRunReplayRecord | undefined,
  baseRating: number,
  kFactor: number,
): { pairMatchCount: number; participants: string[] } {
  const { mode, winner, losers, participants } = extractParticipants(vote);
  if (participants.length < 2) {
    return { pairMatchCount: 0, participants };
  }

  // 先取本票前的评分快照，确保 3 路/4 路投票内各成对对决对输家顺序不敏感。
  const preRatings = new Map<string, number>();
  const deltaAccum = new Map<string, number>();
  for (const ref of participants) {
    const stat = getOrCreateStats(statsByModel, ref, baseRating);
    preRatings.set(ref, stat.rating);
    deltaAccum.set(ref, 0);
  }

  let pairMatchCount = 0;

  if (mode === "win" && winner) {
    const rWinner = preRatings.get(winner) ?? baseRating;
    const winnerStat = statsByModel.get(winner)!;
    for (const loser of losers) {
      const rLoser = preRatings.get(loser) ?? baseRating;
      const loserStat = statsByModel.get(loser)!;
      const expWin = expectedScore(rWinner, rLoser);
      const deltaW = kFactor * (1 - expWin);
      deltaAccum.set(winner, (deltaAccum.get(winner) ?? 0) + deltaW);
      deltaAccum.set(loser, (deltaAccum.get(loser) ?? 0) - deltaW);

      winnerStat.wins += 1;
      winnerStat.matches += 1;
      loserStat.losses += 1;
      loserStat.matches += 1;

      getOrCreatePair(pairMatrix, winner, loser).wins += 1;
      getOrCreatePair(pairMatrix, loser, winner).losses += 1;
      pairMatchCount += 1;
    }
  } else {
    // tie / both_bad：所有参评两两组合按 0.5 / 0.5 平局更新 Elo（零和守恒）。
    for (let i = 0; i < participants.length; i += 1) {
      for (let j = i + 1; j < participants.length; j += 1) {
        const refA = participants[i];
        const refB = participants[j];
        const rA = preRatings.get(refA) ?? baseRating;
        const rB = preRatings.get(refB) ?? baseRating;
        const expA = expectedScore(rA, rB);
        const deltaA = kFactor * (0.5 - expA);
        deltaAccum.set(refA, (deltaAccum.get(refA) ?? 0) + deltaA);
        deltaAccum.set(refB, (deltaAccum.get(refB) ?? 0) - deltaA);

        const statA = statsByModel.get(refA)!;
        const statB = statsByModel.get(refB)!;
        statA.ties += 1;
        statA.matches += 1;
        statB.ties += 1;
        statB.matches += 1;

        getOrCreatePair(pairMatrix, refA, refB).ties += 1;
        getOrCreatePair(pairMatrix, refB, refA).ties += 1;
        pairMatchCount += 1;
      }
    }
  }

  for (const [ref, delta] of deltaAccum.entries()) {
    const stat = statsByModel.get(ref)!;
    stat.rating += delta;
  }

  // 归因任务标签
  const cleanTag =
    typeof vote.taskTag === "string" && vote.taskTag.trim()
      ? vote.taskTag.trim().toLowerCase()
      : null;
  if (cleanTag) {
    for (const ref of participants) {
      const stat = statsByModel.get(ref)!;
      stat.tagCounts.set(cleanTag, (stat.tagCounts.get(cleanTag) ?? 0) + 1);
    }
  }

  // 从对应的运行快照归因延迟与成本样本（每次投票按参评模型去重采样一次）
  if (run && Array.isArray(run.lanesJson)) {
    const participantSet = new Set(participants);
    const sampledModels = new Set<string>();
    for (const lane of run.lanesJson) {
      const ref =
        typeof lane?.modelRef === "string" ? lane.modelRef.trim() : "";
      if (!ref || !participantSet.has(ref) || sampledModels.has(ref)) continue;
      sampledModels.add(ref);
      const stat = statsByModel.get(ref);
      if (!stat) continue;
      if (
        lane.status === "ok" &&
        typeof lane.latencyMs === "number" &&
        Number.isFinite(lane.latencyMs) &&
        lane.latencyMs >= 0
      ) {
        stat.latencySum += lane.latencyMs;
        stat.latencyCount += 1;
      }
      if (
        lane.status === "ok" &&
        typeof lane.costMicroUsd === "number" &&
        Number.isFinite(lane.costMicroUsd) &&
        lane.costMicroUsd >= 0
      ) {
        stat.costSum += lane.costMicroUsd;
        stat.costCount += 1;
      }
    }
  }

  return { pairMatchCount, participants };
}

/**
 * 确定性计算企业多模型 Elo 排行榜与紧凑交锋矩阵（Head-to-Head Matrix）。
 *
 * 输入投票会先按 `(created_at ASC, id ASC)` 排序后全量从基准分 `1000` 重放，
 * 保证同一时间窗内无论查询并发与物理行顺序如何，产出分数与名次 100% 一致。
 */
export function computeArenaLeaderboard(input: {
  votes: readonly ArenaVoteReplayRecord[];
  runsById: ReadonlyMap<string, ArenaRunReplayRecord>;
  baseRating?: number;
  kFactor?: number;
}): ArenaComputedLeaderboard {
  const baseRating = input.baseRating ?? ARENA_ELO_BASE;
  const kFactor = input.kFactor ?? ARENA_ELO_K;

  const sortedVotes = [...input.votes].sort(compareArenaVotesDeterministically);
  const statsByModel = new Map<string, InternalModelStats>();
  const pairMatrix = new Map<string, Map<string, InternalPairStats>>();
  const globalTagCounts = new Map<string, number>();

  let totalMatches = 0;

  for (const vote of sortedVotes) {
    const cleanTag =
      typeof vote.taskTag === "string" && vote.taskTag.trim()
        ? vote.taskTag.trim().toLowerCase()
        : null;
    if (cleanTag) {
      globalTagCounts.set(cleanTag, (globalTagCounts.get(cleanTag) ?? 0) + 1);
    }

    const run = input.runsById.get(vote.arenaRunId);
    const { pairMatchCount } = applySingleVote(
      statsByModel,
      pairMatrix,
      vote,
      run,
      baseRating,
      kFactor,
    );
    totalMatches += pairMatchCount;
  }

  const rawEntries = Array.from(statsByModel.values()).map((stat) => {
    const avgLatencyMs =
      stat.latencyCount > 0
        ? Math.round(stat.latencySum / stat.latencyCount)
        : null;
    const avgCostMicroUsd =
      stat.costCount > 0 ? Math.round(stat.costSum / stat.costCount) : null;
    const topTags = Array.from(stat.tagCounts.entries())
      .sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      })
      .slice(0, ARENA_TOP_TAGS_LIMIT)
      .map(([tag]) => tag);

    return {
      rawRating: stat.rating,
      modelRef: stat.modelRef,
      elo: Math.round(stat.rating),
      wins: stat.wins,
      losses: stat.losses,
      ties: stat.ties,
      matches: stat.matches,
      winRate: roundRatio(stat.wins, stat.matches),
      avgLatencyMs,
      avgCostMicroUsd,
      topTags,
    };
  });

  rawEntries.sort((a, b) => {
    if (b.elo !== a.elo) return b.elo - a.elo;
    if (b.rawRating !== a.rawRating) return b.rawRating - a.rawRating;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.matches !== a.matches) return b.matches - a.matches;
    const latA = a.avgLatencyMs ?? Number.POSITIVE_INFINITY;
    const latB = b.avgLatencyMs ?? Number.POSITIVE_INFINITY;
    if (latA !== latB) return latA - latB;
    return a.modelRef < b.modelRef ? -1 : a.modelRef > b.modelRef ? 1 : 0;
  });

  const models: ArenaComputedModelRating[] = rawEntries.map((item, idx) => ({
    rank: idx + 1,
    modelRef: item.modelRef,
    elo: item.elo,
    wins: item.wins,
    losses: item.losses,
    ties: item.ties,
    matches: item.matches,
    winRate: item.winRate,
    avgLatencyMs: item.avgLatencyMs,
    avgCostMicroUsd: item.avgCostMicroUsd,
    topTags: item.topTags,
  }));

  const rankIndex = new Map<string, number>(
    models.map((m, idx) => [m.modelRef, idx]),
  );

  // 紧凑交锋矩阵：仅输出有实际交锋场次的有序对，按排行榜名次顺序排列
  const headToHead: ArenaComputedHeadToHeadCell[] = [];
  for (const rowModel of models) {
    const opponentMap = pairMatrix.get(rowModel.modelRef);
    if (!opponentMap) continue;
    const opponents = Array.from(opponentMap.entries()).sort((a, b) => {
      const rankA = rankIndex.get(a[0]) ?? Number.MAX_SAFE_INTEGER;
      const rankB = rankIndex.get(b[0]) ?? Number.MAX_SAFE_INTEGER;
      if (rankA !== rankB) return rankA - rankB;
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });

    for (const [opponentRef, cell] of opponents) {
      const matches = cell.wins + cell.losses + cell.ties;
      if (matches <= 0) continue;
      headToHead.push({
        modelA: rowModel.modelRef,
        modelB: opponentRef,
        wins: cell.wins,
        losses: cell.losses,
        ties: cell.ties,
        matches,
        winRate: roundRatio(cell.wins, matches),
      });
    }
  }

  const availableTags: ArenaComputedTagCount[] = Array.from(
    globalTagCounts.entries(),
  )
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    })
    .map(([tag, votes]) => ({ tag, votes }));

  return {
    baseElo: baseRating,
    kFactor,
    totalVotes: sortedVotes.length,
    totalMatches,
    models,
    headToHead,
    availableTags,
  };
}

/**
 * 计算单次新投票对各参评模型造成的即时 Elo 增量（用于 `POST /runs/:runId/vote` 响应）。
 */
export function computeVoteEloDeltas(input: {
  allVotesIncludingTarget: readonly ArenaVoteReplayRecord[];
  targetVote: ArenaVoteReplayRecord;
  baseRating?: number;
  kFactor?: number;
}): Map<string, ArenaComputedEloDelta> {
  const baseRating = input.baseRating ?? ARENA_ELO_BASE;
  const kFactor = input.kFactor ?? ARENA_ELO_K;

  const sortedVotes = [...input.allVotesIncludingTarget].sort(
    compareArenaVotesDeterministically,
  );
  const statsByModel = new Map<string, InternalModelStats>();
  const pairMatrix = new Map<string, Map<string, InternalPairStats>>();
  const targetParticipants = extractParticipants(input.targetVote).participants;

  const beforeMap = new Map<string, number>();
  let appliedTarget = false;

  for (const vote of sortedVotes) {
    if (vote.id === input.targetVote.id) {
      for (const ref of targetParticipants) {
        beforeMap.set(ref, statsByModel.get(ref)?.rating ?? baseRating);
      }
      applySingleVote(
        statsByModel,
        pairMatrix,
        vote,
        undefined,
        baseRating,
        kFactor,
      );
      appliedTarget = true;
      break;
    }
    applySingleVote(
      statsByModel,
      pairMatrix,
      vote,
      undefined,
      baseRating,
      kFactor,
    );
  }

  if (!appliedTarget) {
    for (const ref of targetParticipants) {
      beforeMap.set(ref, statsByModel.get(ref)?.rating ?? baseRating);
    }
    applySingleVote(
      statsByModel,
      pairMatrix,
      input.targetVote,
      undefined,
      baseRating,
      kFactor,
    );
  }

  const result = new Map<string, ArenaComputedEloDelta>();
  for (const ref of targetParticipants) {
    const before = beforeMap.get(ref) ?? baseRating;
    const after = statsByModel.get(ref)?.rating ?? before;
    result.set(ref, {
      modelRef: ref,
      eloBefore: Math.round(before),
      eloAfter: Math.round(after),
      delta: roundOneDecimal(after - before),
    });
  }
  return result;
}
