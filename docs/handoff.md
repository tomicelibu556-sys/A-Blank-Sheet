# A Blank Sheet 开发交接与验收

当前版本对应 `43094de`。本轮新增「先看落笔」、最近一轮的回放、按住对比和多窗口草稿保护。沿用原来的绘画指令和交棒流程。

要开始画画，请看[完整指令手册](commands.md)。升级已有画册前请阅读[启用和回退步骤](upgrade.md)。所有截图来自隔离测试环境。

## 接棒时，先看落笔

![《看看》模拟回合停在帆上第一道弯](acceptance/turn/03-first-curve.png)

使用[《看看》70 项指令](look.txt)画一片晚霞和一艘空帆小船。交棒给鼠标端，分两笔给船帆添上红心。从[画册](acceptance/turn/01-cover.png)到[接棒页](acceptance/turn/02-before.png)，都只能看见空帆。再看[第一笔](acceptance/turn/03-first-curve.png)、[第二笔](acceptance/turn/04-after.png)和[放大后的画面](acceptance/turn/05-close-up.png)。最后一轮由指令端给月亮改色，再[导出 PNG](acceptance/turn/06-finished.png)。

| 位置 | 维护时要核对的行为 |
| --- | --- |
| [服务](../src/server.mjs)和[存储](../src/store.mjs) | v4 新增 `watch_settings`、`unseen_turns`。偏好按接棒者保存，默认关闭。交棒和待看标记在同一事务中写入。进入画室按画纸版本和回合号确认，旧页无法揭晓新回合。偏好、揭晓、便签和封面均不改动画作版本。 |
| [画册与入口](../src/html.mjs) | 待看页只引用 `before.svg`，不嵌入成品或指令。隐藏封面优先。正式播放、拖进度或跳到末帧才请求最近回合。原始全程回放仍限结画后。开关与观看状态属于共用画册，不能用于身份认证。 |
| [回合数据](../src/assets/turn-frames.js)和[播放器](../src/assets/turn-player.js) | 只提供最新正式回合的起始画面和逐步变化，省去采样时间、图层名与未出现的旧路径。局部擦除沿用原路径和遮罩，遮罩不等于删除底层数据。路径按长度展开，无轮廓填色渐显，非绘画操作按步生效。 |
| [画室对比](../src/assets/turn-tools.js) | 回看在独立的同源浮窗中运行，画室保留原草稿。私密指令页保持 `connect-src 'none'`。按住对比使用原纸面的缩放和位移，失焦和取消输入都释放。 |
| [多窗口](../src/assets/window-guard.js) | 同源窗口只广播画纸编号和正式版本。服务端校验扩纸、结画和交棒版本。旧稿留在原页签，提交回执只清理提交方对应草稿。未启用跨设备或关闭浏览器后的草稿持久化。 |

## 本轮验收

Node.js 24.16.0 的 128 项测试全部通过。7 组 Edge 159 浏览器脚本使用独立浏览器环境，端口由系统分配。四组旧版回归覆盖长指令、跨轮编辑、七轮接力、私密试画、旧画迁移和导出。以下是三组新增验收。

| 范围 | 实测 |
| --- | --- |
| [三轮交棒](acceptance/turn/evidence.json) | 封面、隐藏再显示、接棒和重新载入只请求交棒前图像。暂停时画面固定，第一笔与第二笔分别匹配鼠标原稿。重看、缩放平移、对比和收起浮窗后，视口与未合入指令保留。最后一轮终帧、完整回放和成品 PNG 像素一致。 |
| [逐帧比对](acceptance/frames/evidence.json) | 5 组共 132 帧与完整历史前缀的 Canvas 重绘逐像素相同，涵盖扩纸、同名层、擦除、恢复、改色和透明笔迹。[同一笔的两段曲线](acceptance/frames/heart-phases.png)在一半进度时仍未出现右半边。 |
| [多窗口](acceptance/windows/windows.json) | 11 项检查覆盖同画和不同画、另开试画、禁用暂存、独立浏览器、交棒、扩纸和两种结画方式。[指令旧稿](acceptance/windows/window-commands.png)、[手绘旧稿](acceptance/windows/window-brush.png)及[独立环境冲突](acceptance/windows/window-conflict.png)均可留存。 |

两个独立上下文的 Codex 复核了回放和多窗口。修复了多次擦除后的半透明合成差异、旧窗口重新取得扩纸或结画表单、独立结画未通知、复制试画后互相影响、暂存失败时丢失追加内容以及原页结画冲突时无法导出的问题。独立复验的 10 项窗口用例和 69 组共 5,864 帧历史均通过。升级前的旧网页链接缺少版本号，启用新服务后务必从画册重新进入。

## 继续开发时先看这里

