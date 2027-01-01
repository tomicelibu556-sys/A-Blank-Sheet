# A Blank Sheet 开发交接与验收

本版为 v7，开发提交 `e156214`，桌面提交 `e3adb71`。两个目录的源码、测试、画室手册及三个指令示例已经逐项核对。[启用与回退](upgrade.md)说明了如何保留旧画册和未交棒的内容。[指令手册](commands.md)新增水波和两笔爱心两个可直接运行的例子。

## 看看 · 先看落笔

[播放 20.92 秒的模拟回放](acceptance/v7/moments/look.webm) · [回到第 70 笔](acceptance/v7/moments/02-note.png) · [另开新纸](acceptance/v7/moments/03-open.png) · [第一道弯](acceptance/v7/moments/05-half.png) · [成品 PNG](acceptance/v7/moments/finished.png)

试画来自 [70 项指令的《看看》](look.txt)。模拟的第二位画者在帆上画了两笔。测试又从第 70 笔另开一幅画，给它画了不同的结尾。首次进入新纸时的全画面像素与原画第 70 笔一致。新纸续画后，重新检查原画的历史帧、成品和留言，均与之前相同。[像素摘要](acceptance/v7/moments/evidence.json) · [下载后重新解码](acceptance/v7/moments/decode.json)

## v7 功能与边界

| 位置 | 行为与实现 |
| --- | --- |
| 逐笔与动画回放 | 「从这里另画」仅在已结画、已揭晓的作品上可用。选定一笔后预览并确认，按当时最后落笔的作者交给另一位。新纸保存独立的历史前缀和来源，保留作者、原笔号、图层、擦除与旧纸裁剪。沿用隐藏封面，便签、草稿和旧回执都不复制。追加笔迹仍检查归属和锁定。[存储](../src/store.mjs) · [新纸](acceptance/v7/moments/04-paper.png) |
| [笔迹便签](../src/assets/moments.js) | 「给这笔留言」只指向已经完成的笔。未结画时只开放揭晓后的最近一轮，内嵌回放另开留言页，原编辑器留在原地。结画后才可访问全部笔序，防止从新纸回放看到原画尚未开放的历史。共用画册的署名可选，双方没有独立账号。修改需匹配原署名和便签版本。[本轮留言](acceptance/v7/moments/01-turn.png) |
| [局部柔化](../src/assets/paint.js) | 选笔定中心或写 SOFTEN，每笔保留一处可调整的圆形区域，内圈 65% 全强度，外圈渐弱。先独立渲染这笔和整笔柔边，再混合模糊与清晰部分，之后应用擦痕与图层。移动、旋转、复制和缩放带走柔化位置。可独立移除，不做混色推抹。[选笔](acceptance/v7/soft-controls/01-position.png) · [对照](acceptance/v7/soft/01-soft.png) · [试画与交棒](acceptance/v7/soft-controls/evidence.json) |
| [对称轴](../src/assets/symmetry.js) | 先生一笔手势生成一对普通笔迹，一次撤销。小龙每个 MIRROR 块生成一笔镜像，也可在面板中追加镜像。保守检查可能相交的擦痕，避免复制出已擦去的线。镜像后可单侧修改，橡皮始终只擦一侧。[调轴](acceptance/v7/symmetry/01-axis.png) · [双翼](acceptance/v7/symmetry/02-wings.png) · [双角](acceptance/v7/symmetry/04-horns.png) · [验证](acceptance/v7/symmetry/evidence.json) |
| [参考图](../src/assets/reference.js) | 用户手动选一张本地图片。只在当前画页内存中，支持移动、缩放、调透明度和隐藏。无网络上传，不进回放、成品、吸管或加密草稿。刷新、离开和交棒清除。PNG、JPEG、WebP 最大 16 MiB、8192 边长、2400 万像素。显示副本长边最多 4096、总计最多 800 万像素。[导入](acceptance/v7/reference/01-private-overlay.png) · [干净导出](acceptance/v7/reference/04-replay-export.png) · [验证](acceptance/v7/reference/evidence.json) |
| [回放视频](../src/assets/movie.js) | 完整正式笔序在本机 WebCodecs 编码为无声 WebM VP8，25 帧每秒，0.5–64 倍速，每笔至少一帧。保留手绘采样间隔或将单次长停顿限制在 600 毫秒，省略交棒间的等待。先按原尺寸绘制，输出等比适配偶数尺寸，长边上限 1920、总计 2,073,600 像素。单次最多 30 分钟或 128 MiB。编码器不可用时仍可回放和导出 PNG。[生成完成](acceptance/v7/movie/03-ready.png) · [三次下载解码](acceptance/v7/movie/evidence.json) |
| 升级 | v7 为另画来源和笔迹便签增加 `origins` 与 `stroke_notes`。不改写旧画的笔迹。服务取得端口后先给 v1–v6 旧库创建完整性校验通过的备份。旧程序无法读 v7。开发前备份和正式启用时的备份用途不同。[v2 与 v4](acceptance/v7/upgrade/evidence.json) · [v5 加密草稿](acceptance/v7/vault/v5.json) · [v6 加密草稿](acceptance/v7/vault/v6.json) |

