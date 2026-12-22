/** 引擎實地檢查：一個語彙走查三站、一次成交相場、各站各一件庫存確認。node scripts/probe/engine-live.cjs [語彙] */
const { BrowserCrawlerEngine } = require('../../electron/browserCrawlerEngine.cjs');

(async () => {
  const kw = process.argv[2] || '教科書';
  const e = new BrowserCrawlerEngine({ headless: true });
  const log = (l, m) => l === 'warn' && console.log('WARN', m);
  const items = await e.runFullCycle({ keywords: [kw], maxPrice: 1500, enabledSites: { kosho: true, yahoo: true, mercari: true } }, log);
  for (const s of ['kosho', 'yahoo', 'mercari']) {
    const l = items.filter((i) => i.source === s);
    console.log(`\n${s}: ${l.length} 件，年代已知 ${l.filter((i) => i.publishYear).length}，可即購 ${l.filter((i) => i.saleType === 'fixed').length}，含運 ${l.filter((i) => i.shippingIncluded).length}`);
    l.slice(0, 4).forEach((i) => console.log(' ', JSON.stringify({ t: i.title, p: i.price, y: i.eraString, k: i.saleType, s: i.shippingJpy, c: i.condition, img: !!i.coverImage })));
  }
  try {
    const sold = await e.crawlSold(`戦前 ${kw}`, {}, log);
    for (const s of ['yahoo', 'mercari']) {
      const l = sold.filter((i) => i.source === s);
      console.log(`\n成交 ${s}: ${l.length}`, JSON.stringify(l.slice(0, 2).map((i) => ({ t: i.title, p: i.price, at: i.soldAt && new Date(i.soldAt).toISOString().slice(0, 10) }))));
    }
    const pick = (l, f) => l.find(f);
    const targets = [
      ...['kosho', 'mercari'].map((s) => pick(items, (i) => i.source === s)), pick(items, (i) => i.source === 'yahoo' && i.saleType === 'fixed'), pick(items, (i) => i.source === 'yahoo' && i.saleType === 'auction'),
      ...['yahoo', 'mercari'].map((s) => pick(sold, (i) => i.source === s)),
    ].filter(Boolean).map((i) => ({ id: i.id, source: i.source, url: i.externalUrl || i.url, expect: i.soldAt ? 'sold' : 'available' }));
    await e.checkAvailability(targets, (t, r) => console.log(`庫存 ${t.source} 預期 ${t.expect} → ${JSON.stringify(r)}`));
  } finally {
    await e.close();
  }
})();
