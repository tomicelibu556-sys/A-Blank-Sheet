import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.error('桌面快捷方式仅支持 Windows。其他系统请使用 npm start。');
  process.exit(1);
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const bin = join(root, '.launcher');
const launcher = join(bin, 'A Blank Sheet.exe');
const windows = process.env.SystemRoot;
const compiler = ['Framework64', 'Framework']
  .map(dir => join(windows, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe'))
  .find(path => existsSync(path));
if (!compiler) {
  console.error('找不到 .NET Framework 4 的 C# 编译器。仍可使用 npm start 启动画室。');
  process.exit(1);
}

mkdirSync(bin, { recursive: true });
execFileSync(compiler, [
  '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', '/codepage:65001',
  '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll',
  '/win32icon:Studio.ico', '/out:' + launcher, 'StudioLauncher.cs',
], { cwd: import.meta.dirname, stdio: 'inherit', windowsHide: true });

// Pass paths as data. The optional directory lets us test without touching the desktop.
const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const createLink = `
$ErrorActionPreference = 'Stop'
$folder = $env:STUDIO_SHORTCUT_DIR
if (!$folder) { $folder = [Environment]::GetFolderPath('DesktopDirectory') }
if (!(Test-Path -LiteralPath $folder -PathType Container)) { throw 'Shortcut folder does not exist.' }
$file = Join-Path $folder 'A Blank Sheet.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
if ((Test-Path -LiteralPath $file) -and $link.TargetPath -ne $env:STUDIO_EXE) {
  throw 'A shortcut for another copy already exists. Rename it before continuing.'
}
$link.TargetPath = $env:STUDIO_EXE
$link.WorkingDirectory = $env:STUDIO_ROOT
$link.Arguments = '"' + $env:STUDIO_NODE + '"'
$link.IconLocation = $env:STUDIO_EXE + ',0'
$link.Description = 'A Blank Sheet - Microsoft Edge'
$link.WindowStyle = 1
$link.Save()
Write-Host $file
`;
execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', createLink], {
  stdio: 'inherit', windowsHide: true,
  env: {
    ...process.env, STUDIO_SHORTCUT_DIR: process.argv[2] ? resolve(process.argv[2]) : '',
    STUDIO_ROOT: root, STUDIO_NODE: process.execPath, STUDIO_EXE: launcher,
  },
});
