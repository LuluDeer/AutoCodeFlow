/* eslint-disable react-refresh/only-export-components --
 * 理由：本文件默认导出向导页组件，同时导出 3 个非组件成员
 * （INSTALL_ENV_KEYS / findNewlyOnlineExecutor / classifyOneClickPlatform）。
 * 它们是 3 个契约测试的直接导入面：install-wizard-env-vars.test.ts 与
 * install-wizard-platform-branch.test.ts 从本文件导入做纯函数断言，
 * install-wizard-network-mode.test.ts 还对本文件**源码文本**做契约断言
 * （read(WIZARD) 匹配 INSTALL_ENV_KEYS.filter(...) 等）。挪独立文件需同步
 * 改 3 个测试，且「键表 ↔ 执行器源码交叉校验」的上下文会被割裂；本文件
 * 非热更迭代热点，disable 换最小改动面。（eslint warning 收敛第三弹决策：
 * 测试锚定 + 源码契约断言 → disable 优先，同 MainLayout 先例）
 *
 * R151（F5）：共享 Token 的「显示/隐藏」是 icon-only Button，此前**没有可访问名**
 * （全仓 93 处 icon-only 控件里唯一缺的一处）⇒ 已补 `aria-label`（随状态联动：
 * 「显示共享 Token」/「隐藏共享 Token」，读屏用户听到的是「马上要发生什么」）。
 * 本文件非注释行**零余量**（ceiling 830），故把原来的 5 行属性表压成 4 行净省 1 行
 * —— 等价压缩换行数，**未**调 ceiling、**未**用 `ALLOW`（方法学 240）。
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { Steps,
  Card,
  Select,
  Button,
  Typography,
  Space,
  Alert,
  Spin,
  Tag,
  Divider,
  Row,
  Col,
  Input,
  theme,
  Radio,
  Grid } from 'antd';
import { message } from '../utils/toast';
import PageHeader from '../components/PageHeader';
// V5（2026-11 详情页打磨）：向导私有版式（左侧步骤轨 + 右侧当前步）。
// 只消费 --cx-* / --acf-* 令牌，类名作用域 `cdp-`。
import '../styles/detail-pages-v5.css';
import StateError from '../components/StateError';
import {
  DownloadOutlined,
  CopyOutlined,
  CheckCircleOutlined,
  DesktopOutlined,
  CodeOutlined,
  KeyOutlined,
  ArrowLeftOutlined,
  SyncOutlined,
  CloseCircleOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
// 命令块/要求行外提（本页棘轮已顶格；两者只吃 props，与向导状态零耦合）
import { CodeBlock, ReqRow } from './executor-install/InstallBlocks';
import { executorPackagesApi, ExecutorPackage } from '../api/executor-packages';
import { executorsApi, Executor, InstallCmdResult } from '../api/executors';
import { showApiError } from '../utils/error';
// 审计 P3：字节→人类可读大小收敛到唯一实现（原文件内私有 formatBytes 已删——
// 与 utils/artifactSize 的差异仅两处边界：0 值显示 '0 B'（原 '-'）、≥1GB 显示
// GB 档（原恒折算 MB），对正常非零包体积展示无回归，GB 档反而修正了
// 1.5GB 显示成 1536.0 MB 的问题）。
import { formatArtifactSize } from '../utils/artifactSize';
import { copyText } from '../utils/clipboard';
import { useTranslation, Trans } from 'react-i18next';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';

const { Title, Text, Paragraph } = Typography;

const PLATFORM_LABELS = (t: (k: string) => string): Record<string, string> => ({
  linux_amd64: t('install.platform.linux_amd64'),
  linux_arm64: t('install.platform.linux_arm64'),
  darwin_amd64: t('install.platform.darwin_amd64'),
  darwin_arm64: t('install.platform.darwin_arm64'),
  windows_amd64: t('install.platform.windows_amd64'),
});

const TYPE_LABELS = (t: (k: string) => string): Record<string, string> => ({
  node: t('install.type.node'),
  python: t('install.type.python'),
  universal: t('install.type.universal'),
});

const TYPE_COLORS: Record<string, string> = {
  node: 'green',
  python: 'blue',
  universal: 'purple',
};

/**
 * 环境变量参考块里展示的**键名**（供 `__tests__/install-wizard-env-vars.test.ts`
 * 与执行器源码交叉校验）。
 *
 * 为什么单独导出：这个块是「照抄即可用」的参考，键名写错**不会报错**——用户抄了
 * 一个没人读的变量，执行器静默落回默认值，注册还照常成功（唯一键是 address，
 * appName 不唯一），于是每台手工部署的执行器都以同名出现在列表里。本轮审计正是
 * 在这里抓到 `EXECUTOR_NAME`（全仓仅此一处，两侧执行器读的都是 `APP_NAME`）。
 * 把键名提出来，测试就能断言「块里出现的每个键都真的被执行器读取」。
 */
export const INSTALL_ENV_KEYS = [
  'ADMIN_API_URL',
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_ADDRESS_PUBLIC',
  'APP_NAME',
  /**
   * P0-9（UX-AUDIT-2026-09-21）：回连模式开关。
   *
   * 这是**内网 NAT 场景唯一可用**的接入方式（ADR-016：执行器主动长轮询取任务），
   * 而向导此前只产出 push-only 的配置——`INSTALL_ENV_KEYS` 与 `scripts/install.sh`
   * 的 pull 引用数都是 0，而 executor.service.ts 有 51 处。后果是内网机器按"官方
   * 向导"装完：注册成功、列表显示在线、第 5 步打绿勾，但中台入站 POST 永远到不了
   * 它——任务派过去永不执行，只能等 stale sweep 判失败。
   * 即：照着官方引导做，得到一个**必然失败的拓扑**。
   *
   * 键名必须是执行器真正读取的那个（config.ts 的 `process.env.EXECUTOR_PULL_MODE`），
   * 由 install-wizard-env-vars.test.ts 与执行器源码交叉校验。
   */
  'EXECUTOR_PULL_MODE',
] as const;

