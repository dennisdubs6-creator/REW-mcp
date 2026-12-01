/**
 * The web app's stylesheet, served as `/assets/styles.css`.
 *
 * Light and dark follow the system. The six curve colours start with the
 * blue and orange of the SVG charts (`src/charts/response-chart.ts`), a pair
 * that stays apart with the common colour-vision deficiencies; a severity is
 * always written out as well as coloured.
 */
export const STYLES = `
:root {
  --bg: #f4f4f1; --panel: #ffffff; --ink: #1d1f1e; --dim: #5d6360; --line: #d9dcd7; --soft: #eef0ec;
  --accent: #0b6b50; --accent-ink: #ffffff;
  --c0: #0969da; --c1: #bc4c00; --c2: #1a7f37; --c3: #8250df; --c4: #bf3989; --c5: #57606a;
  --significant: #c62828; --moderate: #9a6700; --minor: #57606a; --negligible: #1a7f37;
  --warn-bg: #fff6dc; --warn-line: #e6c65c; --error-bg: #fdecea; --error-line: #f0a8a0; --demo-bg: #eaf1fb; --demo-line: #a9c4ec;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #151716; --panel: #1f2221; --ink: #eceeed; --dim: #a2aaa6; --line: #363b39; --soft: #272b29;
    --accent: #54c79f; --accent-ink: #10231c;
    --c0: #4493f8; --c1: #f0883e; --c2: #3fb950; --c3: #a371f7; --c4: #db61a2; --c5: #9198a1;
    --significant: #ff7b72; --moderate: #d29922; --minor: #9198a1; --negligible: #3fb950;
    --warn-bg: #3a2f10; --warn-line: #7a611c; --error-bg: #3d1a17; --error-line: #8a3a33; --demo-bg: #182536; --demo-line: #2f4d77;
  }
}
* { box-sizing: border-box; }
html { color-scheme: light dark; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
h1, h2, h3, p, ul, ol { margin: 0; }
ul, ol { padding: 0; list-style: none; }
button, select, input { font: inherit; color: inherit; }
[hidden] { display: none !important; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding: 12px 24px; background: var(--panel); border-bottom: 1px solid var(--line); }
.brand { display: flex; align-items: baseline; gap: 12px; }
.brand h1 { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
.brand span { color: var(--dim); }
.top-status { display: flex; gap: 8px; flex-wrap: wrap; }
.chip { padding: 3px 10px; border: 1px solid var(--line); border-radius: 999px; font-size: 12.5px; color: var(--dim); background: var(--soft); }
.chip.ok { color: var(--accent); border-color: var(--accent); background: transparent; }
.chip.quiet { background: transparent; }
.banner { display: flex; align-items: center; gap: 12px; padding: 10px 24px; background: var(--error-bg); border-bottom: 1px solid var(--error-line); }

.layout { display: grid; grid-template-columns: 372px minmax(0, 1fr); gap: 18px; align-items: start; max-width: 1520px; margin: 0 auto; padding: 18px 24px 48px; }
.side, .main { display: grid; gap: 18px; min-width: 0; }
@media (max-width: 980px) { .layout { grid-template-columns: minmax(0, 1fr); padding: 14px; } }

.card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px 18px; min-width: 0; }
.card > * + * { margin-top: 12px; }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
h2 { font-size: 12.5px; font-weight: 650; letter-spacing: 0.07em; text-transform: uppercase; color: var(--dim); }
h2 .count { margin-left: 8px; padding: 1px 7px; border-radius: 999px; background: var(--soft); letter-spacing: 0; }
h3 { font-size: 14px; font-weight: 650; }
.hint { color: var(--dim); font-size: 13px; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.btn { display: inline-flex; align-items: center; justify-content: center; padding: 6px 13px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); cursor: pointer; font-weight: 550; }
.btn:hover:not(:disabled) { border-color: var(--dim); }
.btn:disabled { opacity: 0.5; cursor: default; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.btn.small { padding: 3px 10px; font-size: 13px; }
.btn.quiet { border-color: transparent; color: var(--dim); font-weight: 400; }
select, input[type="text"] { padding: 5px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); min-width: 0; }
select { max-width: 100%; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.field { display: grid; gap: 4px; color: var(--dim); font-size: 13px; }
.field select, .field input { color: var(--ink); font-size: 14px; }
.check { display: inline-flex; align-items: center; gap: 6px; }
.grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.grid3 label { display: grid; gap: 4px; color: var(--dim); font-size: 13px; }
.grid3 input { width: 100%; color: var(--ink); font-size: 14px; }

.badge { display: inline-block; padding: 0 7px; border: 1px solid var(--line); border-radius: 999px; font-size: 11.5px; line-height: 18px; color: var(--dim); white-space: nowrap; }
.badge.ok { color: var(--accent); border-color: var(--accent); }
.badge.speaker { color: var(--ink); font-weight: 650; }
.badge.demo { color: var(--c0); border-color: var(--c0); }
.badge.warn { color: var(--moderate); border-color: var(--moderate); }
.badge.sev-significant, .badge.verdict-worsened { color: var(--significant); border-color: var(--significant); }
.badge.sev-moderate, .badge.verdict-moved, .badge.verdict-not_measurable { color: var(--moderate); border-color: var(--moderate); }
.badge.sev-minor, .badge.verdict-unchanged { color: var(--minor); border-color: var(--minor); }
.badge.sev-negligible, .badge.verdict-improved, .badge.verdict-slightly_improved { color: var(--negligible); border-color: var(--negligible); }

.note { padding: 9px 12px; border: 1px solid var(--line); border-radius: 8px; font-size: 13px; }
ul.note { padding-left: 28px; list-style: disc; }
.note ul { padding-left: 18px; list-style: disc; }
.note > * + * { margin-top: 4px; }
.note.warn { background: var(--warn-bg); border-color: var(--warn-line); }
.note.error { background: var(--error-bg); border-color: var(--error-line); }
.note.demo { background: var(--demo-bg); border-color: var(--demo-line); }
.note .suggestion { color: var(--dim); }
.status.ok { color: var(--accent); font-weight: 550; }

.swatch { display: inline-block; flex: none; width: 12px; height: 12px; border-radius: 3px; background: currentColor; }
.c0 { color: var(--c0); stroke: var(--c0); } .c1 { color: var(--c1); stroke: var(--c1); } .c2 { color: var(--c2); stroke: var(--c2); }
.c3 { color: var(--c3); stroke: var(--c3); } .c4 { color: var(--c4); stroke: var(--c4); } .c5 { color: var(--c5); stroke: var(--c5); }

.measurements li { display: flex; align-items: flex-start; gap: 9px; padding: 7px 0; border-top: 1px solid var(--soft); }
.measurements li:first-child { border-top: 0; padding-top: 0; }
.measurements input { margin-top: 4px; }
.measurements label { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; align-items: center; min-width: 0; flex: 1; cursor: pointer; }
.item-name { font-weight: 550; overflow-wrap: anywhere; }
.item-name .badge { margin-left: 6px; font-weight: 400; }
.item-meta { grid-column: 2; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--dim); font-size: 12.5px; }

.source { padding-top: 12px; border-top: 1px solid var(--soft); }
.source > * + * { margin-top: 8px; }
.items li { padding: 8px 0; border-top: 1px solid var(--soft); }
.items li > * + * { margin-top: 6px; }
.items.scroll { max-height: 300px; overflow: auto; padding-right: 4px; }

.room-form > * + * { margin-top: 10px; }
.points { width: 100%; border-collapse: collapse; }
.points th { font-weight: 400; color: var(--dim); font-size: 12.5px; text-align: left; padding: 2px 6px 2px 0; white-space: nowrap; }
.points td { padding: 2px 6px 2px 0; }
.points input { width: 100%; min-width: 44px; }
.plan svg { display: block; width: 100%; max-width: 320px; margin: 0 auto; }
.plan-room { fill: var(--soft); stroke: var(--dim); stroke-width: 1.5; }
.plan-label { fill: var(--dim); font-size: 11px; }
.plan-surface { fill: none; stroke: var(--ink); stroke-width: 2.5; stroke-linejoin: round; }
.plan-surface.partial { stroke-dasharray: 4 3; }
.pin rect, .pin circle { stroke: var(--panel); stroke-width: 1.5; }
.pin text { fill: #fff; font-size: 10.5px; font-weight: 650; pointer-events: none; }
.pin-L rect { fill: var(--c0); } .pin-R rect { fill: var(--c1); } .pin-Sub rect { fill: var(--c3); } .pin-listener circle { fill: var(--accent); }
.pin-listener text { fill: var(--accent-ink); }
.pin.draggable { cursor: grab; touch-action: none; }
.pin.draggable:active { cursor: grabbing; }

.chart-controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.segs { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.seg { padding: 4px 11px; border: 0; background: var(--panel); cursor: pointer; font-size: 13px; }
.seg + .seg { border-left: 1px solid var(--line); }
.seg[aria-pressed="true"] { background: var(--accent); color: var(--accent-ink); font-weight: 550; }
.chart { position: relative; min-height: 380px; font-variant-numeric: tabular-nums; }
.chart svg { display: block; }
.chart-empty { display: grid; place-items: center; min-height: 380px; color: var(--dim); text-align: center; padding: 0 24px; }
.chart .plot { fill: none; stroke: var(--line); }
.chart .grid { stroke: var(--line); stroke-width: 1; }
.chart .grid.minor { stroke: var(--soft); }
.chart .tick { fill: var(--dim); font-size: 11px; }
.chart .axis { fill: var(--dim); font-size: 11px; }
.chart .curve { fill: none; stroke-width: 1.8; stroke-linejoin: round; }
.chart .focus-line { stroke: var(--ink); stroke-width: 1.25; stroke-dasharray: 5 4; }
.chart .surface { fill: transparent; cursor: crosshair; }
.chart .cross-line { stroke: var(--dim); stroke-width: 1; }
.chart .cross-dot { fill: currentColor; stroke: var(--panel); stroke-width: 1.5; }
.chart .mark { cursor: pointer; }
.chart .mark circle { fill: var(--panel); stroke-width: 1.75; }
.chart .mark text { font-size: 11px; font-weight: 650; pointer-events: none; }
.chart .mark-stem { stroke-width: 1; stroke-dasharray: 2 2; }
.chart .mark.sev-significant { stroke: var(--significant); fill: var(--significant); }
.chart .mark.sev-moderate { stroke: var(--moderate); fill: var(--moderate); }
.chart .mark.sev-minor { stroke: var(--minor); fill: var(--minor); }
.chart .mark.sev-negligible { stroke: var(--negligible); fill: var(--negligible); }
.chart .mark text { stroke: none; }
.chart .mark.focused circle { fill: currentColor; }
.chart .mark.sev-significant.focused { color: var(--significant); } .chart .mark.sev-moderate.focused { color: var(--moderate); }
.chart .mark.sev-minor.focused { color: var(--minor); } .chart .mark.sev-negligible.focused { color: var(--negligible); }
.chart .mark.focused text { fill: var(--panel); }
.chart-tip { position: absolute; z-index: 2; min-width: 150px; max-width: 320px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); box-shadow: 0 4px 14px rgb(0 0 0 / 0.14); pointer-events: none; font-size: 12.5px; }
.tip-hz { font-weight: 650; margin-bottom: 4px; }
.tip-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 7px; align-items: center; }
.tip-label { color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tip-value { color: var(--ink); }

.setup > * + * { margin-top: 10px; }
.results > * + * { margin-top: 12px; }
.summary { display: flex; align-items: flex-start; gap: 10px; }
.summary p { font-size: 15px; }
.findings { display: grid; gap: 10px; }
.finding { padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; }
.finding > * + * { margin-top: 7px; }
.finding.focused { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
.finding-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.finding-title { font-weight: 650; margin-right: auto; }
.rank { display: inline-grid; place-items: center; width: 24px; height: 24px; border: 1.75px solid currentColor; border-radius: 50%; font-size: 12px; font-weight: 650; flex: none; }
.rank.sev-significant { color: var(--significant); } .rank.sev-moderate { color: var(--moderate); } .rank.sev-minor { color: var(--minor); } .rank.sev-negligible { color: var(--negligible); }
.finding-text { font-variant-numeric: tabular-nums; }
.causes, .action { font-size: 13.5px; }
.change-check { padding: 10px 12px; border-radius: 8px; background: var(--soft); }
.change-check > * + * { margin-top: 8px; }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.verdict > * + * { margin-top: 6px; }
.next { padding: 10px 12px; border-left: 3px solid var(--accent); background: var(--soft); border-radius: 0 8px 8px 0; }
.not-assessed > * + * { margin-top: 6px; }
.not-assessed ul, .limits ul { padding-left: 18px; list-style: disc; font-size: 13px; color: var(--dim); }
.not-assessed li + li, .limits li + li { margin-top: 4px; }
.limits summary { cursor: pointer; color: var(--dim); font-size: 13px; }
.limits ul { margin-top: 8px; }
`;
