// i18n 分组词条（zh）——单元 `kbRetrieval`。
// 知识库检索问答引用溯源页面文案；flat dotted keys，键集合与 kbRetrieval.en.ts 保持一致。

export default {
  'kbRetrieval.title': '知识库检索问答',
  'kbRetrieval.description':
    '基于可见知识文档检索并生成带编号引用的回答；命中片段可展开原文锚点，无命中不编造。',
  'kbRetrieval.queryLabel': '提问',
  'kbRetrieval.queryPlaceholder': '输入问题或关键词，例如「报销流程」或「refund policy」',
  'kbRetrieval.queryRequired': '请输入问题或关键词',
  'kbRetrieval.limitLabel': '引用上限',
  'kbRetrieval.docIdsLabel': '限定文档 ID（可选）',
  'kbRetrieval.docIdsPlaceholder': '多个 UUID 用逗号分隔，留空检索全部可见文档',
  'kbRetrieval.docIdsInvalid': '文档 ID 需为合法 UUID，多个用逗号分隔',
  'kbRetrieval.submit': '检索问答',
  'kbRetrieval.searching': '正在检索…',
  'kbRetrieval.queryFailed': '检索失败，请稍后重试',
  'kbRetrieval.rebuildTitle': '重建文档分块',
  'kbRetrieval.rebuildDocIdPlaceholder': '输入文档 ID（UUID，限本人文档或管理员）',
  'kbRetrieval.rebuildSubmit': '重建分块',
  'kbRetrieval.rebuildDocIdInvalid': '请输入有效的文档 UUID',
  'kbRetrieval.rebuildSuccess': '已重建 {{count}} 个分块',
  'kbRetrieval.rebuildFailed': '重建分块失败',
  'kbRetrieval.initialEmptyTitle': '输入问题开始检索',
  'kbRetrieval.initialEmptyDesc':
    '结果附带 [1] [2] 编号引用卡片（标题、匹配片段、段落号），点击编号可跳转并展开原文锚点。',
  'kbRetrieval.noHitTitle': '未找到可引用的知识内容',
  'kbRetrieval.noHitDesc': '当前可见文档中没有命中该问题，建议先重建目标文档分块或换用关键词重试。',
  'kbRetrieval.answerTitle': '溯源回答',
  'kbRetrieval.groundedYes': '有据可引',
  'kbRetrieval.citationsTitle': '引用来源（{{count}}）',
  'kbRetrieval.paragraphTag': '段落 p{{ordinal}}',
  'kbRetrieval.scoreLabel': '命中评分 {{score}}',
  'kbRetrieval.expandOriginal': '展开原文锚点',
  'kbRetrieval.collapseOriginal': '收起原文锚点',
  'kbRetrieval.anchorLoading': '正在加载原文…',
  'kbRetrieval.anchorLoadFailed': '原文加载失败，暂显示分块片段',
  'kbRetrieval.anchorHint': '高亮区间为原文 [{{start}}, {{end}})',
} as const;
