import { useState } from 'react';
import { Card,
  Button,
  Input,
  Space,
  Tag,
  Table,
  Alert,
  Form,
  Typography,
  Descriptions,
  Tooltip,
  theme } from 'antd';
import { message } from '../../utils/toast';
import {
  SafetyOutlined, UserOutlined, DesktopOutlined, ReloadOutlined, LockOutlined,
} from '@ant-design/icons';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { ColumnsType } from 'antd/es/table';
import { authApi, AuthSession } from '../../api/auth';
// A-13: 自助改密走既有自改端点（PATCH /users/:id，载荷 password + currentPassword）
import { usersApi } from '../../api/users';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
// 时间展示统一走共享 formatDateTime（locale 跟随 i18n 而非浏览器，见 utils/timeFormat）
import { formatDateTime } from '../../utils/timeFormat';
import StateError from '../../components/StateError';
import PasswordStrengthMeter from '../../components/PasswordStrengthMeter';
import SessionsMobileList from './SessionsMobileList';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useListTableCompact } from '../task-list/useListTableCompact';
import { omitColumns, resizeColumns } from './tableColumns';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_RULE_DIGIT,
  PASSWORD_RULE_SPECIAL,
  PASSWORD_RULE_UPPERCASE,
} from '../../utils/passwordPolicy';
import { useAuthStore } from '../../store/auth';
import { useTranslation } from 'react-i18next';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import i18n from '../../i18n';

const { Text } = Typography;

/** SEC-03: 把 User-Agent 缩短为可读的浏览器/设备摘要。
 *  t 可选：传参时走调用方的 t（会话列表传 t）；缺省回落 i18n 单例（跟随当前
 *  语言，测试环境默认 zh——security-settings.test.tsx 锚定
 *  summarizeUserAgent('curl…')==='API 客户端' 仍成立）。 */
export function summarizeUserAgent(ua: string | null, t?: (k: string) => string): string {
  const T = t ?? ((k: string) => i18n.t(k));
  if (!ua) return T('security.device.unknown');
  const browser =
    /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) && /Version\//.test(ua) ? 'Safari'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /curl|axios|node|python|Java/i.test(ua) ? T('security.device.api')
    : T('security.device.browser');
  const os =
    /Windows/i.test(ua) ? 'Windows'
    : /Android/i.test(ua) ? 'Android'
    : /iPhone|iPad|iOS/i.test(ua) ? 'iOS'
    : /Mac OS X|Macintosh/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux'
    : '';
  return os ? `${browser} · ${os}` : browser;
}

/**
 * SEC-03: TOTP 两步验证绑定卡。
 * 流程：开始绑定（setup 得到 secret + otpauth URL）→ 验证器扫码/手输 →
 * 输入一次动态码 enable 激活。admin-web 无既有 qrcode 依赖，按任务纪律
 * 不新增依赖——展示 otpauth URL 全文 + secret 供验证器手动录入。
 */