## v7 验收与独立复核

两个本地仓库分别运行 Node.js 24.16.0 的 214 项测试，全部通过。另在新建的 Edge 159.0.4402.78 配置和随机端口跑过 20 组浏览器验收，包含动态生成的模拟画册、手绘和本机加密草稿。所有写入均使用独立测试环境。没有用任何私人画作或草稿做验收。[测试清单与源码标识](acceptance/v7/verification.json) · [长指令](acceptance/v7/art/evidence.json) · [交棒](acceptance/v7/turn/evidence.json) · [多窗](acceptance/v7/windows/evidence.json) · [逐帧](acceptance/v7/frames/evidence.json) · [重启恢复](acceptance/v7/vault/evidence.json)

三位未继承开发对话的 Codex 分别查看实际改动和隔离运行结果，发现并复测了以下问题。

- 快速播放跨越多个笔序时可能漏掉留言。现按经过的笔序收集，手动定位仍只显示目标笔。[4 倍速](acceptance/v7/review/fast.json)和[8 倍速](acceptance/v7/review/turn.json)复验通过。另从 v6 代码生成模拟旧库，12 个另画切点共核对 90 帧，SVG 一致。
- 隐藏参考图后居中适配会意外显示图片，无轮廓手绘导出时忽略长停顿。修复后用包含 5 秒间隔的纯填色路径，分别下载并解码出 2.68 秒和 7.08 秒的视频。[媒体复核](acceptance/v7/review/media.json)
- 柔化时未应用的路径可能被覆盖，角点处的竖轴旋转手柄可能消失，局部滤镜可能干扰远处的曲线边缘。增加[路径保护](acceptance/v7/review/guard-recheck.json)，修正[角点手柄](acceptance/v7/review/axis-oblique-final.json)，并用整数边界对齐 SVG 滤镜源。[旧作对照](acceptance/v7/review/legacy-compare.json)共 26 例，原始 SVG 字节一致，Canvas 的 6,656,000 个通道值完全相同。

**画面精度**　[11 组标准柔化样例](acceptance/v7/soft/evidence.json)的软件渲染最大单通道差为 3/255，[默认图形加速](acceptance/v7/soft/gpu.json)为 4/255。软件渲染另测 [640 组几何和透明度](acceptance/v7/review/soft-region.json)及 [280 组混合渐变](acceptance/v7/review/gradient-region.json)。[默认加速的随机复测](acceptance/v7/review/random-region-gpu.json)中，640 组里有 4 组扩纸后的曲线在柔化范围外各出现 1–2 个抗锯齿像素差异，最大单通道差为 56/255。没有观察到笔迹或坐标改变。WebM 有损压缩，不能用于像素级备份。本轮只验证了 Edge，未用实体触控笔测试。

## v6 历史记录

上版验收的代码是 `7efde96`，使用 v6 格式。v4 发布基线为 `8f067f2`，v5 草稿和擦痕检查点为 `405a3bc`。本版保留这两项进展，加入剪贴蒙版、图层混合与可视化调曲线。旧画不重写，继续通过新操作修改自己的旧笔。

要开始画画，请看[完整指令手册](commands.md)。升级已有画册前请阅读[启用和回退步骤](upgrade.md)。所有截图来自隔离测试环境。

## v6 交付

在经典画纸上用小龙指令试画[银龙与月光](sunset.txt)，再把[借一点月光](moonlight.txt)的 18 项指令加入本轮。原来的 269 项保持不变。也可以只试手册中银鳞的小例子。

