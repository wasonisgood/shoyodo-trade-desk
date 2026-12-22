// 低頻率探查市場頁面結構（開發用）：node scripts/probe/markets.cjs
const { BrowserCrawlerEngine } = require('../../electron/browserCrawlerEngine.cjs');
const cheerio = require('cheerio');
(async () => {
  const e = new BrowserCrawlerEngine({ headless: true }); await e.init();
  const p = await e.context.newPage();
  const t = async (n, f) => { try { console.log('\n## ' + n); await f(); } catch (x) { console.log('ERR', x.message); } };
  await t('kosho sort options', async () => {
    await p.goto('https://www.kosho.or.jp/products/list.php?mode=search_retry&search_word=' + encodeURIComponent('台湾 教科書') + '&search_published_year_max=1945&search_only_has_stock=1&search_page_max=50&search_pageno=1', { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(5000);
    const $ = cheerio.load(await p.content());
    $('select[name*=order], select[id*=order], select[name*=navi]').each((i, s) => console.log($.html(s).replace(/\s+/g, ' ').slice(0, 900)));
    console.log('orderby refs', [...new Set((await p.content()).match(/fnSetOrderBy[^;<]{0,80}|orderby[^;<>]{0,60}/g) || [])].slice(0, 15));
    console.log($('.product_item, .product_block').first().html()?.replace(/\s+/g, ' ').slice(0, 2500));
    globalThis.detail = $('a[href*="detail.php?product_id="]').first().attr('href');
  });
  await t('kosho detail', async () => {
    await p.goto(new URL(globalThis.detail, 'https://www.kosho.or.jp/products/').href, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(4000);
    console.log(p.url()); console.log((await p.innerText('body')).replace(/\s+/g, ' ').slice(0, 1500));
    console.log('missing->'); await p.goto('https://www.kosho.or.jp/products/detail.php?product_id=1', { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(3000); console.log(p.url(), (await p.innerText('body')).replace(/\s+/g, ' ').slice(0, 500));
  });
  await t('yahoo closed', async () => {
    await p.goto('https://auctions.yahoo.co.jp/closedsearch/closedsearch?p=' + encodeURIComponent('戦前 台湾 教科書'), { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(3000);
    console.log(p.url()); const $ = cheerio.load(await p.content());
    const a = $('a[href*="/auction/"]').first(); console.log(a.closest('li').html()?.replace(/\s+/g, ' ').slice(0, 2500));
  });
  await t('yahoo open', async () => {
    await p.goto('https://auctions.yahoo.co.jp/search/search?p=' + encodeURIComponent('戦前 教科書') + '&s1=new&o1=d', { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(3000);
    const $ = cheerio.load(await p.content()); const a = $('a[href*="/auction/"]').first(); globalThis.ya = a.attr('href'); console.log(a.closest('li').html()?.replace(/\s+/g, ' ').slice(0, 2500));
  });
  await t('mercari sold', async () => {
    const pg = await e.context.newPage(); let n = 0;
    pg.on('response', async r => { if (r.url().includes('entities:search')) { const j = await r.json().catch(() => null); if (j?.items && !n++) { console.log(j.items.length, JSON.stringify(j.items[0]).slice(0, 1500)); globalThis.mi = j.items[0].id; } } });
    await pg.goto('https://jp.mercari.com/search?keyword=' + encodeURIComponent('戦前 教科書') + '&status=sold_out%7Ctrading&sort=created_time&order=desc', { waitUntil: 'domcontentloaded' }); await pg.waitForTimeout(6000);
    if (globalThis.mi) { await pg.goto('https://jp.mercari.com/item/' + globalThis.mi, { waitUntil: 'domcontentloaded' }); await pg.waitForTimeout(5000); console.log((await pg.innerText('body')).replace(/\s+/g, ' ').slice(0, 900)); }
  });
  await e.close();
})();
