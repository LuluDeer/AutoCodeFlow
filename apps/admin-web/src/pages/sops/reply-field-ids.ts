/**
 * 澄清答复弹窗的字段 id（A11Y-SOPS-01 的可见标签 ↔ 控件同源）。
 *
 * 独立成文件的原因与 `assign-field-ids.ts` 同款：id 值被**两个**消费点引用
 * （`SopsPage` 的 `SOPS_FIELD_ID` 汇总表 + 外提后的 `ReplyClarificationModal`），
 * 写在任一侧都会形成循环 import。id 值本身逐字保留——`getByLabelText` 的既有
 * 用例（sops-modals-a11y.test.tsx）钉的就是这些字符串。
 */
export const REPLY_SOP_FIELD_ID = {
  resolution: 'sops-reply-resolution',
  answer: 'sops-reply-answer',
  amendedYaml: 'sops-reply-amended-yaml',
  amendedBody: 'sops-reply-amended-body',
} as const;