/**
 * 第 5 步「执行器已上线」的判据：**本次新出现的**在线执行器。
 *
 * 单独抽成纯函数是为了可被单测直接钉住——这段逻辑此前写在轮询回调里，唯一的
 * 测试从未离开第 1 步，所以「把已有执行器误判成新装的」这个缺陷没有任何守卫。
 *
 * @param executors 当前执行器列表
 * @param knownIds  进入第 5 步**之前**已存在的执行器 id 集合（基线快照）
 * @returns 第一个「在线且不在基线里」的执行器；没有则 null
 */
export function findNewlyOnlineExecutor<T extends { id: string; status: string }>(
  executors: readonly T[],
  knownIds: ReadonlySet<string>,
): T | null {
  return executors.find((e) => e.status === 'online' && !knownIds.has(e.id)) ?? null;
}

/**
 * DEEP-AUDIT B·1.2：把安装包平台名归类为一键脚本（curl|bash install.sh）的
 * 支持面。install.sh 依赖 systemd 与 POSIX 路径，**仅支持 Linux**——非 Linux
 * 环境（Windows 原生 / Git-Bash / macOS）一进来就 `exit 1` 并给手动部署指引。
 * 向导此前无差别展示 curl|bash：windows/darwin 用户照抄得到一个**必然失败**
 * 的命令。单独抽成纯函数便于单测钉住分支口径。
 *
 * @param platform 安装包平台名（如 linux_amd64 / darwin_arm64 / windows_amd64）
 * @returns 'windows' | 'darwin' → 手动部署面板；'linux'/'unknown' → 一键脚本
 *          （未选平台时无从判断，维持既有的一键脚本展示）。
 */
export function classifyOneClickPlatform(platform?: string): 'windows' | 'darwin' | 'linux' | 'unknown' {
  if (!platform) return 'unknown';
  if (platform.startsWith('windows')) return 'windows';
  if (platform.startsWith('darwin')) return 'darwin';
  if (platform.startsWith('linux')) return 'linux';
  return 'unknown';
}