export function TotpCard() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const [stage, setStage] = useState<'idle' | 'staged'>('idle');
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');

  /**
   * R138-A1（数据层审计）：TOTP 开关的**写后同步**。
   *
   * 此前 enable/disable 成功后调用的是
   * `qc.invalidateQueries({ queryKey: ['auth-profile'] })`——而全仓没有任何
   * `queryKey: ['auth-profile']` 的查询：profile 的真实来源是 zustand store 的
   * `user`（由 MainLayout 的 `authApi.me()` 写入，且只在 role 缺失时才跑）。
   * 于是这条失效是**静默空操作**（不报错、不重取、不刷新）：用户看到
   * 「两步验证已开启」的 toast，卡片却仍停在「开始绑定」分支，只能整页刷新
   * 才恢复正常——同一次操作，文案与界面自相矛盾。
   *
   * 修法：写后回写**真实数据源**。服务端已用 2xx 确认了这个布尔字段的终态，
   * 因此直接以服务端确认值为权威写入 store（不需要二次 GET，也就不会引入
   * 「刷新失败 → 页面更旧」的新故障面）。
   */
  const syncTotpEnabled = (enabled: boolean) => {
    if (!user || user.totpEnabled === enabled) return;
    useAuthStore.getState().setUser({ ...user, totpEnabled: enabled });
  };

  const { mutateAsync: doSetup, isPending: settingUp } = useMutation({
    mutationFn: authApi.totpSetup,
    onSuccess: (res) => {
      setSetup(res);
      setStage('staged');
    },
    // UI-15：绑定起点失败不能静默（按钮 loading 复位后界面无任何反馈）
    onError: (err: unknown) => {
      showApiError(err, t('security.totp.setupFail'));
    },
  });

  const { mutateAsync: doEnable, isPending: enabling } = useMutation({
    mutationFn: () => authApi.totpEnable(code.trim()),
    onSuccess: () => {
      message.success(t('security.totp.enabled'));
      setStage('idle');
      setSetup(null);
      setCode('');
      syncTotpEnabled(true);
    },
    // UI-15：动态码错误等失败反馈（常见失败=验证码错误/过期）
    onError: (err: unknown) => {
      showApiError(err, t('security.totp.enableFail'));
    },
  });

  const { mutateAsync: doDisable, isPending: disabling } = useMutation({
    mutationFn: () => authApi.totpDisable({ password: disablePassword }),
    onSuccess: () => {
      message.success(t('security.totp.disabled'));
      setDisablePassword('');
      syncTotpEnabled(false);
    },
    // UI-15：密码校验失败等反馈
    onError: (err: unknown) => {
      showApiError(err, t('security.totp.disableFail'));
    },
  });

  // totpEnabled 由 GET /auth/profile 返回（生成契约见 UserResponseDto.totpEnabled；
  // 旧数据 undefined 视为未启用）。WEB-TYPE-FIELD-DRIFT：AuthUser 字段已从生成
  // schema 派生，页面直接读，不再需要 as 逃逸类型断言。
  const enabled = user?.totpEnabled === true;

  if (enabled) {
    return (
      <Card title={<Space><SafetyOutlined aria-hidden /> {t('security.totp.title')}</Space>} style={{ marginBottom: 16 }}>
        <Alert
          type="success"
          showIcon
          title={t('security.totp.alertEnabled')}
          description={t('security.totp.alertEnabledDesc')}
          style={{ marginBottom: 16 }}
        />
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Input.Password
            placeholder={t('security.totp.disablePlaceholder')}
            value={disablePassword}
            onChange={(e) => setDisablePassword(e.target.value)}
            // UI-09 第三轮：maxWidth 兜底——375px 卡片内宽 < 320 时收满容器不溢出（桌面仍 320）
            style={{ width: 320, maxWidth: '100%' }}
            aria-label={t('security.totp.passwordLabel')}
          />
          <Tooltip title={disablePassword ? undefined : t('security.totp.disableTooltip')}>
            <Button
              danger
              loading={disabling}
              disabled={!disablePassword}
              onClick={(event) => {
                if (!disablePassword) return;
                void dangerPopconfirm({
                  title: t('security.totp.disableConfirm'),
                  description: t('security.totp.disableConfirmDesc'),
                  okText: t('security.totp.disableOk'),
                  event,
                }).then(async (confirmed) => {
                  if (!confirmed) return;
                  try {
                    await doDisable();
                  } catch {
                    // UI-15：密码校验失败等反馈已由 onError toast 呈现，防 unhandled rejection。
                  }
                });
              }}
            >
              {t('security.totp.disable')}
            </Button>
          </Tooltip>
        </Space>
      </Card>
    );
  }

  return (
    <Card title={<Space><SafetyOutlined aria-hidden /> {t('security.totp.title')}</Space>} style={{ marginBottom: 16 }}>
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        {t('security.totp.intro')}
      </Text>
      {stage !== 'staged' ? (
        <Button type="primary" loading={settingUp} onClick={() => doSetup()}>
          {t('security.totp.startBind')}
        </Button>
      ) : setup ? (
        <Space orientation="vertical" style={{ width: '100%' }} size="middle">
          <Alert
            type="info"
            showIcon
            title={t('security.totp.step1')}
            description={
              <div style={{ wordBreak: 'break-all' }}>
                <div style={{ marginBottom: 6 }}>{t('security.totp.step1Hint')}</div>
                <Text code copyable style={{ fontSize: 12 }}>{setup.otpauthUrl}</Text>
                <div style={{ marginTop: 8 }}>
                  {t('security.totp.secretLabel')}<Text code copyable style={{ fontSize: 14 }}>{setup.secret}</Text>
                </div>
              </div>
            }
          />
          <Space>
            {/* F-11（UIAUDIT P3-4）：与 LoginPage 同款仅数字输入——过滤非数字
                （输入法/粘贴面）+ inputMode=numeric；后端 @Matches(/^\d{6}$/)。 */}
            <Input
              placeholder={t('security.totp.codePlaceholder')}
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              style={{ width: 200 }}
              aria-label={t('security.totp.codeLabel')}
            />
            <Button type="primary" loading={enabling} disabled={code.trim().length !== 6} onClick={async () => {
              // UI-15：rejection 在此消费（onError 已 toast，防 unhandled rejection）
              try {
                await doEnable();
              } catch {
                /* toast 已由 onError 呈现 */
              }
            }}>
              {t('security.totp.verifyEnable')}
            </Button>
            <Button onClick={() => { setStage('idle'); setSetup(null); setCode(''); }}>{t('security.totp.cancel')}</Button>
          </Space>
        </Space>
      ) : null}
    </Card>
  );
}

