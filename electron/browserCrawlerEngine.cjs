const { chromium } = require('playwright-core');
const cheerio = require('cheerio');
const fs = require('fs');

const path = require('path');
const { parseEra } = require('./trade/features.cjs');
const { acceptEra } = require('./trade/era.cjs');
const { safeUrl } = require('./trade/pipeline.cjs');
const { parseYahooCard, yahooCards, yahooSold, mercariItems, mercariUrl, judgeStock, squash } = require('./marketParsers.cjs');

// 其他電腦的瀏覽器安裝位置不一定相同：依環境變數組出所有常見路徑（Chrome 個人安裝、32/64 位元、Edge）
function browserCandidates() {
  const env = process.env;
  const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA'], 'C:\\Program Files', 'C:\\Program Files (x86)']
    .filter(Boolean);
  const list = [];
  if (env.SHOYODO_BROWSER) list.push(env.SHOYODO_BROWSER);
  roots.forEach(r => list.push(path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')));
  roots.forEach(r => list.push(path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')));
  roots.forEach(r => list.push(path.join(r, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')));
  return Array.from(new Set(list));
}

function getBrowserExecutable() {
  for (const p of browserCandidates()) {
    try { if (fs.existsSync(p)) return p; } catch (_) {}
  }
  throw new Error('未檢測到本機 Chrome 或 Edge 瀏覽器，無法進行真實巡行。請安裝 Google Chrome 或 Microsoft Edge，或以環境變數 SHOYODO_BROWSER 指定瀏覽器 exe 路徑。');
}

/**
 * 蕉葉堂 商賣台帳 — 實時真實古書爬蟲核心 (Playwright + Cheerio 混合引擎)
 * 專門針對：
 * 1. 日本の古本屋 (kosho.or.jp) - 年代 ≦ 1945, 價格 ≦ 1500
 * 2. Yahoo! 拍賣 (auctions.yahoo.co.jp) - 戰前品目, 價格 ≦ 1500
 * 3. 煤爐 (jp.mercari.com) - 在售商品, 價格 ≦ 1500
 */
class BrowserCrawlerEngine {
  constructor(options = {}) {
    // 預設為有頭模式（headless: false），確保 Mercari 與 日本古書網的反爬能 100% 順暢通過
    this.headless = options.headless !== undefined ? options.headless : false;
    this.browser = null;
    this.context = null;
  }

  async init() {
    if (!this.browser) {
      const exe = getBrowserExecutable();
      this.browser = await chromium.launch({
        executablePath: exe,
        headless: this.headless,
        args: [
          '--disable-blink-features=AutomationControlled',
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-infobars',
          '--window-size=1280,800'
        ]
      });

      this.context = await this.browser.newContext({
        viewport: { width: 1280, height: 800 },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        locale: 'ja-JP'
      });
    }
  }

  async close() {
    if (this.browser) {
      try {
        await this.browser.close();
      } catch (e) {}
      this.browser = null;
      this.context = null;
    }
  }

  // 1. 日本の古本屋 (kosho.or.jp) 實地走查
  async crawlKosho(keyword, maxPrice = 1500, maxYear = 1945, onLog, onNewItem, onlyInStock = true, { isKnown = () => false, maxPages = 3, deep = null, deepPages = 2 } = {}) {
    await this.init();
    const page = await this.context.newPage();
    const items = [];

    try {
     const seenIds = new Set();
     // 新着順走查：整頁皆為已收載者時，後面只會更舊，不必再翻頁
     // 新着走完後，再從上次停下的頁數往舊的方向補走幾頁，否則較早上架的戰前書永遠看不到
     const deepKey = `${keyword}|${maxYear}|${maxPrice}|${onlyInStock}`;
     const deepStart = deep ? Math.max(deep.get(deepKey) || 0, maxPages + 1) : 0;
     const pages = Array.from({ length: maxPages }, (_, i) => i + 1).concat(deep ? Array.from({ length: deepPages }, (_, i) => deepStart + i) : []);
     let lastPage = Infinity;
     let newestDone = false;
     for (const pageNo of pages) {
      const isDeep = pageNo > maxPages;
      if (pageNo > lastPage || (newestDone && !isDeep)) continue;
      const targetUrl = 'https://www.kosho.or.jp/products/list.php?mode=search_retry' +
        '&search_word=' + encodeURIComponent(keyword) +
        '&search_published_year_max=' + maxYear +
        '&search_price_max=' + maxPrice +
        (onlyInStock ? '&search_only_has_stock=1' : '') +
        '&search_orderby=update_date' +
        '&search_sorttype=desc' +
        '&search_page_max=50&search_pageno=' + pageNo;

      if (onLog) onLog('crawler', `［日本の古本屋］連線檢索：語彙「${keyword}」年代≦${maxYear}年${pageNo > 1 ? `（第 ${pageNo} 頁）` : ''}`, 'kosho');

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      // 等待 transactionid 重定向與頁面穩定
      await page.waitForTimeout(4000);

      const html = await this.stableContent(page);
      const $ = cheerio.load(html);
      let onPage = 0;
      let fresh = 0;

      $('a[href*="detail.php?product_id="]').each((i, el) => {
        const $a = $(el);
        const href = $a.attr('href') || '';
        const m = href.match(/product_id=(\d+)/);
        if (!m) return;
        const pid = m[1];
        if (seenIds.has(pid)) return;

        const title = $a.text().trim();
        if (!title) return; // 略過純圖片 a
        seenIds.add(pid);
        onPage++;

        // 向上尋找包含價格的父商品卡片
        let $box = $a.closest('.product_item');
        if (!$box.length) $box = $a.closest('.product_block');
        if (!$box.length) $box = $a.parents().filter((_, p) => $(p).find('.price').length > 0).first();

        let price = 0;
        let cover = '';
        let seller = '日本の古本屋 出品書店';
        let meta = '';
        let condition = '';

        if ($box.length) {
          const priceText = $box.find('.price').text();
          const pMatch = priceText.match(/￥([\d,]+)/);
          if (pMatch) price = parseInt(pMatch[1].replace(/,/g, ''), 10);

          const $img = $box.find('.product_image img, img');
          cover = $img.attr('data-src') || $img.attr('src') || '';
          if (cover && !cover.startsWith('http')) {
            cover = 'https://www.kosho.or.jp' + (cover.startsWith('/') ? '' : '/') + cover;
          }

          const base = $box.find('.baseinfo a').text().trim() || $box.find('.baseinfo').text().replace(/\s+/g, ' ').trim();
          if (base) seller = base;

          const dots = $box.find('.dot_border');
          // 依序為：書店與價格、書誌（出版者・年代・頁數）、解說
          meta = squash(dots.eq(1).text());
          // 部分書店附有通篇相同的免責說明，並非本書品相
          condition = squash(dots.eq(2).text()).replace(/【状態に関する注意】.*$/, '').trim().slice(0, 300);
        }

        const era = parseEra(meta, { biblio: true });
        const fullUrl = href.startsWith('http') ? href : 'https://www.kosho.or.jp' + (href.startsWith('/') ? '' : '/products/') + href;

        if (price > 0 && price <= maxPrice) {
          const item = {
            id: 'kosho-' + pid,
            source: 'kosho',
            title,
            price,
            coverImage: cover,
            externalUrl: fullUrl,
            sellerName: seller,
            eraString: era.eraString,
            publishYear: era.year,
            saleType: 'fixed',
            condition,
            description: meta,
            crawledAt: Date.now(),
            matchedKeywords: [keyword]
          };
          if (!isKnown(item)) fresh++;
          items.push(item);
          if (onNewItem) onNewItem(item);
        }
      });
      if (onPage < 50) lastPage = pageNo;
      if (!isDeep && fresh === 0) newestDone = true;
      // 走到底就從頭補起；頁面沒讀到內容（多半是連線問題）時不移動位置
      if (isDeep && onPage) deep.set(deepKey, onPage < 50 ? 0 : pageNo + 1);
     }
    } catch (err) {
      if (onLog) onLog('warn', `［日本の古本屋］走查遇阻：${err.message}`, 'kosho');
    } finally {
      await page.close().catch(() => {});
    }

    return items;
  }

  // 2. Yahoo! 拍賣 (auctions.yahoo.co.jp) 實地走查（新着順）
  async crawlYahoo(keyword, maxPrice = 1500, onLog, onNewItem) {
    const items = [];
    try {
      const searchKw = keyword.includes('戦前') ? keyword : `戦前 ${keyword}`;
      if (onLog) onLog('crawler', `［ヤフオク］連線走查：語彙「${searchKw}」價格≦¥${maxPrice}`, 'yahoo');
      const html = await this.fetchHtml(`https://auctions.yahoo.co.jp/search/search?p=${encodeURIComponent(searchKw)}&max=${maxPrice}&s1=new&o1=d`);
      for (const c of yahooCards(html)) {
        const card = parseYahooCard(c.text, maxPrice);
        if (!(card.price > 0) || card.price > maxPrice) continue;
        const era = parseEra(c.title);
        const item = {
          id: 'yahoo-' + c.id,
          source: 'yahoo',
          title: c.title,
          price: card.price,
          coverImage: c.cover,
          externalUrl: `https://auctions.yahoo.co.jp/jp/auction/${c.id}`,
          sellerName: 'Yahoo!拍賣 出品者',
          eraString: era.eraString,
          publishYear: era.year,
          condition: '',
          description: card.saleType === 'fixed' ? '即決（可立即購入）' : '競標中',
          saleType: card.saleType,
          shippingJpy: card.shippingJpy,
          shippingIncluded: card.shippingIncluded,
          crawledAt: Date.now(),
          matchedKeywords: [keyword]
        };
        items.push(item);
        if (onNewItem) onNewItem(item);
      }
    } catch (err) {
      if (onLog) onLog('warn', `［ヤフオク］走查遇阻：${err.message}`, 'yahoo');
    }
    return items;
  }

  // 3. Mercari 煤爐 (jp.mercari.com) 實地走查（新着順）
  async crawlMercari(keyword, maxPrice = 1500, onLog, onNewItem) {
    const items = [];
    try {
      const searchKw = keyword.includes('戦前') ? keyword : `戦前 ${keyword}`;
      if (onLog) onLog('crawler', `［メルカリ］連線走查：語彙「${searchKw}」價格≦¥${maxPrice}`, 'mercari');
      const found = await this.searchMercari(`https://jp.mercari.com/search?keyword=${encodeURIComponent(searchKw)}&price_max=${maxPrice}&status=on_sale&sort=created_time&order=desc`);
      for (const m of found) {
        if (m.price > maxPrice) continue;
        const era = parseEra(m.title);
        const item = {
          id: 'mercari-' + m.id,
          source: 'mercari',
          title: m.title,
          price: m.price,
          coverImage: m.thumb,
          externalUrl: mercariUrl(m.id),
          sellerName: 'メルカリ出品者',
          eraString: era.eraString,
          publishYear: era.year,
          condition: '',
          description: m.freeShipping ? '送料込み' : '',
          saleType: 'fixed',
          shippingIncluded: m.freeShipping,
          crawledAt: Date.now(),
          matchedKeywords: [keyword]
        };
        items.push(item);
        if (onNewItem) onNewItem(item);
      }
    } catch (err) {
      if (onLog) onLog('warn', `［メルカリ］走查遇阻：${err.message}`, 'mercari');
    }
    return items;
  }

  // 古本屋會以 transactionid 再次跳轉；頁面仍在導航時 page.content() 會失敗，等待穩定後重試
  async stableContent(page) {
    for (let attempt = 0; ; attempt++) {
      try {
        await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
        return await page.content();
      } catch (e) {
        if (attempt >= 3) throw e;
        await page.waitForTimeout(1500);
      }
    }
  }

  async fetchHtml(url, wait = 3000) {
    await this.init();
    const page = await this.context.newPage();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await page.waitForTimeout(wait);
      return await this.stableContent(page);
    } finally {
      await page.close().catch(() => {});
    }
  }

  // 監聽並攔截 Mercari 後端 JSON 實體 API；攔截不到時以 DOM 備援
  async searchMercari(url) {
    await this.init();
    const page = await this.context.newPage();
    const found = new Map();
    try {
      page.on('response', async res => {
        const u = res.url();
        if (!u.includes('api.mercari.jp') || !u.includes('entities:search')) return;
        try { mercariItems(await res.json()).forEach(m => found.set(m.id, m)); } catch (_) {}
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await page.waitForTimeout(5000);
      if (found.size === 0) {
        const $ = cheerio.load(await page.content());
        $('a[href*="/item/m"]').each((i, el) => {
          const $a = $(el);
          const id = ($a.attr('href') || '').match(/\/item\/(m\d+)/)?.[1];
          if (!id || found.has(id)) return;
          const label = $a.attr('aria-label') || $a.find('[aria-label]').attr('aria-label') || '';
          const alt = $a.find('img').attr('alt') || '';
          const title = (alt || label || $a.text()).replace(/のサムネイル$/, '').trim();
          const price = parseInt(((label + ' ' + $a.text()).match(/[¥￥]\s*([\d,]+)/)?.[1] || '').replace(/,/g, ''), 10);
          // 讀不到價格就不收，不以預設值代替
          if (title && price > 0) found.set(id, { id, title, price, status: '', thumb: $a.find('img').attr('src') || '', freeShipping: false });
        });
      }
      return [...found.values()];
    } finally {
      await page.close().catch(() => {});
    }
  }

  // 成交相場：ヤフオク落札相場＋メルカリ売り切れ。估價的主要依據
  async crawlSold(query, sites = {}, onLog) {
    const out = [];
    if (onLog) onLog('crawler', `［成交相場］查詢「${query}」`, 'yahoo');
    if (sites.yahoo !== false) {
      try {
        out.push(...yahooSold(await this.fetchHtml(`https://auctions.yahoo.co.jp/closedsearch/closedsearch?p=${encodeURIComponent(query)}`)));
      } catch (err) {
        if (onLog) onLog('warn', `［落札相場］「${query}」：${err.message}`, 'yahoo');
      }
    }
    if (sites.mercari !== false) {
      try {
        const sold = await this.searchMercari(`https://jp.mercari.com/search?keyword=${encodeURIComponent(query)}&status=sold_out%7Ctrading&sort=created_time&order=desc`);
        sold.filter(m => /TRADING|SOLD/i.test(m.status)).forEach(m => out.push({ id: 'mercari-' + m.id, source: 'mercari', title: m.title, price: m.price, soldAt: m.updated, url: mercariUrl(m.id), coverImage: m.thumb }));
      } catch (err) {
        if (onLog) onLog('warn', `［売り切れ相場］「${query}」：${err.message}`, 'mercari');
      }
    }
    return out;
  }

  // 逐件開啟來源頁確認是否仍可購買；僅限白名單主機，每件間隔 2.5 秒
  async checkAvailability(targets, onResult) {
    await this.init();
    for (const t of targets) {
      const url = safeUrl(t.source, t.url);
      let result = { status: 'unknown' };
      if (url) {
        const page = await this.context.newPage();
        try {
          const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 35000 });
          await page.waitForTimeout(t.source === 'mercari' ? 5000 : 3500);
          await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
          if (safeUrl(t.source, page.url())) {
            const info = await page.evaluate((source) => {
              const label = (e) => (e.innerText || e.value || e.alt || '').trim();
              // 推薦商品區也會出現相同字樣，僅認文字完全相符的購買按鈕
              const re = source === 'mercari' ? /^(購入手続きへ|売り切れました)$/ : /^(今すぐ落札(する)?|入札する|購入手続き(へ|に進む)?)$/;
              return {
                text: document.body.innerText.slice(0, 6000),
                checkout: Array.from(document.querySelectorAll('button,a,[role="button"]')).map(label).filter((x) => re.test(x)).join('|'),
                metaPrice: document.querySelector('meta[name="product:price:amount"]')?.content || '',
                ld: Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((x) => x.textContent),
              };
            }, t.source);
            result = judgeStock(t.source, { ...info, status: res ? res.status() : 0 });
          }
        } catch (_) {
          // 逾時或連線失敗：維持 unknown
        } finally {
          await page.close().catch(() => {});
        }
        await new Promise(r => setTimeout(r, 2500));
      }
      onResult(t, result);
    }
  }

  // 完整走查週期：逐一走查「全部」抽出語彙，套用除外語彙並跨語彙去重
  async runFullCycle(config, onLog, onNewItem, isKnown, deep) {
    const keywords = (config.keywords || []).map(k => String(k).trim()).filter(Boolean);
    if (keywords.length === 0) keywords.push('戦前');
    const excludes = (config.excludeKeywords || []).map(k => String(k).trim()).filter(Boolean);
    const maxPrice = config.maxPrice || 1500;
    const maxYear = config.maxYear || 1945;
    const keepUndated = config.keepUndated === true;
    const onlyInStock = config.onlyInStock !== false;
    const sites = config.enabledSites || {};

    if (onLog) onLog('info', `〔實行走查發動〕基準：年代≦${maxYear}年 ｜ 價格≦¥${maxPrice} ｜ 語彙 ${keywords.length} 個：「${keywords.join('、')}」` +
      (excludes.length ? ` ｜ 除外：「${excludes.join('、')}」` : '') + (onlyInStock ? ' ｜ 僅限在庫' : ''));

    const allFound = [];
    const seen = new Map(); // id -> item（跨語彙去重，合併命中語彙）
    let excludedCount = 0;
    const dropped = new Map(); // 年代不合而未收者；同一件會被多個語彙查到，以 id 計

    const accept = (item) => {
      // 市場搜尋「戦前 ○○」會混入談戰前的戰後書：沒有戰前證據者不收（判準見 trade/era.cjs）
      const era = acceptEra(item, { maxYear, keepUndated });
      if (!era.ok) { dropped.set(item.id, era.verdict); return; }
      item.eraVerdict = era.verdict;
      const text = `${item.title || ''} ${item.description || ''}`;
      if (excludes.some(x => text.includes(x))) { excludedCount++; return; }
      const prev = seen.get(item.id);
      if (prev) {
        (item.matchedKeywords || []).forEach(k => { if (!prev.matchedKeywords.includes(k)) prev.matchedKeywords.push(k); });
        return;
      }
      seen.set(item.id, item);
      allFound.push(item);
      if (onNewItem) onNewItem(item);
    };

    const runSite = async (siteKey, label, fn) => {
      if (!sites[siteKey]) return;
      const before = allFound.length;
      const beforeDropped = dropped.size;
      if (onLog) onLog('info', `［${label}］開始巡行檢索...`, siteKey);
      for (const kw of keywords) {
        try {
          await fn(kw);
        } catch (err) {
          if (onLog) onLog('warn', `［${label}］語彙「${kw}」走查失敗：${err.message}`, siteKey);
        }
      }
      if (onLog) onLog('success', `［${label}］巡行完畢，共收載 ${allFound.length - before} 件` + (dropped.size > beforeDropped ? `，年代不合略過 ${dropped.size - beforeDropped} 件` : ''), siteKey);
    };

    try {
      await runSite('kosho', '日本の古本屋', kw => this.crawlKosho(kw, maxPrice, maxYear, onLog, accept, onlyInStock, { isKnown, deep }));
      await runSite('yahoo', 'ヤフオク', kw => this.crawlYahoo(kw, maxPrice, onLog, accept));
      await runSite('mercari', 'メルカリ', kw => this.crawlMercari(kw, maxPrice, onLog, accept));
    } finally {
      // 每次巡行後關閉瀏覽器，避免背景常駐時長期佔用記憶體
      await this.close();
    }

    if (onLog) onLog('success', `〔巡行完了〕本次共收載 ${allFound.length} 件` + (excludedCount ? `（依除外語彙略過 ${excludedCount} 件）` : ''));
    if (dropped.size && onLog) {
      const undated = [...dropped.values()].filter((v) => v === 'unknown').length;
      onLog('info', `〔年代篩選〕戰後品略過 ${dropped.size - undated} 件，看不出是戰前者略過 ${undated} 件` + (undated ? '（可在巡行條件改為一併收載）' : ''));
    }
    return allFound;
  }
}

module.exports = {
  BrowserCrawlerEngine
};
