/** 回歸檢查：收到的品項必須寫入本機目錄，重新載入後仍在。用法：node scripts/probe/catalogue-persist.cjs <暫存資料夾> */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright-core');
const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'shared.json'), JSON.stringify({ books: [], wishes: [], prospects: [] }));
let app;
(async () => {
  app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '../..'), `--user-data-dir=${path.join(out, 'userdata')}`], env: { ...process.env, SHOYODO_SHARED_DATA: path.join(out, 'shared.json') } });
  const win = await app.firstWindow();
  win.on('console', (m) => m.type() === 'error' && console.log('console', m.text()));
  win.on('pageerror', (e) => console.log('pageerror', e.message));
  await win.waitForSelector('.mast-nav');
  await win.waitForTimeout(1500);
  const count = async () => (await win.evaluate(() => window.tradeControl.call('catalogueLoad'))).data.length;
  const before = await count();
  await app.evaluate(({ BrowserWindow }, n) => {
    const w = BrowserWindow.getAllWindows()[0];
    for (let i = 0; i < 400; i++) w.webContents.send('crawler-new-item', { id: `probe-${n}-${i}`, title: `試験品 ${n}-${i}`, source: 'kosho', price: 100, crawledAt: Date.now(), externalUrl: `https://example.com/${n}/${i}` });
  }, before);
  await win.waitForTimeout(2500);
  const after = await count();
  // 強制最壞的時序：掛載時排定的 400ms 存檔計時器，恰在「資料已載入、畫面尚未重繪」時觸發
  await win.addInitScript((n) => {
    const { setTimeout: set, clearTimeout: clear, Map: M } = window;
    const held = new M();
    let id = 1e9;
    let armed = true;
    window.setTimeout = (fn, ms, ...a) => {
      if (!armed || ms !== 400) return set(fn, ms, ...a);
      held.set(++id, fn);
      return id;
    };
    window.clearTimeout = (t) => (held.delete(t) ? undefined : clear(t));
    window.Map = class extends M {
      constructor(x) {
        super(x);
        if (armed && Array.isArray(x) && x.length === n) {
          armed = false;
          window.heldFired = held.size;
          queueMicrotask(() => held.forEach((fn) => fn()));
        }
      }
    };
  }, after);
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('trade');
    global.removed = 0;
    ipcMain.removeHandler('trade');
    ipcMain.handle('trade', (e, method, args) => {
      if (method === 'catalogueSave') global.removed += args[0].removes.length;
      return original(e, method, args);
    });
  });
  await win.reload();
  await win.waitForTimeout(3000);
  const kept = await count();
  // 誤刪後會在 400ms 內補寫，但若程式恰在其間關閉，目錄就此消失；因此要求完全沒有刪除
  const removed = await app.evaluate(() => global.removed);
  const nav = await win.locator('.mast-nav').innerText();
  console.log({ before, after, kept, removed }, nav.replace(/\s+/g, ' '));
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
  process.exit(after === before + 400 && kept === after && removed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); app?.process().kill(); process.exit(1); });
