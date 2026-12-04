/**
 * Round13-B：澄清答复的**提交前判据**（纯函数，从 `SopsPage.submitReply` 外提）。
 *
 * ## 为什么需要
 *
 * 弹窗里 `sop_amended` 的两个修订字段 placeholder 写着「与 front-matter 至少提供
 * 其一」，但提交路径此前零校验：
 *   · 后端 `HumanReplyDto` 的 `amendedFrontMatterYaml` / `amendedBodyMarkdown` 都是
 *     `@IsOptional()` ⇒ 空串能过 DTO；
 *   · 真正的闸门在 `sop.service.ts::replyClarification`：
 *     `if (!amendedFrontMatterYaml && !amendedBodyMarkdown) throw
 *      SOP_CLARIFICATION_AMENDMENT_MISSING`（HTTP 400）。
 * ⇒ 「选了修订、只填答复正文、点提交」这条路径**必然 400**：前端把「至少其一」写在
 * placeholder 里当提示却不在提交前拦，用户白填一遍，最后拿到一条后端错误码文案。
 * 同弹窗里 `answer` 的 8000 上限是有 `maxLength` 硬拦的——同一表单两种待遇。
 *
 * ## 判据口径（与后端逐字对齐，不额外收紧）
 *
 *   · 只对 `sop_amended` 生效（`answered` 不要求修订内容，后端也不要求）；
 *   · 「至少其一」按**去空白后非空**判定：后端 `if (!x)` 判的是空串，纯空白串
 *     在后端算「有内容」但会让 `validateFrontMatter` 在严格模式下抛另一条错
 *     ——前端按 trim 判定是**更早、更可操作**的拦截，且不会拒绝任何后端本会
 *     接受的合法修订（非空白的修订内容 trim 后仍非空）。
 *   · 载荷组装与 `SopsPage` 原有 `...(cond ? {k} : {})` 形态逐字一致：空字段不出现，
 *     不发 `undefined`/空串（后端 `@IsOptional()` 下空串会被当成「提供了修订」）。
 */

export type ReplyResolution = 'answered' | 'sop_amended';

export interface ReplyDraft {
  resolution: ReplyResolution;
  answer: string;
  amendedYaml: string;
  amendedBody: string;
}

/** `sopsApi.replyClarification` 的第三参形状（与 api/sops.ts 同源）。 */
export interface ReplyPayload {
  resolution: ReplyResolution;
  answer: string;
  amendedFrontMatterYaml?: string;
  amendedBodyMarkdown?: string;
}

export type ReplyPlan =
  | { ok: true; payload: ReplyPayload }
  | { ok: false; error: 'amendmentMissing' };

/**
 * 把弹窗草稿变成提交载荷，或在**必然被后端拒绝**时给出前置判据。
 *
 * `answer` 原样透传（后端只做 `@IsString()` + `@MaxLength(8000)`，长度由输入框
 * `maxLength` 硬拦，这里不重复判——重复判会让粘贴路径与输入路径两种待遇）。
 */
export function planClarificationReply(draft: ReplyDraft): ReplyPlan {
  if (draft.resolution === 'sop_amended') {
    const yaml = draft.amendedYaml.trim();
    const body = draft.amendedBody.trim();
    if (!yaml && !body) return { ok: false, error: 'amendmentMissing' };
    return {
      ok: true,
      payload: {
        resolution: 'sop_amended',
        answer: draft.answer,
        ...(draft.amendedYaml ? { amendedFrontMatterYaml: draft.amendedYaml } : {}),
        ...(draft.amendedBody ? { amendedBodyMarkdown: draft.amendedBody } : {}),
      },
    };
  }
  return { ok: true, payload: { resolution: 'answered', answer: draft.answer } };
}
