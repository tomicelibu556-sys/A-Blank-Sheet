import { DEFAULT_STYLES, GUIDES, PALETTE, WIDTHS, ZOOMS, LIMITS } from './protocol.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
const who = author => author === 'human' ? '先生' : '小龙';
const base = sheet => '/s/' + encodeURIComponent(sheet.id);
const hidden = fields => Object.entries(fields).map(([k, v]) =>
  `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
const option = (value, label, selected) =>
  `<option value="${esc(value)}"${selected === value ? ' selected' : ''}>${esc(label)}</option>`;

const css = `
*{box-sizing:border-box}body{margin:0;background:#f6f5f1;color:#1b1f24;font:15px/1.6 system-ui,sans-serif}
main{max-width:1220px;margin:auto;padding:0 4% 60px}header,.bar,.tools,.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header,.bar{justify-content:space-between}header{border-bottom:1px solid #dcdad4;padding:22px 0}
.brand{font:italic 24px Georgia,serif;color:inherit}.mark{display:inline-block;width:15px;height:20px;border:1px solid;transform:rotate(-12deg);margin:0 12px 0 4px;box-shadow:4px 3px #6d4aff}
h1,h2{font-family:Georgia,"Songti SC",serif;line-height:1.25;font-weight:500;overflow-wrap:anywhere}
h1{font-size:clamp(26px,4vw,42px);margin:28px 0 20px}h2{font-size:23px;margin-top:36px}
small,.muted,output{color:#62656b;font-size:14px}a{color:#5234ca;text-decoration:none}a:hover{text-decoration:underline}
input,button,select,textarea,.button{font:inherit;color:inherit;background:white;border:1px solid #d5d3cc;border-radius:7px;padding:8px 13px;max-width:100%}
button,.button,select,summary{cursor:pointer}button:hover,.button:hover{border-color:#6d4aff;text-decoration:none}
.primary{background:#1b1f24;color:white;border-color:#1b1f24}button:disabled{opacity:.45;cursor:default}
.tools{margin:14px 0;gap:8px}label{display:inline-flex;align-items:center;gap:8px}
.album{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:26px}
.card{display:grid;color:inherit;gap:5px;overflow-wrap:anywhere;min-width:0}.card img{margin-bottom:6px}
.paper,.card img,canvas{display:block;width:100%;aspect-ratio:10/7;background:white;box-shadow:0 2px 8px #25201210,0 0 0 1px #deddd8}
.paper{position:relative}.paper img{position:absolute;inset:0;width:100%;height:100%}
/* Keep the whole sheet in view at 1×. Only the enlarged view scrolls inside the page. */
main:has(canvas,.viewport){--sheet-width:clamp(500px,(100vh - 248px)*10/7,1000px);width:92%;max-width:max(720px,calc(var(--sheet-width) + 6px));padding:0 0 12px}
main:has(canvas,.viewport) header{padding:12px 0}.bar h1{font-size:clamp(23px,3vw,30px);margin:12px 0}
main:has(canvas,.viewport) .tools{margin:8px 0}
.viewport{max-width:calc(var(--sheet-width) + 6px);margin:auto;overflow:auto;padding:3px}
.viewport:has(.double){max-height:78vh}.double{width:200%}
canvas{max-width:var(--sheet-width);margin:auto;height:auto}#draw-canvas{touch-action:none;cursor:crosshair}
textarea{display:block;width:100%;font:16px/1.6 monospace;resize:vertical}
.swatch{position:relative}.swatch input{position:absolute;opacity:0}.swatch span{display:block;width:26px;height:26px;border-radius:50%;border:3px solid #f6f5f1;cursor:pointer}
.swatch input:checked+span{outline:2px solid #222}.swatch input:focus-visible+span{outline:3px dotted #222}
.warn{color:#a63413}.notice{padding:12px 16px;background:#ede9ff;color:#472da8;border-radius:7px}
#replay-progress{flex:1;min-width:120px;accent-color:#6d4aff}.empty{padding:60px 20px;text-align:center;background:#fff}
@media(max-width:600px){header{padding:15px 0}.tools{gap:6px}button,.button,select{padding:7px 10px}}
`;

function page(title, body, module) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · A Blank Sheet</title>
<style>${css}</style></head><body><main><header><a class="brand" href="/"><i class="mark"></i>A Blank Sheet</a>
<a href="/">画册</a></header>${body}</main>${module ? `<script type="module" src="/assets/${module}.js"></script>` : ''}</body></html>`;
}

function heading(sheet, links = '') {
  const next = sheet.current_turn ? who(sheet.current_turn) + '落笔 · ' : '';
  return `<div class="bar"><h1>${esc(sheet.title)}</h1><div class="row"><small>${next}${esc(sheet.turn_count)} 轮 · ${esc(sheet.stroke_count)} 笔</small>${links}</div></div>`;
}

export function renderHome({ sheets = [], csrf, op_id }) {
  const cards = sheets.map(s => {
    const done = s.status === 'finished';
    const target = done ? 'replay' : s.current_turn === 'human' ? 'draw' : 'turn';
    return `<a class="card" href="${base(s)}/${target}"><img alt="" loading="lazy" src="${base(s)}/canvas.svg?rev=${esc(s.revision)}">
<strong>${esc(s.title)}</strong><small>${done ? '已结画 · 回放' : who(s.current_turn) + '落笔'}　·　${esc(s.stroke_count)} 笔</small></a>`;
  });
  return page('画册', `<h1>一张白纸</h1>
<form method="post" action="/sheets" class="row">${hidden({ csrf, op_id })}
<input aria-label="画名" name="title" placeholder="画名（可留空，最多 40 字）" size="28">
<select name="first_turn" aria-label="先手"><option value="human">先生先画</option><option value="xiaolong">小龙先画</option></select>
<button class="primary">铺开新纸</button></form>
<h2>画册 · ${cards.length}</h2>${cards.length ? `<div class="album">${cards.join('')}</div>` : '<p class="empty muted">画册还是空的。铺开一张纸，轮流添上几笔吧。</p>'}`);
}

function paper(sheet, { guide, zoom, draft_id, stroke } = {}) {
  const url = base(sheet);
  const image = stroke === undefined ? 'canvas.svg?rev=' + esc(sheet.revision) : 'frame.svg?stroke=' + esc(stroke);
  return `<div class="viewport"><div class="paper${zoom === 2 ? ' double' : ''}">
<img alt="画纸" src="${url}/${image}">
${guide && guide !== 'off' ? `<img alt="网格" src="${url}/guide.svg?step=${esc(guide)}">` : ''}
${draft_id ? `<img alt="私密试画" src="${url}/d/${encodeURIComponent(draft_id)}.svg">` : ''}</div></div>`;
}

const names = ['炭黑', '淡紫', '靛蓝', '松绿', '赭橙', '莓红'];
function pens({ color, width }) {
  return `<div class="tools" role="group" aria-label="画笔">${PALETTE.map((c, i) =>
    `<label class="swatch" title="${names[i]}"><input type="radio" name="color" value="${c}" aria-label="${names[i]}"${c === color ? ' checked' : ''}><span style="background:${c}"></span></label>`).join('')}
<label>线宽<select name="width">${WIDTHS.map(w => option(w, w, width)).join('')}</select></label></div>`;
}

export function renderTurn({ sheet, csrf, op_id, dsl = '', guide = 'off', zoom = 1,
  color = DEFAULT_STYLES.xiaolong.color, width = 3, draft_id = '', preview = false, error }) {
  const url = base(sheet);
  const view = (name, value, label, current) =>
    `<button type="submit" formaction="${url}/view" name="set_${name}" value="${value}" aria-pressed="${value === current}"${value === current ? ' class="primary"' : ''}>${label}</button>`;
  return page(sheet.title, heading(sheet, `<a href="${url}/finish">结画</a>`) +
    `<form method="post" action="${url}/preview">${hidden({ csrf, op_id, expected_revision: sheet.revision, draft_id, guide, zoom })}
<div class="tools">网格 ${GUIDES.map(g => view('guide', g, g === 'off' ? '关' : g, guide)).join('')}　缩放 ${ZOOMS.map(z => view('zoom', z, z + '×', zoom)).join('')}</div>
${paper(sheet, { guide, zoom, draft_id: preview ? draft_id : '' })}
${preview ? '<p class="notice">私密试画，仅本次会话可见。改笔后请重新试画。</p>' : ''}
${error ? `<p class="warn" role="alert">${esc(error)}</p>` : ''}
<div class="bar"><strong>小龙落笔</strong>${pens({ color, width })}</div>
<textarea name="dsl" aria-label="绘画指令" rows="7" maxlength="${LIMITS.DSL_LENGTH}" spellcheck="false" placeholder="M 200,350&#10;Q 500,90 800,350">
${esc(dsl)}</textarea>
<small>每行一条指令，M 起笔，L 直线，Q 控制点与终点。空行分笔，每轮最多 32 笔，每笔最多 12 段。</small>
<div class="tools"><button class="primary" formaction="${url}/preview">私密试画</button>
${preview ? `<button formaction="${url}/turn" name="action" value="commitTurn">确认交棒</button>
<button formaction="${url}/turn" name="action" value="commitAndFinish">提交并结画</button>` : ''}</div></form>`);
}

export function renderWaiting({ sheet, author }) {
  const dest = sheet.status === 'finished' ? 'replay' : sheet.current_turn === 'human' ? 'draw' : 'turn';
  return page(sheet.title, heading(sheet) + paper(sheet) +
    `<p>${dest === 'replay' ? '已结画' : who(author) + '请稍候，轮到' + who(sheet.current_turn) + '。'}　<a href="${base(sheet)}/${dest}">${dest === 'replay' ? '回放' : '打开画纸'}</a></p>`);
}

export function renderFinishConfirm({ sheet, csrf, op_id }) {
  return page('确认结画', heading(sheet) + paper(sheet) + `<p>仅保留已提交的笔迹。结画后可以回放，不能再添笔。</p>
<form class="row" method="post" action="${base(sheet)}/finish">${hidden({ csrf, op_id, expected_revision: sheet.revision, author: sheet.current_turn })}
<button class="primary">确认结画</button><a href="${base(sheet)}/${sheet.current_turn === 'human' ? 'draw' : 'turn'}">继续画</a></form>`);
}

export function renderReplay({ sheet, turns, strokes, stroke = sheet.stroke_count }) {
  const url = base(sheet);
  const jump = (n, label) => `<a href="${url}/replay?stroke=${esc(n)}">${esc(label)}</a>`;
  const current = strokes[stroke - 1];
  return page(sheet.title, heading(sheet, `<a class="button primary" href="${url}/animate?stroke=${esc(stroke)}">动画回放</a>`) +
    paper(sheet, { stroke }) + `<nav class="tools">${jump(0, '白纸')} ${stroke ? jump(stroke - 1, '上一笔') : ''}
${esc(stroke)} / ${esc(sheet.stroke_count)}${current ? ' · ' + who(current.author) : ''} ${stroke < sheet.stroke_count ? jump(stroke + 1, '下一笔') : ''} ${jump(sheet.stroke_count, '成品')}</nav>
<div class="tools">${turns.map(t => jump(t.first_seq - 1, `第 ${t.turn_no} 轮 · ${who(t.author)}`)).join('')}</div>
<details open><summary>笔序</summary><ol>${strokes.map(s => `<li>${jump(s.seq, `${who(s.author)} · ${s.color} · 线宽 ${s.width}`)}</li>`).join('')}</ol></details>`);
}

export function renderError({ statusCode, title, message }) {
  return page(title, `<h1>${esc(statusCode)} · ${esc(title)}</h1><p>${esc(message)}</p><a href="/">返回画册</a>`);
}

export function renderDraw({ sheet, csrf, op_id, finish = {} }) {
  const url = base(sheet);
  return page(sheet.title, heading(sheet, `<a id="draw-finish" href="${url}/finish" aria-controls="draw-finish-confirm">仅结画</a>`) +
    `<form id="draw-finish-confirm" hidden method="post" action="${url}/finish">
${hidden({ csrf: finish.csrf, op_id: finish.op_id, expected_revision: sheet.revision, author: 'human' })}
<p role="alert" class="warn">仅结画会丢弃本轮全部未提交笔迹。结画后不能再添笔。</p>
<div class="tools"><button type="button" id="draw-finish-cancel">取消继续画</button>
<button type="submit" class="warn">确认丢弃未提交笔迹并仅结画</button></div></form>
<div class="bar">${pens(DEFAULT_STYLES.human)}<div class="tools"><button id="draw-undo">撤销</button><button id="draw-clear">清空本轮</button></div></div>
<canvas id="draw-canvas" width="1000" height="700" data-sheet-id="${esc(sheet.id)}" data-revision="${esc(sheet.revision)}" data-csrf="${esc(csrf)}" data-op-id="${esc(op_id)}" data-stroke-limit="${LIMITS.HUMAN_POINTS_PER_STROKE}" data-turn-limit="${LIMITS.HUMAN_POINTS_PER_TURN}"></canvas>
<div class="tools"><button id="draw-submit" class="primary">确认交棒</button><button id="draw-submit-finish">提交并结画</button>
<button id="draw-export">导出 PNG</button><output id="draw-status">正在铺纸…</output></div>`, 'draw');
}

export function renderAnimate({ sheet, stroke = 0 }) {
  return page(sheet.title, heading(sheet, `<a href="${base(sheet)}/replay">逐笔回放</a>`) +
    `<canvas id="replay-canvas" width="1000" height="700" data-sheet-id="${esc(sheet.id)}" data-stroke="${esc(stroke)}"></canvas>
<div class="tools"><button id="replay-play" class="primary">播放</button><button id="replay-prev">上一笔</button><button id="replay-next">下一笔</button>
<input id="replay-progress" type="range" min="0" max="${esc(sheet.stroke_count)}" value="${esc(stroke)}" aria-label="笔序">
<select id="replay-speed" aria-label="速度">${[0.5, 1, 2, 4].map(v => option(v, v + '×', 1)).join('')}</select>
<select id="replay-turn" aria-label="回合"></select><button id="replay-export">导出成品 PNG</button></div>
<output id="replay-status">正在读取笔迹…</output>`, 'animate');
}
