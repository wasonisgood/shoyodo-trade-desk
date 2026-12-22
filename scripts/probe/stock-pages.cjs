/** 庫存判讀探測：各站取「在售」與「已結束」頁各一，列出可用來判斷的結構。每頁間隔 3 秒 */
const { BrowserCrawlerEngine } = require('../../electron/browserCrawlerEngine.cjs');

(async () => {
  const e = new BrowserCrawlerEngine({ headless: true });
  await e.init();
  const page = await e.context.newPage();
  const go = async (u, ms = 4000) => {
    const r = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch((x) => ({ status: () => x.message }));
    await page.waitForTimeout(ms);
    return r?.status();
  };
  const probe = () =>
    page.evaluate(() => {
      const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent.slice(0, 500));
      const t = document.body.innerText;
      const words = ['オークションは終了', 'このオークションは', '終了しています', '今すぐ落札', '入札する', '購入手続きへ', '売り切れ', '購入する', '即決', '削除', '見つかりません', '存在しません', '該当する商品', '送料', '税込', 'カートに入れる', '注文する', '在庫'];
      return {
        url: location.href, title: document.title, ld, meta: document.querySelector('meta[name="product:price:amount"]')?.content,
        hits: words.filter((w) => t.includes(w)).map((w) => t.slice(Math.max(0, t.indexOf(w) - 25), t.indexOf(w) + 40).replace(/\s+/g, ' ')),
        buttons: [...document.querySelectorAll('button,a[role=button],input[type=submit],[data-testid*=checkout]')].map((b) => (b.innerText || b.value || '').trim() + '|' + (b.dataset?.testid || '') + '|' + (b.disabled ? 'disabled' : '')).filter((x) => x.length > 2).slice(0, 14),
      };
    });
  const show = async (label, u, ms) => {
    const st = await go(u, ms);
    console.log(`\n### ${label} [${st}]`);
    console.log(JSON.stringify(await probe().catch((x) => x.message), null, 1));
  };
  try {
    await go('https://auctions.yahoo.co.jp/search/search?p=' + encodeURIComponent('戦前 教科書') + '&max=1500&s1=new&o1=d');
    const y = await page.evaluate(() => {
      const li = [...document.querySelectorAll('li.Product')].slice(0, 40);
      const pick = li.find((l) => /即決/.test(l.innerText)) || li[0];
      return { n: li.length, texts: li.slice(0, 6).map((l) => l.innerText.replace(/\s+/g, ' ')), html: pick?.outerHTML.slice(0, 5000), href: pick?.querySelector('a[href*="/auction/"]')?.href };
    });
    console.log('### yahoo search', JSON.stringify(y, null, 1));
    await show('yahoo live', y.href);
    await go('https://auctions.yahoo.co.jp/closedsearch/closedsearch?p=' + encodeURIComponent('戦前 教科書'));
    await show('yahoo ended', await page.evaluate(() => document.querySelector('a[href*="/auction/"]')?.href));
    await show('yahoo missing', 'https://auctions.yahoo.co.jp/jp/auction/x0000000000');
    for (const st of ['on_sale', 'sold_out%7Ctrading']) {
      await go('https://jp.mercari.com/search?keyword=' + encodeURIComponent('戦前 教科書') + '&status=' + st + '&sort=created_time&order=desc', 6000);
      const h = await page.evaluate(() => document.querySelector('a[href*="/item/m"]')?.href);
      await show('mercari ' + st, h, 6000);
    }
    await show('mercari missing', 'https://jp.mercari.com/item/m00000000001', 5000);
    await go('https://www.kosho.or.jp/products/list.php?mode=search_retry&search_word=' + encodeURIComponent('教科書') + '&search_price_max=1500&search_only_has_stock=1&search_orderby=update_date&search_sorttype=desc&search_page_max=50&search_pageno=2', 6000);
    console.log('### kosho p2', await page.evaluate(() => ({ url: location.href, first: [...document.querySelectorAll('a[href*="detail.php?product_id="]')].map((a) => a.href.match(/\d+$/)?.[0]).slice(0, 6) })));
    await show('kosho live', await page.evaluate(() => document.querySelector('a[href*="detail.php?product_id="]')?.href), 5000);
  } finally {
    await e.close();
  }
})();