| 功能 | 位置和约定 |
| --- | --- |
| 剪贴和混合 | [指令解析](../src/dsl.mjs)与[面板](../src/assets/inspector.js)共用混合模式。下方同作者独立层以创建笔号绑定，重命名保留引用。来源可锁定，禁止嵌套、反向排序和跨作者引用。光层的路径独立，底图移动时照亮的范围会改变。 |
| 合成与选笔 | [Canvas](../src/assets/paint.js)和 [SVG](../src/svg.mjs)先处理来源层的透明度、柔边和擦除，再剪贴，最后按层混合。画布复用一张原尺寸的来源蒙版，选笔只读鼠标附近的 64×64 像素。大量交错来源的重复渲染在[场景](../src/assets/scene.js)内逐步校验，临近预算时按实际遮罩去重。 |
| 曲线 | [控制点](../src/assets/handles.js)只画在交互浮层。拖放或方向键微调追加普通 EDIT，保持旧笔序。拉弯手绘时仅把两个显示锚点之间的采样换成 Q。局部改形沿用路径替换的规则，擦痕与渐变留在原位。整笔变换会带走缺口。 |
| 私密草稿 | [加密存储](../src/assets/vault.js)和[恢复界面](../src/assets/private-draft.js)按画册、画纸、角色、版本隔离。主动开启后用口令加密正文并保存于浏览器 IndexedDB。口令不上传，无找回机制。列表里的画作标识、角色和时间等元数据可见。两窗写入冲突另存副本。交棒后保留加密稿，可在便签中管理。 |
| 擦痕随行 | 新修改的 `followCuts` 记录让平移、旋转、缩放、换层和复制携带擦痕。旧事件仍按原规则解释。撤销擦除会检查所有受影响的图层锁。 |
| 升级 | v5 增加画册标识，v6 只升版本号，防止旧程序误读新图层。开服时先取得端口，发现 v1–v5 库时创建、验证一致性备份，再在事务中升级。保留原来的网站地址与浏览器配置才能继续用本机加密稿。 |

## v6 验收与独立复核

Node.js 24.16.0 的 178 项测试全部通过。浏览器使用全新或专为测试建立的 Edge 159 配置、独立临时库或内存库以及系统分配的端口。14 个浏览器脚本另加一次从真实 v5 代码恢复加密草稿的运行。下表均为模拟数据。

| 范围 | 证据 |
| --- | --- |
| 两位画者 | [面板与指令](acceptance/layer-tools/evidence.json)验证同名层隔离、排序、锁定、改名、源层擦痕穿透、隐藏、重载和撤销重做。[面板](acceptance/layer-tools/02-panel.png) · [287 项指令的银龙成品](acceptance/layer-tools/03-moonlight.png) |
| 剪贴与混合 | [月下归帆](acceptance/light/03-moonlight.png)三轮 412 步。[逐像素结果](acceptance/light/evidence.json)包含 956,771 个命中探针、交错来源、移动擦痕、正式交棒、回放和两次 PNG。该例 Canvas 与 SVG 的最大通道差为 1，PNG 与对应 Canvas 一致。 |
| 曲线 | [三轮 17 笔](acceptance/handles/evidence.json)覆盖缩放平移、长曲线分页、键盘、失焦或取消、未完成的指令、对方和锁定笔迹、跨轮扩纸、历史和导出。[调整中](acceptance/handles/01-preview.png) · [鼠标手绘](acceptance/handles/03-freehand.png) · [扩纸后](acceptance/handles/05-expanded.png) |
| 私密草稿 | [两次独立浏览器与服务重启](acceptance/vault/vault.json)后恢复未完成正文、待追加批次、有效图像、当前层和撤销重做。错口令无法查看，双窗口分叉后两份都能打开。[解锁前](acceptance/vault/02-locked.png) · [分叉](acceptance/vault/03-fork.png) · [配额和归档](acceptance/private/evidence.json) · [后退缓存](acceptance/return/evidence.json) |
| 擦痕与迁移 | [七轮 23 笔](acceptance/cuts/evidence.json)覆盖移动、重复复制、跨层、共同擦痕与恢复。[回放](acceptance/cuts/04-replay.png) · [历史 v2 和 v4 模拟库](acceptance/upgrade/v6.json) · [v5 加密稿升级复测](acceptance/vault-v5/vault.json) |
| 本版旧功能回归 | [画室](acceptance/v6/studio.json) · [画笔](acceptance/v6/brush.json) · [长指令](acceptance/v6/art.json) · [先看落笔](acceptance/v6/turn.json) · [逐帧核对](acceptance/v6/frames.json) · [多窗口](acceptance/v6/windows.json) |

两位独立上下文的 Codex 检查代码并各自用隔离画册复测。曲线复核发现重合圆点被误认成锚点、面板重新展开丢失未应用路径，均已修复，[原场景复测](acceptance/review/curve.json)通过。另有 120 组共 6,000 次顺放和跳转与完整重绘的绘制调用一致。图层复核发现空层橡皮误占预算和单像素画布边缘漏选。修复后[原预算案例](acceptance/review/budget.json)、[原选取案例](acceptance/review/hit-child.json)通过。[交错场景](acceptance/review/interleave.json)的 6,075 个接棒帧和 675 个编辑视图与整图重绘逐像素一致。

扩大画布后，复核者还发现长斜线跨分界和半透明边缘取整的偏差。选笔改为复用原尺寸蒙版和绘制所用的透明度合成步骤。复测覆盖[长斜线](acceptance/review/seams.json)、[四档透明度](acceptance/review/round-quick.json)和原选取案例，合计 2,061,892 个采样点无漏选或误选。[18 个预算临界检查](acceptance/review/limits.json)和[2,160 次随机预算比对](acceptance/review/budget-random.json)均符合预期。

