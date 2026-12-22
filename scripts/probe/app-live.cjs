/**
 * 實機檢查：以隔離的資料夾啟動程式，跑一次小規模單次巡行，逐頁截圖並回報前端錯誤。
 * 用法：node scripts/probe/app-live.cjs <輸出資料夾> [--crawl]
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright-core');

const out = path.resolve(process.argv[2] || 'probe-out');
const exe = process.env.TRADE_EXE; // 指定已封裝的執行檔時，改測封裝版
fs.mkdirSync(out, { recursive: true });
const data = path.join(out, 'userdata');
const shared = path.join(out, 'shared.json');
if (!fs.existsSync(shared)) fs.writeFileSync(shared, JSON.stringify({ books: [], wishes: [], prospects: [] }));

let app;
(async () => {
  app = await _electron.launch({
    executablePath: exe || require('electron'),
    args: [...(exe ? [] : [path.join(__dirname, '../..')]), `--user-data-dir=${data}`, '--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
    env: { ...process.env, SHOYODO_SHARED_DATA: shared },
  });
  console.log('userData', await app.evaluate(({ app: a }) => a.getPath('userData')));
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push('pageerror ' + e.message));
  win.on('console', (m) => {
    if (m.type() !== 'error') return;
    errors.push('console ' + m.text());
    console.log('console', m.text());
  });
  await win.waitForSelector('.mast-nav');
  await win.evaluate(() => localStorage.setItem('kosho-desk:lang', 'zh'));
  await win.reload();
  await win.waitForTimeout(7000);
  const call = (m, ...a) => win.evaluate(([x, y]) => window.tradeControl.call(x, ...y), [m, a]);

  if (process.argv.includes('--crawl')) {
    console.time('crawl');
    const r = await win.evaluate(() => window.crawlerControl.startScan({ enabledSites: { kosho: true, yahoo: true, mercari: true }, keywords: ['教科書'], excludeKeywords: ['復刻版'], maxYear: 1945, maxPrice: 3000, onlyInStock: true, intervalMinutes: 4320, notifyOnNewFinds: false }));
    console.timeEnd('crawl');
    console.log('scan', JSON.stringify(r));
    console.time('process');
    for (;;) {
      await win.waitForTimeout(3000);
      const v = (await call('view')).data;
      if (!v.stage) break;
    }
    console.timeEnd('process');
    console.log('catalogue', (await call('catalogueLoad')).data?.length);
  }
  const v = await call('view');
  console.log('view', v.ok, v.error || '', JSON.stringify(v.data && { rows: v.data.rows.length, count: v.data.count, listings: v.data.listings.length, pending: v.data.pending }));
  console.log('model', JSON.stringify((await call('modelInfo')).data));

  // 建一筆草稿以檢視上架頁（隔離資料夾，未登入，不會寫入商店）
  const pick = v.data.rows.find((r) => r.verdict !== 'skip');
  if (pick && !v.data.listings.length) console.log('draft', JSON.stringify(await call('listingAction', pick.id, 'draft')).slice(0, 200));

  const nav = win.locator('.mast-nav .nav-btn');
  for (let i = 0; i < (await nav.count()); i++) {
    await nav.nth(i).click();
    await win.waitForTimeout(700);
    if (i === 0) await win.locator('button.trade-title').first().click({ timeout: 2000 }).catch(() => {});
    await win.screenshot({ path: path.join(out, `page-${i}.png`) });
  }
  console.log('errors', errors.length, errors.slice(0, 8));
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
})().catch((e) => {
  console.error(e);
  app?.process().kill();
  process.exit(1);
});
