import { readFileSync } from 'node:fs';
import { editState, isEdit, editingHistory, resolveScene } from './assets/scene.js';
import { CANVAS, COLOR_GROUPS, DEFAULT_STYLES, GUIDES, PALETTE, WIDTHS, ZOOMS, LIMITS } from './protocol.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
const who = author => author === 'human' ? '先生' : '小龙';
const base = sheet => '/s/' + encodeURIComponent(sheet.id);
const hidden = fields => Object.entries(fields).map(([k, v]) =>
  `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
const option = (value, label, selected) =>
  `<option value="${esc(value)}"${selected === value ? ' selected' : ''}>${esc(label)}</option>`;

const css = ['inspector','handles','workbench','turn-tools','turn-player','window-guard','private-draft',
  'moments','movie','reference','symmetry']
  .map(name=>readFileSync(new URL('./assets/'+name+'.css',import.meta.url),'utf8')).join('\n');
const basic = `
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
.card img{display:block;width:100%;aspect-ratio:10/7;object-fit:contain;background:#eae9e4;border:1px solid #deddd8}
.paper{position:relative;margin:auto;aspect-ratio:var(--ratio);width:min(100%,calc(65vh * var(--ratio)));background:white;box-shadow:0 2px 8px #25201212,0 0 0 1px #deddd8}
.paper img,.paper canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.paper img{pointer-events:none}.paper.double{width:200%}
.viewport{position:relative;overflow:auto;max-height:70vh;background:#eae9e4;padding:4px;border-radius:6px}
.viewport.interactive{height:clamp(230px,calc(100dvh - 272px),1300px);max-height:none;overflow:hidden;touch-action:none;user-select:none;padding:0;cursor:grab}
.interactive .paper{position:absolute;top:0;left:0;transform-origin:top left;margin:0}
#draw-canvas{touch-action:none;cursor:crosshair}
.viewport.moving,.viewport.moving *{cursor:grabbing!important}
#tip{position:absolute;pointer-events:none;border:1px solid #222;border-radius:50%;box-shadow:0 0 0 1px white;transform:translate(-50%,-50%)}
[hidden],.js-only{display:none!important}.ready .js-only:not([hidden]){display:inline-flex!important}.ready .static-only{display:none}
main:has(canvas,.viewport){width:min(96%,1500px);max-width:none;padding:0 0 12px}
main:has(canvas,.viewport) header{padding:11px 0}.bar h1{font-size:clamp(22px,3vw,30px);margin:12px 0}
main:has(canvas,.viewport) .tools{margin:6px 0}
main:fullscreen{background:#f6f5f1;overflow:auto;width:100%;padding:6px 12px}
main:fullscreen>header,main:fullscreen>.bar:first-of-type{display:none}
main:fullscreen .interactive{height:calc(100dvh - 155px)}
#turn-editor .interactive,main:fullscreen #turn-editor .interactive{height:clamp(240px,54dvh,1050px)}
.tools button,.tools select,.tools input,.tools summary{padding:5px 9px;font-size:14px}
.tools{font-size:14px;gap:7px}.spacer{flex:1}.tools select{min-height:34px}
input[type=range],input[type=radio]{accent-color:#6d4aff;margin:0;padding:0;vertical-align:middle}
input[type=range]{width:84px}button[aria-pressed=true]:not(.primary){color:#4321b0;background:#eeeaff;border-color:#b5a5f8}
.palette{position:relative}.palette summary{border:1px solid #d5d3cc;border-radius:7px;background:white;list-style:none}
.palette summary::-webkit-details-marker{display:none}
.palette summary i,.recent button{display:inline-block;width:19px;height:19px;border-radius:100%;box-shadow:inset 0 0 0 1px #0002;vertical-align:-4px}
.palette-body{position:absolute;top:calc(100% + 6px);left:0;padding:16px;background:white;border:1px solid #deddd8;width:min(350px,92vw);z-index:3;border-radius:12px;box-shadow:0 6px 24px #28202516}
.colors{display:grid;grid-template-columns:1fr 1fr;gap:9px 14px}.colors>div,.recent{display:flex;align-items:center;gap:4px}
.colors small,.recent small{font-size:12px;margin-right:3px}.recent{margin:12px 0;gap:7px}
.recent button{border:0;padding:0}.palette-body input[type=text]{width:140px}
.palette-body input[type=color]{padding:2px;width:33px;height:32px}
.swatch{position:relative}.swatch input{position:absolute;opacity:0}.swatch span{display:block;width:24px;height:24px;border-radius:50%;box-shadow:inset 0 0 0 1px #0002;cursor:pointer}
.swatch input:checked+span{outline:2px solid #222;outline-offset:1px}.swatch input:focus-visible+span{outline:3px dotted #222}
#coord,#zoom-label,#count{font-variant-numeric:tabular-nums}#coord{min-width:93px;text-align:right}
#count{white-space:nowrap}#alpha{min-width:38px}
#restore-list{max-width:180px}.dim input{width:98px}.dim{display:none}
form:has(option[value=custom]:checked) .dim{display:flex}.edges input{width:90px}.edges{padding:16px 0}
textarea{display:block;width:100%;font:16px/1.5 monospace;resize:vertical}
.instructions{margin-top:8px;color:#54545d;font-size:14px}.instructions summary{color:#5234ca}
@media(max-width:850px){.viewport.interactive{height:54dvh}.bar{gap:4px}.spacer{display:none}.tools{gap:5px}}
.warn{color:#a63413}.notice{padding:12px 16px;background:#ede9ff;color:#472da8;border-radius:7px}
#replay-progress{flex:1;min-width:120px;accent-color:#6d4aff}.empty{padding:60px 20px;text-align:center;background:#fff}
@media(max-width:600px){header{padding:15px 0}.tools{gap:6px}button,.button,select{padding:7px 10px}}
`;

function page(title, body, module) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · A Blank Sheet</title>
<style>${basic}
${css}</style></head><body><main><header><a class="brand" href="/"><i class="mark"></i>A Blank Sheet</a>
<a href="/">画册</a></header>${body}</main>${module ? `<script type="module" src="/assets/${module}.js"></script>` : ''}</body></html>`;
}

function provenance(sheet) {
  const origin = sheet.origin;
  return origin ? `<small class="from-paper">从 <a href="${base(origin)}/replay?stroke=${origin.seq}" target="_blank" rel="noopener">白纸 #${origin.sheet_no} · 第 ${origin.seq} 笔</a> 另画</small>` : '';
}

function heading(sheet, links = '') {
  const next = sheet.current_turn ? who(sheet.current_turn) + '落笔 · ' : '';
  return `<div class="bar"><h1>${esc(sheet.title)}</h1><div class="row">${provenance(sheet)}<small>${next}${sheet.width} × ${sheet.height} · ${esc(sheet.turn_count)} 轮 · ${esc(sheet.stroke_count)} 笔</small>${links}</div></div>`;
}

export const PAPERS = [
  { key: 'landscape', label: '横版', width: 1600, height: 1120 },
  { key: 'portrait', label: '竖版', width: 1120, height: 1600 },
  { key: 'square', label: '正方形', width: 1400, height: 1400 },
  { key: 'classic', label: '经典', ...CANVAS },
];

export function renderHome({ sheets = [], watch = [], csrf, op_id }) {
  const settings = watch.map(({author, enabled, version, token}) =>
    `<form action="/watch" method="post">${hidden({watch_author:author, watch_version:version, watch_value:enabled?'0':'1', watch_token:token})}
<button id="watch-${author}" aria-pressed="${enabled}">${who(author)}接棒 · ${enabled?'开':'关'}</button></form>`).join('');
  const cards = sheets.map(s => {
    const done = s.status === 'finished';
    const target = done ? 'replay' : s.current_turn === 'human' ? 'draw' : 'turn';
    const cover = s.hidden ? '<span class="blank-cover">封面已隐藏</span>' :
      `<img alt="" loading="lazy" src="${base(s)}/${s.pending?'before':'canvas'}.svg?rev=${esc(s.revision)}">`;
    return `<article class="album-item"><a class="card" href="${base(s)}/${target}">${cover}
<strong>${esc(s.title)}</strong><small>${s.pending ? (done?'已结画':who(s.current_turn)+'接棒')+' · 先看落笔' :
      (done ? '已结画 · 回放' : who(s.current_turn) + '落笔')+'　·　'+esc(s.stroke_count)+' 笔'}</small></a>
${provenance(s)}<div class="row"><a href="${base(s)}/notes">便签</a>
<form method="post" action="${base(s)}/cover">${hidden({ cover_version:s.cover_version,cover_token:s.cover_token,hidden:s.hidden?'0':'1' })}
<button class="cover-action">${s.hidden?'显示封面':'隐藏封面'}</button></form></div></article>`;
  });
  return page('画册', `<h1>一张白纸</h1>
<form method="post" action="/sheets" class="row" novalidate>${hidden({ csrf, op_id })}
<input aria-label="画名" name="title" placeholder="画名（可留空，最多 40 字）" size="28">
<select name="first_turn" aria-label="先手"><option value="human">先生先画</option><option value="xiaolong">小龙先画</option></select>
<select name="size" aria-label="纸张尺寸">${PAPERS.map(p => option(p.key, `${p.label} · ${p.width} × ${p.height}`)).join('')}<option value="custom">自定义</option></select>
<div class="row dim"><label>宽<input type="number" name="width" min="128" max="4096" value="1600"></label><label>高<input type="number" name="height" min="128" max="4096" value="1120"></label><small>每边 128–4096，共不超过 1200 万像素</small></div>
<button class="primary">铺开新纸</button></form>
<div class="bar album-title"><h2>画册 · ${cards.length}</h2>
<div id="watch-settings" class="tools"><strong>先看落笔</strong>${settings}
<details><summary>说明</summary><small>从下一次收到交棒开始，封面和入口先停在上一轮开始前。两人共用这本画册，进入画室后才更新封面。关闭会直接显示这位画者所有待看的新画面。</small></details></div></div>
<p class="muted">隐藏封面只替换画册缩略图，主动打开仍能查看作品。两位画者共用画册。</p>${cards.length ? `<div class="album">${cards.join('')}</div>` : '<p class="empty muted">画册还是空的。铺开一张纸，轮流添上几笔吧。</p>'}`);
}

function viewport(sheet, content, { zoom, guide } = {}) {
  const { width = CANVAS.width, height = CANVAS.height } = sheet;
  return `<div class="viewport" data-w="${width}" data-h="${height}" data-zoom="${zoom ?? 1}">
<div class="paper${zoom === 2 ? ' double' : ''}" style="--ratio:${width / height}">${content}
<img id="guide" alt="网格" data-url="${base(sheet)}/guide.svg?step="${guide && guide !== 'off' ? ` src="${base(sheet)}/guide.svg?step=${esc(guide)}"` : ' hidden'}></div><i id="tip" hidden></i></div>`;
}

function paper(sheet, { guide, zoom, draft_id, stroke } = {}) {
  const image = draft_id ? 'd/' + encodeURIComponent(draft_id) + '.svg'
    : stroke === undefined ? 'canvas.svg?rev=' + esc(sheet.revision) : 'frame.svg?stroke=' + esc(stroke);
  return viewport(sheet, `<img id="sheet-image" alt="${draft_id ? '私密试画' : '画纸'}" src="${base(sheet)}/${image}">`, { zoom, guide });
}

export function renderExpand({ sheet, csrf, op_id }) {
  const url = base(sheet);
  return page('扩展画纸', heading(sheet) + paper(sheet) +
    `<form method="post" action="${url}/expand">${hidden({ csrf, op_id, expected_revision: sheet.revision, author: sheet.current_turn })}
<p>为画纸四周留些空白。填写要增加的像素，原有笔迹会跟着纸一起平移。扩展后仍由${who(sheet.current_turn)}落笔。</p>
<div class="row edges">${[['left','左'],['right','右'],['top','上'],['bottom','下']].map(([key, label]) =>
      `<label>${label}<input name="${key}" type="number" min="0" max="3968" value="0" required></label>`).join('')}
<button class="primary">确认扩展</button><a href="${url}/${sheet.current_turn === 'human' ? 'draw' : 'turn'}">取消</a></div>
<small>只能扩展，不能裁掉。每边最长 4096 像素，总计不超过 1200 万像素。扩展会使旧版试画失效。</small></form>`);
}

function pens({ color, width, opacity = 1 }, recent) {
  const custom = !PALETTE.includes(color);
  return `<details class="palette"><summary><i style="background:${esc(color)}"></i> 调色板 ▾</summary>
<div class="palette-body"><div class="colors">${COLOR_GROUPS.map(group =>
    `<div><small>${group.label}</small>${group.colors.map(([name,c]) =>
      `<label class="swatch" title="${name} ${c}"><input type="radio" name="color" value="${c}" aria-label="${name}"${c === color ? ' checked' : ''}><span style="background:${c}"></span></label>`).join('')}</div>`).join('')}</div>
<div class="recent"><small>最近</small><span id="recent" class="row" data-colors="${esc(recent.join(','))}"></span></div>
<div class="row js-only"><input type="color" id="picker" aria-label="自选颜色" value="${esc(color)}">
<input id="custom-color" type="text" value="${esc(color)}" aria-label="HEX 或 RGB" placeholder="#RRGGBB 或 r,g,b">
<input hidden type="radio" name="color" value="${esc(color)}" id="custom-radio"${custom ? ' checked' : ''}>
<button type="button" id="eyedrop">吸管</button></div>
<small id="color-help" class="js-only">输入 #RRGGBB 或 RGB 数值，如 32,80,160</small></div></details>
<label>线宽<input name="width" aria-label="线宽" type="number" min="1" max="200" step="any" value="${esc(width)}" list="widths" required></label><datalist id="widths">${WIDTHS.map(w=>option(w,w,width)).join('')}</datalist>
<label>不透明度<input type="range" name="opacity" min="0" max="1" step="0.01" value="${esc(opacity)}"><span id="alpha">${Math.round(opacity*100)}%</span></label>`;
}

function viewTools(guide = 'off') {
  return `<label class="js-only">网格<select id="grid">${GUIDES.map(g => option(g, g === 'off' ? '关' : g, guide)).join('')}</select></label>
<button type="button" id="pan" class="js-only" title="也可按住空格或鼠标中键拖动" aria-pressed="false">拖动</button>
<button type="button" id="out" class="js-only" aria-label="缩小">−</button><output id="zoom-label" class="js-only"></output><button type="button" id="in" class="js-only" aria-label="放大">＋</button>
<button type="button" id="fit" class="js-only">适应窗口</button><button type="button" id="fullscreen" class="js-only">全屏</button>
<output id="coord"></output>`;
}

const revisionData = sheet => `data-sheet-id="${esc(sheet.id)}" data-studio-revision="${sheet.revision}"`;
function turnLink(sheet) {
  return sheet.turn_count ? `<a href="${base(sheet)}/last">回看最后一轮</a>` : '';
}
function turnTools(sheet) {
  return `<span ${revisionData(sheet)} id="turn-tools" class="js-only"${sheet.turn_count?'':' hidden'}>${sheet.turn_count ?
    '<button type="button" id="play-last">回看上一轮</button><button type="button" id="compare-last" disabled title="松开回到当前画面">按住看交棒前</button>' : ''}</span>`;
}

export function renderTurnPlayer({sheet, last, embedded, token, notes = []}) {
  const url = base(sheet);
  const enter = embedded ? '收起回放' : sheet.status === 'finished' ? '查看成品' : '进入画室';
  const title = embedded ? '' : `<div class="bar"><h1>${esc(sheet.title)}</h1>
<small>第 ${last.turn_no} 轮 · ${who(last.author)}落笔 · ${last.pending?'先看落笔，也可以直接'+enter:'回看最后一次交棒'}</small></div>`;
  return page(sheet.title, `<section id="turn-player" ${revisionData(sheet)} data-embedded="${embedded?1:0}"
data-url="/api/sheets/${esc(sheet.id)}/last?rev=${sheet.revision}">${title}
<div class="tools">${viewTools()}${observation()}</div>
${viewport(sheet, `<img id="turn-before" alt="交棒前" src="${url}/before.svg?rev=${sheet.revision}">
<canvas id="turn-canvas" width="${sheet.width}" height="${sheet.height}" hidden></canvas>`)}
<div id="turn-controls" class="tools"></div>
${last.pending ? '' : momentTray(sheet,notes,{offset:last.first_seq-1,embedded})}
<form id="turn-continue" action="${url}/reveal" method="post">
${embedded ? '' : hidden({reveal_revision:sheet.revision, reveal_turn:last.turn_no, reveal_token:token})}
<button type="submit" id="turn-enter">${enter}</button></form></section>`, 'turn-player');
}

export function renderNoTurn(sheet) {
  const target = sheet.status === 'finished' ? 'replay' : sheet.current_turn === 'human' ? 'draw' : 'turn';
  return page(sheet.title, `<h1>${esc(sheet.title)}</h1><p>还没有交棒的笔迹。</p>
<a href="${base(sheet)}/${target}">查看当前画纸</a>`);
}

export function renderMoved(sheet) {
  const dest = sheet.status === 'finished' ? 'replay' : sheet.current_turn === 'human' ? 'draw' : 'turn';
  return page('画纸已更新', `<section class="journal" ${revisionData(sheet)}><h1>画纸已在别处更新</h1>
<p id="window-guard" role="alert">旧窗口不能扩纸或结画。请保留原来的草稿，先核对现在的画面。</p>
<a href="${base(sheet)}/${dest}" target="_blank" rel="noopener noreferrer">查看当前画纸 ↗</a></section>`, 'window-guard');
}

export function renderConflict({sheet, revision, dsl}) {
  const url = base(sheet);
  const moved = revision !== sheet.revision;
  return page('画纸已更新', `<section class="journal" id="turn-conflict" ${revisionData(sheet)}
data-author="xiaolong" data-expected-revision="${revision}">
<h1>${moved ? '画纸已在别处更新' : '这次试画已失效'}</h1><p>这一份没有提交。请先保留下面的指令。旧稿不会自动合入新回合。</p>
${moved ? '' : `<p><a id="resume-draft" href="${url}/turn">返回同一页签重新试画</a></p>`}
<textarea id="conflict-dsl" aria-label="本次提交的指令" readonly rows="12">
${esc(dsl)}</textarea><div id="conflict-export" class="tools">
${sheet.turn_count ? `<a href="${url}/last" target="_blank" rel="noopener noreferrer">回看最近交棒 ↗</a>` : ''}
<a href="${url}/${sheet.status === 'finished' ? 'replay' : sheet.current_turn === 'human' ? 'draw' : 'turn'}" target="_blank" rel="noopener noreferrer">查看当前画纸 ↗</a>
</div></section>`, 'window-guard');
}

function colors(strokes, author) {
  return [...new Set(strokes.filter(s => s.author === author && s.color).map(s => s.color).reverse())].slice(0, 6);
}
function describe(s) {
  if (s.kind === 'layer') return '图层 · ' + s.layer + ' · ' + ({new:'新建',rename:'改名',visible:'显隐',opacity:'透明度',locked:'锁定',order:'排序',clip:s.value===null?'解除剪贴':'剪贴蒙版',blend:'混合模式'})[s.op];
  if (s.kind === 'edit' || s.kind === 'copy') return (s.kind === 'copy' ? '复制' : '编辑') + ' #' + s.targets.join(', #');
  if (s.erase) return '局部擦除 · 直径 ' + s.width;
  if (s.kind === 'delete') return '删除第 ' + s.target + ' 笔';
  if (s.kind === 'restore') return '恢复第 ' + s.target + ' 笔的擦除内容';
  return `${s.color} · 线宽 ${s.width}${s.opacity < 1 ? ' · ' + Math.round(s.opacity * 100) + '%' : ''}`;
}

function reference(strokes) {
  const { deleted, restored } = editState(strokes);
  return [...resolveScene(strokes).strokes, ...strokes.filter(s=>s.kind==='delete')].sort((a,b)=>a.seq-b.seq).filter(s => s.author === 'xiaolong' &&
      !deleted.has(s.seq) && !restored.has(s.seq)).map(s => {
    const p = s.commands?.[0].slice(1).map((n,i) => n + (i ? s.clip?.y ?? 0 : s.clip?.x ?? 0));
    return `<li>#${s.seq} · ${esc(describe(s))}${p ? ' · 起点 ' + esc(p.join(',')) : ''}
    <code>${isEdit(s) ? 'RESTORE' : 'DELETE'} ${s.seq}</code></li>`;
  }).join('');
}

function saveButton(studioId) {
  return `<button type="button" hidden id="private-draft" data-studio="${esc(studioId)}">私密草稿</button>`;
}

export function renderTurn({ sheet, studioId, csrf, op_id, dsl = '', guide = 'off', zoom = 1, viewport = '', slot,
  color = DEFAULT_STYLES.xiaolong.color, width = 3, opacity = 1, draft_id = '', preview = false, error, strokes = [], pending = [], integrity }) {
  const url = base(sheet);
  const view = (name, value, label, current) =>
    `<button type="submit" formaction="${url}/view" name="set_${name}" value="${value}" aria-pressed="${value === current}"${value === current ? ' class="primary"' : ''}>${label}</button>`;
  const used = dsl.trim() ? dsl.trim().split(/\n\s*\n/).length : 0;
  return page(sheet.title, heading(sheet, `${saveButton(studioId)}${journalLink(sheet)}<a id="expand" href="${url}/expand?rev=${sheet.revision}">扩展画纸</a><a id="turn-finish" href="${url}/finish?rev=${sheet.revision}">结画</a>`) +
    `<form method="post" action="${url}/preview" id="turn-editor" autocomplete="off" novalidate>${hidden({ csrf, op_id, expected_revision: sheet.revision, draft_id, guide, zoom, viewport })}
${slot ? hidden({clientPreview:slot}) : ''}
<div class="tools static-only">网格 ${GUIDES.map(g => view('guide', g, g === 'off' ? '关' : g, guide)).join('')}　缩放 ${ZOOMS.map(z => view('zoom', z, z + '×', zoom)).join('')}</div>
<div class="tools"><strong>小龙落笔</strong><a href="/commands" target="_blank" rel="noopener noreferrer">指令手册</a>${turnTools(sheet)}${observation()}<span class="spacer"></span>${viewTools(guide)}</div>
${drawingData(strokes, 'xiaolong',sheet)}<div id="studio-tools"></div>
${paper(sheet, { guide, zoom, draft_id: preview ? draft_id : '' })}
<div class="desk">${preview ? '<p class="notice" id="draft-notice">私密试画，仅本次会话可见。改笔后请重新试画。</p>' : ''}
${error ? `<p class="warn" role="alert">${esc(error)}</p>` : ''}
<div class="tools">${pens({ color, width, opacity }, colors([...strokes, ...pending], 'xiaolong'))}
<span class="spacer"></span><button type="button" id="remove-last" class="js-only">撤销末笔</button><button type="button" id="redo-last" class="js-only" disabled>重做</button>
<output id="count">本轮 ${used} 笔</output></div>
<div id="code-tools" class="tools js-only">
<button type="button" id="append-open">追加一批</button>
<button type="button" id="save-text">另存指令</button>
<button type="button" id="fold-all">分笔</button>
<label>第<input type="number" id="go-stroke" min="1"  aria-label="本轮笔号">笔</label>
<button type="button" id="go-button">定位</button>
<input type="search" id="find-text" aria-label="搜索指令" placeholder="搜索指令或颜色">
<button type="button" id="find-next">下一个</button>
<small id="position"></small>
</div>
<div id="batch" hidden><textarea id="batch-text" rows="4" wrap="off" spellcheck="false" aria-label="追加指令" placeholder="粘贴下一批指令，原文会保留。"></textarea><div class="tools"><button type="button" class="primary" id="append-apply">加入本轮</button><button type="button" id="append-close">暂时收起</button><output id="batch-note"></output></div></div>
<div id="code-box"><div id="gutter" aria-hidden="true"></div><div class="code-body"><pre aria-hidden="true" id="syntax"></pre>
<textarea name="dsl" aria-label="绘画指令" rows="7" wrap="off" data-budget="${LIMITS.DSL_LENGTH}" spellcheck="false" placeholder="M 200,350&#10;Q 500,90 800,350">
${esc(dsl)}</textarea></div></div>
<div id="outline" hidden></div>
<div class="live-line"><small id="draft-state"></small><output id="preview-status" aria-live="polite"></output><button type="button" id="goto-error" hidden>定位错误</button></div>
<div class="tools"><button class="primary" formaction="${url}/preview">私密试画</button>
${preview ? `<button formaction="${url}/turn" name="action" value="commitTurn">确认交棒</button>
<button formaction="${url}/turn" name="action" value="commitAndFinish">提交并结画</button>` : ''}
<small>M 起笔，L 直线，Q 控制点与终点。空行分笔，可分批追加。停笔时自动试画，点击「私密试画」核对后交棒。</small></div>
<details class="instructions"><summary>逐笔换色与橡皮擦 · 查看小龙的笔序</summary>
<p>左上角为 (0,0)，向右至 ${sheet.width}，向下至 ${sheet.height}。本轮从第 ${sheet.stroke_count+1} 笔开始。可在 M 前另起一行写 <code>PEN 松绿 3 0.6</code>，依次是色名或 #RRGGBB、线宽和不透明度。省略时用上方画笔。</p>
<p>写 <code>ERASE 24</code> 后换行写 M 和路径，直径可选 1–200。<code>DELETE 7</code> 整笔删除第 7 笔，<code>RESTORE 9</code> 撤销第 9 笔的擦除或删除。每次操作单独占一笔，只影响自己的线条。</p>
<ul>${reference(strokes) || '<li>还没有可修改的旧笔迹。</li>'}</ul></details></div></form>
${integrity ? `<script type="module" src="/assets/controls.js" integrity="${esc(integrity)}"></script>` : ''}`);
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

export function renderReplay({ sheet, turns, strokes, stroke = sheet.stroke_count, receipt = false, notes = [] }) {
  const url = base(sheet);
  const pinned = new Set(notes.map(n=>n.seq));
  const jump = (n, label) => `<a href="${url}/replay?stroke=${esc(n)}">${esc(label)}</a>`;
  const current = strokes[stroke - 1];
  return page(sheet.title, heading(sheet, `${journalLink(sheet)}${turnLink(sheet)}<a class="button primary" href="${url}/animate?stroke=${esc(stroke)}">动画回放</a><a class="button" href="${url}/animate?stroke=${esc(stroke)}#movie">导出视频</a>`) +
    (receipt ? `<span hidden ${revisionData(sheet)}></span>` : '') +
    paper(sheet, { stroke }) + `<nav class="tools">${jump(0, '白纸')} ${stroke ? jump(stroke - 1, '上一笔') : ''}
${esc(stroke)} / ${esc(sheet.stroke_count)}${current ? ' · ' + who(current.author) : ''} ${stroke < sheet.stroke_count ? jump(stroke + 1, '下一笔') : ''} ${jump(sheet.stroke_count, '成品')}</nav>
${momentTray(sheet,notes,{stroke})}
<div class="tools">${turns.map(t => jump(t.first_seq - 1, `第 ${t.turn_no} 轮 · ${who(t.author)}`)).join('')}</div>
<details open><summary>笔序</summary><ol>${strokes.map(s => `<li>${jump(s.seq, `${who(s.author)} · ${describe(s)}`)}${pinned.has(s.seq)?' <small class="pin-mark">有便签</small>':''}</li>`).join('')}</ol></details>`, notes.length ? 'moments' : receipt ? 'window-guard' : '');
}

export function renderError({ statusCode, title, message, recover }) {
  const link = recover ? `<p><a id="resume-draft" href="/s/${esc(recover)}/turn">返回同一页签的画纸，尝试恢复草稿</a></p>` : '';
  return page(title, `<h1>${esc(statusCode)} · ${esc(title)}</h1><p>${esc(message)}</p>${link}<a href="/">返回画册</a>`);
}

function journalLink(sheet, author = sheet.current_turn) {
  const q = author ? '?author=' + author : '';
  return `<a href="${base(sheet)}/notes${q}" target="_blank" rel="noopener noreferrer">便签</a>`;
}

const displayDate = value => new Date(value).toLocaleString('zh-CN', { hour12: false });

// Moment controls live outside the canvas. No note text is serialized into
// the drawing API, frame images, video frames or a fork's historical ink.
function momentTray(sheet,notes,{stroke,offset=0,embedded=false}={}) {
  if (!sheet.stroke_count) return '';
  const url = base(sheet)+'/moment?rev='+sheet.revision+'&amp;stroke=';
  const link = (id,label,hash) => `<a id="${id}" ${stroke ? 'href="'+url+stroke+hash+'"' : 'hidden'}
    data-hash="${hash}"${embedded?' target="_blank" rel="noopener"':''}>${label}</a>`;
  return `<div class="tools moment-tray" id="moments" data-url="${url}" data-offset="${offset}"
    ${stroke===undefined?'':'data-static="'+stroke+'"'}>
    <small id="moment-at">${stroke ? '第 '+stroke+' 笔' : '选定一笔后可留便签'}</small>
    ${sheet.status==='finished'?link('moment-fork','从这里另画','#branch'):''}
    ${link('moment-pin','给这笔留言','#comment')}
    <label class="moment-toggle"${notes.length?'':' hidden'}><input type="checkbox" id="moment-toggle" checked>显示笔迹便签</label>
    <aside id="moment-card" hidden aria-live="polite"></aside>
    <template id="moment-records">${notes.map(n=>`<article data-seq="${n.seq}"><small>第 ${n.seq} 笔 · ${who(n.author)} · ${displayDate(n.created_at)}</small><p>${esc(n.text)}</p></article>`).join('')}</template>
  </div>`;
}

export function renderPinConflict(text) {
  return page('保留留言',`<div class="journal"><h1>这张纸或便签有了变化</h1>
  <p role="alert">这次留言还没有保存。先复制下面的文字，再重新打开回放核对。</p>
  <textarea readonly rows="6" aria-label="未保存的留言">${esc(text)}</textarea></div>`);
}

export function renderMoment({sheet,seq,turn,author,notes,note_id,token,forkToken,op_id}) {
  const url = base(sheet), revision = sheet.revision;
  const from = url+'/moment?stroke='+seq+'&amp;rev='+revision;
  const back = sheet.status==='finished' ? url+'/replay?stroke='+seq : url+'/last?rev='+revision;
  const edit = (id,version,text='')=>`<form action="${url}/pin" method="post">${hidden({
    author,revision,stroke:seq,note_id:id,version,pin_token:token(id,version)})}
    <textarea rows="3" name="text" required maxlength="4000" aria-label="${version?'修改笔迹便签':'新笔迹便签'}"
      placeholder="看到这一笔时，想说什么？">
${esc(text)}</textarea><button class="primary">${version?'保存修改':'留下便签'}</button></form>`;
  const roles=['human','xiaolong'].map(a=>`<a class="button${a===author?' primary':''}" href="${from}&amp;author=${a}#comment">${who(a)}</a>`).join('');
  return page(sheet.title,`<div class="bar"><h1>${esc(sheet.title)}</h1><a href="${back}">回到回放</a></div>
    <div class="moment-page"><section><img alt="截至第 ${seq} 笔的画面" src="${url}/moment.svg?stroke=${seq}&amp;rev=${revision}">
    <p>第 ${turn.turn_no} 轮　·　${who(turn.author)}　·　全图第 ${seq} 笔</p></section>
    <div class="journal">
    ${forkToken?`<section id="branch"><h2>从这里另画</h2>
    <p>将前 ${seq} 笔连同图层和擦痕带到新纸，由${who(turn.author==='human'?'xiaolong':'human')}接笔。只可修改自己的笔迹。原画和便签留在原处，隐藏封面的设置会沿用。</p>
    <form action="${url}/fork" method="post" class="row">${hidden({op_id,revision,stroke:seq,fork_token:forkToken})}
    <input name="title" maxlength="40" placeholder="新画名（可留空）" aria-label="新画名">
    <button id="fork-submit" class="primary">铺开新纸</button></form></section>`:
    '<p class="muted">原画结画后，可以从逐笔回放另开新纸。</p>'}
    <section id="comment"><h2>给第 ${seq} 笔留言</h2><div class="tools">署名 ${roles}</div>
    <p class="muted">双方都能在回放时看到。留言不会交棒，也不进入导出。</p>
    ${edit(note_id,0)}</section>
    <section id="messages">${notes.map(n=>`<article><strong>${who(n.author)}</strong>　<small>${displayDate(n.created_at)}${n.version>1?' · 修改于 '+displayDate(n.updated_at):''}</small>
      <p>${esc(n.text)}</p>${n.author===author?`<details><summary>编辑便签</summary>${edit(n.id,n.version,n.text)}</details>`:''}</article>`).join('')}</section>
    </div></div>`);
}

export function renderDrafts({sheet, author, studioId}) {
  return page('本机草稿', `<section class="journal" id="draft-archive" data-paper="${esc(sheet.id)}" data-role="${author}" data-version="${sheet.revision}">
<h1>${esc(sheet.title)}</h1><p>${who(author)}的本机草稿 · 这里只能另存或移除。想接着画，请回画室解锁同一版草稿。</p>
<div class="tools">${saveButton(studioId)}<a href="${base(sheet)}/notes?author=${author}">返回便签</a></div></section>`, 'private-draft');
}

export function renderNotes({ sheet, author, note_id, notes, token }) {
  const url = base(sheet) + '/notes';
  const edit = (key, version, text='') => `<form action="${url}" method="post">
${hidden({ author, note_id: key, version, note_token: token(key, version) })}
<textarea aria-label="${version ? '修改便签' : '新便签'}" name="text" required rows="4" maxlength="4000" placeholder="记下今天的日期、这幅画的名字，或留给对方的一句话…">
${esc(text)}</textarea><div class="tools"><button class="primary">${version ? '保存修改' : '留下便签'}</button><small>署名 · ${who(author)}</small></div></form>`;
  const roles = ['human','xiaolong'].map(a => `<a class="button${author===a?' primary':''}" href="${url}?author=${a}">${who(a)}</a>`).join('');
  return page('画作便签', `<div class="journal"><h1>${esc(sheet.title)}</h1>
<small>画作便签　·　创作于 ${displayDate(sheet.created_at)}</small>
<div class="tools">我以谁的身份留言　${roles}<a href="${base(sheet)}/drafts?author=${author}">管理本机草稿</a></div>
<p class="muted">两人共享便签。可以切换署名，各自编辑。便签与交棒、画面和导出相互独立。</p>
${edit(note_id, 0)}
${notes.map(n=>`<article><div class="bar"><strong>${who(n.author)}</strong><small>${displayDate(n.created_at)}${n.version>1?'　修改于 '+displayDate(n.updated_at):''}</small></div>
<p>${esc(n.text)}</p>${n.author===author ? `<details><summary>编辑便签</summary>${edit(n.id,n.version,n.text)}</details>` : ''}</article>`).join('')}
</div>`);
}

export function renderManual(raw, example, boat, light) {
  const guide = raw.split(/^```[^\n]*$/gm).map((block,i)=>{
    if (i%2) return `<pre>${esc(block.trim())}</pre>`;
    return esc(block.trim()).replace(/^#{1,4} (.+)$/gm,'<h2>$1</h2>').replace(/`([^`\n]+)`/g,'<code>$1</code>');
  }).join('');
  return page('绘画指令', `<article class="manual"><p>跳到试画指令　<a href="#look">看看 ↓</a>　<a href="#sample">银龙与月光 ↓</a>　<a href="#moonlight">借一点月光 ↓</a></p>
<div>${guide}</div><h2 id="look">看看 · 留一面空帆给下一位画者</h2>
<pre>${esc(boat?.trim())}</pre><h2 id="sample">银龙与月光 · 复制到空白画纸试画</h2>
<pre>${esc(example.trim())}</pre><h2 id="moonlight">借一点月光 · 接在《银龙与月光》后面</h2>
<p>试画上面那幅画后，点「追加一批」，把下方整段加入本轮。放大看看朝月亮的龙角和鼻尖。试着隐藏「暖金」或「借月光」层，再看光线的变化。</p>
<pre>${esc(light.trim())}</pre></article>`);
}

function drawingData(strokes, author, sheet) {
  // Share the geometry needed for selection, never the original sampling
  // timestamps or the other artist's discarded revisions.
  const data = editingHistory(strokes, author).map(({ start_ms, turn_no, ...s }) => {
    if (s.points) s.points = s.points.map(([x,y]) => [x,y]);
    if (turn_no) s.round = turn_no;
    return s;
  });
  return `<template id="committed" data-round="${sheet.turn_count+1}">${esc(JSON.stringify(data))}</template>`;
}

function observation() {
  return `<button id="lens" type="button" class="js-only" aria-pressed="false">放大镜</button>
<details id="jump" class="js-only"><summary>坐标</summary><div class="row">
<label>X <input type="number" step="any" id="jump-x"></label><label>Y <input type="number" step="any" id="jump-y"></label>
<button type="button" id="jump-go">前往</button><small id="jump-message"></small></div></details>`;
}

export function renderDraw({ sheet, studioId, csrf, op_id, finish = {}, strokes = [] }) {
  const url = base(sheet);
  return page(sheet.title, heading(sheet, `${saveButton(studioId)}${journalLink(sheet)}<a id="expand" href="${url}/expand?rev=${sheet.revision}">扩展画纸</a><a id="draw-finish" href="${url}/finish?rev=${sheet.revision}" aria-controls="draw-finish-confirm">仅结画</a>`) +
    `<form id="draw-finish-confirm" hidden method="post" action="${url}/finish">
${hidden({ csrf: finish.csrf, op_id: finish.op_id, expected_revision: sheet.revision, author: 'human' })}
<p role="alert" class="warn">仅结画会丢弃本轮全部未提交笔迹。结画后不能再添笔。</p>
<div class="tools"><button type="button" id="draw-finish-cancel">取消继续画</button>
<button type="submit" class="warn">确认丢弃未提交笔迹并仅结画</button></div></form>
<div class="tools">${pens(DEFAULT_STYLES.human, colors(strokes,'human'))}
<button data-mode="pen" aria-pressed="true">画笔</button><button data-mode="erase" aria-pressed="false">橡皮擦</button>
<button data-mode="delete" aria-pressed="false" title="点击自己的线条删除整笔">整笔删</button>
<label id="eraser-settings" hidden>直径<input id="eraser" type="range" min="1" max="${LIMITS.ERASER_MAX}" value="24"><output id="diameter">24</output></label>
<span class="spacer"></span><select hidden id="restore-list" aria-label="恢复以前的擦除"></select>
<button id="draw-undo">撤销</button><button id="draw-redo">重做</button><button id="draw-clear">清空本轮</button>
<output id="count"></output></div>
<div class="tools">${viewTools()}${observation()}${turnTools(sheet)}<span class="spacer"></span><small id="hint">滚轮缩放 · 空格拖动 · 只擦自己的笔迹</small></div>
<div id="studio-tools"></div>${drawingData(strokes,'human',sheet)}
${viewport(sheet, `<canvas id="draw-canvas" width="${sheet.width}" height="${sheet.height}" data-sheet-id="${esc(sheet.id)}" data-revision="${esc(sheet.revision)}" data-csrf="${esc(csrf)}" data-op-id="${esc(op_id)}" data-byte-limit="${LIMITS.HUMAN_BODY_BYTES}" data-turn-limit="${LIMITS.HUMAN_POINTS_PER_TURN}"></canvas>`)}
<div class="tools"><button id="draw-submit" class="primary">确认交棒</button><button id="draw-submit-finish">提交并结画</button>
<button id="draw-export">导出 PNG</button><output id="draw-status">正在铺纸…</output></div>`, 'draw');
}

export function renderAnimate({ sheet, stroke = 0, notes = [] }) {
  return page(sheet.title, heading(sheet, `${journalLink(sheet)}${turnLink(sheet)}<a href="${base(sheet)}/replay">逐笔回放</a>`) +
    `<div class="tools">${viewTools()}${observation()}</div>${viewport(sheet, `<canvas id="replay-canvas" width="${sheet.width}" height="${sheet.height}" data-sheet-id="${esc(sheet.id)}" data-stroke="${esc(stroke)}"></canvas>`)}
<div class="tools"><button id="replay-play" class="primary">播放</button><button id="replay-prev">上一笔</button><button id="replay-next">下一笔</button>
<input id="replay-progress" type="range" min="0" max="${esc(sheet.stroke_count)}" value="${esc(stroke)}" aria-label="笔序">
<select id="replay-speed" aria-label="速度">${[0.5, 1, 2, 4].map(v => option(v, v + '×', 1)).join('')}</select>
<select id="replay-turn" aria-label="回合"></select><button id="replay-export">导出成品 PNG</button>
<button type="button" id="replay-movie" aria-haspopup="dialog" disabled>导出视频</button></div>
<output id="replay-status">正在读取笔迹…</output>${momentTray(sheet,notes)}`, 'animate');
}
