/** 年代判定實地檢查：列出ヤフオク・メルカリ查得的題名各被判為何類。node scripts/probe/era-live.cjs [語彙…] */
const { BrowserCrawlerEngine } = require('../../electron/browserCrawlerEngine.cjs');
const { acceptEra } = require('../../electron/trade/era.cjs');

(async () => {
  const words = process.argv.slice(2);
  const e = new BrowserCrawlerEngine({ headless: true });
  try {
    for (const kw of words.length ? words : ['教科書']) {
      for (const [site, fn] of [['yahoo', 'crawlYahoo'], ['mercari', 'crawlMercari']]) {
        const items = await e[fn](kw, 1500, (l, m) => l === 'warn' && console.log('WARN', m));
        const by = { prewar: [], postwar: [], unknown: [] };
        items.forEach((i) => { const j = acceptEra(i); by[j.verdict].push(`${j.reason}｜${i.title}`); });
        console.log(`\n■ ${kw}／${site}：${items.length} 件 → 戰前 ${by.prewar.length}、戰後 ${by.postwar.length}、不明 ${by.unknown.length}`);
        for (const k of ['postwar', 'unknown', 'prewar']) by[k].slice(0, k === 'prewar' ? 12 : 14).forEach((t) => console.log(`  ${k} ${t.slice(0, 95)}`));
      }
    }
  } finally {
    await e.close();
  }
})();
