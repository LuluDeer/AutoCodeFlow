/**
 * 工作台表单 + preview/commit 编排（从 pages/WorkbenchPage.tsx 外提）。
 * handlers、落盘锚点、确认记录与审批三态回退逐字保留；页面只做组装与
 * useWorkbenchSession 接线。onPreviewStart 是惰性转发：本 hook 先于会话
 * hook 调用（要先用 commitResult/result/submittedInput 算锚点），点击预览
 * 时才解引用页面转发的当前 session reset。
 */
import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import {
  convertSessionToSop,
  previewPlan,
  commitPlan,
  type CommitResult,
  type PreviewCadence,
  type PreviewPlanResult,
  type WorkbenchCadence,
} from '../api/workbench';
import { getErrMsg } from '../utils/error';
import { useAuthStore } from '../store/auth';
import {
  clearWorkbenchAnchor,
  clearWorkbenchCommit,
  persistWorkbenchAnchor,
  persistWorkbenchCommit,
  readWorkbenchCommit,
  sessionAnchor,
} from './useWorkbenchSession';

/**
 * 预览时真正提交给后端的入参。确认阶段必须复用它（而不是重新读表单），
 * 否则用户预览后又改了输入框，服务端重建的 hash 会与 expectedCardHash 不一致。
 */
export interface SubmittedInput {
  goal: string;
  cadence: PreviewCadence;
  params?: Record<string, string>;
}

/** 默认 composer 直接出卡的输入：不经过 legacy 表单 state，也不重置会话。 */
export interface ComposerPreviewInput {
  goal: string;
  cadence: PreviewCadence;
  params?: Record<string, string>;
}

export interface ConfirmRecord {
  cardHash: string;
  policyGeneration: string;
  at: string;
  user: string;
}

export interface UseWorkbenchFormOptions {
  /** 新一轮预览开始时清空会话面板（由页面转发 useWorkbenchSession.reset）。 */
  onPreviewStart?: () => void;
  /** 新一轮预览清掉 localStorage 锚点后同步页面内存态，防旧恢复卡残留。 */
  onAnchorCleared?: () => void;
}

const PREVIEW_STORAGE_KEY = 'workbench.previewSnapshot';

export interface WorkbenchPreviewSnapshot {
  result: PreviewPlanResult;
  submittedInput: SubmittedInput;
  /** 与 result.cardHash 同源存一份，刷新后 convertReady 的判据明确可见。 */
  cardHash: string;
}

function previewStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function readWorkbenchPreview(): WorkbenchPreviewSnapshot | null {
  const storage = previewStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PREVIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.result) || !isRecord(parsed.submittedInput)) return null;
    const { result, submittedInput, cardHash } = parsed;
    if (
      typeof cardHash !== 'string' || !cardHash
      || result.cardHash !== cardHash
      || typeof result.eligible !== 'boolean'
      || !Array.isArray(result.checks)
      || !isRecord(result.card)
      || typeof submittedInput.goal !== 'string'
      || !submittedInput.goal
      || !['daily', 'weekly', 'monthly'].includes(String(submittedInput.cadence))
    ) return null;
    return {
      result: result as unknown as PreviewPlanResult,
      submittedInput: submittedInput as unknown as SubmittedInput,
      cardHash,
    };
  } catch {
    return null;
  }
}

export function persistWorkbenchPreview(snapshot: WorkbenchPreviewSnapshot): void {
  const storage = previewStorage();
  if (!storage) return;
  try {
    storage.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Private mode / quota exhaustion: in-memory state still works for this page.
  }
}

export function clearWorkbenchPreview(): void {
  const storage = previewStorage();
  if (!storage) return;
  try {
    storage.removeItem(PREVIEW_STORAGE_KEY);
  } catch {
    // Same as above.
  }
}

export interface UseWorkbenchFormResult {
  goal: string;
  setGoal: Dispatch<SetStateAction<string>>;
  cadence: WorkbenchCadence;
  setCadence: Dispatch<SetStateAction<WorkbenchCadence>>;
  paramText: string;
  setParamText: Dispatch<SetStateAction<string>>;
  result: PreviewPlanResult | null;
  submittedInput: SubmittedInput | null;
  error: string | null;
  previewing: boolean;
  committing: boolean;
  commitError: string | null;
  commitResult: CommitResult | null;
  records: ConfirmRecord[];
  hasFail: boolean;
  canConfirm: boolean;
  approvalKey: string;
  approvalStatus: CommitResult['approvalStatus'];
  isAdmin: boolean;
  /** 切片 E1：会话 → SOP 草稿转换的进行态 / 内联错误 / 成功结果。 */
  converting: boolean;
  convertError: string | null;
  convertResult: {
    slug: string;
    sopId: string;
    status: 'draft';
    published: boolean;
    deeplink: string;
  } | null;
  handlePreview: () => Promise<void>;
  /** 提问即出卡：复用 previewPlan，但不走 legacy 表单、不重置当前会话。 */
  previewFromDraft: (input: ComposerPreviewInput) => Promise<void>;
  handleConfirm: () => Promise<void>;
  /** 切片 E1：把 commit 锚定的工作台会话转写为 SOP 草稿（返回 null = 未执行）。 */
  handleConvertToSop: (
    sessionId: string,
  ) => Promise<{ slug: string; sopId: string; status: 'draft'; published: boolean; deeplink: string } | null>;
}

