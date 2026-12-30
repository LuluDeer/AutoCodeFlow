/**
 * Real-Chromium self-test for scripts/ui-audit/probe.mjs.
 *
 * Verifies:
 * 1. Positive fixture set: all deliberate UI defects are detected with accurate metadata.
 * 2. Negative control page: clean layout + intentional truncation/scroll/modal/hidden elements
 *    yields 0 errors and 0 warnings.
 * 3. Diagnostic overlay: mounts with boxes/peers/guides/grid/legend and removes cleanly.
 * 4. Dark + scrollSweep fixture set: dark-mode-light-leak / sticky-collision positives,
 *    plus a dark negative control (isolation zones, modal root, gradients, opaque sticky
 *    headers, transparent thead with opaque th, no-drag drag regions) that must be 0/0/0.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  runGeometryProbe,
  renderDiagnosticOverlay,
  removeDiagnosticOverlay,
} from './probe.mjs';

const root = resolve(import.meta.dirname, '../..');
const { chromium } = createRequire(join(root, 'apps/admin-web/package.json'))('@playwright/test');

const POSITIVE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #111827;
    background: #ffffff;
  }
  .grid {
    display: grid;
    grid-template-columns: 560px 560px;
    gap: 16px;
    align-items: start;
  }
  .card {
    border: 1px solid #e5e7eb;
    border-radius: 8px;
    padding: 12px;
    background: #ffffff;
  }
  button {
    font: inherit;
    border: 1px solid #9ca3af;
    border-radius: 6px;
    background: #f3f4f6;
    color: #111827;
    cursor: pointer;
  }
</style>
</head>
<body>
<main id="main-content">
  <!-- 17. heading-scale-drift: multiple h1 + drifting h2 sizes -->
  <h1 style="margin:0 0 8px;font-size:24px;line-height:1.3">Positive Fixture Harness</h1>
  <h1 style="margin:0 0 8px;font-size:18px;line-height:1.3">Duplicate Smaller Heading</h1>

  <!-- 1. doc-overflow + region-overflow + viewport-spill -->
  <div id="bug-doc-overflow" style="width:1460px;height:24px;background:#fee2e2;color:#7f1d1d;padding:2px 8px;margin-bottom:12px">
    Document overflow banner pushing width beyond viewport
  </div>

  <div class="grid">
    <div class="card" style="display:flex;flex-direction:column;gap:16px">
      <!-- 2. content-cut -->
      <div id="bug-content-cut" style="width:240px;height:28px;overflow:hidden;border:1px solid #d1d5db;padding:4px">
        <div style="height:80px;line-height:20px">Tall child content sliced vertically by overflow hidden</div>
      </div>

      <!-- 3. clipped-text -->
      <div id="bug-clipped-text" style="width:88px;overflow:hidden;white-space:nowrap;border:1px solid #d1d5db">
        THIS_TEXT_IS_CLIPPED_WITHOUT_ELLIPSIS
      </div>

      <!-- 4. text-bleed -->
      <div id="bug-text-bleed" style="width:72px;overflow:visible;white-space:nowrap;border:1px solid #d1d5db">
        UNBROKEN_SUPER_LONG_TEXT_BLEEDING_RIGHT
      </div>

     <!-- 5. unexpected-wrap -->
     <div>
       <button id="bug-unexpected-wrap" style="width:68px;padding:4px 6px;font-size:13px;line-height:1.35">
         Save Changes Now
       </button>
     </div>

      <!-- 5b. unexpected-wrap（卡片样式但只有单个文本容器：仍须命中，防 heuristic 放水） -->
      <div>
        <button id="bug-unexpected-wrap-cardlike" style="width:96px;height:64px;padding:6px;display:flex;align-items:center;white-space:normal">
          <span style="display:block">Save Changes Now</span>
        </button>
      </div>

      <!-- 6. line-collision -->
      <div id="bug-line-collision" style="width:150px;font-size:16px;line-height:0.5;padding:6px 0">
        First colliding text line wraps right onto the second colliding text line
      </div>

      <!-- 7. occluded-control -->
      <div style="position:relative;width:160px;height:40px">
        <button id="bug-occluded-btn" style="width:136px;height:32px;padding:0 12px">Covered Button</button>
        <div id="bug-occluder" style="position:absolute;left:0;top:0;width:144px;height:36px;z-index:5;background:rgba(239,68,68,0.22);color:#7f1d1d">
          Blocker
        </div>
      </div>
    </div>

    <div class="card" style="display:flex;flex-direction:column;gap:16px">
      <!-- 8. text-overlap -->
      <div style="width:280px">
        <div id="bug-text-ov-1" style="line-height:20px">First paragraph colliding directly</div>
        <div id="bug-text-ov-2" style="line-height:20px;margin-top:-14px">Second paragraph overlapping text</div>
      </div>

      <!-- 9. control-overlap -->
      <div style="display:flex;align-items:center">
        <button id="bug-ctrl-ov-1" style="width:96px;height:32px">Primary</button>
        <button id="bug-ctrl-ov-2" style="width:96px;height:32px;margin-left:-36px">Secondary</button>
      </div>

      <!-- 10a. near-misalign (vertical stack) -->
      <div id="bug-vstack" style="width:240px;display:flex;flex-direction:column;gap:8px">
        <div style="height:24px">Row alpha aligned</div>
        <div id="bug-misalign-v" style="height:24px;margin-left:4px">Row beta shifted 4px</div>
        <div style="height:24px">Row gamma aligned</div>
        <div style="height:24px">Row delta aligned</div>
      </div>

      <!-- 10b. near-misalign (horizontal toolbar) -->
      <div id="bug-hbar" style="display:flex;align-items:center;gap:8px;height:40px">
        <button style="height:28px;padding:0 10px">One</button>
        <button id="bug-misalign-h" style="height:28px;padding:0 10px;position:relative;top:4px">Two</button>
        <button style="height:28px;padding:0 10px">Three</button>
        <button style="height:28px;padding:0 10px">Four</button>
      </div>

      <!-- 10e. near-misalign: grid align-items:flex-end（Chromium 计算值 flow-end）下，被 margin 抬起的格子仍须命中 -->
      <div id="bug-misalign-grid-flow-end" style="display:grid;grid-template-columns:repeat(4,96px);align-items:flex-end;gap:8px">
        <div style="height:24px">Cell A</div>
        <div id="bug-misalign-grid-offset" style="height:24px;margin-bottom:6px">Cell B</div>
        <div style="height:24px">Cell C</div>
        <div style="height:24px">Cell D</div>
      </div>

      <!-- 11. flex-squeeze -->
      <div id="bug-flex-squeeze" style="display:flex;flex-wrap:nowrap;width:100px;gap:4px">
        <div style="flex:none;width:72px">AlphaBox</div>
        <div style="flex:none;width:72px">BetaBox</div>
      </div>

      <!-- 11b. flex-squeeze (child-level): 可收缩子项被挤到 18px 以下仍须命中 -->
      <div id="bug-flex-squeeze-child-row" style="display:flex;flex-wrap:nowrap;width:120px">
        <span id="bug-flex-squeeze-child" style="flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap">ShrinkableLabel</span>
        <span style="flex:0 0 112px">FixedBlock</span>
      </div>

      <!-- 12. tiny-target + low-contrast + tiny-text + gap-irregular -->
      <div style="display:flex;align-items:center;gap:16px">
        <button id="bug-tiny-target" style="width:16px;height:16px;padding:0;font-size:11px;line-height:1">x</button>
        <div id="bug-low-contrast" style="background:#ffffff;color:#d4d4d4;font-size:14px">
          Low contrast faint gray label
        </div>
        <div id="bug-low-contrast-op" style="background:#ffffff;color:#9ca3af;opacity:0.75;font-size:14px">
          Semi-transparent low contrast
        </div>
        <span id="bug-tiny-text" style="font-size:9px;color:#111827">Microscopic footnote</span>
      </div>

      <!-- 15b. standalone tiny input inside multi-button approval row (must NOT adopt row wrapper) -->
      <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #d1d5db;border-radius:6px;background:#f8fafc">
        <input id="bug-tiny-input" type="text" value="reason" style="height:18px;width:140px;font-size:12px;padding:0 4px;border:1px solid #cbd5e1" />
        <button type="button" style="width:60px;height:28px;padding:0 8px">Reject</button>
        <button type="button" style="width:76px;height:28px;padding:0 8px">Approve</button>
      </div>

      <!-- 19. sticky-column-crowding (240px sticky td inside 350px overflow-x:auto table) -->
      <div id="bug-sticky-wrap" style="width:350px;overflow-x:auto;border:1px solid #d1d5db">
        <table style="width:680px;border-collapse:collapse;table-layout:fixed">
          <tbody>
            <tr>
              <td style="width:220px;padding:6px">Task execution identifier alpha</td>
              <td style="width:220px;padding:6px">Workspace build status running</td>
              <td id="bug-sticky-crowd" style="width:240px;position:sticky;right:0;background:#ffffff;padding:6px;border-left:1px solid #e5e7eb">
                Actions Column Wide
              </td>
            </tr>
            <tr>
              <td style="width:220px;padding:6px">Task execution identifier beta</td>
              <td style="width:220px;padding:6px">Workspace build status queued</td>
              <td style="width:240px;position:sticky;right:0;background:#ffffff;padding:6px;border-left:1px solid #e5e7eb">
                Actions Row Two
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div id="bug-gap-list" style="width:240px;display:flex;flex-direction:column">
        <div style="height:20px;margin-bottom:8px">Gap row 1</div>
        <div style="height:20px;margin-bottom:8px">Gap row 2</div>
        <div style="height:20px;margin-bottom:13px">Gap row 3</div>
        <div id="bug-gap-outlier" style="height:20px">Gap row 4</div>
      </div>

      <!-- 20. attached-badge-drift: inverted DOM nesting on adjacent 32px header icon buttons -->
      <div style="display:flex;align-items:center;gap:16px;padding-top:8px">
        <!-- Button A: Badge wrapper outside <button> (drifted up & right, detached from 16px svg) -->
        <span style="position:relative;display:inline-flex">
          <button type="button" aria-label="Mail" style="width:32px;height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center">
            <svg width="16" height="16" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" fill="none" stroke="#111827" stroke-width="1.5"/></svg>
          </button>
          <sup id="bug-badge-drifted" style="position:absolute;top:4px;right:4px;transform:translate(50%,-50%);min-width:16px;height:16px;padding:0 4px;border-radius:9999px;background:#ef4444;color:#ffffff;font-size:11px;line-height:16px;text-align:center">4</sup>
        </span>
        <!-- Button B: Badge wrapper tightly around <svg> inside <button> (anchored cleanly at svg corner) -->
        <button type="button" aria-label="Notifications" style="width:32px;height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center">
          <span style="position:relative;display:inline-flex">
            <svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="#111827" stroke-width="1.5"/></svg>
            <sup id="bug-badge-anchored" style="position:absolute;top:0;right:0;transform:translate(50%,-50%);min-width:16px;height:16px;padding:0 4px;border-radius:9999px;background:#ef4444;color:#ffffff;font-size:11px;line-height:16px;text-align:center">3</sup>
          </span>
        </button>
        <!-- Isolated 44px mobile icon button wrapped inside badge (tests Invariant B detached icon badge) -->
        <span style="position:relative;display:inline-flex;margin-left:24px">
          <button type="button" aria-label="Mobile Inbox" style="width:44px;height:44px;padding:0;display:inline-flex;align-items:center;justify-content:center">
            <svg width="16" height="16" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" fill="none" stroke="#111827" stroke-width="1.5"/></svg>
          </button>
          <sup id="bug-badge-detached" style="position:absolute;top:0;right:0;transform:translate(50%,-50%);min-width:16px;height:16px;padding:0 4px;border-radius:9999px;background:#ef4444;color:#ffffff;font-size:11px;line-height:16px;text-align:center">7</sup>
        </span>
      </div>
    </div>
  </div>

  <section style="width:720px;margin-top:16px;display:flex;flex-direction:column;gap:16px">
    <!-- 12b. tiny-target: a REAL visible 20x20 icon button must still be flagged -->
    <button id="bug-tiny-icon-20" type="button" aria-label="More actions" style="width:20px;height:20px;padding:0;display:inline-flex;align-items:center;justify-content:center">
      <svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5" fill="none" stroke="#111827" stroke-width="1.5"/></svg>
    </button>

    <!-- 12c. tiny-target: composite control whose OUTER select is genuinely only 20px tall -->
    <div class="ant-select" id="bug-tiny-composite-20" style="position:relative;width:200px;height:20px;border:1px solid #9ca3af;border-radius:4px;background:#ffffff">
      <div class="ant-select-content" style="display:flex;align-items:center;height:100%">
        <input class="ant-select-input" aria-label="Status filter" type="text" style="width:4px;height:16px;border:0;padding:0;background:transparent" />
      </div>
    </div>

    <!-- 10c. near-misalign: partial-width item pushed out by -8px must NOT be exempted -->
    <div id="bug-misalign-partial" style="width:240px;padding:12px 8px;display:flex;flex-direction:column;gap:8px;border:1px solid #d1d5db">
      <div id="bug-misalign-partial-item" style="height:24px;width:160px;margin-left:-8px;padding-left:8px;background:#fee2e2;color:#7f1d1d">
        Partial width shifted
      </div>
      <div style="height:24px">Aligned row alpha</div>
      <div style="height:24px">Aligned row beta</div>
      <div style="height:24px">Aligned row gamma</div>
    </div>

    <!-- 10d. near-misalign: single-side 8px inset must NOT be treated as centered -->
    <div id="bug-misalign-onesided" style="width:240px;display:flex;flex-direction:column;gap:8px;background:#f8fafc">
      <div id="bug-misalign-onesided-item" style="height:24px;width:232px;margin-left:8px;padding-left:8px;background:#fee2e2;color:#7f1d1d">
        One-side inset
      </div>
      <div style="height:24px">Aligned row alpha</div>
      <div style="height:24px">Aligned row beta</div>
      <div style="height:24px">Aligned row gamma</div>
    </div>

    <!-- 12d. compact marker with only 2px between 20x20 cells => 24px circles intersect, still warn -->
    <div data-audit-target="compact" style="display:flex;gap:2px;width:72px">
      <button id="bug-compact-fail-a" type="button" aria-label="Cell A" style="width:20px;height:20px;padding:0"></button>
      <button id="bug-compact-fail-b" type="button" aria-label="Cell B" style="width:20px;height:20px;padding:0"></button>
      <button id="bug-compact-fail-c" type="button" aria-label="Cell C" style="width:20px;height:20px;padding:0"></button>
    </div>

    <!-- 21. media-broken: complete=true, naturalWidth=0 -->
    <img id="bug-media-broken" src="data:image/png;base64,AAAA" width="120" height="60" alt="broken asset" />
    <!-- 22. media-distorted: natural 200x100 rendered 200x200 (object-fit default fill) -->
    <img id="bug-media-distorted-img" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='100'%3E%3Crect width='200' height='100' fill='%231d4ed8'/%3E%3C/svg%3E" style="width:200px;height:200px" alt="stretched asset" />
    <!-- 22. media-distorted: svg viewBox 200x100 rendered 100x100 -->
    <svg id="bug-media-distorted-svg" width="100" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#7c3aed" /></svg>

    <!-- 24. drag-region-hit: nearest explicit app-region for the button is drag (no no-drag fallback) -->
    <div style="-webkit-app-region:drag;width:320px;height:36px;display:flex;align-items:center;padding:0 8px;background:#e5e7eb">
      <button id="bug-drag-hit-btn" type="button" style="height:28px;padding:0 12px">Close window</button>
    </div>
  </section>
</main>
</body>
</html>`;

const NEGATIVE_CONTROL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px;
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #1f2937;
    background: #ffffff;
  }
  main {
    max-width: 1120px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  h1 { margin: 0; font-size: 24px; line-height: 1.3; color: #111827; }
  h2 { margin: 0 0 8px; font-size: 18px; line-height: 1.35; color: #111827; }
  p { margin: 0; }
  button {
    height: 32px;
    padding: 0 12px;
    font: 500 14px/1.4 inherit;
    border: 1px solid #d1d5db;
    border-radius: 6px;
    background: #f9fafb;
    color: #111827;
    cursor: pointer;
    white-space: nowrap;
  }
  .card {
    border: 1px solid #e5e7eb;
    border-radius: 8px;
    padding: 16px;
    background: #ffffff;
  }
  .ellipsis-label {
    width: 160px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .table-scroll {
    width: 100%;
    overflow-x: auto;
    border: 1px solid #e5e7eb;
    border-radius: 6px;
  }
  table {
    width: 1600px;
    border-collapse: collapse;
  }
  th, td {
    padding: 8px 12px;
    border-bottom: 1px solid #e5e7eb;
    text-align: left;
    white-space: nowrap;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .vstack {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .vstack-item {
    padding: 8px 12px;
    background: #f8fafc;
    border-radius: 6px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }
  .modal-box {
    width: 420px;
    padding: 24px;
    border-radius: 12px;
    background: #ffffff;
    box-shadow: 0 16px 40px rgba(15, 23, 42, 0.25);
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
</style>
</head>
<body>
<!-- Far-offscreen a11y skip link: MUST NOT trigger viewport-spill or tiny-target -->
<a href="#main-content" style="position:absolute;left:-9999px;top:0;color:#111827">Skip to content</a>

<main id="main-content">
  <h1>Clean Control Workspace</h1>

  <!-- 1. Intentional ellipsis truncation -->
  <section class="card">
    <h2>Truncated Label</h2>
    <div class="ellipsis-label" title="Very long intentional filename that truncates cleanly with ellipsis">
      Very long intentional filename that truncates cleanly with ellipsis
    </div>
  </section>

  <!-- 2. Intentional overflow-x: auto scrollable wide table with opaque sticky right column -->
  <section class="card">
    <h2>Scrollable Wide Table</h2>
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Run ID</th><th>Workspace</th><th>Executor</th><th>Branch</th>
            <th>Status</th><th>Duration</th><th>Started At</th><th>Finished At</th>
            <th style="position:sticky;right:0;width:140px;min-width:140px;background:#ffffff;border-left:1px solid #e5e7eb">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>run-2026-001</td><td>AutoCodeFlow</td><td>ex-3001</td><td>main</td>
            <td>Succeeded</td><td>12.4s</td><td>2026-12-27 10:00</td><td>2026-12-27 10:00</td>
            <td style="position:sticky;right:0;width:140px;min-width:140px;background:#ffffff;border-left:1px solid #e5e7eb">View Details</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- 4. Normal multi-line paragraph, aligned toolbar, aligned vertical list + negative-gutter row -->
  <section class="card">
    <h2>Toolbar &amp; Paragraph</h2>
    <p style="max-width:640px;margin-bottom:16px">
      This is a clean multi-line paragraph with comfortable line height and strong contrast against
      a white card surface. It includes an <a href="#details" style="color:#1d4ed8">inline documentation link</a>
      inside prose which must not trigger a tiny-target false positive.
    </p>
    <div class="toolbar" style="margin-bottom:16px">
      <button type="button">Overview</button>
      <button type="button">Activity</button>
      <button type="button">Settings</button>
      <button type="button">Deploy</button>
    </div>
    <div class="vstack">
      <div class="vstack-item">Aligned item 1</div>
      <div class="vstack-item">Aligned item 2</div>
      <div class="vstack-item">Aligned item 3</div>
      <div class="vstack-item">Aligned item 4</div>
      <!-- Negative-gutter row (margin-left: -8px + child padding-left: 8px) visually aligned with axis -->
      <div style="display:flex;margin-left:-8px;margin-right:-8px">
        <div style="flex:1;padding-left:8px;padding-right:8px">
          <div class="vstack-item">Negative gutter col A</div>
        </div>
        <div style="flex:1;padding-left:8px;padding-right:8px">
          <div class="vstack-item">Negative gutter col B</div>
        </div>
      </div>
    </div>
  </section>

  <!-- 4c. Wrapped input, wrapped tab, compact toggle switch -->
  <section class="card" style="display:flex;align-items:center;gap:24px">
    <div style="display:inline-flex;align-items:center;height:32px;padding:0 10px;border:1px solid #d1d5db;border-radius:6px;background:#ffffff">
      <input type="text" value="search query" aria-label="Search" style="border:0;height:18px;width:160px;padding:0;outline:none;background:transparent;font:inherit;color:#111827" />
    </div>
    <div role="tablist" style="display:flex;align-items:center;gap:8px">
      <div style="height:40px;padding:10px 12px;display:flex;align-items:center">
        <span role="tab" aria-selected="true" style="height:20px;line-height:20px">General</span>
      </div>
      <div style="height:40px;padding:10px 12px;display:flex;align-items:center">
        <span role="tab" aria-selected="false" style="height:20px;line-height:20px">Security</span>
      </div>
    </div>
    <button type="button" role="switch" aria-checked="true" aria-label="Auto sync" style="width:32px;height:18px;padding:0;border-radius:9999px;background:#1d4ed8;border:0"></button>
    <!-- Clean paired header icon buttons: both wrap <svg> identically so badges align at top & (dx=0, dy=0) -->
    <div style="display:flex;align-items:center;gap:12px">
      <button type="button" aria-label="Clean Mail" style="width:32px;height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center">
        <span style="position:relative;display:inline-flex">
          <svg width="16" height="16" viewBox="0 0 16 16"><rect x="1" y="3" width="14" height="10" fill="none" stroke="#111827" stroke-width="1.5"/></svg>
          <sup style="position:absolute;top:0;right:0;transform:translate(50%,-50%);min-width:16px;height:16px;padding:0 4px;border-radius:9999px;background:#b91c1c;color:#ffffff;font-size:11px;line-height:16px;text-align:center">4</sup>
        </span>
      </button>
      <button type="button" aria-label="Clean Bell" style="width:32px;height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center">
        <span style="position:relative;display:inline-flex">
          <svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="#111827" stroke-width="1.5"/></svg>
          <sup style="position:absolute;top:0;right:0;transform:translate(50%,-50%);min-width:16px;height:16px;padding:0 4px;border-radius:9999px;background:#b91c1c;color:#ffffff;font-size:11px;line-height:16px;text-align:center">3</sup>
        </span>
      </button>
    </div>
  </section>

  <!-- 4b. Modern CSS edge cases: oklch(), gradient bg, muted opacity, line-clamp, SVG ticks, card button -->
  <section class="card" style="display:flex;gap:16px;align-items:flex-start">
    <div style="flex:1;background:oklch(0.22 0.02 260);color:oklch(0.96 0.01 260);padding:12px;border-radius:8px">
      High contrast oklch dark card surface
    </div>
    <div style="flex:1;background:linear-gradient(135deg,#1d4ed8,#7c3aed);color:#ffffff;padding:12px;border-radius:8px">
      Gradient card skipped from solid-bg contrast hallucination
    </div>
    <div style="flex:1;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-height:20px;max-height:40px">
      Intentional two-line clamped card preview text that extends further into a third and fourth line cleanly.
    </div>
    <button type="button" disabled style="opacity:0.5;color:#9ca3af;background:#ffffff">Disabled</button>
   <button type="button" style="height:68px;width:160px;padding:8px 12px;text-align:left;white-space:normal;display:flex;flex-direction:column;justify-content:center;gap:2px">
     <span style="display:block;font-weight:600;line-height:18px">Card Action</span>
     <span style="display:block;font-size:12px;color:#4b5563;line-height:16px">Multi-line descriptive card button</span>
   </button>
    <!-- R84：真实工作台「起步建议」卡形态——grid 两列（图标 + 纵向内容容器：标题/描述）。
         内容容器自身按列堆叠且含 2 个文本块 ⇒ 刻意多行卡，不得命中 unexpected-wrap。 -->
    <button type="button" id="clean-suggest-card" style="display:grid;grid-template-columns:28px minmax(0,1fr);column-gap:10px;align-items:center;width:220px;height:auto;padding:10px 12px;text-align:left;white-space:normal">
      <span aria-hidden="true" style="display:inline-flex;width:28px;height:28px;border-radius:8px;background:#f1f5f9"></span>
      <span style="display:flex;flex-direction:column;gap:4px;min-width:0">
        <span style="display:block;font-weight:600;font-size:14px;line-height:1.4;color:#111827">Get progress, risks and open items in one pass.</span>
        <span style="display:block;font-size:12px;line-height:1.5;color:#4b5563">Summarize this session into a weekly status update.</span>
      </span>
    </button>
    <svg width="64" height="32" viewBox="0 0 64 32">
      <rect x="0" y="0" width="64" height="32" fill="#f1f5f9" />
      <text x="4" y="20" font-size="8" fill="#64748b">chart-tick</text>
    </svg>
  </section>

  <!-- 5. Hidden / aria-hidden / sr-only / closed details containing traps that MUST be ignored -->
  <div aria-hidden="true">
    <button style="width:12px;height:12px;padding:0;color:#e5e5e5;background:#fff">x</button>
    <div style="width:40px;overflow:hidden;white-space:nowrap">IGNORED_ARIA_HIDDEN_CLIPPED</div>
  </div>
  <div style="display:none">
    <button style="width:10px;height:10px">hidden</button>
  </div>
  <div style="visibility:hidden">
    <div style="color:#eeeeee;background:#ffffff">visibility hidden text</div>
  </div>
  <div style="opacity:0">
    <button style="width:10px;height:10px">transparent</button>
  </div>
  <div hidden>
    <div style="width:30px;overflow:hidden;white-space:nowrap">HIDDEN_ATTR_CLIP</div>
  </div>
  <div inert>
    <button style="width:12px;height:12px">inert</button>
  </div>
  <span class="sr-only">Screen reader only clipped text</span>
  <details>
    <summary style="cursor:pointer;line-height:24px">More details</summary>
    <div style="width:40px;overflow:hidden;white-space:nowrap;color:#eeeeee">CLOSED_DETAILS_SHOULD_NOT_TRIGGER</div>
  </details>

  <!-- 6. AntD-style composite controls: inner inputs are 4x26 / 90x22 / 22-high,
       but the real click target is the 32px outer control => must NOT be tiny-target -->
  <section class="card" style="display:flex;align-items:center;gap:16px">
    <div class="ant-select" style="position:relative;width:220px;height:32px;border:1px solid #d1d5db;border-radius:6px;background:#ffffff">
      <div class="ant-select-content" style="display:flex;align-items:center;height:100%;padding:0 11px">
        <input class="ant-select-input" aria-label="Status filter" type="text" style="width:4px;height:26px;border:0;padding:0;background:transparent;font:inherit;color:#111827" />
      </div>
    </div>
    <div class="ant-picker ant-picker-range" style="display:flex;align-items:center;width:253px;height:32px;padding:4px 11px;border:1px solid #d1d5db;border-radius:6px;background:#ffffff">
      <div class="ant-picker-input ant-picker-input-start"><input aria-label="Start date" style="width:90px;height:22px;border:0;padding:0;background:transparent;font:inherit;color:#111827" /></div>
      <span style="padding:0 4px;color:#4b5563">~</span>
      <div class="ant-picker-input ant-picker-input-end"><input aria-label="End date" style="width:90px;height:22px;border:0;padding:0;background:transparent;font:inherit;color:#111827" /></div>
    </div>
    <div class="ant-input-affix-wrapper" style="display:flex;align-items:center;width:200px;height:32px;padding:0 11px;border:1px solid #d1d5db;border-radius:6px;background:#ffffff">
      <input aria-label="Search" type="text" value="query" style="width:100%;height:22px;border:0;padding:0;background:transparent;font:inherit;color:#111827" />
    </div>
  </section>

  <!-- 7. Negative-gutter full-bleed band (parent symmetric padding + equal negative margin):
       visually correct, must NOT trigger near-misalign -->
  <section class="card" style="padding:16px">
    <h2>Full-bleed Sticky Band</h2>
    <div style="padding:12px 8px;display:flex;flex-direction:column;gap:8px">
      <div style="margin:-12px -8px 0;padding:10px 8px 6px;background:#f8fafc;border-bottom:1px solid #e5e7eb">Full-width negative-gutter band</div>
      <div class="vstack-item">Band row alpha</div>
      <div class="vstack-item">Band row beta</div>
      <div class="vstack-item">Band row gamma</div>
    </div>
  </section>

  <!-- 8. Dense visualization grid with explicit compact marker and WCAG 2.5.8 spacing
       (20x20 cells on a 25px pitch => each 24px circle stays clear of the neighbours) -->
  <section class="card">
    <h2>Compact Grid</h2>
    <div data-audit-target="compact" style="display:grid;grid-template-columns:repeat(6,25px);grid-auto-rows:25px">
      <button type="button" aria-label="Cell 1" style="width:20px;height:20px;padding:0;border:1px solid #cbd5e1;background:#e2e8f0"></button>
      <button type="button" aria-label="Cell 2" style="width:20px;height:20px;padding:0;border:1px solid #cbd5e1;background:#e2e8f0"></button>
      <button type="button" aria-label="Cell 3" style="width:20px;height:20px;padding:0;border:1px solid #cbd5e1;background:#e2e8f0"></button>
      <button type="button" aria-label="Cell 4" style="width:20px;height:20px;padding:0;border:1px solid #cbd5e1;background:#e2e8f0"></button>
      <button type="button" aria-label="Cell 5" style="width:20px;height:20px;padding:0;border:1px solid #cbd5e1;background:#e2e8f0"></button>
      <button type="button" aria-label="Cell 6" style="width:20px;height:20px;padding:0;border:1px solid #cbd5e1;background:#e2e8f0"></button>
    </div>
  </section>

  <!-- 9. Horizontally centered inset row (max-width style) must NOT trigger near-misalign -->
  <section class="card">
    <h2>Centered Inset Stack</h2>
    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="height:32px;width:calc(100% - 16px);margin-left:8px;background:#f8fafc;padding:4px 8px">Centered inset row</div>
      <div class="vstack-item">Centered row alpha</div>
      <div class="vstack-item">Centered row beta</div>
      <div class="vstack-item">Centered row gamma</div>
    </div>
  </section>

  <!-- 10. Drag region with explicitly no-drag interactive children (correct Electron pattern) -->
  <section class="card">
    <h2>Drag Region</h2>
    <div style="-webkit-app-region:drag;height:44px;display:flex;align-items:center;padding:0 12px;background:#f1f5f9">
      <span style="-webkit-app-region:no-drag"><button type="button" style="height:28px">Window menu</button></span>
      <button type="button" style="-webkit-app-region:no-drag;height:28px;margin-left:8px">Settings</button>
    </div>
  </section>

  <!-- 11. Aspect-correct media (no broken / distorted false positives) -->
  <section class="card" style="display:flex;align-items:center;gap:16px">
    <img width="200" height="100" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='100'%3E%3Crect width='200' height='100' fill='%231d4ed8'/%3E%3C/svg%3E" alt="Aspect-correct image" />
    <svg width="64" height="32" viewBox="0 0 64 32"><rect width="64" height="32" fill="#f1f5f9" /></svg>
  </section>

  <!-- 12. R87-A1: flex-shrink:0 子项不可收缩——短文本「· 33」是它本来的尺寸，不得判 flex-squeeze -->
  <section class="card">
    <h2>Non-shrinkable Count</h2>
    <div style="display:flex;align-items:center;gap:8px;font-size:12px;line-height:16px">
      <span id="clean-shrink-zero" style="flex-shrink:0">· 3</span>
      <span>items awaiting review</span>
    </div>
  </section>

  <!-- 13. R87-A1: grid align-items:flex-end（Chromium 计算值 flow-end）底部对齐不同高度格子 → 不得判 near-misalign -->
  <section class="card">
    <h2>Grid Bottom-Aligned Row</h2>
    <div style="display:grid;grid-template-columns:repeat(4,120px);align-items:flex-end;gap:8px">
      <div style="height:24px;background:#f1f5f9">Cell one</div>
      <div style="height:32px;background:#f1f5f9">Cell two</div>
      <div style="height:24px;background:#f1f5f9">Cell three</div>
      <div style="height:24px;background:#f1f5f9">Cell four</div>
    </div>
  </section>
</main>

<!-- 3. Intentional open [role="dialog"] modal sitting right over background buttons & text -->
<div class="modal-backdrop">
  <div role="dialog" aria-modal="true" aria-labelledby="dlg-title" class="modal-box">
    <h2 id="dlg-title">Confirm Deployment</h2>
    <p>
      This open dialog intentionally overlays background controls and text. Background elements
      underneath must not be flagged as occluded or overlapping.
    </p>
    <div class="toolbar" style="justify-content:flex-end">
      <button type="button">Cancel</button>
      <button type="button" style="background:#1d4ed8;border-color:#1d4ed8;color:#ffffff">Confirm</button>
    </div>
  </div>
</div>
</body>
</html>`;

// ── 暗色 + scrollSweep 组合夹具（dark-mode-light-leak / sticky-collision）────────
// 同一套暗色页面元素生成器，正/负样本只差「顶栏是否半透明」「是否有浅色泄漏」。
const SCROLL_BODY_LINES = Array.from(
  { length: 70 },
  (_, i) => `<p style="margin:0 0 8px;line-height:20px">Scrolled body line ${i + 1} with readable dark-mode text.</p>`
).join('\n');

const STICKY_ROWS = Array.from(
  { length: 40 },
  (_, i) => `<div style="height:24px;line-height:24px">Sticky row ${i + 1} content under the header</div>`
).join('\n');

const STICKY_TABLE_ROWS = Array.from(
  { length: 30 },
  (_, i) =>
    `<tr><td style="height:24px;padding:0 12px;border-bottom:1px solid #262a33">Table row ${i + 1}</td>` +
    `<td style="padding:0 12px;border-bottom:1px solid #262a33">ok</td></tr>`
).join('\n');

const DARK_SCROLL_POSITIVE_HTML = `<!doctype html>
<html lang="en" data-theme="dark" style="color-scheme: dark">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { background: #0b0c0f; color: #e5e7eb; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 1120px; margin: 0 auto; padding: 72px 24px 24px; }
  .dark-card { background: #16181d; color: #e5e7eb; padding: 16px; border-radius: 8px; border: 1px solid #262a33; }
  button { height: 32px; padding: 0 12px; font: inherit; border: 1px solid #3a4150; border-radius: 6px; background: #1f2430; color: #e5e7eb; }
</style>
</head>
<body>
<header id="bug-sticky-translucent" style="position:fixed;top:0;left:0;right:0;height:56px;background:rgba(255,255,255,0.55);z-index:100;padding:16px 24px;color:#111827;font-weight:600">
  Translucent fixed header over scrolled content
</header>
<main>
  <!-- 21. dark-mode-light-leak: opaque white card with text on a dark page -->
  <div id="bug-dark-light-leak" style="width:480px;height:96px;background:#ffffff;color:#111827;padding:16px;border-radius:8px;margin-bottom:16px">
    <strong>Light theme card leaked into dark mode</strong>
    <p style="margin:4px 0 0">This opaque white surface should be flagged.</p>
  </div>

  <section class="dark-card" style="margin-bottom:16px">Correct dark surface card</section>

  <!-- 23. sticky-collision: translucent sticky header inside a scrollable panel -->
  <div style="margin-bottom:16px">
    <div id="bug-sticky-scroll" style="height:300px;overflow-y:auto;border:1px solid #2a2f3a;border-radius:8px;background:#111216">
      <div id="bug-sticky-header" style="position:sticky;top:0;height:36px;line-height:36px;background:rgba(255,255,255,0.5);color:#111827;padding:0 12px;font-weight:600;z-index:2">Sticky translucent header</div>
      ${STICKY_ROWS}
    </div>
  </div>

  <div>${SCROLL_BODY_LINES}</div>
</main>
</body>
</html>`;

const DARK_SCROLL_NEGATIVE_HTML = `<!doctype html>
<html lang="en" data-theme="dark" style="color-scheme: dark">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { background: #0b0c0f; color: #e5e7eb; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 1120px; margin: 0 auto; padding: 72px 24px 24px; }
  .dark-card { background: #16181d; color: #e5e7eb; padding: 16px; border-radius: 8px; border: 1px solid #262a33; }
  button { height: 32px; padding: 0 12px; font: inherit; border: 1px solid #3a4150; border-radius: 6px; background: #1f2430; color: #e5e7eb; }
</style>
</head>
<body>
<header style="position:fixed;top:0;left:0;right:0;height:56px;background:#16181d;z-index:100;padding:16px 24px;color:#e5e7eb;font-weight:600">
  Opaque fixed header (no text leak)
</header>
<main>
  <section class="dark-card" style="margin-bottom:16px">Correct dark surface card</section>

  <!-- 21 negatives: each must be skipped by one explicit rule -->
  <div style="color-scheme:light;background:#ffffff;color:#111827;padding:16px;border-radius:8px;margin-bottom:16px">
    Explicit light isolation zone (color-scheme: light) — intentional inverse block.
  </div>
  <div class="ant-modal-root" style="margin-bottom:16px">
    <div class="ant-modal-mask" style="background:rgba(0,0,0,0.45);padding:16px">
      <div style="background:#ffffff;color:#111827;padding:16px;border-radius:8px">Modal surface inside .ant-modal-root (skipped by design)</div>
    </div>
  </div>
  <div style="background-image:linear-gradient(135deg,#f8fafc,#e2e8f0);color:#111827;padding:16px;border-radius:8px;margin-bottom:16px">
    Image / gradient container (skipped by design)
  </div>
  <div style="width:120px;height:40px;background:#ffffff;margin-bottom:16px"></div>
  <button type="button" role="switch" aria-checked="false" aria-label="Small light switch" style="width:32px;height:18px;padding:0;border:0;border-radius:9999px;background:#ffffff;margin-bottom:16px"></button>

  <!-- 22 negatives: aspect-correct img + svg -->
  <div style="display:flex;align-items:center;gap:16px;margin-bottom:16px">
    <img width="200" height="100" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='100'%3E%3Crect width='200' height='100' fill='%231d4ed8'/%3E%3C/svg%3E" alt="Aspect-correct image" />
    <svg width="64" height="32" viewBox="0 0 64 32"><rect width="64" height="32" fill="#1f2430" /></svg>
  </div>

  <!-- 24 negative: nearest explicit app-region for each interactive child is no-drag -->
  <div style="-webkit-app-region:drag;height:44px;display:flex;align-items:center;padding:0 12px;background:#111216;margin-bottom:16px">
    <span style="-webkit-app-region:no-drag"><button type="button">Window menu</button></span>
    <button type="button" style="-webkit-app-region:no-drag;margin-left:8px">Settings</button>
  </div>

  <!-- 23 negative: opaque sticky header (content scrolls under it but must be hidden) -->
  <div style="height:300px;overflow-y:auto;border:1px solid #2a2f3a;border-radius:8px;background:#111216;margin-bottom:16px">
    <div style="position:sticky;top:0;height:36px;line-height:36px;background:#16181d;color:#e5e7eb;padding:0 12px;font-weight:600;z-index:2">Opaque sticky header</div>
    ${STICKY_ROWS}
  </div>

  <!-- 23 negative: transparent sticky <thead> whose opaque <th> cells still cover the text -->
  <div style="height:300px;overflow-y:auto;border:1px solid #2a2f3a;border-radius:8px;background:#111216;margin-bottom:16px">
    <table style="width:100%;border-collapse:collapse">
      <thead style="position:sticky;top:0;background:transparent">
        <tr>
          <th style="height:36px;background:#16181d;color:#e5e7eb;text-align:left;padding:0 12px">Opaque th header</th>
          <th style="height:36px;background:#16181d;color:#e5e7eb;text-align:left;padding:0 12px">Status</th>
        </tr>
      </thead>
      <tbody>
        ${STICKY_TABLE_ROWS}
      </tbody>
    </table>
  </div>

  <div>${SCROLL_BODY_LINES}</div>
</main>
</body>
</html>`;

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();

    // ── Suite 1: Positive Fixtures ────────────────────────────────────────────
    await page.setContent(POSITIVE_HTML, { waitUntil: 'load' });
    const posReport = await page.evaluate(runGeometryProbe, { maxPerKind: 40 });

    // Validate return shape
    assert.equal(posReport.viewport.width, 1280);
    assert.equal(posReport.viewport.height, 900);
    assert.ok(posReport.doc.scrollWidth > 1280, 'expected doc scrollWidth > 1280');
    assert.ok(posReport.main !== null, 'expected main container metrics');
    assert.ok(posReport.counts.visible > 0 && posReport.counts.textNodes > 0 && posReport.counts.interactive > 0);
    assert.ok(Array.isArray(posReport.summary.topLeftEdges));
    assert.equal(typeof posReport.summary.offGridLeftEdges, 'number');
    assert.equal(typeof posReport.summary.distinctFontSizes, 'number');
    assert.equal(
      posReport.summary.err + posReport.summary.warn + posReport.summary.info,
      posReport.issues.length,
      'summary counts must match issues.length'
    );

    const requiredKinds = [
      'doc-overflow',
      'region-overflow',
      'viewport-spill',
      'content-cut',
      'clipped-text',
      'text-bleed',
      'unexpected-wrap',
      'line-collision',
      'occluded-control',
      'text-overlap',
      'control-overlap',
      'near-misalign',
      'gap-irregular',
      'flex-squeeze',
      'tiny-target',
      'tiny-text',
      'heading-scale-drift',
      'low-contrast',
      'sticky-column-crowding',
      'attached-badge-drift',
      // B 段新增检测器（media 检测器含 broken / distorted 两类）
      'dark-mode-light-leak',
      'media-broken',
      'media-distorted',
      'sticky-collision',
      'drag-region-hit',
    ];

    // Verify both horizontal and vertical near-misalign guides fired
    const misaligns = posReport.issues.filter((i) => i.kind === 'near-misalign');
    const hasHorizGuide = misaligns.some((i) => i.guideLine && i.guideLine.orientation === 'h');
    const hasVertGuide = misaligns.some((i) => i.guideLine && i.guideLine.orientation === 'v');
    assert.ok(hasHorizGuide, `expected horizontal near-misalign guideLine, got: ${JSON.stringify(misaligns)}`);
    assert.ok(hasVertGuide, `expected vertical near-misalign guideLine, got: ${JSON.stringify(misaligns)}`);

   // Verify occluded-control metadata
   const occ = posReport.issues.find((i) => i.kind === 'occluded-control' && i.target.includes('bug-occluded-btn'));

    // R84：卡片样式但只有单个文本容器的紧凑控件，仍须命中 unexpected-wrap（heuristic 不得放水）
    const wrapCardlike = posReport.issues.find(
      (i) => i.kind === 'unexpected-wrap' && i.target.includes('bug-unexpected-wrap-cardlike')
    );
    assert.ok(wrapCardlike, 'expected unexpected-wrap on card-like compact control with a single text container');
    assert.ok(occ, 'expected occluded-control on #bug-occluded-btn');
    assert.ok(occ.peerRect !== null, 'occluded-control must include peerRect');
    assert.ok(occ.detail.includes('bug-occluder'), `occluded-control detail should name blocker, got: ${occ.detail}`);

    // Verify text-overlap and control-overlap include peerRect
    const txtOv = posReport.issues.find((i) => i.kind === 'text-overlap');
    assert.ok(txtOv && txtOv.peerRect, 'text-overlap must include peerRect');
    const ctrlOv = posReport.issues.find((i) => i.kind === 'control-overlap');
    assert.ok(ctrlOv && ctrlOv.peerRect, 'control-overlap must include peerRect');

    // Verify tiny-target severity is err for 16x16 button & standalone 18px input inside multi-button row
    const tinyTarget = posReport.issues.find((i) => i.kind === 'tiny-target' && i.target.includes('bug-tiny-target'));
    assert.ok(tinyTarget && tinyTarget.sev === 'err', `expected tiny-target err on #bug-tiny-target, got: ${JSON.stringify(tinyTarget)}`);
    const tinyInput = posReport.issues.find((i) => i.kind === 'tiny-target' && i.target.includes('bug-tiny-input'));
    assert.ok(tinyInput && tinyInput.sev === 'err', `expected tiny-target err on #bug-tiny-input inside multi-button row, got: ${JSON.stringify(tinyInput)}`);

    // A 段量测口径：真实可见的 20x20 图标按钮仍须命中；组合控件外层真的只有 20px 高时判 err
    const tinyIcon20 = posReport.issues.find((i) => i.kind === 'tiny-target' && i.target.includes('bug-tiny-icon-20'));
    assert.ok(tinyIcon20, `expected tiny-target on real 20x20 icon button #bug-tiny-icon-20, got: ${JSON.stringify(posReport.issues.filter((i) => i.kind === 'tiny-target'))}`);
    const tinyComposite = posReport.issues.find((i) => i.kind === 'tiny-target' && i.target.includes('bug-tiny-composite-20'));
    assert.ok(
      tinyComposite && tinyComposite.sev === 'err',
      `expected tiny-target err on genuinely 20px-tall outer .ant-select #bug-tiny-composite-20, got: ${JSON.stringify(tinyComposite)}`
    );
    // 负 gutter 豁免只放行整宽条：半宽元素被 -8px 推出仍须命中 near-misalign
    const partialMisalign = posReport.issues.find(
      (i) => i.kind === 'near-misalign' && i.target.includes('bug-misalign-partial-item')
    );
    assert.ok(
      partialMisalign,
      `expected near-misalign on partial-width item #bug-misalign-partial-item, got: ${JSON.stringify(posReport.issues.filter((i) => i.kind === 'near-misalign'))}`
    );
    // R87-A1：grid flow-end 豁免不得放水——被 margin 抬起、未贴边的格子仍须命中 near-misalign
    const gridOffsetMisalign = posReport.issues.find(
      (i) => i.kind === 'near-misalign' && i.target.includes('bug-misalign-grid-offset')
    );
    assert.ok(
      gridOffsetMisalign,
      `expected near-misalign on offset grid cell #bug-misalign-grid-offset, got: ${JSON.stringify(posReport.issues.filter((i) => i.kind === 'near-misalign'))}`
    );
    // R87-A1：flex-shrink:0 豁免不得放水——可收缩子项被挤到 18px 以下仍须命中 flex-squeeze
    const squeezedChild = posReport.issues.find(
      (i) => i.kind === 'flex-squeeze' && i.target.includes('bug-flex-squeeze-child')
    );
    assert.ok(
      squeezedChild,
      `expected flex-squeeze on shrinkable child #bug-flex-squeeze-child, got: ${JSON.stringify(posReport.issues.filter((i) => i.kind === 'flex-squeeze'))}`
    );

    // Verify low-contrast severity is err for #d4d4d4 on #fff, and opacity is reported when < 0.99
    const lowContrast = posReport.issues.find((i) => i.kind === 'low-contrast' && i.target.includes('bug-low-contrast'));
    assert.ok(lowContrast && lowContrast.sev === 'err', `expected low-contrast err on #bug-low-contrast, got: ${JSON.stringify(lowContrast)}`);
    const lowContrastOp = posReport.issues.find((i) => i.kind === 'low-contrast' && i.target.includes('bug-low-contrast-op'));
    assert.ok(lowContrastOp && lowContrastOp.detail.includes('opacity=0.75'), `expected opacity=0.75 in low-contrast detail, got: ${JSON.stringify(lowContrastOp)}`);

    // Verify sticky-column-crowding fires once per table/column (deduplicated across 2 rows)
    const stickyCrowds = posReport.issues.filter((i) => i.kind === 'sticky-column-crowding');
    assert.equal(stickyCrowds.length, 1, `expected 1 deduplicated sticky-column-crowding issue, got: ${JSON.stringify(stickyCrowds)}`);
    assert.equal(stickyCrowds[0].sev, 'err');
    assert.ok(stickyCrowds[0].detail.includes('sticky column consumes'), `unexpected detail: ${stickyCrowds[0].detail}`);

    // Verify attached-badge-drift catches both peer drift (Invariant A) and standalone detached badge (Invariant B)
    const badgeDrift = posReport.issues.find((i) => i.kind === 'attached-badge-drift' && i.target.includes('bug-badge-drifted'));
    assert.ok(badgeDrift, `expected attached-badge-drift on #bug-badge-drifted, got: ${JSON.stringify(posReport.issues.filter((i) => i.kind === 'attached-badge-drift'))}`);
    assert.equal(badgeDrift.sev, 'warn');
    assert.ok(badgeDrift.peerRect !== null, 'attached-badge-drift must include peerRect');
    assert.ok(badgeDrift.guideLine && badgeDrift.guideLine.orientation === 'h', `attached-badge-drift must include horizontal guideLine, got: ${JSON.stringify(badgeDrift.guideLine)}`);
    assert.ok(badgeDrift.detail.includes('relToIcon='), `attached-badge-drift detail should include relToIcon, got: ${badgeDrift.detail}`);

    const badgeDetached = posReport.issues.find((i) => i.kind === 'attached-badge-drift' && i.target.includes('bug-badge-detached'));
    assert.ok(badgeDetached, 'expected attached-badge-drift (Invariant B) on #bug-badge-detached');
    assert.equal(badgeDetached.sev, 'warn');
    assert.ok(badgeDetached.peerRect && badgeDetached.peerRect.w === 16 && badgeDetached.peerRect.h === 16, `expected icon peerRect 16x16, got: ${JSON.stringify(badgeDetached.peerRect)}`);

    // Verify ignoreSelectors suppresses targeted issues cleanly
    const ignoredReport = await page.evaluate(runGeometryProbe, {
      ignoreSelectors: ['#bug-low-contrast', '#bug-tiny-target'],
    });
    assert.equal(
      ignoredReport.issues.some((i) => i.target.endsWith('#bug-low-contrast') || i.target.endsWith('#bug-tiny-target')),
      false,
      'ignoreSelectors must exclude matched elements from all detectors'
    );

    // B 段：media-broken / media-distorted 正样本
    const mediaBroken = posReport.issues.find((i) => i.kind === 'media-broken' && i.target.includes('bug-media-broken'));
    assert.ok(mediaBroken && mediaBroken.sev === 'err', `expected media-broken err on #bug-media-broken, got: ${JSON.stringify(mediaBroken)}`);
    const mediaImg = posReport.issues.find((i) => i.kind === 'media-distorted' && i.target.includes('bug-media-distorted-img'));
    assert.ok(mediaImg && mediaImg.sev === 'warn', `expected media-distorted warn on #bug-media-distorted-img, got: ${JSON.stringify(mediaImg)}`);
    const mediaSvg = posReport.issues.find((i) => i.kind === 'media-distorted' && i.target.includes('bug-media-distorted-svg'));
    assert.ok(mediaSvg && mediaSvg.sev === 'warn', `expected media-distorted warn on #bug-media-distorted-svg, got: ${JSON.stringify(mediaSvg)}`);

    // B 段：drag-region-hit 正样本（最近显式声明仍是 drag）
    const dragHit = posReport.issues.find((i) => i.kind === 'drag-region-hit' && i.target.includes('bug-drag-hit-btn'));
    assert.ok(dragHit && dragHit.sev === 'err', `expected drag-region-hit err on #bug-drag-hit-btn, got: ${JSON.stringify(dragHit)}`);

    // B 段：compact 标记 + 间距不足（2px gap，24px 圆相交）仍须 warn
    const compactFail = posReport.issues.find(
      (i) => i.kind === 'tiny-target' && i.target.includes('bug-compact-fail-a') && i.detail.includes('spacing failed')
    );
    assert.ok(
      compactFail && compactFail.sev === 'warn',
      `expected compact spacing failure warn on #bug-compact-fail-a, got: ${JSON.stringify(posReport.issues.filter((i) => i.target.includes('bug-compact')))}`
    );

    // A 段补充：单侧 8px 内缩（非居中）仍须命中 near-misalign
    const oneSided = posReport.issues.find(
      (i) => i.kind === 'near-misalign' && i.target.includes('bug-misalign-onesided-item')
    );
    assert.ok(oneSided, `expected near-misalign on one-sided inset #bug-misalign-onesided-item, got: ${JSON.stringify(posReport.issues.filter((i) => i.kind === 'near-misalign'))}`);

    // ── Suite 3: Diagnostic Overlay Mount & Unmount ───────────────────────────
    const mountRes = await page.evaluate(renderDiagnosticOverlay, {
      report: posReport,
      showGrid: true,
      showInfo: false,
    });
    const expectedNonInfo = posReport.issues.filter((i) => i.sev !== 'info').length;
    assert.equal(mountRes.mounted, true);
    assert.equal(mountRes.boxes, expectedNonInfo);

    const overlayCheck = await page.evaluate(() => {
      const rootEl = document.getElementById('__acf_ui_audit_overlay');
      if (!rootEl) return null;
      return {
        hasGrid: Boolean(rootEl.querySelector('[data-audit-grid="true"]')),
        boxCount: rootEl.querySelectorAll('[data-audit-issue]').length,
        peerCount: rootEl.querySelectorAll('[data-audit-peer]').length,
        guideCount: rootEl.querySelectorAll('[data-audit-guide]').length,
        legendText: rootEl.querySelector('[data-audit-legend="true"]')?.textContent || '',
      };
    });
    assert.ok(overlayCheck, 'overlay root #__acf_ui_audit_overlay must be mounted');
    assert.equal(overlayCheck.hasGrid, true, 'expected 8px grid layer');
    assert.equal(overlayCheck.boxCount, expectedNonInfo, 'expected box per non-info issue');
    assert.ok(overlayCheck.peerCount >= 3, `expected >= 3 peer boxes, got ${overlayCheck.peerCount}`);
    assert.ok(overlayCheck.guideCount >= 2, `expected >= 2 alignment guide lines, got ${overlayCheck.guideCount}`);
    assert.equal(
      overlayCheck.legendText,
      `ERR: ${posReport.summary.err} · WARN: ${posReport.summary.warn} · INFO: ${posReport.summary.info}`
    );

    // Also test fullPage: true document-space overlay mode
    const fullPageMount = await page.evaluate(renderDiagnosticOverlay, {
      report: posReport,
      showGrid: true,
      showInfo: false,
      fullPage: true,
    });
    assert.equal(fullPageMount.mounted, true);
    assert.equal(fullPageMount.fullPage, true);
    assert.equal(fullPageMount.boxes, expectedNonInfo);

    const fullPageCheck = await page.evaluate(() => {
      const rootEl = document.getElementById('__acf_ui_audit_overlay');
      if (!rootEl) return null;
      return {
        mode: rootEl.getAttribute('data-audit-mode'),
        position: rootEl.style.position,
        width: parseFloat(rootEl.style.width),
        height: parseFloat(rootEl.style.height),
        boxCount: rootEl.querySelectorAll('[data-audit-issue]').length,
      };
    });
    assert.ok(fullPageCheck, 'fullPage overlay root must be mounted');
    assert.equal(fullPageCheck.mode, 'full-page');
    assert.equal(fullPageCheck.position, 'absolute');
    assert.ok(fullPageCheck.width >= posReport.doc.scrollWidth, `fullPage width ${fullPageCheck.width} < scrollWidth ${posReport.doc.scrollWidth}`);
    assert.ok(fullPageCheck.height >= posReport.doc.scrollHeight, `fullPage height ${fullPageCheck.height} < scrollHeight ${posReport.doc.scrollHeight}`);
    assert.equal(fullPageCheck.boxCount, expectedNonInfo);

    const removeRes = await page.evaluate(removeDiagnosticOverlay);
    assert.equal(removeRes.removed, true);
    const afterRemove = await page.evaluate(() => document.getElementById('__acf_ui_audit_overlay'));
    assert.equal(afterRemove, null, 'overlay must be completely removed');

    console.log(
      `[PASS] Diagnostic overlay: viewport (${overlayCheck.boxCount} boxes, ${overlayCheck.peerCount} peers, ` +
      `${overlayCheck.guideCount} guides, legend="${overlayCheck.legendText}") + fullPage (${fullPageCheck.width}x${fullPageCheck.height}) mounted and cleanly removed`
    );

    // ── Suite 2: Negative Control Page (0 err, 0 warn, 0 info) ────────────────
    await page.setContent(NEGATIVE_CONTROL_HTML, { waitUntil: 'load' });
    const negReport = await page.evaluate(runGeometryProbe, { maxPerKind: 40 });

    if (negReport.summary.err > 0 || negReport.summary.warn > 0 || negReport.summary.info > 0) {
      console.error('Negative control false positives:', JSON.stringify(negReport.issues, null, 2));
      assert.fail(
        `Negative control must yield 0 err, 0 warn, 0 info, got err=${negReport.summary.err}, warn=${negReport.summary.warn}, info=${negReport.summary.info}`
      );
    }

    console.log(
      `[PASS] Negative control: err=${negReport.summary.err}, warn=${negReport.summary.warn}, info=${negReport.summary.info}`
    );

    // ── Suite 4: Dark + scrollSweep positive fixtures ─────────────────────────
    await page.setContent(DARK_SCROLL_POSITIVE_HTML, { waitUntil: 'load' });
    const darkPosReport = await page.evaluate(runGeometryProbe, {
      mode: 'dark',
      scrollSweep: true,
      maxPerKind: 40,
    });

    const darkLeak = darkPosReport.issues.find(
      (i) => i.kind === 'dark-mode-light-leak' && i.target.includes('bug-dark-light-leak')
    );
    assert.ok(
      darkLeak && darkLeak.sev === 'warn',
      `expected dark-mode-light-leak warn on #bug-dark-light-leak, got: ${JSON.stringify(darkPosReport.issues.filter((i) => i.kind === 'dark-mode-light-leak'))}`
    );
    const stickyFixed = darkPosReport.issues.find(
      (i) => i.kind === 'sticky-collision' && i.target.includes('bug-sticky-translucent')
    );
    assert.ok(
      stickyFixed && stickyFixed.sev === 'warn',
      `expected sticky-collision warn on fixed translucent header, got: ${JSON.stringify(darkPosReport.issues.filter((i) => i.kind === 'sticky-collision'))}`
    );
    assert.ok(stickyFixed.peerRect, 'sticky-collision must include peerRect (overlapping text line)');
    const stickyInner = darkPosReport.issues.find(
      (i) => i.kind === 'sticky-collision' && i.target.includes('bug-sticky-header')
    );
    assert.ok(
      stickyInner,
      `expected sticky-collision warn on sticky translucent panel header, got: ${JSON.stringify(darkPosReport.issues.filter((i) => i.kind === 'sticky-collision'))}`
    );
    // scrollSweep 必须恢复原始滚动位置（否则会影响后续截图/叠层）
    const restoredScrollY = await page.evaluate(() => window.scrollY || document.scrollingElement.scrollTop || 0);
    assert.equal(restoredScrollY, 0, 'scrollSweep must restore the original scroll position');

    // ── Suite 5: Dark + scrollSweep negative control ──────────────────────────
    await page.setContent(DARK_SCROLL_NEGATIVE_HTML, { waitUntil: 'load' });
    const darkNegReport = await page.evaluate(runGeometryProbe, {
      mode: 'dark',
      scrollSweep: true,
      maxPerKind: 40,
    });
    const newKinds = ['dark-mode-light-leak', 'media-broken', 'media-distorted', 'sticky-collision', 'drag-region-hit'];
    const darkNegHits = darkNegReport.issues.filter((i) => newKinds.includes(i.kind));
    if (darkNegReport.summary.err + darkNegReport.summary.warn + darkNegReport.summary.info > 0) {
      console.error('Dark negative control issues:', JSON.stringify(darkNegReport.issues, null, 2));
      assert.fail(
        `Dark negative control must yield 0 err, 0 warn, 0 info, got err=${darkNegReport.summary.err}, ` +
          `warn=${darkNegReport.summary.warn}, info=${darkNegReport.summary.info}`
      );
    }
    assert.equal(
      darkNegHits.length,
      0,
      `dark negative control must not hit new detectors, got: ${JSON.stringify(darkNegHits)}`
    );

    // ── Combined positive coverage（light + dark/scroll 两个正样本页）──────────
    const hitKinds = new Set([
      ...Object.keys(posReport.summary.byKind),
      ...Object.keys(darkPosReport.summary.byKind),
    ]);
    const missing = requiredKinds.filter((k) => !hitKinds.has(k));
    if (missing.length > 0) {
      console.error('Positive detected kinds:', [...hitKinds].sort());
      console.error('Light issues:', JSON.stringify(posReport.issues, null, 2));
      console.error('Dark/scroll issues:', JSON.stringify(darkPosReport.issues, null, 2));
      assert.fail(`Missed expected detectors: ${missing.join(', ')}`);
    }

    console.log(
      `[PASS] Positive fixtures: all ${requiredKinds.length}/${requiredKinds.length} detectors hit ` +
      `(light: err=${posReport.summary.err}, warn=${posReport.summary.warn}, info=${posReport.summary.info}; ` +
      `dark/scroll: err=${darkPosReport.summary.err}, warn=${darkPosReport.summary.warn}, info=${darkPosReport.summary.info})`
    );
    console.log(`[PASS] Dark + scrollSweep negative control: err=0, warn=0, info=0`);

    // ── R118-F3：伪本地化 40% 文案膨胀正/负样本（不放宽任何探针规则）──────────
    const { pseudoLocalizeText, buildPseudoLocalizeInitScript } = await import('./pseudo-localize.mjs');
    const baseText = 'Apply changes';
    const expandedText = pseudoLocalizeText(baseText, { expansion: 0.4 });
    assert.ok(/[āēīōū]/.test(expandedText), 'pseudo-localization must mark accented characters');
    assert.ok(expandedText.length >= baseText.length * 1.4, 'pseudo-localization must expand by >=40%');
    assert.equal(pseudoLocalizeText(expandedText, { expansion: 0.4 }), expandedText, 'must be idempotent');
    assert.equal(pseudoLocalizeText('{name}', { expansion: 0.4 }), '{name}', 'placeholders must stay intact');
    assert.equal(pseudoLocalizeText('100%', { expansion: 0.4 }), '100%', 'pure numeric text must stay intact');
    const pseudoPage = await context.newPage();
    await pseudoPage.setContent(
      '<html><body><button id="pseudo-btn" style="min-height:28px;padding:4px 8px">Apply changes</button></body></html>',
    );
    await pseudoPage.addScriptTag({ content: buildPseudoLocalizeInitScript({ expansion: 0.4 }) });
    const pseudoStats = await pseudoPage.evaluate(() => window.__applyPseudoLocalization());
    assert.ok(pseudoStats.nodes >= 1, 'browser script must expand at least one text node');
    assert.ok(pseudoStats.ratio >= 1.4, `browser expansion ratio must be >=1.4, got ${pseudoStats.ratio}`);
    assert.equal(await pseudoPage.locator('#pseudo-btn').textContent(), expandedText);
    assert.equal(
      await pseudoPage.evaluate(() => document.documentElement.getAttribute('data-pseudo-localized')),
      'true',
    );
    const pseudoClean = await pseudoPage.evaluate(runGeometryProbe, { mode: 'light' });
    assert.equal(pseudoClean.summary.err, 0, 'clean pseudo-localized page must yield 0 err');
    assert.equal(pseudoClean.summary.warn, 0, 'clean pseudo-localized page must yield 0 warn');
    await pseudoPage.close();
    console.log(
      `[PASS] Pseudo-localization 40% expansion: positive/negative + clean geometry ` +
        `(nodes=${pseudoStats.nodes}, ratio=${pseudoStats.ratio})`
    );

    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[FAIL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
