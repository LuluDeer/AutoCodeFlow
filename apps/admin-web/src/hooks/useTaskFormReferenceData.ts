/**
 * REFACTOR-TASKFORM-07：任务表单**参照数据**加载（原 TaskFormPage 首个数据
 * 加载 effect 原样迁出）。
 *
 * 承载与「表单字段回填」无关的候选/参照 state：执行器分组、标签、执行器
 * 清单、应用候选（APP-SELECT-01 富信息选项的读面）、归属项目（TASK-PROJ-01）、
 * 上游依赖候选（NF-02，含名称快照 depNameSnapshotRef 供提交时重建映射；
 * 该快照的 key 同时是 G6 `$upstream("别名")` 的别名来源，不是纯展示数据）。
 *
 * ## R2（docs/archive/audits/2026-12-01-optimization/web-runtime-round2.md）
 *
 * 本 hook 原是 6 路**裸 fetch**（`useEffect` + `run()` ×5 + `tasksApi.listAll`），
 * 全部绕开 Query 缓存：每次进 `/tasks/new`（含模板/克隆/编辑态返回）7–13 发，
 * 切一次语言整套重发。现 5 路换既有 query hooks、全量任务换既有
 * `useAllTasksForNames()`：
 *
 * ```text
 * groups      → useExecutorGroups()      ['executors','groups']
 * tags        → useExecutorTags()        ['executors','tags']
 * executors   → useExecutorsList({refetchInterval:false})  ['executors','list']
 * applications→ useApplicationsList()    ['applications']
 * projects    → useProjectsList()        ['projects','list']
 * taskOptions → useAllTasksForNames()    ['tasks','list','names-all']  staleTime 60s
 * ```
 *
 * 因此同一会话内二次进表单 0 发；语言切换只重渲文案、不触发任何网络请求
 * （`t` 已移出任何 effect 依赖，失败文案经 tRef 取**调用当时**的语言）。
 * 失败文案/降级语义逐路保留：参照数据各自独立 warn，不阻塞表单。
 *
 * `?applicationId=`（应用详情页「用此应用建任务」）的表单回填**不在本 hook
 * 内**——原实现把它放在这里（依赖含 t），语言切换重拉参照数据时会连带
 * `form.setFieldValue('applicationId', appId)`，把用户已改的应用绑定静默冲回
 * URL 参数值（BUGFIX，见 TaskFormPage 的独立预填 effect：只挂载时/创建态且
 * 表单未脏时生效）。codeSource 是页面自持 state，由父级在新 effect 内经
 * handleApplicationIdParam 同步。
 *
 * 失败降级哲学原样保留：参照数据各自独立 warn，不阻塞表单（下拉退化为
 * 空态引导 / 未分配仍是合法取值）。
 */
import { useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import type { FormInstance } from 'antd';
import { useTranslation } from 'react-i18next';
import { message } from '../utils/toast';
import {
  useAllTasksForNames,
  useApplicationsList,
  useExecutorGroups,
  useExecutorTags,
  useExecutorsList,
  useProjectsList,
} from '../api/queries';
// python_task_multiversion（P2-4）：缓存池清单供版本能力咨询使用。
import type { ExecutorInterpreterCapability } from '../pages/executor-mode';
import '../i18n';

/**
 * python_task_multiversion（AC-19a）：候选应用带 **runtime**——zip 来源要求
 * 应用 runtime 与任务 runtime 一致，表单需就地提示（服务端仍权威校验）。
 * runtime 可缺省：列表读面未回传时归 ''，deriveRuntimeMismatch 对空串不判定
 * （宁可不提示，也不拿未就绪的数据误报）。
 * APP-SELECT-01：其余字段（version/description/status/updatedAt）供富信息
 * 下拉选项使用；缺省归 ''，选项渲染按「有值才显示」处理。
 */
export interface AppOptionSource {
  id: string;
  name: string;
  runtime: string;
  version: string;
  description: string;
  status: string;
  updatedAt: string;
}

/** 执行器候选（pinned 下拉的读面；offline 状态由分区渲染时标注）。 */
export interface TaskFormExecutorOption {
  id: string;
  appName: string;
  address: string;
  status: string;
  // python_task_multiversion（P2-4）：缓存池清单供版本能力咨询使用。
  // null = 旧执行器未上报（与 [] 池空是相反两态，判据在 executor-mode）。
  interpreters?: ExecutorInterpreterCapability[] | null;
}

export interface TaskFormReferenceData {
  groups: string[];
  allTags: string[];
  executors: TaskFormExecutorOption[];
  apps: AppOptionSource[];
  /** APP-SELECT-01：应用列表加载中（下拉 Spin 态）。失败也归 false。 */
  appsLoading: boolean;
  /** TASK-PROJ-01: Select 选项（含显式"未分配"语义：allowClear 即可，不额外造选项） */
  projectOptions: { value: string; label: string }[];
  /** NF-02: 上游依赖选择——候选任务列表（提交时经 depNameSnapshotRef 重建映射） */
  taskOptions: { id: string; name: string }[];
  /** NF-02：依赖名称快照（提交/存模板时重建 dependencies 映射的显示名） */
  depNameSnapshotRef: RefObject<Record<string, string>>;
}

/**
 * 参照数据各路的失败文案键。数组顺序即提示顺序（与改前 5+1 路的发起顺序
 * 一致，便于对着旧行为核对）。
 */
const REFERENCE_LOAD_WARNINGS = [
  ['groups', 'taskForm.load.groupFail'],
  ['tags', 'taskForm.load.tagsFail'],
  ['executors', 'taskForm.load.executorsFail'],
  ['applications', 'taskForm.load.appsFail'],
  ['projects', 'taskForm.load.projectsFail'],
  ['tasks', 'taskForm.load.tasksFail'],
] as const;

export function useTaskFormReferenceData({
  form,
}: {
  form: FormInstance;
}): TaskFormReferenceData {
  const { t } = useTranslation();
  /**
   * 失败文案要跟随**提示发出当时**的语言；但 `t` 每次 changeLanguage 都会换
   * 引用，若进 effect 依赖就会让「切语言」重跑（R2 验收：切语言 0 发）。
   * 故用 ref 镜像（同 TaskFormPage 的 tRef 先例），effect 只依赖各查询的
   * isError 布尔。
   */
  const tRef = useRef(t);
  tRef.current = t;

  // 本 hook 只读参照数据、**不写任何表单字段**（见头注 BUGFIX 段），`form`
  // 仅保留在签名里让调用方表达「候选服务于哪个表单实例」；显式 void 掉，
  // 避免 no-unused-vars 把「保留 API 形状」误判成死变量。
  void form;

  const groupsQuery = useExecutorGroups();
  const tagsQuery = useExecutorTags();
  // R2：参照数据是「进表单时取一次」的语义（改前也只拉一次）——传 false 关掉
  // 该观察者的 30s 轮询；执行器列表页仍是同一 key 的 30s 轮询观察者，互不影响。
  const executorsQuery = useExecutorsList({ refetchInterval: false });
  const applicationsQuery = useApplicationsList();
  const projectsQuery = useProjectsList();
  const tasksQuery = useAllTasksForNames();

  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const allTags = useMemo(() => tagsQuery.data ?? [], [tagsQuery.data]);
  const executors = useMemo<TaskFormExecutorOption[]>(
    () =>
      (executorsQuery.data ?? []).map((e) => ({
        id: e.id as string,
        appName: e.appName as string,
        address: e.address as string,
        status: e.status as string,
        // P2-4：透传缓存池清单（后端 findAll 一直返回，此前读模型没接）。
        interpreters: e.interpreters ?? null,
      })),
    [executorsQuery.data],
  );
  // APP-SELECT-01：应用候选（runtime/version/description/status/updatedAt 供富信息选项）。
  const apps = useMemo<AppOptionSource[]>(
    () =>
      (applicationsQuery.data ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        runtime: a.runtime ?? '',
        version: a.version ?? '',
        description: a.description ?? '',
        status: a.status ?? '',
        updatedAt: a.updatedAt ?? '',
      })),
    [applicationsQuery.data],
  );
  // TASK-PROJ-01: Select 选项（含显式"未分配"语义：allowClear 即可，不额外造选项）
  const projectOptions = useMemo(
    () => (projectsQuery.data ?? []).map((p) => ({ value: p.id, label: p.name })),
    [projectsQuery.data],
  );
  // NF-02: 上游依赖候选（分页拉全，取 id+name；编辑态在任务加载后过滤自身）
  const taskOptions = useMemo(
    () => (tasksQuery.data?.items ?? []).map((item) => ({ id: item.id, name: item.name })),
    [tasksQuery.data],
  );
  const depNameSnapshotRef = useRef<Record<string, string>>({});

  /**
   * 成功/失败都要结束 loading（失败仅 warn，同项目列表的降级哲学——下拉仍有
   * 空态引导可用）。Query 的 `isPending` = 尚无任何结果（成功或失败都会退出），
   * 与改前 finally 里 setAppsLoading(false) 的语义逐字对齐。
   */
  const appsLoading = applicationsQuery.isPending;

  /**
   * NF-02：名称快照顺带按候选列表播种。此前 depNameSnapshot 只在**编辑态**
   * 由 task.dependencies 填充，创建态恒为 {}——于是创建态提交的 dependencies
   * 映射退化为 `{ id: id }`（buildDependenciesPayload 的兜底分支）。依赖名
   * 不"只用于展示"：key 同时是 G6 的 `$upstream("别名")` 别名来源，退化成 id
   * 会让按名字取数的下游脚本解析为 null。此外"存为模板/克隆"等通路依赖它
   * 还原编排关系的可读形态；播种后创建态也能带上真实任务名。
   * 不覆盖已有键（编辑态回填的任务自带映射是权威值）——这也是"上游改名不回
   * 写下游 key"的机制所在：旧名键保留，别名不随改名漂移
   * （见 pages/task-dependencies.ts 头注「前端快照行为」）。
   */
  useEffect(() => {
    const items = tasksQuery.data?.items;
    if (!items) return;
    for (const item of items) {
      if (!depNameSnapshotRef.current[item.id]) {
        depNameSnapshotRef.current[item.id] = item.name;
      }
    }
  }, [tasksQuery.data]);

  /**
   * 失败提示：每路**独立** warn（改前 run() 的 catch 语义），且同一次失败只
   * 提示一次——六路查询共享一个 effect 时，任一路翻转都会重跑本 effect，若不
   * 去重会把仍然失败的其它路再弹一遍。恢复成功后清标记，下次失败可再提示。
   */
  const warnedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const states = {
      groups: groupsQuery.isError,
      tags: tagsQuery.isError,
      executors: executorsQuery.isError,
      applications: applicationsQuery.isError,
      projects: projectsQuery.isError,
      tasks: tasksQuery.isError,
    };
    for (const [key, copyKey] of REFERENCE_LOAD_WARNINGS) {
      if (states[key]) {
        if (!warnedRef.current.has(key)) {
          warnedRef.current.add(key);
          message.warning(tRef.current(copyKey));
        }
      } else {
        warnedRef.current.delete(key);
      }
    }
  }, [
    groupsQuery.isError,
    tagsQuery.isError,
    executorsQuery.isError,
    applicationsQuery.isError,
    projectsQuery.isError,
    tasksQuery.isError,
  ]);

  return { groups, allTags, executors, apps, appsLoading, projectOptions, taskOptions, depNameSnapshotRef };
}