/**
 * commit 失败时从后端响应体取业务文案：generation 失配的中文说明放在 detail，
 * 不能让固定兜底文案把它吃掉。client 拦截器 reject 的是响应体（带 __status 标），
 * 也可能是原始 Error；只认后端响应形态，避免把本地 Error 的 message 当成后端文案。
 */
function pickBackendErrorMessage(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const body = err as Record<string, unknown>;
  const nested = body.response;
  const nestedData =
    nested && typeof nested === 'object'
      ? (nested as Record<string, unknown>).data
      : undefined;
  const fromResponse =
    nestedData && typeof nestedData === 'object'
      ? (nestedData as Record<string, unknown>)
      : null;
  const looksLikeApiError =
    'detail' in body || 'errorCode' in body || '__status' in body || fromResponse !== null;
  if (!looksLikeApiError) return null;

  const asText = (value: unknown): string => {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) {
      return value.filter((x): x is string => typeof x === 'string' && !!x.trim()).join('; ').trim();
    }
    return '';
  };
  for (const source of [body, fromResponse]) {
    if (!source) continue;
    const text = asText(source.detail) || asText(source.message) || asText(source.error);
    if (text) return text;
  }
  return null;
}

/** 可选参数：一行「键=值」，中英文逗号均可分隔；解析失败的分段静默忽略。 */
function parseParams(raw: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const part of raw.split(/[,，]/)) {
    const pair = part.trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    params[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return params;
}

export function useWorkbenchForm(
  { onPreviewStart, onAnchorCleared }: UseWorkbenchFormOptions = {},
): UseWorkbenchFormResult {
  const { t } = useTranslation();
  const [restoredPreview] = useState<WorkbenchPreviewSnapshot | null>(() => readWorkbenchPreview());
  const [goal, setGoal] = useState('');
  const [cadence, setCadence] = useState<WorkbenchCadence>('daily');
  const [paramText, setParamText] = useState('');
  const [result, setResult] = useState<PreviewPlanResult | null>(restoredPreview?.result ?? null);
  const [submittedInput, setSubmittedInput] = useState<SubmittedInput | null>(restoredPreview?.submittedInput ?? null);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<CommitResult | null>(() => readWorkbenchCommit());
  const [records, setRecords] = useState<ConfirmRecord[]>([]);
  const user = useAuthStore((s) => s.user);
  // UX-AUDIT：/sops 为 ADMIN-only。业务用户提交后不得被引导到 403 墙——
  // 用一句诚实的话说明「已提交审阅、草稿未运行、等待通知」，管理员保留原链接。
  const isAdmin = user?.role === 'admin';
  // 真正的互斥锁：state 更新在同一 tick 的两次点击之间可能还没生效，用 ref 兜住防重复提交。
  const committingRef = useRef(false);
  // 切片 E1：convert 同样防重入（连续双击不得落两份草稿）。
  const convertingRef = useRef(false);
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [convertResult, setConvertResult] = useState<{
    slug: string;
    sopId: string;
    status: 'draft';
    published: boolean;
    deeplink: string;
  } | null>(null);
  const onPreviewStartRef = useRef(onPreviewStart);
  onPreviewStartRef.current = onPreviewStart;
  const onAnchorClearedRef = useRef(onAnchorCleared);
  onAnchorClearedRef.current = onAnchorCleared;

  const hasFail = result?.checks.some((c) => c.status === 'fail') ?? false;
  const canConfirm = Boolean(result?.eligible) && !hasFail;
  // ADR-045：发布审批单标识（仅 submitted 时有；空串按缺席处理）。
  const approvalKey = commitResult?.approvalKey?.trim() ?? '';
  // 三态稳定码驱动界面：后端必填；老后端未回带时按 key 保守回退，绝不冒充「已提交」。
  const approvalStatus: CommitResult['approvalStatus'] =
    commitResult?.approvalStatus ?? (approvalKey ? 'submitted' : 'not_requested');

  /**
   * 唯一的预览执行体：legacy 预览与 composer 提问都复用 previewPlan。
   * 唯一差别是 legacy 旧流程需要换会话，composer 出卡不能把刚开的 chat 会话清掉。
   */
  async function runPreview(
    input: SubmittedInput,
    { resetSession }: { resetSession: boolean },
  ) {
    setPreviewing(true);
    setError(null);
    setResult(null);
    setSubmittedInput(null);
    setCommitResult(null);
    setCommitError(null);
    clearWorkbenchCommit();
    clearWorkbenchPreview();
    clearWorkbenchAnchor();
    onAnchorClearedRef.current?.();
    if (resetSession) onPreviewStartRef.current?.();
    try {
      const data = await previewPlan(input);
      setResult(data);
      setSubmittedInput(input);
      persistWorkbenchPreview({ result: data, submittedInput: input, cardHash: data.cardHash });
    } catch {
      setError(t('workbench.previewFailed'));
    } finally {
      setPreviewing(false);
    }
  }

  async function handlePreview() {
    if (!goal.trim()) { setError(t('workbench.goalRequired')); return; }
    const params = parseParams(paramText);
    await runPreview(
      { goal: goal.trim(), cadence, ...(Object.keys(params).length > 0 ? { params } : {}) },
      { resetSession: true },
    );
  }

  /** 提问即出卡：goal 为用户 composer 原文，不伪造 LLM 理解，不重置会话。 */
  async function previewFromDraft(input: ComposerPreviewInput) {
    const goal = input.goal.trim();
    if (!goal) return;
    await runPreview(
      {
        goal,
        cadence: input.cadence,
        ...(input.params && Object.keys(input.params).length > 0 ? { params: input.params } : {}),
      },
      { resetSession: false },
    );
  }

  async function handleConfirm() {
    if (!result || !canConfirm || committingRef.current) return;
    // 没有 cardHash / policyGeneration 就没有校验锚点：绝不发写请求，给出可操作的提示。
    if (!result.cardHash || !result.policyGeneration || !submittedInput) {
      setCommitError(t('workbench.missingIds'));
      return;
    }
    committingRef.current = true;
    setCommitting(true);
    setCommitError(null);
    setCommitResult(null);
    // 与 cardHash 同源：都取 preview 时的 result + submittedInput，表单后来被改也不会误提交。
    const { cardHash, policyGeneration } = result;
    try {
      const saved = await commitPlan({
        ...submittedInput,
        expectedCardHash: cardHash,
        expectedPolicyGeneration: policyGeneration,
      });
      setCommitResult(saved);
      persistWorkbenchCommit(saved);
      const committedAnchor = sessionAnchor(saved, cardHash, submittedInput.goal);
      if (committedAnchor) persistWorkbenchAnchor(committedAnchor);
      // 确认记录锚定本次实际放行的策略代际：优先取 commit 回带值（第三闸已校验），
      // 缺省时回退 preview 值以兼容旧后端；即便与 preview 不同也只记值、不报错，
      // 因为提交已成功落库，不能制造「成功却报错」的矛盾。
      const recordedGeneration = saved.policyGeneration ?? policyGeneration;
      // 本地确认记录仅作 UX 反馈；真正的落库结果是上面的 commitResult。
      setRecords((prev) => [
        {
          cardHash,
          policyGeneration: recordedGeneration,
          at: new Date().toISOString(),
          user: user?.username ?? t('workbench.currentUser'),
        },
        ...prev,
      ]);
    } catch (err: unknown) {
      // generation 失配等后端业务错误把中文原因写在 detail，内联 Alert 必须透出。
      const detail = pickBackendErrorMessage(err);
      setCommitError(
        detail
          ? t('workbench.confirmFailedDetail', { detail })
          : t('workbench.confirmFailed'),
      );
    } finally {
      committingRef.current = false;
      setCommitting(false);
    }
  }

  /**
   * 切片 E1：把当前 commit 锚定的工作台会话转写为 SOP 草稿。
   * cadence/params 取 preview 时的 submittedInput（服务端按它重建方案卡并与
   * commit 锚点比对）；goal 由服务端从会话 context 读取，客户端无权指定。
   * 失败按 errorCode 取可读文案（err.WORKBENCH_CONVERT_* 由生成链覆盖）。
   */
  async function handleConvertToSop(
    sessionId: string,
  ): Promise<{ slug: string; sopId: string; status: 'draft'; published: boolean; deeplink: string } | null> {
    if (convertingRef.current) return null;
    if (!submittedInput || !result?.cardHash) {
      setConvertError(t('workbench.convert.missingInputs'));
      return null;
    }
    convertingRef.current = true;
    setConverting(true);
    setConvertError(null);
    setConvertResult(null);
    try {
      const saved = await convertSessionToSop(sessionId, {
        cadence: submittedInput.cadence,
        ...(Object.keys(submittedInput.params ?? {}).length > 0 ? { params: submittedInput.params } : {}),
      });
      setConvertResult(saved);
      return saved;
    } catch (err: unknown) {
      // err.WORKBENCH_CONVERT_NO_COMMIT / _CARD_DRIFT / _APPROVAL_NOT_CONSUMED
      // 均有生成词条；未知码回落服务端 message，再回落本地兜底。
      setConvertError(getErrMsg(err, t('workbench.convert.failed')));
      return null;
    } finally {
      convertingRef.current = false;
      setConverting(false);
    }
  }

  return {
    goal, setGoal,
    cadence, setCadence,
    paramText, setParamText,
    result, submittedInput,
    error, previewing,
    committing, commitError, commitResult,
    records,
    hasFail, canConfirm,
    approvalKey, approvalStatus,
    isAdmin,
    converting, convertError, convertResult,
    handlePreview, previewFromDraft, handleConfirm, handleConvertToSop,
  };
}
