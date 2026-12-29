import assert from 'node:assert/strict';

/**
 * E1 审批快捷键自检（参照 R10 AskUserQuestionComposer 选项键映射）：
 *  - Y / Enter：允许（grant），带当前 scope；
 *  - N：进入拒绝两段确认（不直接提交）；再按 N 不重复提交；Esc 取消两段确认；
 *  - 焦点在 INPUT/SELECT/TEXTAREA 或输入法组合期间，快捷键不介入；
 *  - 既有「拒绝两段确认 + Esc 归还焦点」契约不降级。
 *
 * 由宿主 harness 注入：renderApproval(props) 渲染审批卡并返回最小替身树；
 * walk(node) 展开树节点。
 */
export function checkApprovalShortcuts({ renderApproval, walk }) {
  const baseItem = {
    key: 'ap-1',
    title: '执行本地脚本',
    detail: '会写入 report.md',
    tool: 'local.trialRun',
    status: 'pending',
    createdAt: '2026-11-30T00:00:00.000Z',
    optionIds: ['grant_once', 'grant_session', 'grant_workspace', 'deny'],
  };

  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  }

  function keyEvent(key, targetTag = 'ARTICLE', native = {}) {
    return {
      key,
      target: { tagName: targetTag },
      nativeEvent: { isComposing: false, keyCode: 0, ...native },
      preventDefault() {},
      stopPropagation() {},
    };
  }

  function denyButton(tree) {
    return walk(tree).find((n) => typeof n.props?.className === 'string' && n.props.className.includes('wb-approval-deny-btn'));
  }

  // ① Y 允许：一次 onDecide = grant，scope=once。
  {
    const decided = [];
    const tree = renderApproval({ item: baseItem, actingKey: null, onDecide: (...args) => decided.push(args) });
    const article = tree;
    article.props.onKeyDown(keyEvent('y'));
    assert.deepEqual(decided, [['ap-1', 'grant', { scope: 'once' }]], 'Y 应提交 grant 且带 scope=once');
  }

  // ② Enter 同样允许。
  {
    const decided = [];
    const tree = renderApproval({ item: baseItem, actingKey: null, onDecide: (...args) => decided.push(args) });
    tree.props.onKeyDown(keyEvent('Enter'));
    assert.deepEqual(decided, [['ap-1', 'grant', { scope: 'once' }]], 'Enter 应提交 grant');
  }

  // ③ N 进入拒绝两段确认：不直接提交；再按 N 不重复提交；Esc 取消且不提交。
  {
    const decided = [];
    const tree = renderApproval({ item: baseItem, actingKey: null, onDecide: (...args) => decided.push(args) });
    assert.ok(denyButton(tree), '缺拒绝按钮');
    tree.props.onKeyDown(keyEvent('n'));
    assert.equal(decided.length, 0, 'N 只进入两段确认，不直接拒绝');
    tree.props.onKeyDown(keyEvent('n'));
    assert.equal(decided.length, 0, '两段确认态再按 N 不重复提交');
    tree.props.onKeyDown(keyEvent('Escape'));
    assert.equal(decided.length, 0, 'Esc 取消两段确认，不提交拒绝');
  }

  // ④ 焦点在 SELECT / INPUT 时，Y/N/Enter 不介入（避免抢控件内输入）。
  {
    for (const tag of ['SELECT', 'INPUT']) {
      const decided = [];
      const tree = renderApproval({ item: baseItem, actingKey: null, onDecide: (...args) => decided.push(args) });
      tree.props.onKeyDown(keyEvent('y', tag));
      tree.props.onKeyDown(keyEvent('n', tag));
      tree.props.onKeyDown(keyEvent('Enter', tag));
      assert.equal(decided.length, 0, `焦点在 ${tag} 时快捷键不介入`);
    }
  }

  // ⑤ 输入法组合期间（isComposing / keyCode 229）快捷键不介入。
  {
    const decided = [];
    const tree = renderApproval({ item: baseItem, actingKey: null, onDecide: (...args) => decided.push(args) });
    tree.props.onKeyDown(keyEvent('y', 'ARTICLE', { isComposing: true }));
    tree.props.onKeyDown(keyEvent('n', 'ARTICLE', { keyCode: 229 }));
    assert.equal(decided.length, 0, '输入法组合期间快捷键不介入');
  }

  console.log('审批快捷键自检通过：Y/Enter 允许、N 两段确认、Esc 取消、控件与输入法守卫');
}