/**
 * A-13（R3-A 审计）: 自助改密卡。普通用户此前只能靠管理员重置（或 UserManagementPage
 * 的管理员视角），本卡把既有自改端点（PATCH /users/:id，载荷 password +
 * currentPassword，普通用户改密必须携带 currentPassword）接到安全设置页。
 * 改密成功后端会 bump 会话版本（在途 access/refresh 即刻失效）——前端随即
 * 强制重新登录：清空本地凭据并跳 /login（与 401 过期链路同落点）。
 * 校验规则与后端 UsersService.validatePasswordStrength 对齐（≥8 位、大写、
 * 数字、特殊字符），前端先行拦截，后端校验仍是权威。
 */
interface PasswordFormValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export function PasswordCard() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  // SECURITY §3.1：强度计要实时读「新密码」——useWatch 只订阅该字段，
  // 不会让整张卡跟着每次击键重渲染（antd 的 useWatch 是字段级订阅）。
  const watchedNewPassword = Form.useWatch('newPassword', form) as
    | string
    | undefined;

  const onSubmit = async (values: PasswordFormValues) => {
    if (!user?.id) return;
    setSubmitting(true);
    try {
      await usersApi.update(user.id, {
        password: values.newPassword,
        currentPassword: values.currentPassword,
      });
      message.success(t('security.password.changed'), 4);
      // 强制重新登录：本地凭据清空 + 短暂延迟让成功 toast 可见后跳登录页
      useAuthStore.getState().logout();
      setTimeout(() => {
        window.location.href = '/login';
      }, 1200);
    } catch (err: unknown) {
      // 400（当前密码错）/409（用户名/邮箱占用）等由 getErrMsg 透出后端文案
      showApiError(err, t('security.password.changeFail'));
      setSubmitting(false);
    }
  };

  return (
    <Card
      title={<Space><LockOutlined aria-hidden /> {t('security.password.title')}</Space>}
      style={{ marginBottom: 16 }}
    >
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        {t('security.password.intro')}
      </Text>
      <Form
        form={form}
        layout="vertical"
        style={{ maxWidth: 420 }}
        onFinish={(v) => {
          void onSubmit(v as PasswordFormValues);
        }}
      >
        <Form.Item
          name="currentPassword"
          label={t('security.password.current')}
          rules={[{ required: true, message: t('security.password.currentRequired') }]}
        >
          <Input.Password placeholder={t('security.password.currentPlaceholder')} />
        </Form.Item>
        <Form.Item
          name="newPassword"
          label={t('security.password.new')}
          // SECURITY §3.1：规则收敛到 utils/passwordPolicy（后端
          // validatePasswordStrength 的逐字镜像）——此前这里内联三条 pattern，
          // 与 UserManagementPage 内联的正则**不一致**（那边多要求小写字母）。
          rules={[
            { required: true, message: t('security.password.newRequired') },
            { min: PASSWORD_MIN_LENGTH, message: t('security.password.rule.length') },
            { pattern: PASSWORD_RULE_UPPERCASE, message: t('security.password.rule.uppercase') },
            { pattern: PASSWORD_RULE_DIGIT, message: t('security.password.rule.digit') },
            { pattern: PASSWORD_RULE_SPECIAL, message: t('security.password.rule.special') },
          ]}
        >
          <Input.Password placeholder={t('security.password.newPlaceholder')} autoComplete="new-password" />
        </Form.Item>
        {/* 实时强度反馈：直接读表单里的新密码值（useWatch 不触发额外渲染风暴） */}
        <div style={{ marginTop: -8, marginBottom: 12, maxWidth: 420 }}>
          <PasswordStrengthMeter
            password={watchedNewPassword ?? ''}
            idPrefix="pwd-self"
          />
        </div>
        <Form.Item
          name="confirmPassword"
          label={t('security.password.confirm')}
          dependencies={['newPassword']}
          rules={[
            { required: true, message: t('security.password.confirmRequired') },
            ({ getFieldValue }) => ({
              validator(_, value: string) {
                if (!value || getFieldValue('newPassword') === value) {
                  return Promise.resolve();
                }
                return Promise.reject(new Error(t('security.password.mismatch')));
              },
            }),
          ]}
        >
          <Input.Password placeholder={t('security.password.confirmPlaceholder')} autoComplete="new-password" />
        </Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          loading={submitting}
          data-testid="password-submit"
        >
          {t('security.password.submit')}
        </Button>
      </Form>
    </Card>
  );
}