export default function ExecutorInstallWizardPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：浅填充/提示/成功色走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  // V5：步骤轨方向随断点（<lg 横向单行、≥lg 纵向两栏），见下方 cdp-wizard 注释。
  const screens = Grid.useBreakpoint();
  const platformLabels = PLATFORM_LABELS(t);
  const typeLabels = TYPE_LABELS(t);
  const [currentStep, setCurrentStep] = useState(0);

  const [packages, setPackages] = useState<ExecutorPackage[]>([]);
  const [loadingPackages, setLoadingPackages] = useState(false);
  const [selectedType, setSelectedType] = useState<string | undefined>();
  const [selectedPlatform, setSelectedPlatform] = useState<string | undefined>();
  const [selectedPackage, setSelectedPackage] = useState<ExecutorPackage | null>(null);
  const [installCmd, setInstallCmd] = useState<InstallCmdResult | null>(null);
  const [generatingCmd, setGeneratingCmd] = useState(false);
  const [sharedToken, setSharedToken] = useState<string | null>(null);
  // R169：**读失败 ≠ 未配置**（此前共用 tokenMissing 的「请去生成」⇒ 轮换 Token ⇒ 全机队 401）。
  const [tokenReadFailed, setTokenReadFailed] = useState(false);
  const [loadingSharedToken, setLoadingSharedToken] = useState(false);
  const [sharedTokenVisible, setSharedTokenVisible] = useState(false);

  const POLL_INTERVAL_MS = 5000;
  // DEEP-AUDIT B·1.4：超时窗口 60s → 300s。安装远不止「解压 + 起进程」——
  // artifact 下载（弱网数百 MB）、npm 依赖安装、systemd 注册与首次心跳回连
  // 都可能超过 60s；旧窗口把正常安装中段误报成「检测超时」假失败（而真
  // 失败本来就会在 300s 后仍无心跳，误报与漏报之间宁可多等）。
  const POLL_TIMEOUT_MS = 300000;
  const [polling, setPolling] = useState(false);
  const [foundExecutor, setFoundExecutor] = useState<Executor | null>(null);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  /**
   * UIAUD-B1-P1-2：轮询失败可见错误态。轮询 tick 的 `executorsApi.list()` 失败
   * 旧实现静默 ignore——中台不可达时用户对着「正在等待执行器上线」的转圈干等
   * 300s。现在失败置 pollError（页内 StateError + 重试入口），成功一拍即清除。
   */
  const [pollError, setPollError] = useState<unknown>(null);
  /**
   * P1-22（UX-AUDIT-2026-09-21）：基线快照获取失败。
   *
   * 拿不到基线就不能进第 5 步——否则"只认本次新出现的执行器"这条判据退化为
   * "任何在线执行器都算新"，在已有执行器的机队里会误报成功并印出别的机器。
   */
  const [baselineError, setBaselineError] = useState(false);
  /**
   * P0-9（UX-AUDIT-2026-09-21）：网络模式。
   *
   * push（默认，中台能主动访问执行器）vs pull（执行器在内网/NAT 后，主动回连）。
   * 这不是可选优化——**NAT 场景下 push 必然失败**，而向导此前只教学 push。
   */
  const [networkMode, setNetworkMode] = useState<'push' | 'pull'>('push');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /**
   * R5/task-24②：本组件是否仍挂载。轮询 `tick` 末尾**无条件**续期
   * `setTimeout(tick, POLL_INTERVAL_MS)`，而 `await executorsApi.list()` 落地时
   * 组件可能早已卸载（用户点「去执行器列表」离开向导 / 点「重新安装」回第 1 步）。
   * 卸载时的 `stopPolling()` 只能清掉**当时挂着的那一个** timer：正在飞行的那一拍
   * 在 await 之后又把下一拍排上 ⇒ 定时器链在页面消失后继续每 5s 打一次**全量**
   * `GET /executors`，最长持续到 300s 超时窗口，且界面上没有任何东西能解释这批
   * 请求（比 PERF-10 的隐藏态白打更糟：那个至少还有页面在轮询）。
   *
   * 判据贯穿 `tick` 的**全部三条 return**（超时 / 不可见 / 已找到）与末尾续期——
   * 统一收口在 `scheduleNext()` 里，避免"加了一条路径忘了加守卫"。
   */
  const aliveRef = useRef(true);

  // UI-16：安装包列表是向导的读入口，失败需页内可见并可重试（此前只有一闪而过的 toast，
  // 步骤 2 的类型/平台选择会静默为空，用户以为「没有可用包」）。
  const [packagesError, setPackagesError] = useState<unknown>(null);

  const loadPackages = useCallback(() => {
    setLoadingPackages(true);
    setPackagesError(null);
    return executorPackagesApi
      .listLatest()
      .then((data) => setPackages(data))
      .catch((err: unknown) => {
        setPackagesError(err);
        message.error(t('install.loadPackagesFail'));
      })
      .finally(() => setLoadingPackages(false));
  }, [t]);

  useEffect(() => {
    void loadPackages();
  }, [loadPackages]);

  const availableTypes = Array.from(new Set(packages.map((p) => p.type)));
  const availablePlatforms = Array.from(
    new Set(
      packages
        .filter((p) => !selectedType || p.type === selectedType)
        .map((p) => p.platform),
    ),
  );

  // P3-4（UI 审计）：类型/平台**都未选**时不预匹配——旧实现 `!selectedType ||
  // p.type === selectedType` 在全空条件下匹配列表第一项，卡片悄悄出现、下一步
  // 可点，用户可能没做任何选择就带着一个被替他选好的包走完向导。改为：至少
  // 显式选择类型或平台后才允许匹配（下一步按钮 disabled={!matchedPackage}，
  // 本处收窄后自然禁用，无须另加门控）。
  const hasTypeOrPlatformSelection = !!selectedType || !!selectedPlatform;
  const matchedPackage = hasTypeOrPlatformSelection
    ? packages.find(
        (p) =>
          (!selectedType || p.type === selectedType) &&
          (!selectedPlatform || p.platform === selectedPlatform),
      ) ?? null
    : null;

  // P2-5（UI 审计）：token 拉取提为独立回调——「重新检查」入口与进入第 3 步
  // 的自动拉取共用同一实现，避免两份状态漂移。
  const fetchSharedToken = useCallback(() => {
    setLoadingSharedToken(true);
    import('../api/config')
      .then(({ configApi }) => configApi.getExecutorToken())
      .then((r) => { setSharedToken(r.token); setTokenReadFailed(false); })
      .catch(() => { setSharedToken(null); setTokenReadFailed(true); message.warning(t('install.getTokenFail')); })
      .finally(() => setLoadingSharedToken(false));
  }, [t]);

  const handleStep1Next = () => {
    if (!matchedPackage) {
      message.warning(t('install.selectFirst'));
      return;
    }
    setSelectedPackage(matchedPackage);
    fetchSharedToken();
    setCurrentStep(2);
  };

  const handleGenerateInstallCmd = async () => {
    setGeneratingCmd(true);
    try {
      // 采纳后端已实现的文档化流程：GET /executors/install-cmd（npx 一键启动命令）。
      // 原 /executor-packages/:id/install-script 路由后端不存在（404）；
      // R5 已删除无消费方的 POST /executor-packages/install-token 端点。
      const result = await executorsApi.getInstallCmd();
      setInstallCmd(result);
      setCurrentStep(3);
    } catch (err: unknown) {
      showApiError(err, t('install.getCmdFail'));
    } finally {
      setGeneratingCmd(false);
    }
  };

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    setPolling(false);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  /**
   * PERF-10（本轮体验审查）：标签页不可见时**跳过本次请求**，只续期下一次定时器。
   * 安装向导第 5 步在等执行器上线，用户的标准动作正是**切到另一台机器去装执行器**
   * ——即这台浏览器标签长时间处于隐藏态。原实现不管可见性一直每 5s 打一次
   * `executorsApi.list()`（全量执行器列表），白白消耗后端与网络；回前台后下一拍
   * 照常继续，**不丢任何一次检测机会**。
   *   · 计时**不暂停**（startTime 是绝对时间戳，超时判定照旧按真实时间走）——否则
   *     用户装到一半切回来会发现"60s 还没到"，与倒计时显示矛盾；
   *   · 与 ExecutionsPage:105 / ExecutionDetailPage:393 / AppDeploymentPage:155
   *     三处既有可见性守卫同款。
   *
   * 「已上线」判据必须是**本次新出现的执行器**（id 不在进入本步骤前的基线集合里）：
   * 此前判据只有「status === 'online' 且 lastHeartbeat 比开始时间早不超过 5s」——
   * 它没有把这个执行器和用户正在装的那台关联起来。任何一台**已经**在心跳的执行器
   * 都会满足它（心跳 30s 一次、轮询每 5s 一次，而 startTime 是固定值，匹配窗口只增
   * 不减），于是在已有健康执行器的环境里，第 5 步会在几秒内翻成「执行器已上线」并
   * **报出另一台执行器的名字**——而用户真正要装的那台可能根本没起来。这一步的全部
   * 意义就是验证，误报成功比 60s 超时更糟：超时至少给出排查指引。
   */
  const startPolling = useCallback(
    (startTime: number, knownIds: ReadonlySet<string>) => {
      stopPolling();
      setPolling(true);
      setPollTimedOut(false);
      setPollError(null);
      setFoundExecutor(null);
      setElapsedSeconds(0);

      countdownRef.current = setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startTime) / 1000));
      }, 1000);

      const tick = async () => {
        // R5/task-24②：唯一的续期出口。卸载后一律不排下一拍——本组件所有 return
        // 路径（超时 / 不可见 / 已找到 / 正常续期）都必须过这里，避免漏一条。
        const scheduleNext = () => {
          if (!aliveRef.current) return;
          pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
        };
        const elapsed = Date.now() - startTime;
        if (elapsed >= POLL_TIMEOUT_MS) {
          stopPolling();
          setPollTimedOut(true);
          return;
        }
        if (document.visibilityState !== 'visible') {
          if (aliveRef.current) pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
          return;
        }
        try {
          const executors = await executorsApi.list();
          // R5/task-24②：await 期间可能已卸载 —— 落地后先判活再碰 state/定时器
          // （卸载后 setState 是 React 的无操作警告路径，续期才是真缺陷）。
          if (!aliveRef.current) return;
          const recent = findNewlyOnlineExecutor(executors, knownIds);
          if (recent) {
            stopPolling();
            setFoundExecutor(recent);
            return;
          }
          // UIAUD-B1-P1-2：单次轮询成功 ≠ 网络健康恢复，成功即清零错误态。
          setPollError(null);
        } catch (err: unknown) {
          if (!aliveRef.current) return;
          // UIAUD-B1-P1-2：轮询失败不再静默——旧实现 `catch { // ignore }` 会把
          // 「中台连不上 / 会话过期」吞成「继续等」，用户守着转圈直到 300s 超时
          // 才知道出问题。改为：错误态可见（StateError 展示）+「重试检测」按钮
          // （重取基线、从头计窗口，与 handleGoToStep4 同一入口）。轮询本身继续
          // 排下一拍（瞬时抖动自愈，成功一拍即清错误态），错误不再伪装成
          // 「正在等待执行器上线」。
          setPollError(err);
        }
        scheduleNext();
      };

      pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
    },
    [stopPolling],
  );

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleGoToStep4 = async () => {
    const now = Date.now();
    // P1-22（UX-AUDIT-2026-09-21）：基线快照**必须**取到，否则第 5 步的判据废掉。
    //
    // 本步骤的存在意义就是"只有**本次新出现的**在线执行器才算装成功"
    // （findNewlyOnlineExecutor 的注释自承「把已有执行器误判成新装的」这个缺陷
    // 此前没有任何守卫）。而旧实现取不到基线时退化为空集合——空集合意味着
    // "任何在线执行器都是新的"：在已有执行器的机队里，GET /executors 一次瞬时
    // 失败就会让第 5 步在 5s 内打绿勾，并**印出另一台机器的名字和地址**。
    //
    // 而"网络不健康"恰恰是安装最可能失败的条件——**误报成功比 60s 超时更糟**：
    // 用户拿着一个假的成功结论离开，真正的执行器可能根本没连上。
    //
    // 现改为：失败即**不推进**，显示错误 + 重试。宁可让用户重试一次，也不能给
    // 一个无法与真实成功区分的假绿。
    try {
      const executors = await executorsApi.list();
      const knownIds: ReadonlySet<string> = new Set(executors.map((e) => e.id));
      setBaselineError(false);
      setCurrentStep(4);
      startPolling(now, knownIds);
    } catch (err: unknown) {
      setBaselineError(true);
      showApiError(err, t('install.baselineFail'));
    }
  };

  const handleReset = () => {
    stopPolling();
    setCurrentStep(0);
    setSelectedType(undefined);
    setSelectedPlatform(undefined);
    setSelectedPackage(null);
    setInstallCmd(null);
    setFoundExecutor(null);
    setPollTimedOut(false);
    setElapsedSeconds(0);
  };

  const adminApiUrl = window.location.origin;
  // DEEP-AUDIT B·1.2：第 4 步按所选安装包平台分支——windows/darwin 没有
  // curl|bash 一键脚本（install.sh 非 Linux 直接 exit 1），改展示桌面安装包
  // 下载 + 手动部署指引；仅 linux 维持一键脚本。
  const oneClickKind = classifyOneClickPlatform(selectedPackage?.platform ?? selectedPlatform);
  const isManualPlatform = oneClickKind === 'windows' || oneClickKind === 'darwin';
  // 桌面安装包下载（复用 ExecutorPackagesPage 同款 blob 下载——download 路由
  // 在 JwtAuthGuard 后，<a href> 无法携带 Authorization）。
  const [downloadingPackage, setDownloadingPackage] = useState(false);
  const handleDownloadPackage = async () => {
    if (!selectedPackage) return;
    setDownloadingPackage(true);
    try {
      await executorPackagesApi.download(
        selectedPackage.id,
        `${selectedPackage.name}-${selectedPackage.version}`,
      );
    } catch (err: unknown) {
      showApiError(err, t('execPkg.downloadFail'));
    } finally {
      setDownloadingPackage(false);
    }
  };
  // 环境变量参考块：键名必须与执行器**真正读取**的变量一致，否则用户照抄后
  // 静默落回默认值。此前末行是 `EXECUTOR_NAME`——该键在**全仓只有这一处**
  // 出现，两侧执行器读的都是 `APP_NAME`（executor-node/src/config.ts:68、
  // executor-python/config.py:96），`scripts/install.sh:24` 写的也是 `APP_NAME`。
  // 后果不是报错而是静默：注册照常成功（唯一键是 address，appName 不唯一），
  // 但每一台手工部署的执行器都以默认名 `executor-node-1` 出现在列表里、无法区分。
  //
  // 键名集中在 INSTALL_ENV_KEYS（与执行器源码交叉校验，见 install-wizard-env-vars.test.ts）。
  //
  // P3-5（UI 审计）：ADMIN_API_URL 的值与一键命令同源——取 install-cmd 响应里
  // 后端配置的 adminApiUrl（一键命令 --api-url 用的就是它）。旧实现写
  // window.location.origin（浏览器地址），与管理台实际部署地址（公网域名/
  // 反向代理后）可能不一致，两个块自相矛盾。install-cmd 响应缺失时退化为
  // 「以一键命令中的 --api-url 为准」的指引文案（本块只在 installCmd 就绪后
  // 渲染，实际几乎总能取到真值）。
  const envVarValues: Record<(typeof INSTALL_ENV_KEYS)[number], string> = {
    ADMIN_API_URL: installCmd?.adminApiUrl || t('install.env.apiUrlFollowCmd'),
    EXECUTOR_SHARED_TOKEN: sharedToken ?? '<your-executor-shared-token>',
    EXECUTOR_ADDRESS_PUBLIC: '<host-or-ip>:<port>',
    APP_NAME: 'my-executor-1',
    // P0-9：仅在回连模式下写这一行——push 模式用户抄了 `EXECUTOR_PULL_MODE=false`
    // 是无害但多余的噪声，而"少抄一行"正是 pull 用户会踩的坑，故 pull 时必写。
    EXECUTOR_PULL_MODE: networkMode === 'pull' ? 'true' : 'false',
  };
  // pull 模式下 ADDRESS_PUBLIC 不再需要（中台不会主动连它）——省略以免用户
  // 误以为仍需公网可达地址。
  const envKeysForMode = (
    networkMode === 'pull'
      ? INSTALL_ENV_KEYS.filter((k) => k !== 'EXECUTOR_ADDRESS_PUBLIC')
      : INSTALL_ENV_KEYS.filter((k) => k !== 'EXECUTOR_PULL_MODE')
  ) as readonly (typeof INSTALL_ENV_KEYS)[number][];
  const envVarBlock = envKeysForMode.map((k) => `${k}=${envVarValues[k]}`).join('\n');

  return (
    <div className="cdp-page">
      {/* UI-03/UI-08：页头标准化（返回按钮迁入 PageHeader extra，行为不变） */}
      <PageHeader
        title={t('install.title')}
        description={t('install.description')}
        breadcrumb={[{ title: t('install.breadcrumbList'), to: '/executors' }, { title: t('install.breadcrumbWizard') }]}
        extra={
          <Button
            icon={<ArrowLeftOutlined />}
            type="text"
            onClick={() => navigate('/executors')}
            aria-label={t('install.back')}
          >
            {t('install.back')}
          </Button>
        }
      />

      {/* UI-16：安装包列表加载失败 → 页内错误块（重试=重新拉取），不进入必然失败的下一步 */}
      {packagesError ? (
        <StateError
          error={packagesError}
          title={t('install.packagesLoadFail')}
          onRetry={() => { void loadPackages(); }}
          style={{ marginBottom: 24 }}
        />
      ) : null}

      {/* UI 打磨（用户反馈）：去掉 maxWidth 900——宽屏右侧留大片空白，改随内容区全宽 */}
      {/* V5：向导的**步骤感**。
          此前结构是「一条横向 Steps + 下面线性堆叠的 10 张 antd Card」：Steps 只有
          一个 current 高亮，滚过一屏后「我在第几步」完全丢失；每张卡片还各自带
          投影，读起来像十块互不相干的表单。
          现在：外层 `cdp-wizard` 是两列网格——左列纵向 Steps 常驻（sticky，带
          每一步的一行说明），右列只放**当前步**的卡片。因为 5 个 step 分支是
          同层兄弟（`{currentStep === n && <Card/>}`），它们会自动落到第二列，
          不需要给分支包新容器（也就不动任何条件渲染语义）。
          `<1200px` 退回单列、Steps 回到顶部横条。 */}
      <div className="cdp-wizard">
        <div className="cdp-wizard-steps">
          {/* antd 6 起 `direction` 已 deprecated（控制台 warn），纵向轨用
              `orientation`。窄屏（<980px）退回横向 Steps：纵向 5 行在 390px 下
              要占掉 260px 首屏高度，而横向条只占一行——步骤感保留，正文先露出。 */}
          <Steps
            orientation={screens.lg ? 'vertical' : 'horizontal'}
            current={currentStep}
            items={[
              { title: t('install.step1'), icon: <DesktopOutlined /> },
              { title: t('install.step2'), icon: <DownloadOutlined /> },
              { title: t('install.step3'), icon: <KeyOutlined /> },
              { title: t('install.step4'), icon: <CodeOutlined /> },
              { title: t('install.step5'), icon: <CheckCircleOutlined /> },
            ]}
          />
        </div>
        <div className="cdp-wizard-main">

      {/* Step 0: 系统要求 */}
      {currentStep === 0 && (
        <Card>
          <Title level={5} style={{ marginTop: 0 }}>{t('install.reqTitle')}</Title>
          <Paragraph type="secondary">
            {t('install.reqIntro')}
          </Paragraph>

          <div style={{ marginBottom: 20 }}>
            <ReqRow label={t('install.req1Label')} note={t('install.req1Note')} />
            <ReqRow label={t('install.req2Label')} note={t('install.req2Note')} />
            <ReqRow label={t('install.req3Label')} note={t('install.req3Note')} />
            <ReqRow label={t('install.req4Label')} note={t('install.req4Note', { url: adminApiUrl })} />
            <ReqRow label={t('install.req5Label')} note={t('install.req5Note')} />
          </div>

          <Alert
            type="info"
            showIcon
            title={t('install.tip')}
            description={t('install.tipDesc')}
            style={{ marginBottom: 20 }}
          />

          <Divider />
          <Space>
            <Button onClick={() => navigate('/executors')}>{t('install.cancel')}</Button>
            <Button type="primary" onClick={() => setCurrentStep(1)}>
              {t('install.next')}
            </Button>
          </Space>
        </Card>
      )}

      {/* Step 1: 选择安装包 */}
      {currentStep === 1 && (
        <Card>
          <Title level={5} style={{ marginTop: 0 }}>{t('install.selectTitle')}</Title>
          <Paragraph type="secondary">
            {t('install.selectDesc')}
          </Paragraph>

<Spin spinning={loadingPackages}>
            <Row gutter={[16, 16]}>
              <Col xs={24} sm={12}>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>{t('install.type')}</Text>
                <Select
                  placeholder={t('install.typePlaceholder')}
                  style={{ width: '100%' }}
                  value={selectedType}
                  onChange={(v) => { setSelectedType(v); setSelectedPlatform(undefined); }}
                  allowClear
                >
                  {availableTypes.map((t) => (
                    <Select.Option key={t} value={t}>
                      <Tag color={TYPE_COLORS[t] ?? 'default'} style={{ marginRight: 0 }}>
                        {typeLabels[t] ?? t}
                      </Tag>
                    </Select.Option>
                  ))}
                </Select>
              </Col>
              <Col xs={24} sm={12}>
                <Text strong style={{ display: 'block', marginBottom: 6 }}>{t('install.platform')}</Text>
                <Select
                  placeholder={t('install.platformPlaceholder')}
                  style={{ width: '100%' }}
                  value={selectedPlatform}
                  onChange={setSelectedPlatform}
                  allowClear
                  disabled={availablePlatforms.length === 0}
                >
                  {availablePlatforms.map((p) => (
                    <Select.Option key={p} value={p}>
                      {platformLabels[p] ?? p}
                    </Select.Option>
                  ))}
                </Select>
              </Col>
            </Row>

            {matchedPackage && (
              <Card
                size="small"
                style={{ marginTop: 20, background: token.colorFillQuaternary }}
                title={<Text strong>{t('install.matchedTitle', { name: matchedPackage.name })}</Text>}
              >
                <Row gutter={[16, 8]}>
                  {/* P2-1（UI 审计）：后端实体列是 checksum（无 downloadCount）——
                      旧卡片渲染的「下载次数」恒为空白、SHA-256 行因读不存在的
                      sha256 字段永不渲染。现删除下载次数行，SHA-256 行读 checksum。 */}
                  <Col span={12}>
                    <Text type="secondary">{t('install.version')}</Text>
                    <div><Text strong>{matchedPackage.version}</Text></div>
                  </Col>
                  <Col span={12}>
                    <Text type="secondary">{t('install.fileSize')}</Text>
                    <div><Text strong>{formatArtifactSize(matchedPackage.fileSize)}</Text></div>
                  </Col>
                  {matchedPackage.checksum && (
                    <Col span={24}>
                      <Text type="secondary">{t('install.sha256')}</Text>
                      <div>
                        <Text code copyable style={{ fontSize: 12, wordBreak: 'break-all' }}>
                          {matchedPackage.checksum}
                        </Text>
                      </div>
                    </Col>
                  )}
                  {matchedPackage.changelog && (
                    <Col span={24}>
                      <Text type="secondary">{t('install.changelog')}</Text>
                      <div><Text style={{ wordBreak: 'break-all' }}>{matchedPackage.changelog}</Text></div>
                    </Col>
                  )}
                </Row>
              </Card>
            )}

            {!loadingPackages && packages.length === 0 && (
              <Alert
                type="warning"
                title={t('install.noPackages')}
                description={t('install.noPackagesDesc')}
                showIcon
                style={{ marginTop: 16 }}
                action={
                  // P1-1（UI 审计）：包管理页的真实路由是 /executor-packages
                  // （router.tsx），/executors/packages 会被 executors/:id 截获
                  // 渲染错误页——「去上传安装包」此前是个死链。
                  <Button size="small" type="primary" onClick={() => navigate('/executor-packages')}>
                    {t('install.upload')}
                  </Button>
                }
              />
            )}
          </Spin>

          <Divider />
          {/* P1-22（UX 审计）：基线拉取失败时在此显式提示——不推进第 5 步
              （拿不到基线就会把已有执行器误判成"本次新装"并打绿勾）。 */}
          {baselineError && (
            <Alert
              type="error"
              showIcon
              style={{ marginBottom: 16 }}
              title={t('install.baselineFail')}
            />
          )}
          <Space>
            <Button onClick={() => setCurrentStep(0)}>{t('install.prev')}</Button>
            <Button type="primary" disabled={!matchedPackage} onClick={handleStep1Next}>
              {t('install.next')}
            </Button>
          </Space>
        </Card>
      )}

      {/* Step 2: 获取安装命令 */}
      {currentStep === 2 && selectedPackage && (
        <Card>
          <Title level={5} style={{ marginTop: 0 }}>{t('install.step3')}</Title>
          <Paragraph type="secondary">
            {t('install.getCmdDesc')}
          </Paragraph>

          <Card size="small" style={{ background: token.colorFillQuaternary, marginBottom: 20 }}>
            <Row gutter={16}>
              <Col span={8}>
                <Text type="secondary">{t('install.package')}</Text>
                <div><Text strong>{selectedPackage.name}</Text></div>
              </Col>
              <Col span={8}>
                <Text type="secondary">{t('install.version')}</Text>
                <div><Text strong>{selectedPackage.version}</Text></div>
              </Col>
              <Col span={8}>
                <Text type="secondary">{t('install.platformCol')}</Text>
                <div><Text strong>{platformLabels[selectedPackage.platform] ?? selectedPackage.platform}</Text></div>
              </Col>
            </Row>
          </Card>

          <Alert
            type="info"
            showIcon
            title={t('install.securityTip')}
            description={t('install.securityTipDesc')}
            style={{ marginBottom: 20 }}
          />

          <Card
            size="small"
            style={{ background: token.colorWarningBg, border: `1px solid ${token.colorWarningBorder}`, marginBottom: 20 }}
            title={<Space><KeyOutlined /><Text strong>{t('install.tokenShared')}</Text></Space>}
          >
            <Paragraph type="secondary" style={{ marginBottom: 12 }}>
              {t('install.tokenDesc')}
            </Paragraph>
{loadingSharedToken ? (
              <Spin size="small" />
            ) : sharedToken ? (
              <Space wrap>
                <Input
                  readOnly
                  value={sharedTokenVisible ? sharedToken : '•'.repeat(Math.min(sharedToken.length, 64))}
                  style={{ width: 420, maxWidth: '100%', fontFamily: 'monospace' }}
                />
                <Button size="small"
                  aria-label={sharedTokenVisible ? t('install.tokenHide') : t('install.tokenShow')}
                  icon={sharedTokenVisible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  onClick={() => setSharedTokenVisible((v) => !v)} />
                {sharedTokenVisible && (
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={async () => {
                      // F-18（DEEP_REVIEW 0ef3bbe）：补错误处理——失败不弹成功提示。
                      const ok = await copyText(sharedToken);
                      if (ok) message.success(t('install.copiedToken'));
                      else message.error(t('common.copyFailed'));
                    }}
                  >
                    {t('install.copy')}
                  </Button>
                )}
              </Space>
            ) : (
              <Alert
                type="warning"
                showIcon
                title={tokenReadFailed ? t('install.tokenReadFail') : t('install.tokenMissing')}
                // P2-5：未配置 Token 时禁用「获取安装命令」（--secret 为空 ⇒ 注册必被拒），
                // 并给「重新检查」入口（系统设置里生成后不必重走向导）。R169：读失败走同一入口
                // 但**文案不同**（读失败不该引导去「生成」，那会轮换密钥）。
                action={
                  <Button size="small" loading={loadingSharedToken} onClick={fetchSharedToken}>
                    {t('install.tokenRecheck')}
                  </Button>
                }
              />
            )}
          </Card>

          <Divider />
          <Space>
            <Button onClick={() => setCurrentStep(1)}>{t('install.prev')}</Button>
            <Button
              type="primary"
              icon={<KeyOutlined />}
              loading={generatingCmd}
              // P2-5（UI 审计）：Token 未配置（或还在检查）时禁用——一键命令的
              // --secret 取自共享 Token，未配置时生成的是必然注册失败的命令。
              disabled={sharedToken == null || loadingSharedToken}
              onClick={handleGenerateInstallCmd}
            >
              {t('install.getCmd')}
            </Button>
          </Space>
        </Card>
      )}

      {/* Step 3: 执行安装。selectedPackage 收窄非空——本步 B·1.2 手动平台分支
          直读 selectedPackage 字段；到得了本步必然已在 Step1 选包落定。 */}
      {currentStep === 3 && installCmd && selectedPackage && (
        <Card>
          <Title level={5} style={{ marginTop: 0 }}>{t('install.step4Title')}</Title>
          <Paragraph type="secondary">
            {t('install.step4Desc')}
          </Paragraph>

          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            title={t('install.cmdGenerated')}
            description={t('install.cmdGeneratedDesc')}
            style={{ marginBottom: 24 }}
          />

          <Space orientation="vertical" style={{ width: '100%' }} size={20}>
            {/* DEEP-AUDIT B·1.2：一键脚本（curl|bash install.sh）仅 Linux 可用——
                windows/darwin 分支改为「桌面安装包 + 手动部署指引」，不再展示
                一条在该平台必然 exit 1 的命令。 */}
            {!isManualPlatform && (
            <div>
              <Space style={{ marginBottom: 8 }}>
                <Text strong>{t('install.oneClickCmd')}</Text>
                <Tag color="green">{t('install.recommend')}</Tag>
              </Space>
              <CodeBlock code={installCmd.cmd} label={t('install.cmdLabel')} />
            </div>
            )}

            {isManualPlatform && (
            <div>
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                title={t('install.manualPlatform.title', {
                  platform: platformLabels[selectedPackage.platform] ?? selectedPackage.platform,
                })}
                description={t('install.manualPlatform.desc')}
              />
              <Card
                size="small"
                style={{ background: token.colorFillQuaternary, marginBottom: 16 }}
                title={<Space><DesktopOutlined /><Text strong>{t('install.manualPlatform.pkgTitle')}</Text></Space>}
              >
                <Row gutter={16}>
                  <Col span={8}>
                    <Text type="secondary">{t('install.package')}</Text>
                    <div><Text strong>{selectedPackage.name}</Text></div>
                  </Col>
                  <Col span={8}>
                    <Text type="secondary">{t('install.version')}</Text>
                    <div><Text strong>{selectedPackage.version}</Text></div>
                  </Col>
                  <Col span={8}>
                    <Text type="secondary">{t('install.platformCol')}</Text>
                    <div><Text strong>{platformLabels[selectedPackage.platform] ?? selectedPackage.platform}</Text></div>
                  </Col>
                  {selectedPackage.checksum && (
                    <Col span={24} style={{ marginTop: 8 }}>
                      <Text type="secondary">{t('install.sha256')}</Text>
                      <div>
                        <Text code copyable style={{ fontSize: 12, wordBreak: 'break-all' }}>
                          {selectedPackage.checksum}
                        </Text>
                      </div>
                    </Col>
                  )}
                </Row>
                <Button
                  icon={<DownloadOutlined />}
                  loading={downloadingPackage}
                  style={{ marginTop: 12 }}
                  onClick={handleDownloadPackage}
                >
                  {t('install.manualPlatform.download')}
                </Button>
              </Card>
              <Text strong style={{ display: 'block', marginBottom: 8 }}>{t('install.manualPlatform.stepsTitle')}</Text>
              <ol style={{ paddingLeft: 20, lineHeight: 2, margin: 0 }}>
                <li>{t('install.manualPlatform.step1')}</li>
                <li>{t('install.manualPlatform.step2')}</li>
                <li>
                  {oneClickKind === 'windows'
                    ? t('install.manualPlatform.step3Win')
                    : t('install.manualPlatform.step3Mac')}
                </li>
              </ol>
            </div>
            )}

            <div>
              <Text strong style={{ display: 'block', marginBottom: 8 }}>{t('install.envLabel')}</Text>
              {/* P0-9（UX 审计）：网络模式选择。放在环境变量块**之前**——它决定
                  下面那几行怎么写。默认 push（中台能主动访问执行器），内网/NAT
                  后的机器必须选回连（pull），否则中台入站请求永远到不了它：
                  注册会成功、列表显示在线、第 5 步打绿勾，但任务永不执行。 */}
              <Text strong style={{ display: 'block', marginBottom: 6 }}>{t('install.networkMode')}</Text>
              <Radio.Group
                value={networkMode}
                onChange={(e) => setNetworkMode(e.target.value as 'push' | 'pull')}
                style={{ marginBottom: 8 }}
                data-testid="install-network-mode"
              >
                <Radio.Button value="push">{t('install.networkMode.push')}</Radio.Button>
                <Radio.Button value="pull">{t('install.networkMode.pull')}</Radio.Button>
              </Radio.Group>
              <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 13 }}>
                {networkMode === 'pull'
                  ? t('install.networkMode.pullDesc')
                  : t('install.networkMode.pushDesc')}
              </Paragraph>
              {networkMode === 'pull' && (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 8 }}
                  title={t('install.networkMode.pullNoticeTitle')}
                  description={t('install.networkMode.pullNoticeDesc')}
                />
              )}
              <Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 13 }}>
                {t('install.envDesc')}
              </Paragraph>
              <CodeBlock code={envVarBlock} label={t('install.envBlockLabel')} />
            </div>

            <Alert
              type="warning"
              showIcon
              title={t('install.noteTitle')}
              description={t('install.noteDesc')}
            />
          </Space>

