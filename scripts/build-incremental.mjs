/**
 * 增量編譯：逐段比對輸入檔的雜湊，只重做有變動的段落。
 *
 *   web        src → dist（tsc 增量＋vite）
 *   shell      Electron 外殼與相依套件 → release/win-unpacked（只在版本・套件・圖示變動時重建）
 *   app        dist＋electron → 只重打 app.asar
 *   payload    只更新 app-payload.zip 內有變動的檔案
 *   installer  安裝・更新・解除安裝程式（csc）
 *
 * 用法：node scripts/build-incremental.mjs [--app] [--force]
 *   --app    做到可執行的 release/win-unpacked 為止，不產生安裝程式
 *   --force  忽略快取全部重做
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const args = new Set(process.argv.slice(2));
const CACHE = '.build-cache';
const STATE = `${CACHE}/state.json`;
const STAGE = `${CACHE}/app`; // app.asar 的展開內容
const UNPACKED = 'release/win-unpacked';
const ASAR = `${UNPACKED}/resources/app.asar`;
const ZIP = 'installer/app-payload.zip';
const SETUP = '蕉葉堂商賣台帳_安裝程式.exe';
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

fs.mkdirSync(CACHE, { recursive: true });
let state = {};
if (!args.has('--force')) {
  try {
    state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    // 沒有快取：全部重做
  }
}
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));

/** 列出檔案雜湊；輸入可為檔案或資料夾，不存在者略過 */
function hashFiles(inputs, base = '.') {
  const out = {};
  const visit = (p) => {
    const st = fs.statSync(path.join(base, p), { throwIfNoEntry: false });
    if (!st) return;
    if (st.isDirectory()) for (const n of fs.readdirSync(path.join(base, p)).sort()) visit(p === '.' ? n : `${p}/${n}`);
    else out[p] = crypto.createHash('sha256').update(fs.readFileSync(path.join(base, p))).digest('hex');
  };
  inputs.forEach(visit);
  return out;
}
const digest = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const node = (script, ...a) => execFileSync(process.execPath, [script, ...a], { stdio: 'inherit' });
const powershell = (file, ...a) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...a], { stdio: 'inherit' });

/** 輸入未變且產物仍在就略過；先清掉舊雜湊，中途失敗時下次必定重做 */
function stage(name, key, outputs, run) {
  const h = digest(key);
  if (state[name] === h && outputs.every((o) => fs.existsSync(o))) {
    console.log(`［略過］${name}`);
    return false;
  }
  const t = Date.now();
  console.log(`［執行］${name}`);
  delete state[name];
  save();
  run();
  state[name] = h;
  save();
  console.log(`［完成］${name} ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return true;
}

stage('web', hashFiles(['src', 'public', 'index.html', 'vite.config.ts', 'tsconfig.json', '.env', 'package-lock.json']), ['dist/index.html'], () => {
  node('node_modules/typescript/bin/tsc', '--incremental', '--tsBuildInfoFile', `${CACHE}/tsc.tsbuildinfo`);
  node('node_modules/vite/bin/vite.js', 'build');
});

const { scripts, ...shellPkg } = pkg;
stage('shell', { pkg: shellPkg, files: hashFiles(['package-lock.json', 'app.ico']) }, [ASAR], () => {
  node('node_modules/electron-builder/cli.js', '--win', 'dir', '--publish', 'never');
  // 記下外殼產出的 app.asar 內容，之後只同步有變動的檔案
  fs.rmSync(STAGE, { recursive: true, force: true });
  require('@electron/asar').extractAll(ASAR, STAGE);
  delete state.app;
});

const appFiles = hashFiles(['dist', 'electron', 'app.ico']);
if (fs.existsSync(`${UNPACKED}/resources/app.asar.unpacked`)) throw new Error('外殼含有 app.asar.unpacked，增量重打不支援此情形，請改用 npm run dist');
await (async () => {
  const h = digest(appFiles);
  if (state.app === h && fs.existsSync(ASAR)) return console.log('［略過］app');
  const t = Date.now();
  const old = hashFiles(['dist', 'electron', 'app.ico'], STAGE);
  let changed = 0;
  for (const f of Object.keys(old)) {
    if (!appFiles[f]) {
      fs.rmSync(`${STAGE}/${f}`);
      changed++;
    }
  }
  for (const [f, v] of Object.entries(appFiles)) {
    if (old[f] === v) continue;
    fs.mkdirSync(path.dirname(`${STAGE}/${f}`), { recursive: true });
    fs.copyFileSync(f, `${STAGE}/${f}`);
    changed++;
  }
  // 一律重打：上次若在複製後中斷，暫存區已是新檔而 asar 仍是舊的
  await require('@electron/asar').createPackage(STAGE, ASAR);
  state.app = h;
  save();
  console.log(`［完成］app：${changed} 個檔案變動 ${((Date.now() - t) / 1000).toFixed(1)}s`);
})();

if (!args.has('--app')) {
  const files = hashFiles(['.'], UNPACKED);
  stage('payload', files, [ZIP], () => {
    // 以上次寫入 zip 的清單求差；沒有清單或 zip 時整包重建
    const list = `${CACHE}/payload.json`;
    let prev = {};
    try {
      if (fs.existsSync(ZIP)) prev = JSON.parse(fs.readFileSync(list, 'utf8'));
    } catch {
      // 清單損毀：整包重建
    }
    fs.rmSync(list, { force: true });
    const full = Object.keys(prev).length === 0;
    if (full) fs.rmSync(ZIP, { force: true });
    const put = Object.keys(files).filter((f) => prev[f] !== files[f]);
    const del = Object.keys(prev).filter((f) => !files[f]);
    console.log(full ? `  整包建立：${put.length} 個檔案` : `  更新 ${put.length}、移除 ${del.length} 個檔案`);
    fs.writeFileSync(`${CACHE}/delta.json`, JSON.stringify({ put, del }));
    powershell('installer/update_payload.ps1');
    fs.writeFileSync(list, JSON.stringify(files));
  });

  const sources = hashFiles(['installer']);
  for (const f of Object.keys(sources)) if (!/\.(cs|ps1|json|ico)$/.test(f) || f.endsWith('BuildInfo.g.cs') || f.startsWith('installer/publish/')) delete sources[f];
  stage('installer', { version: pkg.version, payload: state.payload, sources, icon: hashFiles(['app.ico']) }, [SETUP, 'installer/publish/latest.json'], () => powershell('installer/build_installer.ps1'));
}
