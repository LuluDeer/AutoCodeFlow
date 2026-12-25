// i18n 分组词条（en）——单元 `kbRetrieval`。
// Knowledge retrieval Q&A with citation traceability; keys mirror kbRetrieval.zh.ts.

export default {
  'kbRetrieval.title': 'Knowledge Q&A',
  'kbRetrieval.description':
    'Search visible knowledge docs and get answers backed by numbered citations. Expand source anchors or get an honest no-hit notice.',
  'kbRetrieval.queryLabel': 'Question',
  'kbRetrieval.queryPlaceholder': 'Ask a question or enter keywords, e.g. "refund policy"',
  'kbRetrieval.queryRequired': 'Please enter a question or keyword',
  'kbRetrieval.limitLabel': 'Max citations',
  'kbRetrieval.docIdsLabel': 'Document IDs (optional)',
  'kbRetrieval.docIdsPlaceholder': 'Comma-separated UUIDs; leave empty to search all visible docs',
  'kbRetrieval.docIdsInvalid': 'Document IDs must be valid UUIDs separated by commas',
  'kbRetrieval.submit': 'Ask',
  'kbRetrieval.searching': 'Searching…',
  'kbRetrieval.queryFailed': 'Search failed. Please try again later.',
  'kbRetrieval.rebuildTitle': 'Rebuild document chunks',
  'kbRetrieval.rebuildDocIdPlaceholder': 'Document UUID (own docs or admin only)',
  'kbRetrieval.rebuildSubmit': 'Rebuild chunks',
  'kbRetrieval.rebuildDocIdInvalid': 'Please enter a valid document UUID',
  'kbRetrieval.rebuildSuccess': 'Rebuilt {{count}} chunks',
  'kbRetrieval.rebuildFailed': 'Failed to rebuild chunks',
  'kbRetrieval.initialEmptyTitle': 'Ask a question to start',
  'kbRetrieval.initialEmptyDesc':
    'Results include [1] [2] citation cards (title, snippet, paragraph number). Click a number to jump to its card and expand the source anchor.',
  'kbRetrieval.noHitTitle': 'No citable knowledge content found',
  'kbRetrieval.noHitDesc':
    'No visible document matched your question. Rebuild the target document chunks or try different keywords.',
  'kbRetrieval.answerTitle': 'Cited answer',
  'kbRetrieval.groundedYes': 'Grounded',
  'kbRetrieval.citationsTitle': 'Sources ({{count}})',
  'kbRetrieval.paragraphTag': 'Paragraph p{{ordinal}}',
  'kbRetrieval.scoreLabel': 'Score {{score}}',
  'kbRetrieval.expandOriginal': 'Expand source anchor',
  'kbRetrieval.collapseOriginal': 'Collapse source',
  'kbRetrieval.anchorLoading': 'Loading source text…',
  'kbRetrieval.anchorLoadFailed': 'Failed to load full text; showing chunk snippet',
  'kbRetrieval.anchorHint': 'Highlighted range [{{start}}, {{end}}) in source',
} as const;
