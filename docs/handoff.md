# A Blank Sheet 开发交接与验收

这份说明对应提交 `992fa66` 的画室。新功能包括渐变填色、图层、跨轮编辑、分批写入指令、页签草稿、画作便签与隐藏封面。

要开始画画，请看[完整指令手册](commands.md)。要升级已有画册，请先看[启用和回退步骤](upgrade.md)。下图由[示例指令](sunset.txt)在经典尺寸的模拟画纸上绘制。全部验收资料均来自独立测试环境。

![用七个图层画出的银龙与月光](acceptance/silver-dragon.png)

## 继续开发时先看这里

| 要改的功能 | 入口与需要保持的行为 |
| --- | --- |
| 指令与手绘 | [协议](../src/protocol.mjs)和[解析器](../src/dsl.mjs)负责校验。整轮笔数和每笔段数没有固定上限，资源保护按文本量、提交字节、手绘采样点及编辑展开量计算。 |
| 编辑、图层与橡皮 | [画面计算](../src/assets/scene.js)按笔序还原画面。修改旧笔时追加操作，保持原笔号和历史帧。按画者区分同名层，校验归属和锁定状态。 |
| 私密试画 | [指令编辑器](../src/assets/editor.js)在本页防抖预览。[草稿](../src/assets/drafts.js)按页签、画作、角色和版本暂存。语法不完整时保留最近有效画面。手动核对后才能确认交棒。 |
| 画纸、回放与导出 | [鼠标绘画](../src/assets/draw.js)、[选笔面板](../src/assets/inspector.js)、[Canvas](../src/assets/paint.js)、[SVG](../src/svg.mjs) 和[回放](../src/assets/animate.js)共用画面计算。修改渲染时同时检查透明度、擦除、扩纸裁剪和导出。 |
| 服务与持久化 | [服务](../src/server.mjs)先取得监听端口，再备份并检查旧库。[存储](../src/store.mjs)在事务中升级到 v3，便签和封面单独记录版本。保留交棒的版本检查和重复提交保护。 |

## 画册与草稿的边界

- 画室只监听本机。两位画者共享画册，没有独立账号。隐藏封面只控制缩略图，点开作品仍然能看画。便签署名可切换。
- 自动预览不会向服务提交指令。手动试画由服务在内存中保留至多 30 分钟。过期后可在原页签返回画纸，再次核对。关闭页签、扩纸、清理浏览器数据或超过暂存容量都可能影响恢复。
- 升级之前，先让使用者保存并交棒。旧版未交棒的内容无法通过数据库备份还原。不要把两份安装目录的数据库互相覆盖。
- 测试时显式使用临时库或 `:memory:` 和随机端口。不要在已有画册上跑写入测试。请勿提交 `data/`、个人画作、便签、草稿、数据库或备份。

## 验收记录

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
node tools/verify-art.mjs data/checks/art
node tools/verify-brush.mjs data/checks/brush
node tools/verify-studio.mjs data/checks/studio
```

[迁移验收](../tools/verify-upgrade.mjs)会从本地 Git 标签读取旧版代码。在这个公开仓库的完整克隆中，先运行 `git tag --list baseline-before-color-layers-20261231`。若没有该标签，可用以下命令在本地标记已发布的旧版提交。已有标签时跳过第一行。

```sh
git tag baseline-before-color-layers-20261231 2d3087750f036b1d316eaf25045b1c5f25568bc9
node tools/verify-upgrade.mjs data/checks/upgrade
```
