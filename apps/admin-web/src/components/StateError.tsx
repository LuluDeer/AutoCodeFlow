import { Space, Typography, Button } from 'antd';
import { message } from '../utils/toast';
import { CopyOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useThemeStore, selectResolvedTheme } from '../theme/store';
import { LIGHT_TOKENS, DARK_TOKENS } from '../theme/tokens';
import { copyText } from '../utils/clipboard';
// R82：与 toast 走同一条「错误码 → 本地化文案」链路（见下方 msg 的三级降级）。
import {
  buildErrorCopyText,
  extractHttpStatus,
  isFrameworkBoilerplateMessage,
  translateByErrorCode,
  translateByHttpStatus,
} from '../utils/error';
import '../i18n';

const { Text } = Typography;

export interface StateErrorProps {
  /** 错误对象或任意 unknown（useRequest/React Query 的 error 字段直接透传） */
  error: unknown;
  /** 重试回调（刷新当前查询/请求），不传则不渲染重试按钮 */
  onRetry?: () => void;
  /** 自定义标题（默认「加载失败」） */
  title?: string;
  /** 居中展示（默认 false=块级左对齐，嵌入页内任意位置） */
  centered?: boolean;
  style?: React.CSSProperties;
}

/**
 * UI-08 页内错误态标准块：Alert 形态 + 「重试 + 复制错误信息」双动作。
 * 与 ErrorBoundary 的整页 ErrorFallback（Result 形态）分层：页内数据请求失败
 * 不必炸整页，用本组件在页内原位呈现并给重试入口。
 * 样式消费 antd 组件 + theme tokens（双主题跟随）。
 */
export default function StateError({
  error,
  onRetry,
  title,
  centered = false,
  style,
}: StateErrorProps) {
  const { t } = useTranslation();
  const resolvedTitle = title ?? t('stateError.loadingFailed');
  const dark = useThemeStore(selectResolvedTheme) === 'dark';
  const border = dark ? DARK_TOKENS.border : LIGHT_TOKENS.border;
  const textSecondary = dark ? DARK_TOKENS.textSecondary : LIGHT_TOKENS.textSecondary;

  /**
   * R82：**先按 errorCode 取当前语言文案，再回退 `error.message`。**
   *
   * 为什么要改：旧实现只读 `error.message`，而服务端的 `message` 是**单语言**的
   * （在 throw 那一刻写死，后端并不知道用户选的语言）——于是同一个 SSRF 拒绝，
   * **toast 是中文、页面面板是英文**（`client.ts` 走 translateByErrorCode，
   * 本组件不走），全仓 24 处调用方都受影响。
   *
   * 三级降级（顺序不可颠倒，与 `utils/error.ts::getErrMsg` 同构）：
   *   ① `errorCode` 且有 `err.<CODE>` 词条 → 按当前界面语言渲染 + `params` 插值；
   *   ② 取不到翻译（无码 / 未知码 / 非法码）→ **回退 `error.message`**；
   *      绝不把裸 key 渲染给用户（i18next 缺 key 时原样返回 key，静默坏界面）。
   *   ③ 连 message 都没有 → `stateError.requestFailed` 兜底，**绝不留空白**。
   *
   * 入参兼容两种形态：axios 拦截器 reject 出的**响应体对象**
   * （`{errorCode, params, message}`）与**带 response.data 的 Error**。
   */
  const localizedMsg =
    error instanceof Error
      ? translateByErrorCode(
          (error as unknown as { response?: { data?: { errorCode?: unknown; params?: unknown } } })
            ?.response?.data,
        )
      : translateByErrorCode(
          error as { errorCode?: unknown; params?: unknown } | null | undefined,
        );
  const fallbackMsg =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : null;

  /**
   * R83：复制的**原文**与**错误码**。
   *
   * 为什么单独取：`msg` 已经是「本地化后的展示文案」，排障需要的是**服务端原文**
   * （对得上日志/告警）。两者受众不同，故复制内容同时给两份（见 buildErrorCopyText）。
   */
  const errorData =
    error instanceof Error
      ? ((error as unknown as { response?: { data?: Record<string, unknown> } })?.response?.data ?? null)
      : (typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null);
  const rawMessageOf = (): string | null => {
    const fromData = errorData?.['message'];
    if (typeof fromData === 'string' && fromData.trim()) return fromData;
    if (error instanceof Error && error.message.trim()) return error.message;
    return null;
  };
  const rawMessage = rawMessageOf();
  const errorCode =
    typeof errorData?.['errorCode'] === 'string' ? (errorData['errorCode'] as string) : null;
  // 缺陷 B：框架样板英文（如 @Roles 守卫的 `Forbidden resource`）不是业务文案，
  // 不能直接展示给用户。命中既有判据 ⇒ 按 HTTP 状态码取本地化 `http.error.<code>`，
  // 无对应 key 则回落通用请求失败；业务文案（非样板）仍逐字透传。
  const isBoilerplate = (value: string | null): boolean =>
    typeof value === 'string' && value.trim() !== '' && isFrameworkBoilerplateMessage(value.trim());
  // axios 对 Error 实例的默认 message 不是业务文案；此时若 response.data.message 是
  // 框架样板，仍应按状态码本地化。反之，Error 自身带业务文案时不得被样板覆盖。
  const isGenericAxiosMessage = (value: string | null): boolean =>
    typeof value === 'string' && /^Request failed with status code \d+$/.test(value.trim());
  const displayIsBusiness = typeof fallbackMsg === 'string' && fallbackMsg.trim() !== ''
    && !isBoilerplate(fallbackMsg) && !isGenericAxiosMessage(fallbackMsg);
  const useStatusLocalization = isBoilerplate(fallbackMsg)
    || (!displayIsBusiness && isBoilerplate(rawMessage));
  const msg =
    localizedMsg ??
    (useStatusLocalization
      ? (translateByHttpStatus(extractHttpStatus(error)) ?? t('stateError.requestFailed'))
      : (fallbackMsg ?? t('stateError.requestFailed')));

  const handleCopy = async () => {
    // R83：本地化文案 + 空行 + 服务端原文（无原文/相同则只一份，见纯函数）
    const ok = await copyText(buildErrorCopyText(msg, rawMessage, errorCode));
    if (ok) message.success(t('stateError.copySuccess'));
    else message.error(t('stateError.copyFailed'));
  };

  return (
    <div
      role="alert"
      data-testid="state-error"
      style={{
        padding: 24,
        textAlign: centered ? 'center' : 'left',
        border: `1px solid ${border}`,
        borderRadius: 8,
        background: dark ? DARK_TOKENS.muted : LIGHT_TOKENS.muted,
        ...style,
      }}
    >
      <Text type="danger" strong style={{ display: 'block', marginBottom: 4 }}>
        {resolvedTitle}
      </Text>
      <Text type="secondary" style={{ display: 'block', fontSize: 12, wordBreak: 'break-all' }}>
        {msg}
      </Text>
      {(onRetry || msg) && (
        <Space
          size={8}
          style={{
            marginTop: 12,
            display: 'flex',
            justifyContent: centered ? 'center' : 'flex-start',
          }}
          wrap
        >
          {onRetry && (
            <Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>
              {t('stateError.retry')}
            </Button>
          )}
          <Button size="small" icon={<CopyOutlined />} onClick={handleCopy}>
            {t('stateError.copy')}
          </Button>
        </Space>
      )}
      {/* textSecondary 消费点标记（防止空指针样式失联）：currentColor 占位 */}
      <span style={{ color: textSecondary, display: 'none' }} aria-hidden="true" />
    </div>
  );
}
