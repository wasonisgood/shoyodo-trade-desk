/**
 * 市場頁面判讀（純函式，無 I/O）。判讀依據來自 scripts/probe/ 的實地探測；
 * 網站改版時只需調整此檔，並以 test/parsers.test.cjs 檢查。
 */
const cheerio = require('cheerio');

const num = (s) => (s ? parseInt(String(s).replace(/[^\d]/g, ''), 10) || 0 : 0);
const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** ヤフオク搜尋結果卡片。只有「即決」者可立即買下；同時有「現在」與「即決」者以即決價計 */
function parseYahooCard(text, maxPrice = Infinity) {
  const t = squash(text);
  const current = num(t.match(/現在\s*([\d,]+)\s*円/)?.[1]);
  const buyNow = num(t.match(/即決\s*([\d,]+)\s*円/)?.[1]);
  const shipping = /送料無料/.test(t) ? 0 : num(t.match(/送料\s*(?:全国一律)?\s*([\d,]+)\s*円/)?.[1]) || null;
  const fixed = buyNow > 0 && buyNow <= maxPrice;
  return { price: fixed ? buyNow : current || num(t.match(/([\d,]+)\s*円/)?.[1]), saleType: fixed ? 'fixed' : 'auction', shippingJpy: shipping, shippingIncluded: shipping === 0 };
}

const clParam = (s, k) => String(s || '').match(new RegExp(`(?:^|[;,:=\\s])${k}[=:](\\d+)`))?.[1];

function yahooCards(html) {
  const $ = cheerio.load(html);
  const byId = new Map();
  $('a[href*="/jp/auction/"]').each((_, el) => {
    const $a = $(el);
    const id = ($a.attr('href') || '').match(/\/jp\/auction\/([a-zA-Z0-9]+)/)?.[1];
    if (!id) return;
    const $li = $a.closest('li');
    const $img = $a.find('img').length ? $a.find('img') : $li.find('img');
    const c = byId.get(id) || { id, title: '', text: '', params: '', cover: '' };
    // 同一品有圖片、標題等多個連結；標題取文字連結，無文字時取圖片 alt
    const label = squash($a.text());
    const alt = squash($img.first().attr('alt'));
    if (!c.title || (alt && c.title !== alt && alt.length >= 5)) c.title = alt.length >= 5 ? alt : label;
    c.text = c.text || squash($li.text() || $a.text());
    c.params = c.params || $a.attr('data-cl-params') || $li.find('[data-cl-params]').first().attr('data-cl-params') || '';
    c.cover = c.cover || $img.first().attr('src') || $img.first().attr('data-src') || '';
    byId.set(id, c);
  });
  return [...byId.values()].filter((c) => c.title.length >= 5);
}

/** 落札相場頁：價格 p、入札數 b、終了時刻 etm（unix 秒）載於 data-cl-params；無人入札者並未成交，剔除 */
function yahooSold(html) {
  return yahooCards(html)
    .map((c) => ({ id: `yahoo-${c.id}`, source: 'yahoo', title: c.title, price: num(clParam(c.params, 'p')), bids: num(clParam(c.params, 'b')), soldAt: num(clParam(c.params, 'etm')) * 1000 || undefined, url: `https://auctions.yahoo.co.jp/jp/auction/${c.id}`, coverImage: c.cover }))
    .filter((c) => c.price > 0 && c.bids > 0);
}

/** メルカリ entities:search 的 JSON。shippingPayerId '2' 為出品者負擔（送料込み） */
function mercariItems(json) {
  return (Array.isArray(json?.items) ? json.items : [])
    .map((m) => ({ id: String(m.id || ''), title: squash(m.name || m.title), price: num(m.price), status: String(m.status || ''), thumb: m.thumbnails?.[0] || '', updated: num(m.updated) * 1000 || undefined, freeShipping: String(m.shippingPayerId ?? '') === '2' }))
    .filter((m) => /^m?\w+$/.test(m.id) && m.title && m.price > 0);
}

/** 個人出品為 m＋數字；其餘為メルカリShops，商品頁路徑不同 */
const mercariUrl = (id) => (/^m\d+$/.test(id) ? `https://jp.mercari.com/item/${id}` : `https://jp.mercari.com/shops/product/${id}`);

/** 自 JSON-LD 取出 Product 的 offers */
function ldOffer(blocks) {
  for (const b of blocks || []) {
    try {
      const j = JSON.parse(b);
      const p = [j, ...(j['@graph'] || [])].find((x) => x?.['@type'] === 'Product');
      const o = Array.isArray(p?.offers) ? p.offers[0] : p?.offers;
      if (o) return o;
    } catch (_) {}
  }
  return null;
}

/**
 * 庫存判讀。page：{ status, text, checkout, metaPrice, ld }（checkout＝購買按鈕的文字，ld＝JSON-LD 區塊）。
 * 必須看到明確的「可買」或「已售」證據才下結論，否則回 unknown。
 */
function judgeStock(source, page) {
  const t = squash(page.text);
  if (page.status === 404 || page.status === 410) return { status: 'gone' };
  if (source === 'mercari') {
    if (/ページが見つかりませんでした/.test(t)) return { status: 'gone' };
    if (/売り切れました/.test(page.checkout || '')) return { status: 'sold' };
    if (/購入手続きへ/.test(page.checkout || '')) return { status: 'available', price: num(page.metaPrice) || undefined };
  } else if (source === 'yahoo') {
    if (/指定されたページは存在しません/.test(t)) return { status: 'gone' };
    if (/このオークションは終了しています/.test(t)) return { status: 'sold' };
    if (/今すぐ落札|入札する|購入手続き/.test(page.checkout || '')) return { status: 'available' };
  } else if (source === 'kosho') {
    if (/ページが見つかりませんでした/.test(t)) return { status: 'gone' };
    const o = ldOffer(page.ld);
    if (/InStock|LimitedAvailability/.test(o?.availability || '')) {
      const ship = [].concat(o.shippingDetails || [])[0]?.shippingRate?.value;
      return { status: 'available', price: Number(o.price) || undefined, shippingJpy: Number.isFinite(Number(ship)) && ship !== undefined ? Number(ship) : undefined };
    }
    if (/OutOfStock|SoldOut|Discontinued/.test(o?.availability || '')) return { status: 'sold' };
  }
  return { status: 'unknown' };
}

module.exports = { parseYahooCard, yahooCards, yahooSold, mercariItems, mercariUrl, judgeStock, clParam, squash, num };