/**
 * SEC-03: 会话列表（refresh token 吊销 UI 面，DR-04 撤销语义）。
 * 展示当前登录用户所有活跃会话，可吊销单条或一键吊销其他全部。
 */
export function SessionsCard() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  // AR-389-01：<1440 收掉「当前」列（操作列已用文案表达本机），移动端卡片用全列。
  const isCompactTable = useListTableCompact() && !isMobile;
  // F-15（DEEP_REVIEW 0ef3bbe）：设备图标次要色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const qc = useQueryClient();
  const { data: sessions, isLoading, refetch, isFetching, error: sessionsError } = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: ({ signal }) => authApi.listSessions(signal),
  });

  const { mutateAsync: revokeOne } = useMutation({
    mutationFn: (id: number) => authApi.revokeSession(id),
    onSuccess: () => {
      message.success(t('security.session.revoked'));
      qc.invalidateQueries({ queryKey: ['auth-sessions'] });
    },
    // UI-15：吊销失败反馈（会话可能已被服务端清理）
    onError: (err: unknown) => {
      showApiError(err, t('security.session.revokeFail'));
    },
  });

  const { mutateAsync: revokeOthers, isPending: revokingOthers } = useMutation({
    mutationFn: authApi.revokeOtherSessions,
    onSuccess: () => {
      message.success(t('security.session.othersRevoked'));
      qc.invalidateQueries({ queryKey: ['auth-sessions'] });
    },
    // UI-15：同上，批量吊销失败同样要有可见反馈
    onError: (err: unknown) => {
      showApiError(err, t('security.session.revokeOthersFail'));
    },
  });

  const cols: ColumnsType<AuthSession> = [
    {
      title: t('security.session.col.device'), dataIndex: 'userAgent', minWidth: 240,
      render: (v: string | null) => (
        <Space size={6}>
          <DesktopOutlined aria-hidden style={{ color: token.colorTextTertiary }} />
          <span>{summarizeUserAgent(v, t)}</span>
        </Space>
      ),
    },
    {
      // UI-09 第三轮：IP/是否当前是次要列——窄屏（≤768px）由媒体查询隐藏
      // （onHeaderCell/onCell 双端挂类，对齐 AppDeploymentPage 既有模式；断点与
      // index.css ui09 媒体查询同值）。「本机」标识已由操作列文字承担，设备/
      // 登录时间/吊销操作保留，scroll.x 兜底。
      title: 'IP', dataIndex: 'ip', width: 140,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string | null) => v ?? <Text type="secondary">—</Text>,
    },
    {
      title: t('security.session.col.loginTime'), dataIndex: 'createdAt', width: 170,
      // 占位符保持本表统一约定 '—'，时间渲染走共享 formatDateTime
      render: (v: string) => (v ? formatDateTime(v) : '—'),
    },
    {
      title: t('security.session.col.current'), dataIndex: 'current', width: 108,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: boolean) => (v ? <Tag color="green">{t('security.session.currentTag')}</Tag> : <Tag>{t('security.session.otherTag')}</Tag>),
    },
    {
      title: t('security.col.action'), key: 'action', width: 90,
      render: (_: unknown, row: AuthSession) =>
        row.current ? (
          <Text type="secondary" style={{ fontSize: 12 }}>{t('security.session.local')}</Text>
        ) : (
          <Button
            size="small"
            danger
            aria-label={t('security.session.revokeAria', { id: row.id })}
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('security.session.revokeConfirm'),
                description: t('security.session.revokeConfirmDesc'),
                okText: t('security.session.revokeOk'),
                event,
              }).then(async (confirmed) => {
                if (!confirmed) return;
                try {
                  await revokeOne(row.id);
                } catch {
                  // UI-15：同 revokeOthers——rejection 已由 onError toast 呈现，防 unhandled rejection。
                }
              });
            }}
          >
            {t('security.session.revoke')}
          </Button>
        ),
    },
  ];
  const visibleCols = isCompactTable
    ? resizeColumns(omitColumns(cols, ['current']), { userAgent: 220, ip: 120, createdAt: 150, action: 90 })
    : cols;

  // D 组 P2-4（真栈 500）：查询失败时 `sessions` 为 undefined，`others` 会被算成 0。
  // 「读取失败」不等于「0 个其他会话」——文案必须显示明确未知（—）且保持禁用；
  // 只有成功拿到列表时才展示真实数量（包括真实的 0）。
  const othersUnknown = Boolean(sessionsError);
  const others = (sessions ?? []).filter((s) => !s.current).length;
  const revokeOthersDisabled = othersUnknown || others === 0;
  const revokeOthersLabel = othersUnknown
    ? t('security.session.revokeOthersAllUnknown')
    : t('security.session.revokeOthersAll', { count: others });

  return (
    <Card
      title={<Space><UserOutlined aria-hidden /> {t('security.session.title')}</Space>}
      extra={
        // UI-09 第三轮：窄屏下刷新/批量吊销两按钮换行，不与卡头标题挤压
        <Space wrap>
          <Button icon={<ReloadOutlined aria-hidden />} size="small" loading={isFetching} onClick={() => refetch()}>{t('security.session.refresh')}</Button>
          <Button
            size="small"
            danger
            disabled={revokeOthersDisabled}
            loading={revokingOthers}
            onClick={(event) => {
              if (revokeOthersDisabled) return;
              void dangerPopconfirm({
                title: t('security.session.revokeOthersConfirm'),
                description: t('security.session.revokeOthersConfirmDesc'),
                okText: t('security.session.revokeOthersOk'),
                event,
              }).then(async (confirmed) => {
                if (!confirmed) return;
                try {
                  await revokeOthers();
                } catch {
                  // UI-15：rejection 已由上方 onError toast 呈现，这里吞掉防 unhandled rejection。
                }
              });
            }}
          >
            {revokeOthersLabel}
          </Button>
        </Space>
      }
    >
      {sessionsError ? (
        // UI-16：会话读请求失败 → 页内错误块（重试=refetch），不落「暂无活跃会话」误导空态
        <StateError
          error={sessionsError}
          title={t('security.session.loadFail')}
          onRetry={() => { void refetch(); }}
        />
      ) : (
        isMobile ? (
          <SessionsMobileList
            rows={sessions ?? []}
            columns={cols}
            loading={isLoading}
            emptyText={t('security.session.empty')}
          />
        ) : (
          <Table
            loading={isLoading}
            dataSource={sessions ?? []}
            rowKey="id"
            columns={visibleCols}
            size="small"
            // UI 打磨：设备列改为弹性（最小 240），其余定宽合计 508 → 748，窄屏防溢出
            className={isCompactTable ? 'sys-table-compact' : undefined}
            scroll={{ x: isCompactTable ? 580 : 748 }}
            pagination={false}
            locale={{ emptyText: t('security.session.empty') }}
          />
        )
      )}
      <Descriptions column={1} size="small" style={{ marginTop: 12 }}>
        <Descriptions.Item label={t('security.session.noteLabel')}>
          {t('security.session.noteDesc')}
        </Descriptions.Item>
      </Descriptions>
    </Card>
  );
}

/** 安全设置 Tab 主体（挂载进既有系统设置页 Tabs）。 */
export default function SecuritySettings() {
  const { t } = useTranslation();
  return (
    <div>
      <div style={{ marginBottom: 12 }}>
        <Text type="secondary">{t('security.title')}</Text>
      </div>
      <PasswordCard />
      <TotpCard />
      <SessionsCard />
    </div>
  );
}