浏览器对照以 Edge 的软件绘制路径为准。不同浏览器或加速方式对抗锯齿与滤镜的取整可能不同。不能把某个案例的零差异外推到所有平台。实体触控笔尚未验收。请在模拟画册测试，不要拿已有作品做迁移实验。

## v4 延续功能 · 接棒时，先看落笔

![《看看》模拟回合停在帆上第一道弯](acceptance/turn/03-first-curve.png)

使用[《看看》70 项指令](look.txt)画一片晚霞和一艘空帆小船。交棒给鼠标端，分两笔给船帆添上红心。从[画册](acceptance/turn/01-cover.png)到[接棒页](acceptance/turn/02-before.png)，都只能看见空帆。再看[第一笔](acceptance/turn/03-first-curve.png)、[第二笔](acceptance/turn/04-after.png)和[放大后的画面](acceptance/turn/05-close-up.png)。最后一轮由指令端给月亮改色，再[导出 PNG](acceptance/turn/06-finished.png)。

| 位置 | 维护时要核对的行为 |
| --- | --- |
| [服务](../src/server.mjs)和[存储](../src/store.mjs) | v4 新增 `watch_settings`、`unseen_turns`。偏好按接棒者保存，默认关闭。交棒和待看标记在同一事务中写入。进入画室按画纸版本和回合号确认，旧页无法揭晓新回合。偏好、揭晓、便签和封面均不改动画作版本。 |
| [画册与入口](../src/html.mjs) | 待看页只引用 `before.svg`，不嵌入成品或指令。隐藏封面优先。正式播放、拖进度或跳到末帧才请求最近回合。原始全程回放仍限结画后。开关与观看状态属于共用画册，不能用于身份认证。 |
| [回合数据](../src/assets/turn-frames.js)和[播放器](../src/assets/turn-player.js) | 只提供最新正式回合的起始画面和逐步变化，省去采样时间、图层名与未出现的旧路径。局部擦除沿用原路径和遮罩，遮罩不等于删除底层数据。路径按长度展开，无轮廓填色渐显，非绘画操作按步生效。 |
| [画室对比](../src/assets/turn-tools.js) | 回看在独立的同源浮窗中运行，画室保留原草稿。私密指令页保持 `connect-src 'none'`。按住对比使用原纸面的缩放和位移，失焦和取消输入都释放。 |
| [多窗口](../src/assets/window-guard.js) | 同源窗口只广播画纸编号和正式版本。服务端校验扩纸、结画和交棒版本。旧稿留在原页签，提交回执只清理提交方对应的普通暂存。加密稿在原浏览器内另行管理，未启用跨设备同步。 |

## v4 验收记录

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
| 服务与持久化 | [服务](../src/server.mjs)先取得监听端口，再备份并检查旧库。[存储](../src/store.mjs)在事务中升级到 v7，保留交棒的版本检查和重复提交保护。 |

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
node tools/verify-vault.mjs data/checks/vault
node tools/verify-private.mjs data/checks/private
node tools/verify-return.mjs data/checks/return
node tools/verify-cuts.mjs data/checks/cuts
node tools/verify-light.mjs data/checks/light
node tools/verify-layer-tools.mjs data/checks/layer-tools
node tools/verify-handles.mjs data/checks/handles
node tools/verify-moments.mjs data/checks/moments
node tools/verify-soft.mjs data/checks/soft
node tools/verify-soft-controls.mjs data/checks/soft-controls
node tools/verify-symmetry.mjs data/checks/symmetry
node tools/verify-reference.mjs data/checks/reference
node tools/verify-movie.mjs data/checks/movie
```

[迁移验收](../tools/verify-upgrade.mjs)会从本地 Git 标签读取旧版代码。在这个公开仓库的完整克隆中，先运行 `git tag --list baseline-before-color-layers-20261231`。若没有该标签，可用以下命令在本地标记已发布的旧版提交。已有标签时跳过第一行。

```sh
git tag baseline-before-color-layers-20261231 2d3087750f036b1d316eaf25045b1c5f25568bc9
node tools/verify-upgrade.mjs data/checks/upgrade
node tools/verify-vault.mjs data/checks/vault-v5 --from-v5
node tools/verify-vault.mjs data/checks/vault-v6 --from-v6
```

升级脚本还读取 v4 发布提交 `8f067f2`，最后两条指令分别读取 v5 检查点 `405a3bc` 和 v6 检查点 `93cb9e9`。旧代码均从本地 Git 导出到临时目录，只生成模拟画作与测试草稿。测试不需要复制现有画册。
