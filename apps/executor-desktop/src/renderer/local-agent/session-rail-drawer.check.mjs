import assert from 'node:assert/strict';

/** 复用工作台自检的 SessionRail 真组件树，搜索后的 sessions 已由 controller 筛选。 */
export function checkSessionRailDrawer({ renderRail, walk, sessions }) {
  const selected = [];
  const filters = [];
  const onSelect = (id) => selected.push(id);
  const onStatusFilterChange = (status) => filters.push(status);
  const search = { query: '已完成', sessions: [sessions[2]], selectedId: 's2', onSelect };
  const successChip = (tree) => walk(tree).find((node) => node.props['data-testid'] === 'wb-status-filter-succeeded');

  const drawer = renderRail({ ...search, drawerOpen: true, onStatusFilterChange });
  assert.deepEqual(selected, [], '输入时原会话即使被筛掉也不切换');
  successChip(drawer).props.onClick();
  assert.deepEqual(filters, ['succeeded'], '抽屉内状态筛选仍生效');
  assert.deepEqual(selected, [], '筛选点击不得直接选行');
  const filtered = { ...search, drawerOpen: true, statusFilter: 'succeeded' };
  renderRail(filtered);
  assert.deepEqual(selected, [], '状态筛选后的 effect 不自动选中');
  renderRail({ ...filtered, drawerOpen: false, panelAriaHidden: true, panelInert: true });
  assert.deepEqual(selected, [], '关闭抽屉后不补选');
  const row = walk(renderRail(filtered)).find((node) => typeof node.props?.className === 'string' && node.props.className.includes('wb-session-main'));
  assert.equal(row.props.tabIndex, 0, '过滤后第一行可用键盘到达');
  assert.equal(row.props['aria-current'], undefined, '可聚焦不等于已选中');
  row.props.onClick();
  assert.deepEqual(selected, ['s3'], '显式选择后才切换会话');

  selected.length = 0;
  renderRail({ ...search, sessions: [] });
  successChip(renderRail({ ...search, selectedId: null })).props.onClick();
  assert.deepEqual(selected, [], '常驻栏零命中或手动新建时不抢选');
  renderRail(search);
  assert.deepEqual(selected, ['s3'], '常驻栏搜索仍联动主区');
  successChip(renderRail({ onSelect })).props.onClick();
  assert.deepEqual(selected, ['s3', 's3'], '常驻栏点击状态筛选仍联动主区');

  const originalDocument = globalThis.document;
  globalThis.document = new EventTarget();
  try {
    let closes = 0;
    const panel = renderRail({ drawerOpen: true, onClose: () => { closes += 1; } });
    for (const target of ['panel', 'document']) {
      const before = closes;
      function escape(properties = {}, handled = false) {
        const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }, properties);
        if (handled) event.preventDefault();
        if (target === 'panel') {
          event.nativeEvent = event;
          panel.props.onKeyDown(event);
        } else {
          document.dispatchEvent(event);
        }
        return event.defaultPrevented;
      }
      assert.equal(escape({ isComposing: true }), false, '输入法组合期间保留 Escape');
      assert.equal(escape({ keyCode: 229 }), false, '兼容合成键码 229');
      escape({}, true);
      assert.equal(closes, before, '组合或已处理的 Escape 不关闭抽屉');
      assert.equal(escape(), true, '普通 Escape 由抽屉处理');
      assert.equal(closes, before + 1, '一次 Escape 只关闭一次');
    }
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
  console.log('会话抽屉自检通过：搜索、状态筛选、显式选择、常驻栏联动、输入法 Escape');
}