<Divider />
          <Space>
            <Button icon={<DownloadOutlined />} onClick={handleReset}>{t('install.reinstall')}</Button>
            <Button type="primary" onClick={handleGoToStep4}>{t('install.nextAwait')}</Button>
          </Space>
        </Card>
      )}

      {/* Step 4: 验证执行器上线 */}
      {currentStep === 4 && (
        <Card>
          <Title level={5} style={{ marginTop: 0 }}>{t('install.step5Title')}</Title>
          <Paragraph type="secondary">
            {t('install.step5Desc')}
          </Paragraph>

          {/* UIAUD-B1-P1-2：轮询请求失败 → 页内可见错误态 + 手动重试（重取基线
              并重启检测）。此时转圈停显——「等待执行器上线」与「检测请求失败」
              是两个互斥的诚实状态；下一拍自动重试成功会清掉本错误块回到等待态。 */}
          {pollError !== null && !foundExecutor && !pollTimedOut && (
            <div style={{ marginBottom: 24 }}>
              <StateError
                error={pollError}
                title={t('install.pollErrorTitle')}
                onRetry={() => { void handleGoToStep4(); }}
              />
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8 }}>
                {t('install.pollErrorRetryHint')}
              </Typography.Paragraph>
            </div>
          )}

          {polling && !foundExecutor && !pollTimedOut && !pollError && (
            <div style={{ textAlign: 'center', padding: '40px 0' }}>
              <Spin size="large" indicator={<SyncOutlined spin style={{ fontSize: 48, color: token.colorPrimary }} />} />
              <div style={{ marginTop: 20, color: token.colorTextSecondary, fontSize: 15 }}>{t('install.awaiting')}</div>
              <div style={{ marginTop: 8, color: token.colorTextQuaternary, fontSize: 13 }}>
                {/* P2-2（UI 审计）：总窗口由词条 {{total}} 承载（300s），不再与
                    POLL_TIMEOUT_MS 各说各话——旧词条硬编码「/ 60 秒」与 300s
                    超时窗口矛盾，用户在第 61 秒会以为已经超时。 */}
                {t('install.elapsed', { seconds: elapsedSeconds, total: Math.round(POLL_TIMEOUT_MS / 1000) })}
              </div>
            </div>
          )}

          {foundExecutor && (
            <>
              <Alert
                type="success"
                showIcon
                icon={<CheckCircleOutlined />}
                title={t('install.onlineSuccess')}
                description={
                  <span>
                    <Trans i18nKey="install.detected" values={{ appName: foundExecutor.appName, address: foundExecutor.address }}><strong>appName</strong></Trans>
                  </span>
                }
                style={{ marginBottom: 20 }}
              />
<div style={{ textAlign: 'center', padding: '16px 0' }}>
                <CheckCircleOutlined style={{ fontSize: 64, color: token.colorSuccess }} />
                <div style={{ marginTop: 12, fontSize: 18, fontWeight: 600, color: token.colorSuccess }}>
                  {t('install.onlineTitle')}
                </div>
                <div style={{ marginTop: 4, color: token.colorTextTertiary }}>
                  {foundExecutor.appName} · {foundExecutor.address}
                </div>
              </div>
            </>
          )}

          {pollTimedOut && (
            <>
              <Alert
                type="warning"
                showIcon
                icon={<CloseCircleOutlined />}
                title={t('install.timeoutTitle')}
                description={t('install.timeoutDesc')}
                style={{ marginBottom: 20 }}
              />
              <Card size="small" style={{ background: token.colorWarningBg, border: `1px solid ${token.colorWarningBorder}` }}>
                <Title level={5} style={{ marginTop: 0 }}>{t('install.troubleTitle')}</Title>
                <ul style={{ paddingLeft: 20, lineHeight: 2, margin: 0 }}>
                  <li>{t('install.trouble1')}</li>
                  <li>{t('install.trouble2')}</li>
                  <li><Trans i18nKey="install.trouble3"><code>sudo</code></Trans></li>
                  <li>{t('install.trouble4')}</li>
                  <li><Trans i18nKey="install.trouble5"><code>EXECUTOR_SHARED_TOKEN</code></Trans></li>
                  <li><Trans i18nKey="install.trouble6"><code>EXECUTOR_ADDRESS_PUBLIC</code></Trans></li>
                  <li>{t('install.trouble7')}</li>
                </ul>
              </Card>
            </>
          )}

          <Divider />
          <Space>
            {!foundExecutor && (
              <Button onClick={() => { stopPolling(); setCurrentStep(3); }}>{t('install.prevStep')}</Button>
            )}
            {pollTimedOut && (
              <Button
                onClick={() => {
                  // 「重新检测」必须**重取基线**，否则用户在超时后又装好了执行器，
                  // 也会因为基线是旧的而被当成"已存在"、永远检测不到。
                  void handleGoToStep4();
                }}
              >
                {t('install.redetect')}
              </Button>
            )}
            <Button
              type="primary"
              onClick={() => navigate('/executors')}
            >
              {t('install.gotoList')}
            </Button>
          </Space>
        </Card>
      )}
        </div>
      </div>
    </div>
  );
}
