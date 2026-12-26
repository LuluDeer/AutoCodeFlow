// i18n 分组词条（zh）——单元 `knowledgeBase`。
// 新增词条请直接写进本单元文件（勿再写回 zh.ts/en.ts）。键集合与 en 保持一致。

export default {
  'knowledgeBase.title': '团队知识库',
  'knowledgeBase.description':
    '人工维护的业务规则、操作手册与制度文档，区别于 SOP 流程、任务产物与个人记忆。',
  'knowledgeBase.refresh': '刷新',
  'knowledgeBase.createBtn': '新建文档',
  'knowledgeBase.loadFailed': '知识库加载失败',
  'knowledgeBase.empty': '暂无文档',
  'knowledgeBase.folderTitle': '目录',
  'knowledgeBase.folderAll': '全部文档',
  'knowledgeBase.keywordPlaceholder': '搜索标题或正文',
  'knowledgeBase.tagPlaceholder': '按标签筛选',
  'knowledgeBase.visibilityPlaceholder': '按可见范围筛选',
  'knowledgeBase.total': '共 {{n}} 篇',
  'knowledgeBase.list.meta': 'v{{version}} · 更新于 {{updatedAt}}',

  'knowledgeBase.detail.title': '文档详情',
  'knowledgeBase.detail.meta': 'v{{version}} · 更新于 {{updatedAt}}',
  'knowledgeBase.detail.edit': '编辑',
  'knowledgeBase.detail.archive': '归档',
  'knowledgeBase.detail.history': '历史版本',
  'knowledgeBase.detail.contentHeading': '正文',

  'knowledgeBase.visibility.private': '私有',
  'knowledgeBase.visibility.project': '项目',
  'knowledgeBase.visibility.authenticated': '全员可见',

  'knowledgeBase.sensitivity.public': '公开',
  'knowledgeBase.sensitivity.internal': '内部',
  'knowledgeBase.sensitivity.confidential': '机密（禁止外部分享）',
  'knowledgeBase.sensitivity.unmarked': '未标注（按内部处理）',

  'knowledgeBase.form.createTitle': '新建知识文档',
  'knowledgeBase.form.editTitle': '编辑知识文档',
  'knowledgeBase.form.title': '标题',
  'knowledgeBase.form.titleRequired': '标题不能为空',
  'knowledgeBase.form.titlePlaceholder': '输入文档标题',
  'knowledgeBase.form.folder': '目录',
  'knowledgeBase.form.folderPlaceholder': '如：人事/考勤',
  'knowledgeBase.form.tags': '标签',
  'knowledgeBase.form.tagsPlaceholder': '输入后回车添加标签',
  'knowledgeBase.form.visibility': '可见范围',
  'knowledgeBase.form.project': '所属项目',
  'knowledgeBase.form.projectRequired': '项目可见的文档必须选择所属项目',
  'knowledgeBase.form.projectPlaceholder': '选择项目',
  'knowledgeBase.form.acl': '额外授权用户',
  'knowledgeBase.form.aclHelp':
    '私有文档额外可见的用户 id，逗号分隔（仅私有 / 编辑生效）',
  'knowledgeBase.form.aclPlaceholder': '如：11, 22',
  'knowledgeBase.form.content': '正文',
  'knowledgeBase.form.contentRequired': '正文不能为空',
  'knowledgeBase.form.contentPlaceholder':
    '输入业务规则、操作手册或制度说明（支持 Markdown 纯文本）',
  'knowledgeBase.form.create': '创建',
  'knowledgeBase.form.save': '保存',
  'knowledgeBase.form.cancel': '取消',
  'knowledgeBase.form.submitFailed': '保存失败',

  'knowledgeBase.archive.confirmTitle': '确认归档该文档？',
  'knowledgeBase.archive.confirmDesc':
    '归档后不再出现在默认列表，可由属主或管理员从历史恢复口径另行处理；历史版本保留不变。',
  'knowledgeBase.archive.okBtn': '归档',
  'knowledgeBase.archive.failed': '归档失败',

  'knowledgeBase.history.title': '历史版本 · {{title}}',
  'knowledgeBase.history.empty': '暂无历史版本',
  'knowledgeBase.history.loadFailed': '历史版本加载失败',
  'knowledgeBase.history.restoreBtn': '恢复到 v{{version}}',
  'knowledgeBase.history.restoreOk': '已恢复到 v{{version}}（生成新快照）',
  'knowledgeBase.history.restoreFailed': '恢复失败',

  'knowledgeBase.export.button': '导出',
  'knowledgeBase.export.md': 'Markdown',
  'knowledgeBase.export.json': 'JSON',
  'knowledgeBase.export.failed': '导出失败',
};