| 要改的功能 | 入口与需要保持的行为 |
| --- | --- |
| 指令与手绘 | [协议](../src/protocol.mjs)和[解析器](../src/dsl.mjs)负责校验。整轮笔数和每笔段数没有固定上限，资源保护按文本量、提交字节、手绘采样点及编辑展开量计算。 |
| 编辑、图层与橡皮 | [画面计算](../src/assets/scene.js)按笔序还原画面。修改旧笔时追加操作，保持原笔号和历史帧。按画者区分同名层，校验归属和锁定状态。 |
| 私密试画 | [指令编辑器](../src/assets/editor.js)在本页防抖预览。[草稿](../src/assets/drafts.js)按页签、画作、角色和版本暂存。语法不完整时保留最近有效画面。手动核对后才能确认交棒。 |
| 画纸、回放与导出 | [鼠标绘画](../src/assets/draw.js)、[选笔面板](../src/assets/inspector.js)、[Canvas](../src/assets/paint.js)、[SVG](../src/svg.mjs) 和[回放](../src/assets/animate.js)共用画面计算。修改渲染时同时检查透明度、擦除、扩纸裁剪和导出。 |
| 服务与持久化 | [服务](../src/server.mjs)先取得监听端口，再备份并检查旧库。[存储](../src/store.mjs)在事务中升级到 v4，保留交棒的版本检查和重复提交保护。 |

## 画册与草稿的边界

- 画室只监听本机。两位画者共享画册，没有独立账号。隐藏封面只控制缩略图，点开作品仍然能看画。便签署名可切换。
- 自动预览不会向服务提交指令。手动试画由服务在内存中保留至多 30 分钟。过期后可在原页签返回画纸，再次核对。关闭页签、扩纸、清理浏览器数据或超过暂存容量都可能影响恢复。
- 升级之前，先让使用者保存并交棒。旧版未交棒的内容无法通过数据库备份还原。不要把两份安装目录的数据库互相覆盖。
- 测试时显式使用临时库或 `:memory:` 和随机端口。不要在已有画册上跑写入测试。请勿提交 `data/`、个人画作、便签、草稿、数据库或备份。

## 上版验收记录 · 992fa66

![用七个图层画出的银龙与月光](acceptance/silver-dragon.png)

Node.js 24.16.0 下的 108 项自动化测试全部通过。四组浏览器验收使用全新 Edge 会话、随机端口与模拟作品。

| 范围 | 实际结果 | 证据 |
| --- | --- | --- |
| 指令与私密草稿 | 100、100、69 项分三批合入同一轮。刷新后保留错误正文、未合入批次和上次有效画面。另一会话仍是空白。 | [试画](acceptance/art/03-sunset.png) · [错误定位](acceptance/art/01-error.png) · [记录](acceptance/art/evidence.json) |
| 长路径与导出 | 128 笔各 48 段曲线，加 15 对画线和擦除，一次交棒读回 158 项。成品 Canvas 与 PNG 逐像素一致。 | [画作导出](acceptance/art/04-lake.png) · [记录](acceptance/art/evidence.json) |
| 鼠标与精确编辑 | 一轮 78 项操作，含渐变、图层、选笔、组合与变换。刷新后恢复原图层、画笔和像素。 | [图层](acceptance/brush/02-layers.png) · [选笔](acceptance/brush/03-selection.png) · [记录](acceptance/brush/acceptance.json) |
| 七轮兼容性 | 跨轮交叠擦除、恢复、缩放、坐标与回放通过。四边扩展后原画区像素不变。 | [擦除](acceptance/studio/03-eraser.png) · [回放](acceptance/studio/06-replay.png) · [记录](acceptance/studio/evidence.json) |
| 旧画册升级 | 用旧代码生成 v2 模拟画册。核对备份及原有五张表、旧回执与画面，继续画、交棒和结画后仍可还原旧帧。 | [旧帧](acceptance/upgrade/01-legacy.png) · [续画](acceptance/upgrade/02-continued.png) · [记录](acceptance/upgrade/evidence.json) |
| 画册 | 隐藏封面后重载没有原图请求。便签修改与绘画、回放、导出独立。 | [模拟便签](acceptance/art/05-notes.png) · [隐藏封面](acceptance/art/06-cover.png) |

固定 Edge 软件栅格化方式后，晚霞示例的 SVG 和 Canvas 每个 RGB 通道最大差值为 2，取值范围为 0–255。不同设备的抗锯齿和性能可能有差异。

独立上下文复核检查了代码和运行结果，并另测 257 笔各 96 段曲线、双方同名图层与跨轮编辑。复核中发现的线宽框回车误提交、刷新后丢失当前画笔和所在层、长稿替换过慢均已修复并复验。

## 复现方法

在项目根目录运行 `node --test`。运行下列浏览器脚本还需要本机 Edge，并让 Node 能加载 Playwright。输出路径使用单独的测试目录。

```sh
node tools/verify-turn.mjs data/checks/turn
node tools/verify-frames.mjs data/checks/frames
node tools/verify-windows.mjs data/checks/windows
node tools/verify-art.mjs data/checks/art
node tools/verify-brush.mjs data/checks/brush
node tools/verify-studio.mjs data/checks/studio
```

[迁移验收](../tools/verify-upgrade.mjs)会从本地 Git 标签读取旧版代码。在这个公开仓库的完整克隆中，先运行 `git tag --list baseline-before-color-layers-20261231`。若没有该标签，可用以下命令在本地标记已发布的旧版提交。已有标签时跳过第一行。

```sh
git tag baseline-before-color-layers-20261231 2d3087750f036b1d316eaf25045b1c5f25568bc9
node tools/verify-upgrade.mjs data/checks/upgrade
```
