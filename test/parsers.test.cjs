const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../electron/marketParsers.cjs');
const { parseEra } = require('../electron/trade/features.cjs');

test('書誌欄年代縮寫；一般題名不套用縮寫規則', () => {
  const y = (s) => parseEra(s, { biblio: true }).year;
  assert.equal(y('國定教科書共同販賣所、明43・4、1冊'), 1910);
  assert.equal(y('3巻　岡田三郎助　松邑三松堂、大2、1冊'), 1913);
  assert.equal(y('吉田貞雄篇、精華房、昭9、1'), 1934);
  assert.equal(y('ラジオ科学社、昭和17年8版、234、A5、1冊'), 1942);
  assert.equal(y('東京大2号館蔵'), null);
  assert.equal(parseEra('松邑三松堂、大2、1冊').year, null);
});

test('ヤフオク卡片：即決可買、競標另計、運費', () => {
  assert.deepEqual(P.parseYahooCard('題名 現在 902円 即決 1,150円 送料無料 0 1日', 1500), { price: 1150, saleType: 'fixed', shippingJpy: 0, shippingIncluded: true });
  assert.deepEqual(P.parseYahooCard('題名 現在 1,000円 送料360円 0 2日', 1500), { price: 1000, saleType: 'auction', shippingJpy: 360, shippingIncluded: false });
  // 即決價超出預算時只能以競標看待
  assert.equal(P.parseYahooCard('題名 現在 500円 即決 9,800円', 1500).saleType, 'auction');
});

test('落札相場：無人入札者剔除', () => {
  const li = (id, b) => `<li><a href="https://auctions.yahoo.co.jp/jp/auction/${id}" data-cl-params="_cl_vmodule:rsa;p=3200,b=${b},etm=1797000000"><img alt="戦前 教科書 昭和5年"></a></li>`;
  const r = P.yahooSold(`<ul>${li('a1', 3)}${li('a2', 0)}</ul>`);
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].id, r[0].price, r[0].soldAt], ['yahoo-a1', 3200, 1797000000000]);
});

test('メルカリ：個人與 Shops 網址不同', () => {
  assert.match(P.mercariUrl('m123'), /\/item\/m123$/);
  assert.match(P.mercariUrl('2JNWMV'), /\/shops\/product\/2JNWMV$/);
});

test('庫存判讀：沒有明確證據就回 unknown', () => {
  const s = (src, p) => P.judgeStock(src, { status: 200, text: '', ...p }).status;
  assert.equal(s('mercari', { checkout: '購入手続きへ' }), 'available');
  assert.equal(s('mercari', { checkout: '売り切れました' }), 'sold');
  assert.equal(s('mercari', {}), 'unknown');
  assert.equal(s('mercari', { status: 404 }), 'gone');
  assert.equal(s('yahoo', { text: 'このオークションは終了しています', checkout: '入札する' }), 'sold');
  assert.equal(s('yahoo', { checkout: '入札する' }), 'available');
  assert.equal(s('yahoo', { status: 503 }), 'unknown');
  const ld = (availability) => [JSON.stringify({ '@type': 'Product', offers: { price: 1100, availability, shippingDetails: [{ shippingRate: { value: 600 } }] } })];
  assert.deepEqual(P.judgeStock('kosho', { status: 200, text: '', ld: ld('https://schema.org/InStock') }), { status: 'available', price: 1100, shippingJpy: 600 });
  assert.equal(s('kosho', { ld: ld('https://schema.org/OutOfStock') }), 'sold');
  assert.equal(s('kosho', { ld: ['壞掉的 json'] }), 'unknown');
});
