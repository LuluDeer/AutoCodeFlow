/**
 * 应用列表页的**新建/编辑应用弹窗** —— 从 `ApplicationListPage` 外提。
 *
 * 为什么单独成文件：`ApplicationListPage` 在 `scripts/source-size-baseline.json`
 * 里是**逐文件棘轮**（nonCommentLines 1052 / functionLines 1181，只减不增），
 * 本轮实测 1087 / 1221 双双越线。本弹窗是全页最大的一块「只读 props + antd
 * Form」结构（约 190 行表单声明），字段值全在页面传入的 form 实例上，提交动作
 * 也由页面编排——搬出去不改任何数据流。
 *
 * 纯搬移：`Modal` 的 `forceRender` 与 `afterOpenChange`（「打开时编辑态回填 /
 * 新建态 reset + 默认值」）、`width={600}`、每个 `Form.Item` 的 `name`/`label`/
 * `rules`（含 name 的 100 字上限、仅新建态生效的 `/^[a-zA-Z0-9_-]+$/` 白名单、
 * gitRepo 的 `GIT_URL_RE`）、`tooltip`、`maxLength`、`ux-gutter-flush` 的
 * `Row`/`Col` 断点，以及 `ApplicationMutexGroupField` 的四参接线**逐字保留**。
 */
import { Col, Form, Input, Modal, Row, Select, Switch } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import type { FormInstance } from 'antd';
import { useTranslation } from 'react-i18next';
import ApplicationMutexGroupField from '../../components/ApplicationMutexGroupField';
import type { Application, MutexGroup } from '../../api/applications';
import {
  APPLICATION_PROJECT_DEFAULT,
  toApplicationProjectFormValue,
  useApplicationProjectOptions,
} from '../application-detail/useApplicationProjectOptions';

/** 与页面共享同一份 git URL 判据（值未变，只是随表单一同外提）。 */
export const GIT_URL_RE = /^(https?:\/\/[\w.@:/~_-]+\.git|git@[\w.-]+:[\w./_-]+\.git)$/;

export const runtimeOptions = [
  { label: 'Node.js', value: 'node' },
  { label: 'Python', value: 'python' },
  { label: 'Shell', value: 'shell' },
];

export interface ApplicationFormModalProps {
  open: boolean;
  /** 非空 = 编辑既有应用（只影响标题、name 禁用与白名单规则是否生效） */
  editingApp: Application | null;
  form: FormInstance;
  saving: boolean;
  mutexGroups: MutexGroup[];
  mutexGroupsLoadError: unknown;
  canCreateGroup: boolean;
  /** 仅 ADMIN 可编辑项目归属；普通用户只读显示当前项目 */
  canEditProject: boolean;
  onOk: () => void;
  onCancel: () => void;
  onRetryMutexGroups: () => void;
  onCreateMutexGroup: () => void;
}

