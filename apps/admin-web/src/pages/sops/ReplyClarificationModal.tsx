/**
 * 澄清答复弹窗 —— 从 `SopsPage` 外提（Round13-B）。
 *
 * ## 为什么外提
 *
 * `SopsPage.tsx` 在 `scripts/source-size-baseline.json` 是**逐文件棘轮**
 * （nonCommentLines 1001 / functionLines 1062，只减不增）。本轮给提交路径补
 * 「`sop_amended` 必须有修订内容」的前置判据（见 `pages/sops/reply-plan.ts`），
 * 页面已经顶格 ⇒ 把这块**与列表/详情零耦合**的受控表单搬出来（纯搬移 + 判据接线）。
 *
 * ## 纯搬移的部分（逐字保留）
 *
 * `Modal`/`Form`/`Space` 的全部属性、四个字段的 `id` 与 `htmlFor`
 * （A11Y-SOPS-01：可见标签与可访问名同一个 DOM 节点，不加 `aria-label`）、
 * `maxLength={8000}` 对齐后端 `HumanReplyDto`、`sop_amended` 才挂的两个修订字段、
 * 以及「空字段不进载荷」的既有口径。
 *
 * ## 状态仍由页面持有
 *
 * `reply` 草稿与 `replyTarget` 都留在 `SopsPage`（`submitReply` 的依赖闭包
 * 与 `openDetail` 刷新耦合），本组件只做呈现与受控回写——因此拆分前后 hook
 * 调用顺序与提交载荷**逐字不变**。
 */
import { Form, Input, Modal, Select, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import type { ReplyDraft } from './reply-plan';
import { REPLY_SOP_FIELD_ID } from './reply-field-ids';

/**
 * 弹窗字段标签的间距口径：改造前是 `Space size="small"`（8px gap），
 * Form.Item 默认 24px 会把弹窗撑长，故统一压回 0 交给 Space 的 gap 管。
 * （与 `SopsPage` 的同名常量同值；两处都是「弹窗内」的局部排版约定。）
 */
const FIELD_ITEM_STYLE = { marginBottom: 0 } as const;

export interface ReplyClarificationModalProps {
  /** 目标澄清（null = 弹窗关闭） */
  open: boolean;
  draft: ReplyDraft;
  onDraftChange: (next: ReplyDraft) => void;
  submitting: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export default function ReplyClarificationModal({
  open,
  draft,
  onDraftChange,
  submitting,
  onSubmit,
  onCancel,
}: ReplyClarificationModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      title={t('sops.replyTitle')}
      open={open}
      onOk={onSubmit}
      onCancel={onCancel}
      confirmLoading={submitting}
      width={560}
      okText={t('sops.replySubmit')}
    >
      {/* A11Y-SOPS-01：三个（sop_amended 时四个）控件补可见标签 */}
      <Form layout="vertical" component={false}>
        <Space orientation="vertical" style={{ width: '100%' }} size="small">
          {/* SOPS-UI-01：原生 <select className="ant-input"> 换 antd Select——
              原生控件不吃暗色主题，下拉是白底黑字，与其余表单控件割裂 */}
          <Form.Item
            label={t('sops.field.replyResolution')}
            htmlFor={REPLY_SOP_FIELD_ID.resolution}
            style={FIELD_ITEM_STYLE}
          >
            <Select
              id={REPLY_SOP_FIELD_ID.resolution}
              style={{ width: '100%' }}
              value={draft.resolution}
              onChange={(v) => onDraftChange({ ...draft, resolution: v as ReplyDraft['resolution'] })}
              options={[
                { value: 'answered', label: t('sops.replyAnswered') },
                { value: 'sop_amended', label: t('sops.replyAmended') },
              ]}
            />
          </Form.Item>
          <Form.Item
            label={t('sops.field.replyAnswer')}
            htmlFor={REPLY_SOP_FIELD_ID.answer}
            style={FIELD_ITEM_STYLE}
          >
            <Input.TextArea
              id={REPLY_SOP_FIELD_ID.answer}
              rows={5}
              placeholder={t('sops.replyPlaceholder')}
              value={draft.answer}
              // maxLength 对齐 HumanReplyDto @MaxLength(8000)：答复正文在后端是
              // 硬校验，超长提交只剩一条泛化失败 toast，用户长文当场丢失。
              maxLength={8000}
              onChange={(e) => onDraftChange({ ...draft, answer: e.target.value })}
            />
          </Form.Item>
          {draft.resolution === 'sop_amended' && (
            <>
              <Form.Item
                label={t('sops.field.replyAmendedYaml')}
                htmlFor={REPLY_SOP_FIELD_ID.amendedYaml}
                style={FIELD_ITEM_STYLE}
              >
                <Input.TextArea
                  id={REPLY_SOP_FIELD_ID.amendedYaml}
                  rows={8}
                  placeholder={t('sops.replyAmendedPlaceholder')}
                  value={draft.amendedYaml}
                  onChange={(e) => onDraftChange({ ...draft, amendedYaml: e.target.value })}
                />
              </Form.Item>
              {/* B-14：修订正文入口——API 支持 amendedBodyMarkdown，修订可只改正文。
                  Round13-B：placeholder 已写明「至少提供其一」，提交前判据见
                  pages/sops/reply-plan.ts（此前只在 placeholder 里承诺、代码不拦）。 */}
              <Form.Item
                label={t('sops.field.replyAmendedBody')}
                htmlFor={REPLY_SOP_FIELD_ID.amendedBody}
                style={FIELD_ITEM_STYLE}
              >
                <Input.TextArea
                  id={REPLY_SOP_FIELD_ID.amendedBody}
                  rows={6}
                  placeholder={t('sops.replyBodyPlaceholder')}
                  value={draft.amendedBody}
                  onChange={(e) => onDraftChange({ ...draft, amendedBody: e.target.value })}
                />
              </Form.Item>
            </>
          )}
        </Space>
      </Form>
    </Modal>
  );
}
