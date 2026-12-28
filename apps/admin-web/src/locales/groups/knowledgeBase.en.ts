// i18n 分组词条（en）——单元 `knowledgeBase`。
// 新增词条请直接写进本单元文件（勿再写回 zh.ts/en.ts）。键集合与 zh 保持一致。

export default {
  'knowledgeBase.title': 'Knowledge Base',
  'knowledgeBase.description':
    'Manually maintained business rules, manuals and policy docs — distinct from SOP flows, task artifacts and personal notes.',
  'knowledgeBase.refresh': 'Refresh',
  'knowledgeBase.createBtn': 'New Doc',
  'knowledgeBase.loadFailed': 'Failed to load the knowledge base',
  'knowledgeBase.empty': 'No docs yet',
  'knowledgeBase.folderTitle': 'Folders',
  'knowledgeBase.folderAll': 'All docs',
  'knowledgeBase.keywordPlaceholder': 'Search title or content',
  'knowledgeBase.tagPlaceholder': 'Filter by tag',
  'knowledgeBase.visibilityPlaceholder': 'Filter by visibility',
  'knowledgeBase.total': '{{n}} docs in total',
  'knowledgeBase.list.meta': 'v{{version}} · updated {{updatedAt}}',

  'knowledgeBase.detail.title': 'Doc Detail',
  'knowledgeBase.detail.meta': 'v{{version}} · updated {{updatedAt}}',
  'knowledgeBase.detail.edit': 'Edit',
  'knowledgeBase.detail.archive': 'Archive',
  'knowledgeBase.detail.history': 'History',
  'knowledgeBase.detail.contentHeading': 'Content',

  'knowledgeBase.visibility.private': 'Private',
  'knowledgeBase.visibility.project': 'Project',
  'knowledgeBase.visibility.authenticated': 'Everyone',

  'knowledgeBase.sensitivity.public': 'Public',
  'knowledgeBase.sensitivity.internal': 'Internal',
  'knowledgeBase.sensitivity.confidential': 'Confidential (no external sharing)',
  'knowledgeBase.sensitivity.unmarked': 'Unmarked (treated as internal)',

  'knowledgeBase.form.createTitle': 'New Knowledge Doc',
  'knowledgeBase.form.editTitle': 'Edit Knowledge Doc',
  'knowledgeBase.form.title': 'Title',
  'knowledgeBase.form.titleRequired': 'Title is required',
  'knowledgeBase.form.titlePlaceholder': 'Enter the doc title',
  'knowledgeBase.form.folder': 'Folder',
  'knowledgeBase.form.folderPlaceholder': 'e.g. HR / Attendance',
  'knowledgeBase.form.tags': 'Tags',
  'knowledgeBase.form.tagsPlaceholder': 'Press Enter to add a tag',
  'knowledgeBase.form.visibility': 'Visibility',
  'knowledgeBase.form.project': 'Project',
  'knowledgeBase.form.projectRequired':
    'A project-visible doc must belong to a project',
  'knowledgeBase.form.projectPlaceholder': 'Select a project',
  'knowledgeBase.form.acl': 'Extra authorized users',
  'knowledgeBase.form.aclHelp':
    'User IDs additionally allowed to read the private doc, comma-separated',
  'knowledgeBase.form.aclPlaceholder': 'e.g. 11, 22',
  'knowledgeBase.form.content': 'Content',
  'knowledgeBase.form.contentRequired': 'Content is required',
  'knowledgeBase.form.contentPlaceholder':
    'Business rules, manuals or policy notes (Markdown plain text supported)',
  'knowledgeBase.form.create': 'Create',
  'knowledgeBase.form.save': 'Save',
  'knowledgeBase.form.cancel': 'Cancel',
  'knowledgeBase.form.submitFailed': 'Save failed',

  'knowledgeBase.archive.confirmTitle': 'Archive this doc?',
  'knowledgeBase.archive.confirmDesc':
    'Archived docs leave the default list. History versions are kept unchanged.',
  'knowledgeBase.archive.okBtn': 'Archive',
  'knowledgeBase.archive.failed': 'Archive failed',

  'knowledgeBase.history.title': 'History · {{title}}',
  'knowledgeBase.history.empty': 'No history versions',
  'knowledgeBase.history.loadFailed': 'Failed to load history versions',
  'knowledgeBase.history.restoreBtn': 'Restore to v{{version}}',
  'knowledgeBase.history.restoreOk':
    'Restored to v{{version}} (new snapshot created)',
  'knowledgeBase.history.restoreFailed': 'Restore failed',

  'knowledgeBase.export.button': 'Export',
  'knowledgeBase.export.md': 'Markdown',
  'knowledgeBase.export.json': 'JSON',
  'knowledgeBase.export.failed': 'Export failed',
};