export default function ApplicationFormModal({
  open,
  editingApp,
  form,
  saving,
  mutexGroups,
  mutexGroupsLoadError,
  canCreateGroup,
  canEditProject,
  onOk,
  onCancel,
  onRetryMutexGroups,
  onCreateMutexGroup,
}: ApplicationFormModalProps) {
  const { t } = useTranslation();
  const { options: projectOptions } = useApplicationProjectOptions(open);

  return (
    <Modal
      title={editingApp ? t('appList.modal.edit') : t('appList.modal.create')}
      open={open}
      onOk={onOk}
      onCancel={onCancel}
      // 防重复提交：保存请求飞行中确定按钮 loading+禁用
      confirmLoading={saving}
      // forceRender：Form 随页面首帧挂载——handleEdit 可在弹窗动画开始前
      // 同步回填表单值（原本只靠 afterOpenChange 动画结束后回填，动画事件
      // 缺失的环境里表单会是空的）。
      forceRender
      afterOpenChange={(opened) => {
        if (opened) {
          if (editingApp) {
            form.setFieldsValue({ ...editingApp, projectId: toApplicationProjectFormValue(editingApp.projectId) });
          } else {
            form.resetFields();
            form.setFieldsValue({ runtime: 'node', version: '1.0.0', projectId: APPLICATION_PROJECT_DEFAULT });
          }
        }
      }}
      width={600}
    >
      <Form form={form} layout="vertical" initialValues={{ projectId: APPLICATION_PROJECT_DEFAULT }}>
        <Form.Item
          name="name"
          label={t('appList.field.name')}
          rules={[
            { required: true, message: t('appList.field.nameRequired') },
            // P2 审计：后端 Create/Update DTO 对 name 均有 @MaxLength(100)——
            // 只靠后端时 300 字符英文名吃裸 400（弹窗内无表单回显，只剩一条
            // 泛化 toast）。对照 ProjectsPage 名称同款形态：max 校验规则 +
            // 输入端 maxLength 截断双保险。
            { max: 100, message: t('appList.field.nameMax') },
            // 字符白名单只在**新建**时校验：编辑态名字是 disabled 的不可变
            // 标识（handleSubmit 本就 delete 掉 name 再提交），而 zip 上传
            // 通道历来不限字符——存量应用名若含非 ASCII 字符（如复制粘贴
            // 带入的 U+2011 不断行连字符），对禁用字段套白名单会把每一次
            // 编辑保存都拦死，用户却无从修复。
            ...(!editingApp
              ? [
                  {
                    pattern: /^[a-zA-Z0-9_-]+$/,
                    message: t('appList.field.namePattern'),
                  },
                ]
              : []),
          ]}
          tooltip={{
            title: t('appList.field.nameTooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Input placeholder="my-autocodeflow-app" disabled={!!editingApp} maxLength={100} />
        </Form.Item>

        <Form.Item
          name="description"
          label={t('appList.field.desc')}
          tooltip={{
            title: t('appList.field.descTooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Input.TextArea rows={2} placeholder={t('appList.field.descPlaceholder')} />
        </Form.Item>

        <Form.Item
          name="projectId"
          label={t('appList.field.project')}
          tooltip={{
            title: t('appList.field.projectTooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Select options={projectOptions} disabled={!canEditProject} />
        </Form.Item>

        {/* UX-WALK R9（走查 A 级 applications@375）：双列行窄屏堆叠——原 Space
            flex（无断点）+ 固定宽（160/140）在 375px 弹窗 body 311px 下
            160+16+140=316 已溢出，Git 行 200+16+200=416 更甚（.ant-modal-body
            scrollWidth 416 > 311，Git Commit 输入框出血到弹窗右缘）。
            改 Row/Col xs=24 sm=12（对齐 30236f5a ExecutorPackagesPage 先例），
            固定宽移除改半列填充：桌面 sm+ 双列结构/16px 间距/左右缘对齐基线
            不变，375 单列全宽堆叠（与 name/desc/gitRepo 等整行字段一致）。
            ux-gutter-flush（index.css ≥576px 媒体查询）：抵消 gutter 的
            ∓8px 负 margin 与内边距补偿，行盒恰好钉在 body 边缘——顺带消除
            executor-packages@600 同款 8px scrollable overflow；<576px
            gutter=0 本就无边距，规则不生效（不走行内 style 长写覆写的
            原因见 index.css 该节注释）。 */}
        <Row gutter={{ xs: 0, sm: 16 }} className="ux-gutter-flush">
          <Col xs={24} sm={12}>
            <Form.Item
              name="version"
              label={t('appList.field.version')}
              rules={[{ required: true, message: t('appList.field.versionRequired') }]}
              tooltip={{
                title: t('appList.field.versionTooltip'),
                icon: <InfoCircleOutlined />,
              }}
            >
              <Input placeholder="1.0.0" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item
              name="runtime"
              label={t('appList.field.runtime')}
              rules={[{ required: true, message: t('appList.field.runtimeRequired') }]}
              tooltip={{
                title: t('appList.field.runtimeTooltip'),
                icon: <InfoCircleOutlined />,
              }}
            >
              <Select options={runtimeOptions} />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          name="gitRepo"
          label={t('appList.field.gitRepo')}
          rules={[
            {
              pattern: GIT_URL_RE,
              message: t('appList.field.gitRepoPattern'),
            },
          ]}
          tooltip={{
            title: t('appList.field.gitRepoTooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Input placeholder="https://github.com/user/repo.git" />
        </Form.Item>

        {/* UX-WALK R9：Git 分支/Git Commit 双列行——本弹窗 375px 溢出的主因
            （200+16+200=416 > 311），同上改 Row/Col 响应式半列 +
            ux-gutter-flush no-bleed（机制见上一行注释）。 */}
        <Row gutter={{ xs: 0, sm: 16 }} className="ux-gutter-flush">
          <Col xs={24} sm={12}>
            <Form.Item
              name="gitBranch"
              label={t('appList.field.gitBranch')}
              tooltip={{
                title: t('appList.field.gitBranchTooltip'),
                icon: <InfoCircleOutlined />,
              }}
            >
              <Input placeholder="main" />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item
              name="gitCommit"
              label={t('appList.field.gitCommit')}
              tooltip={{
                title: t('appList.field.gitCommitTooltip'),
                icon: <InfoCircleOutlined />,
              }}
            >
              <Input placeholder="HEAD" />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          name="entrypoint"
          label={t('appList.field.entrypoint')}
          tooltip={{
            title: t('appList.field.entrypointTooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Input placeholder="src/tasks/index.js" />
        </Form.Item>

        {/* DEP-04: 部署审批流开关——开启后该应用的新部署需第二人批准才派发 */}
        <Form.Item
          name="approvalRequired"
          label={t('appList.field.approvalRequired')}
          valuePropName="checked"
          tooltip={{
            title: t('appList.field.approvalRequiredTooltip'),
            icon: <InfoCircleOutlined />,
          }}
        >
          <Switch checkedChildren={t('appList.field.approvalOn')} unCheckedChildren={t('appList.field.approvalOff')} />
        </Form.Item>

        {/* MUTEX-01: 互斥组——同组应用在同一台设备上排队串行（组内并发数默认
            1），不同组/未挂组的应用照常并发；设备槽位上限不受影响 */}
        {/* R188（P3-3）：互斥组读失败 ⇒ **原位呈现「失败 + 重试」**（照抄同页
            `quickDeployLoadError` 的形状）。不这么做的后果：下拉空 ⇒ 用户以为「没配互斥」
            ⇒ 保存 ⇒ 应用**不带互斥约束**上线 ⇒ 撞机。 */}
        <ApplicationMutexGroupField
          groups={mutexGroups}
          loadError={mutexGroupsLoadError}
          onRetry={onRetryMutexGroups}
          onCreateGroup={onCreateMutexGroup}
          canCreate={canCreateGroup}
        />
      </Form>
    </Modal>
  );
}
