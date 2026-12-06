import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
// V5（2026-11 详情页打磨）：本页私有版式（左会话 / 右对话面板、输入区硬边界）。
// 只消费 --cx-* / --acf-* 令牌，类名作用域 `cdp-`。
import '../styles/detail-pages-v5.css';
import {
  Alert,
  Button,
  Card,
  Divider,
  Form,
  Input,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { InboxOutlined, SendOutlined, VideoCameraAddOutlined } from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import { message } from '../utils/toast';
import { showApiError } from '../utils/error';
import { aiApi, type SopSession, type SopSessionDraft } from '../api/ai';
import { sopsApi } from '../api/sops';
// R139 / P2-1：模型列表三态（加载中 / 读取失败 / 真空）外提到本目录新文件——
// 本页体量已在 source-size-baseline 顶格，新增逻辑不再往页面里加行。
import ChatTranscript from './sop-from-video/ChatTranscript';
import ProviderStatusAlert from './sop-from-video/ProviderStatusAlert';
// 草稿编辑卡外提（本页棘轮已顶格，卡内只有表单与文案 ⇒ 纯搬移）
import SopDraftCard from './sop-from-video/SopDraftCard';
import StateError from '../components/StateError';
import { useVideoProviders } from './sop-from-video/useVideoProviders';
import { useSopSessions } from './sop-from-video/useSopSessions';

/**
 * 视频转 SOP（交互式，面向普通员工）。
 *
 * ## 为什么是"会话"而不是"一次生成"
 * 录屏只能证明"人做了什么"，证不出"什么算做完了"，也常常漏拍。所以模型可以：
 *   · 追问一个**阻塞性**缺口（一句话就够）；
 *   · 要求补录（`needsVideo`）；
 * 用户随时补文字、随时再传一段录屏。会话 id 写进 URL（`?session=`），
 * 刷新/换设备都能续——每重问一轮都要重算全部视频，续不上就是真金白银。
 *
 * ## 平台不替你发布
 * 模型产出的永远只是**草稿**：验收项（acceptance）必须由人补，保存走既有
 * `POST /api/sop`，发布仍是独立动作。
 */
export default function SopFromVideoPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const sessionId = searchParams.get('session') ?? '';

  /** R139 / P2-1：三态读取（loading/ready/error）+ 重试；不再用「数组空」当判据。 */
  const providers = useVideoProviders();
  const [providerId, setProviderId] = useState('');
  const [hint, setHint] = useState('');
  const [input, setInput] = useState('');
  const [session, setSession] = useState<SopSession | null>(null);
  // 续跑会话：拉取失败要有 error 态与重试；未成功前不能露出「新建会话」上传区，
  // 否则员工刷新后遇网络抖动会重新上传再跑一轮（重复费用）。
  const [sessionError, setSessionError] = useState<unknown>(null);
  const [sessionRetry, setSessionRetry] = useState(0);
  const [savedMarkError, setSavedMarkError] = useState<unknown>(null);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  /** 流式增量（先给人看字，出完再用整条会话替换） */
  const [streamingText, setStreamingText] = useState('');
  const [saving, setSaving] = useState(false);
  const [booting, setBooting] = useState(false);
  const [form] = Form.useForm<{
    title: string;
    slug: string;
    bodyMarkdown: string;
    frontMatterYaml: string;
  }>();

  /** 已知没有视频模型（= ready 且集合为空）；「未知」绝不当作「没有」。 */
  const noVideoModel = providers.state === 'ready' && providers.video.length === 0;

  /**
   * 主操作（上传录屏）的禁用判据 = **三态**，不是一个布尔：
   *   · `loading` → 禁用（还没拿到任何事实，不能让人点一个注定要用错默认值的操作）；
   *   · `error`   → **不禁用**：失败是可恢复的（错误块自带重试），不该再叠一层
   *     死禁用把用户关在页面里；
   *   · `ready` 且真空 → 禁用（这才是「没有可用模型」该说的话）。
   */
  const uploadBlocked = providers.state === 'loading' || noVideoModel;

  // R189（P3-4）：历史会话改用**三态 hook**（与同页 `useVideoProviders` 配对）。
  // 旧实现 `catch {}` 静默吞掉 + 渲染处 `sessions.length > 0 ? <Select/> : null`
  // ⇒ **读失败时整个下拉消失** ⇒ 用户连「这里本该有历史会话入口」都不知道，
  // 也不��重试；而视频解析要调模型、要时间 ⇒ 用户的反应是「草稿丢了」⇒ **重复花钱**。
  const sessionsState = useSopSessions();

  // 续跑：URL 里有 session 就拉回状态（刷新/换设备都不丢）。
  // 失败保留 error 态（成功前禁止新会话上传区），重试 = 再次拉取。
  useEffect(() => {
    if (!sessionId) { setSessionError(null); return; }
    // 同一 id 的会话已在内存里（刚建 / 刚续聊）：**不得回读**。回读会用一个
    // 空体或旧响应覆盖刚拿到的事实，空体更会让页面永久停在「正在恢复…」。
    if (session?.id === sessionId) { setSessionError(null); return; }
    let alive = true;
    setSessionError(null);
    // 切到另一个会话：先撤下旧内容，否则失败时会拿 A 的正文配 B 的 URL。
    setSession(null);
    (async () => {
      try {
        const s = await aiApi.getSopSession(sessionId);
        if (!alive) return;
        // 契约是「有主键且 id 与请求一致的会话」：空响应（204/网关空体）或串号
        // 都必须收敛成可重试的失败——`setSession(空)` 会让 pendingResume 永真，
        // 页面永久转圈且没有重试入口。
        if (!s || s.id !== sessionId) {
          setSessionError(new Error(t('stateError.requestFailed')));
          return;
        }
        setSession(s);
      } catch (err) {
        if (!alive) return;
        setSessionError(err);
        showApiError(err);
      }
    })();
    return () => {
      alive = false;
    };
    // 依赖刻意不含 session?.id：加进去会让「切会话时 setSession(null)」再触发一次
    // 请求（A→B 拉两遍）。本 effect 只由 URL 的 sessionId / 重试序号驱动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, sessionRetry]);

  // 表单回填的唯一事实源 = session 本身，且只在**切换会话**（session.id 变化）
  // 时重置。同会话下一轮追问会换入带新 draft 的 session 对象：若员工已手工改过
  // 表单（isFieldsTouched），不得覆盖——否则人工编辑被模型草稿无声吞掉。
  const filledSessionId = useRef<string | null>(null);
  useEffect(() => {
    const draft = session?.draft;
    // Form 只在有草稿时挂载；无草稿时调用 resetFields 会触发 antd
    // 「useForm not connected」告警（走查 2026-11-29 实测）。
    if (!draft || !session) return;
    if (filledSessionId.current === session.id && form.isFieldsTouched()) return;
    filledSessionId.current = session.id;
    form.resetFields();
    form.setFieldsValue({
      title: draft.title,
      slug: draft.slug,
      bodyMarkdown: draft.bodyMarkdown,
      frontMatterYaml: draft.frontMatterYaml,
    });
  }, [session?.id, session?.draft, form]);

  const applySession = useCallback(
    (s: SopSession) => {
      setSession(s);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('session', s.id);
          return next;
        },
        { replace: true },
      );
      // 表单回填由 session 变化驱动的 effect 统一处理（避免两条写入路径漂移）。
    },
    [setSearchParams],
  );

  /** 首段录屏：上传后建会话并跑第一轮。 */
  const start = async (file: File) => {
    setUploading(true);
    try {
      const media = await aiApi.uploadVideo(file);
      setBooting(true);
      const s = await aiApi.createSopSession({
        mediaId: media.id,
        ...(providerId ? { providerId } : {}),
        ...(hint.trim() ? { hint: hint.trim() } : {}),
      });
      applySession(s);
    } catch (err) {
      showApiError(err);
    } finally {
      setUploading(false);
      setBooting(false);
    }
  };

  const send = async () => {
    if (!session) return;
    if (!input.trim()) {
      message.warning(t('sopFromVideo.chat.emptyInput'));
      return;
    }
    setSending(true);
    setStreamingText('');
    try {
      // 流式：慢轮次（看视频出稿）先让人看到字，出完再用整条会话替换
      const s = await aiApi.sopSessionTurnStream(
        session.id,
        { text: input.trim() },
        { onDelta: (t) => setStreamingText((prev) => prev + t) },
      );
      setInput('');
      applySession(s);
    } catch (err) {
      showApiError(err);
    } finally {
      setStreamingText('');
      setSending(false);
    }
  };

  /** 中途补录：先上传，再把 mediaId 作为一轮发过去。 */
  const addVideo = async (file: File) => {
    if (!session) return;
    setUploading(true);
    try {
      const media = await aiApi.uploadVideo(file);
      setSending(true);
      const s = await aiApi.sopSessionTurn(session.id, { mediaId: media.id });
      applySession(s);
    } catch (err) {
      showApiError(err);
    } finally {
      setUploading(false);
      setSending(false);
    }
  };

  // FORM-IDEM：saving 要到 validateFields 之后才置位 ⇒ 校验在途连点会各建一份草稿
  // （重复 SOP 行 + 会话被重复标记）。同步 ref 在入口判定，外层 try/finally 覆盖
  // 无 session / 校验失败两条提前 return；loading 语义与错误提示不变。
  const draftSubmitLockRef = useRef(false);
  const saveDraft = async () => {
    if (draftSubmitLockRef.current) return;
    draftSubmitLockRef.current = true;
    try {
      if (!session) return;
      /**
       * R139 / P3-3：`validateFields()` 校验不通过时是 **reject**，必须被消费。
       *
       * 旧实现是裸 `await form.validateFields()`：reject 直接逃出本函数 ⇒ 变成
       * 常驻 `unhandledRejection`。处置与全站一致：**校验错误不是请求错误**——
       * 不发请求、不走 `showApiError`；字段标红是主提示，这里再补一条动作级
       * 可见提示，让用户知道"点了但没保存"，而不是以为页面卡了。
       */
      let values: {
        title: string;
        slug: string;
        bodyMarkdown: string;
        frontMatterYaml: string;
      };
      try {
        values = await form.validateFields();
      } catch {
        message.warning(t('sopFromVideo.draft.invalid'));
        return;
      }
      setSaving(true);
      setSavedMarkError(null);
      try {
        const created = await sopsApi.draft({
          slug: values.slug,
          title: values.title,
          frontMatterYaml: values.frontMatterYaml,
          bodyMarkdown: values.bodyMarkdown,
        });
        try {
          await aiApi.markSopSessionSaved(session.id);
        } catch (err: unknown) {
          // 草稿已创建但会话状态没同步：不能吞掉（否则下次从历史会话进来仍是
          // 「进行中」，员工会再保存一遍生成重复 SOP）。保留错误态 + 非阻断提示。
          setSavedMarkError(err);
          showApiError(err, t('sops.savedMarkFailed'));
          message.warning(t('sops.savedMarkRetryHint'));
        }
        message.success(t('sopFromVideo.saved'));
        navigate(`/sops?sop=${encodeURIComponent(created.id)}`);
      } catch (err) {
        showApiError(err);
      } finally {
        setSaving(false);
      }
    } finally {
      draftSubmitLockRef.current = false;
    }
  };

  const draft: SopSessionDraft | null = session?.draft ?? null;
  // URL 带 session 但尚未拉回（成功或失败）：不渲染「新建会话」上传区。
  const pendingResume = !!sessionId && !session;
  const lastAsk = [...(session?.messages ?? [])]
    .reverse()
    .find((m) => m.role === 'assistant');

  return (
    <div className="cdp-page">
      <PageHeader
        title={t('sopFromVideo.title')}
        description={t('sopFromVideo.description')}
        extra={
          sessionsState.state === 'ready' && sessionsState.sessions.length > 0 ? (
            <Space orientation="vertical" size={4} style={{ minWidth: 260 }}>
              <Select
                showSearch
                optionFilterProp="label"
                style={{ width: 260 }}
                placeholder={t('sopFromVideo.sessions.pick')}
                value={sessionId || undefined}
                onChange={(value) =>
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.set('session', value);
                    return next;
                  })
                }
                options={sessionsState.sessions.map((s) => ({
                  value: s.id,
                  label: `${s.title ?? s.id.slice(0, 8)} · ${
                    s.status === 'drafted' || s.status === 'saved'
                      ? t('sopFromVideo.sessions.drafted')
                      : t('sopFromVideo.sessions.active')
                  }`,
                }))}
              />
              {/* 硬截 20 条必须明示，并给翻页入口——第 21 条以后也是花钱生成的草稿。 */}
              <Typography.Text type="secondary" style={{ fontSize: 12 }} data-testid="sop-sessions-recent">
                {t('sops.sessionsRecentOnly', { n: sessionsState.pageSize, total: sessionsState.total })}
                {sessionsState.total > sessionsState.pageSize && (
                  <>
                    <Button type="link" size="small" data-testid="sop-sessions-prev" disabled={sessionsState.page <= 1}
                      onClick={() => sessionsState.setPage(sessionsState.page - 1)}>
                      {t('sops.prevPage')}
                    </Button>
                    <Button type="link" size="small" data-testid="sop-sessions-next"
                      disabled={sessionsState.page * sessionsState.pageSize >= sessionsState.total}
                      onClick={() => sessionsState.setPage(sessionsState.page + 1)}>
                      {t('sops.nextPage')}
                    </Button>
                  </>
                )}
              </Typography.Text>
            </Space>
          ) : null
        }
      />

      {/* R139 / P2-1：三态各自呈现——加载中不再先报「没有模型」，失败给错误块
          + 重试（而不是把读请求失败伪装成「你还没接入模型」）。 */}
      <ProviderStatusAlert providers={providers} />
      {/* R189（P3-4）：历史会话**读失败**必须显式呈现「失败 + 重试」——
          旧实现 `catch {}` + `sessions.length > 0 ? … : null` ⇒ 读失败时**整个下拉消失**
          ⇒ 用户连「这里本该有历史会话入口」都不知道，也没有重试入口
          ⇒ 以为「草稿丢了」⇒ 重跑一遍（**重复花钱**）。 */}
      {sessionsState.state === 'error' ? (
        <div style={{ marginBottom: 16 }}>
          <StateError
            error={sessionsState.error}
            onRetry={sessionsState.reload}
            title={t('sopFromVideo.sessions.loadFail')}
          />
        </div>
      ) : null}
      {/* 续跑失败：URL 带 session 但没拉回来——隐藏「新建会话」上传区并给重试，
          避免员工误以为会话丢了、重新上传再跑一轮（重复费用）。 */}
      {sessionId && !session && sessionError !== null && (
        <StateError
          error={sessionError}
          title={t('sops.sessionResumeFailed')}
          onRetry={() => setSessionRetry((n) => n + 1)}
          style={{ marginBottom: 16 }}
        />
      )}
      {savedMarkError !== null && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          title={t('sops.savedMarkFailed')} description={t('sops.savedMarkRetryHint')} />
      )}

      {/* V5：左「会话/素材」+ 右「对话」两栏不再用 Row/Col（lg=9/15 时两卡
          各自带投影、中间只有 24px gutter，读起来像两块无关面板）。改为
          `cdp-sop-grid`：左侧窄栏是**素材与设置**，右侧宽栏是**对话主体**，
          两栏共享同一圆角/边框语言；<1200px 自动单列（对话面板优先占满）。 */}
      <div className="cdp-sop-grid">
        <div className="cdp-sop-panel">
          <Card title={t('sopFromVideo.step.upload')}>
            {pendingResume ? (
              sessionError === null ? (
                <Space orientation="vertical" align="center" style={{ width: '100%', padding: 24 }} data-testid="sop-session-resuming-upload">
                  <Spin />
                  <Typography.Text type="secondary">{t('sops.sessionResuming')}</Typography.Text>
                </Space>
              ) : (
                // 失败后左栏不得继续转圈（右侧错误块才是重试入口）。
                <Typography.Text type="secondary">{t('sops.sessionResumeFailed')}</Typography.Text>
              )
            ) : !session ? (
              <Space orientation="vertical" style={{ width: '100%' }} size={12}>
                <Select
                  style={{ width: '100%' }}
                  placeholder={t('sopFromVideo.model.placeholder')}
                  value={providerId || undefined}
                  onChange={setProviderId}
                  options={providers.video.map((p) => ({
                    value: p.id,
                    label: `${p.label || p.id} · ${p.model}`,
                  }))}
                />
                <Input.TextArea
                  rows={2}
                  maxLength={2000}
                  value={hint}
                  onChange={(e) => setHint(e.target.value)}
                  placeholder={t('sopFromVideo.hint.placeholder')}
                />
                <Upload.Dragger
                  accept="video/mp4,video/webm,video/quicktime,video/x-m4v"
                  showUploadList={false}
                  multiple={false}
                  disabled={uploading || booting || uploadBlocked}
                  beforeUpload={(file) => {
                    void start(file);
                    return false;
                  }}
                >
                  <p className="ant-upload-drag-icon">
                    <InboxOutlined />
                  </p>
                  <p className="ant-upload-text">{t('sopFromVideo.upload.dragger')}</p>
                  <p className="ant-upload-hint">{t('sopFromVideo.upload.hint')}</p>
                </Upload.Dragger>
                {booting && (
                  <Space style={{ width: '100%' }} data-testid="sop-video-booting">
                    <Spin size="small" />
                    <Typography.Text type="secondary">{t('sops.videoBooting')}</Typography.Text>
                  </Space>
                )}
                <Typography.Text type="secondary">{t('sopFromVideo.draft.frontMatter')}</Typography.Text>
              </Space>
            ) : (
              <Space orientation="vertical" style={{ width: '100%' }} size={8}>
                <Typography.Text type="secondary">
                  {t('sopFromVideo.chat.videos', { n: session.media.length })}
                </Typography.Text>
                {session.media.map((m) => (
                  <Tag key={m.mediaId} color="blue">
                    {m.name}
                  </Tag>
                ))}
                <Divider style={{ margin: '8px 0' }} />
                <Upload
                  showUploadList={false}
                  accept="video/mp4,video/webm,video/quicktime,video/x-m4v"
                  multiple={false}
                  disabled={uploading || sending}
                  beforeUpload={(file) => {
                    void addVideo(file);
                    return false;
                  }}
                >
                  <Button icon={<VideoCameraAddOutlined aria-hidden />} loading={uploading}>
                    {t('sopFromVideo.chat.addVideo')}
                  </Button>
                </Upload>
                {lastAsk?.action === 'ask' && session.needsVideo ? (
                  <Alert type="info" showIcon title={t('sopFromVideo.chat.needsVideo')} />
                ) : null}
              </Space>
            )}
          </Card>
        </div>

        <div className="cdp-sop-panel">
          <Card
            title={t('sopFromVideo.chat.title')}
            extra={
              session ? (
                <Typography.Text type="secondary">
                  {t('sopFromVideo.chat.remaining', { n: session.remainingQuestions })}
                </Typography.Text>
              ) : null
            }
          >
            {!session ? (
              pendingResume && sessionError === null ? (
                <Space orientation="vertical" align="center" style={{ width: '100%', padding: 24 }} data-testid="sop-session-resuming">
                  <Spin />
                  <Typography.Text type="secondary">{t('sops.sessionResuming')}</Typography.Text>
                </Space>
              ) : (
                <Typography.Paragraph type="secondary">
                  {t('sopFromVideo.chat.beforeStart')}
                </Typography.Paragraph>
              )
            ) : (
              <div className="cdp-sop-chat">
                <ChatTranscript
                  messages={session.messages}
                  streaming={sending}
                  streamingText={streamingText}
                />

                {/* 输入区与消息区的硬边界：`.cdp-sop-composer` 顶上一条 1px
                    分隔线 + 12px 内距，输入框与发送按钮同高、贴底常驻。此前
                    两者只是一个 Space 的两项，滚动的消息和固定的输入框在视觉
                    上粘成一条，用户找不到「在哪说话」。 */}
                <div className="cdp-sop-composer">
                  <Input.TextArea
                    rows={2}
                    maxLength={4000}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={t('sopFromVideo.chat.placeholder')}
                    onPressEnter={(e) => {
                      if (!e.shiftKey) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    disabled={sending}
                  />
                  <Button
                    type="primary"
                    icon={<SendOutlined aria-hidden />}
                    loading={sending}
                    onClick={() => void send()}
                  >
                    {t('sopFromVideo.chat.send')}
                  </Button>
                </div>

                {draft ? (
                  <SopDraftCard
                    draft={draft}
                    form={form}
                    saving={saving}
                    onSave={() => void saveDraft()}
                    onOpenSops={() => navigate('/sops')}
                  />
                ) : null}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
