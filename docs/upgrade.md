# 画室更新与旧版回退

## 启用

1. 先在旧版画室完成手上这一轮。请确认需要保留的笔迹已经交棒。手里的指令可以另存一份。旧版页面里尚未提交的鼠标笔迹和内存试画无法由数据库备份恢复。
2. 等两个人都不再使用画室，再让旧服务正常退出。用命令行启动的可以在原窗口按 Ctrl+C。桌面版也可以等下一次正常重启电脑。旧服务运行时，再点桌面快捷方式会继续打开旧画室。
3. 在原安装目录启动 `node src/server.mjs`，或双击原来的 A Blank Sheet 快捷方式。请只启动一份，避免两份目录各建一本画册。原来的本机地址和数据目录保持不变。
4. 第一次从旧版启动时，画室先取得端口，随后用 SQLite 一致性备份将当时已提交的内容保存到 `data/backups/before-v3-*.sqlite`，校验通过后才会升级。若提示正在备份，请稍候。若校验失败，保留原目录并检查磁盘空间。
5. 新开一张「经典」纸，选择「小龙先画」。看到「画笔与填色」「图层」「追加一批」就已启用。想试一幅完整的画，可把 [银龙与月光](sunset.txt) 粘进指令框。全程都可以停在私密预览，只有主动交棒才写入画作历史。

## 记住草稿的边界

- 当前浏览器页签会尝试保存未交棒内容，包括尚未加入的小龙批次、有效画笔设置和选定图层。刷新后默认回到画笔，以免意外擦除。用原页签和同一版本的画纸继续。手动试画链接过期时，点「返回同一页签的画纸」，核对恢复的内容后再次私密试画。
- 暂存和内存试画都不属于数据库备份。浏览器可能禁用或限制暂存。留意画面提示，离开前可点「另存指令」，同时记下默认画笔设置。手绘页的 PNG 是当前图像，无法恢复为可编辑笔迹。
- 画室仍由两个人共用，没有独立账号。使用同一台电脑时，不要交换正在编辑的标签页或其副本。便签署名可切换，隐藏封面只影响画册缩略图。
- 扩纸会改变坐标和版本。先交棒或另存，再扩纸。

## 保留新画作的回退办法

本次本地更新在两份仓库各自建立了同名 Git 标签 `baseline-before-color-layers-20261231`。标签只保存程序，画册需单独备份。标签仅在本地创建，其他电脑克隆的仓库可能没有这个标签。

1. 两人都停笔并确认交棒后，退出画室。另存当前完整的 `data/` 目录，包含同一时间的主库、日志和备份。保留新版目录，升级后继续创作的内容与便签都在其中。
2. 在对应的仓库根目录运行下面的 PowerShell 命令。它们会在旁边创建一个独立旧版目录，并把**本次升级前**的备份复制进去。仅在已经升级为 v3、且已确认最新的 `before-v3-*.sqlite` 属于本次启用时使用。如果有多份，请先按时间核对。旧版无法读取 v3 数据。

```powershell
$copy = Get-ChildItem -LiteralPath data/backups -Filter 'before-v3-*.sqlite' |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (!$copy) { throw '请先核对升级前的备份' }
if (Test-Path -LiteralPath ../BlankSheet-v2) { throw '旧版目录已经存在，请先检查' }
git worktree add --detach ../BlankSheet-v2 baseline-before-color-layers-20261231
if ($LASTEXITCODE) { throw '未创建旧版工作目录' }
New-Item -ItemType Directory -Path ../BlankSheet-v2/data -ErrorAction Stop
Copy-Item -LiteralPath $copy.FullName -Destination ../BlankSheet-v2/data/studio-v1.sqlite -ErrorAction Stop
node ../BlankSheet-v2/src/server.mjs
```

3. 在原本机地址核对这本旧画册。回退演练时请勿继续创作，独立副本与新版不会自动合并。要回到新版，退出旧版服务，再从原目录启动。若从未启用新版，也无须恢复任何数据库，可以用标签在独立目录检查旧代码。

切勿用旧快照覆盖唯一一份现有画册，也不要把新旧两个时间点的 SQLite 主库与 WAL 混在一起。
