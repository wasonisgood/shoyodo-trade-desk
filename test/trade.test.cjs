const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../electron/trade/features.cjs');
const V = require('../electron/trade/valuation.cjs');
const { DEFAULT_SETTINGS, priceItem, decide } = require('../electron/trade/policy.cjs');
const { openDb } = require('../electron/trade/db.cjs');
const { TradePipeline, DISCLOSURE, safeUrl } = require('../electron/trade/pipeline.cjs');
const { FatalAiError, buildPrompt } = require('../electron/trade/aiAppraiser.cjs');

const HOUR = 3600000;
const T0 = Date.UTC(2026, 11, 1);
const S = (o) => ({ ...DEFAULT_SETTINGS, ...o });

let seq = 0;
const item = (o = {}) => {
  const n = ++seq;
  return { id: `kosho-${n}`, source: 'kosho', title: `尋常小学国史 下巻 大正${(n % 9) + 2}年`, price: 800, externalUrl: `https://www.kosho.or.jp/products/detail.php?product_id=${n}`, publishYear: 1920, eraString: '大正9年 (1920)', condition: '良好', description: '', ...o };
};
const sold = (n, o = {}) => ({ id: `mercari-s${n}`, source: 'mercari', title: `尋常小学国史 下巻 大正${(n % 9) + 2}年`, price: 3800 + (n % 5) * 100, url: `https://jp.mercari.com/item/s${n}`, soldAt: T0, ...o });

function make(settings = {}, appraiser) {
  const clock = { t: T0 };
  const events = [];
  const p = new TradePipeline({
    db: openDb(':memory:'), now: () => clock.t, onEvent: (type, data) => events.push({ type, ...data }),
    createAppraiser: () => appraiser || { appraise: async () => { throw new FatalAiError('無憑證'); } },
  });
  p.saveSettings({ aiEnabled: !!appraiser, ...settings });
  return { p, clock, events };
}
const seedSold = (p, n = 12) => p.ingestSold(Array.from({ length: n }, (_, i) => sold(i)));

test('年代判讀：讀得出才給年份', () => {
  assert.equal(F.parseEra('昭和10.2、180p、A5').year, 1935);
  assert.equal(F.parseEra('大正十二年 初版').year, 1923);
  assert.equal(F.parseEra('明治３８年').year, 1905);
  assert.equal(F.parseEra('1931年').year, 1931);
  assert.equal(F.parseEra('明治三十年初版 昭和五年再版').year, 1930);
  assert.equal(F.parseEra('戦前 絵葉書').year, null);
  assert.equal(F.parseEra('商品番号 1935').year, null);
  assert.equal(F.parseEra('昭和99年').year, null);
});

test('特徵長度與名稱一致', () => {
  assert.equal(F.extract(item()).length, F.FEATURE_NAMES.length);
  assert.ok(F.extract(item()).every(Number.isFinite));
});

test('迴歸：加入再撤回等於沒加過', () => {
  const m = V.emptyModel();
  for (let i = 0; i < 60; i++) V.accumulate(m, F.extract(item()), Math.log(500 + i * 10), 1, i % 2 === 0);
  const before = V.solve(m).w;
  const x = F.extract(item({ title: '台湾総督府 地図' }));
  V.accumulate(m, x, 9, 1, true);
  V.accumulate(m, x, 9, 1, true, -1);
  V.solve(m).w.forEach((w, i) => assert.ok(Math.abs(w - before[i]) < 1e-6));
});

test('合成：矛盾越大信心越低；只有迴歸時信心受限', () => {
  const a = V.combine({ comps: { mean: 8, var: 0.1 }, ai: { mean: 8, var: 0.1 } });
  const b = V.combine({ comps: { mean: 8, var: 0.1 }, ai: { mean: 10, var: 0.1 } });
  assert.ok(a.confidence > b.confidence);
  assert.ok(V.combine({ reg: { mean: 8, var: 0.001 } }).confidence <= 0.4);
  assert.equal(V.combine({}), null);
});

test('定價：不低於底價，毛利與毛利率達標', () => {
  for (const price of [100, 800, 3000, 9000]) for (const mid of [500, 4000, 20000]) {
    const r = priceItem({ price }, { mid }, S());
    assert.ok(r.saleJpy >= r.floorJpy - 1);
    assert.ok(r.profitJpy >= DEFAULT_SETTINGS.minProfitJpy - 1, `${price}/${mid}`);
    assert.ok(r.margin >= DEFAULT_SETTINGS.minMargin - 0.002);
  }
});

test('選品：硬性條件淘汰、可疑者轉人工', () => {
  const val = { mid: 5000, confidence: 0.8 };
  const base = { title: '修身書', price: 800, year: 1920, saleType: 'fixed', availability: 'available' };
  assert.equal(decide(base, val, S()).verdict, 'list');
  assert.deepEqual(decide({ ...base, saleType: 'auction' }, val, S()).reasons, ['auction']);
  assert.equal(decide({ ...base, year: null }, val, S()).verdict, 'review');
  assert.equal(decide({ ...base, year: 1950 }, val, S()).verdict, 'skip');
  assert.equal(decide({ ...base, title: '修身書 復刻版' }, val, S()).verdict, 'skip');
  assert.equal(decide({ ...base, title: '陸軍 履歴書' }, val, S()).verdict, 'review');
  assert.equal(decide({ ...base, price: 4500 }, val, S()).verdict, 'skip');
  assert.equal(decide(base, null, S()).verdict, 'review');
});

test('網址白名單', () => {
  assert.equal(safeUrl('kosho', 'https://evil.example/?www.kosho.or.jp'), null);
  assert.equal(safeUrl('mercari', 'http://jp.mercari.com/item/m1'), null);
  assert.ok(safeUrl('mercari', 'https://jp.mercari.com/item/m1'));
});

test('增量：未變動的不重估，變動的只重估該件', async () => {
  const { p } = make();
  seedSold(p);
  const items = Array.from({ length: 10 }, () => item());
  assert.equal(p.ingest(items).added, 10);
  assert.equal((await p.run()).valuated, 10);
  assert.equal(p.ingest(items).same, 10);
  let r = await p.run();
  assert.equal(r.valuated, 0);
  assert.equal(r.reused, 10);
  assert.equal(p.ingest([{ ...items[0], price: 900 }]).changed, 1);
  r = await p.run();
  assert.equal(r.valuated, 1);
});

test('模型：增量累積與整批重建結果相同', () => {
  const { p } = make();
  const items = Array.from({ length: 50 }, (_, i) => item({ price: 500 + i * 17 }));
  p.ingest(items);
  p.ingest(items.map((x) => ({ ...x, price: x.price + 100 })));
  seedSold(p);
  const inc = p.model;
  p.rebuildModel();
  assert.equal(inc.n, p.model.n);
  assert.equal(inc.sold, p.model.sold);
  // 成交紀錄的年代由題名判讀，兩種路徑一致
  inc.b.forEach((b, i) => assert.ok(Math.abs(b - p.model.b[i]) < 1e-6, F.FEATURE_NAMES[i]));
});

test('交易失敗時記憶體模型一併還原', () => {
  const { p } = make();
  const n = p.model.n;
  const bad = item();
  Object.defineProperty(bad, 'sellerName', { get() { throw new Error('boom'); } });
  assert.throws(() => p.ingest([item(), bad]), /boom/);
  assert.equal(p.model.n, n);
  assert.equal(p.db.get('SELECT COUNT(*) n FROM comps').n, 0);
});

test('協助模式只建草稿；自動模式依每日額度上架，餘者留草稿', async () => {
  const a = make();
  seedSold(a.p);
  a.p.ingest([item(), item()]);
  await a.p.run();
  assert.deepEqual(a.p.view().listings.map((l) => l.state), ['draft', 'draft']);
  assert.equal(a.p.outbox().length, 0);

  const b = make({ mode: 'auto', dailyListingCap: 2 });
  seedSold(b.p);
  b.p.ingest(Array.from({ length: 5 }, () => item()));
  await b.p.run();
  const n = () => b.p.view().listings.filter((l) => l.state === 'live').length;
  assert.equal(n(), 2);
  await b.p.run();
  assert.equal(n(), 2);
  b.clock.t += 24 * HOUR;
  await b.p.run();
  assert.equal(n(), 4);
});

test('公開文件不含來源、賣家與成本，且必附調貨揭露', async () => {
  const { p } = make({ mode: 'auto' });
  seedSold(p);
  p.ingest([item({ sellerName: '秘密書店', price: 777, coverImage: 'https://www.kosho.or.jp/a.jpg' })]);
  await p.run();
  const [o] = p.outbox();
  const json = JSON.stringify(o.payload);
  for (const leak of ['kosho', '秘密書店', '777', 'http']) assert.ok(!json.includes(leak), leak);
  assert.ok(o.payload.description.zh.includes(DISCLOSURE.zh) && o.payload.description.ja.includes(DISCLOSURE.ja));
});

test('發佈匣：確認後清空，來源售出即改為下架且優先處理', async () => {
  const { p, events } = make({ mode: 'auto' });
  seedSold(p);
  const [a, b] = [item(), item()];
  p.ingest([a, b]);
  await p.run();
  const first = p.outbox().find((o) => o.itemId === a.id);
  p.ackPublish(a.id, first);
  assert.equal(p.outbox().length, 1);
  p.recordAvailability(a.id, { status: 'sold' });
  await p.run();
  assert.deepEqual(p.outbox().map((o) => o.state), ['paused', 'live']);
  assert.ok(events.some((e) => e.type === 'listing-paused' && e.itemId === a.id));
});

test('庫存讀不到：一次不動作，連續兩次才下架，恢復後自動復架', async () => {
  const { p } = make({ mode: 'auto' });
  seedSold(p);
  const a = item();
  p.ingest([a]);
  await p.run();
  const state = () => p.view().listings[0].state;
  p.recordAvailability(a.id, { status: 'unknown' });
  await p.run();
  assert.equal(state(), 'live');
  p.recordAvailability(a.id, { status: 'unknown' });
  await p.run();
  assert.equal(state(), 'paused');
  p.recordAvailability(a.id, { status: 'available' });
  await p.run();
  assert.equal(state(), 'live');
  p.listingAction(a.id, 'pause');
  await p.run();
  assert.equal(state(), 'paused');
});

test('來源漲價吃掉毛利即下架；手動定價者以成本為準', async () => {
  const { p } = make({ mode: 'auto' });
  seedSold(p);
  const [a, b] = [item(), item()];
  p.ingest([a, b]);
  await p.run();
  p.listingAction(b.id, 'edit', { saleJpy: 6000 });
  p.recordAvailability(a.id, { status: 'available', price: 3900 });
  p.recordAvailability(b.id, { status: 'available', price: 3900 });
  await p.run();
  const by = Object.fromEntries(p.view().listings.map((l) => [l.item_id, l]));
  assert.equal(by[a.id].state, 'paused');
  assert.equal(by[b.id].state, 'live');
  assert.equal(by[b.id].sale_jpy, 6000);
});

test('訂單：付款前不可採購，付款後進採購並重查庫存；取消後復原', async () => {
  const { p, events, clock } = make({ mode: 'auto' });
  seedSold(p);
  const a = item();
  p.ingest([a]);
  await p.run();
  const { webId, ...ack } = p.outbox()[0];
  p.ackPublish(a.id, ack);
  const order = (status) => ({ id: 'o1', status, currency: 'TWD', createdAt: clock.t, lines: [{ itemId: webId, qty: 1, unitPrice: 900 }, { itemId: 'other', qty: 1, unitPrice: 1 }] });
  p.syncOrders([order('awaiting_payment')]);
  const f = () => p.view().fulfilments[0];
  assert.equal(p.view().fulfilments.length, 1);
  assert.equal(p.view().listings[0].state, 'sold');
  assert.throws(() => p.updateFulfilment(f().id, { stage: 'purchased' }), /尚未付款/);
  assert.equal(p.syncOrders([order('paid')]), 1);
  assert.equal(p.syncOrders([order('paid')]), 0);
  assert.equal(f().stage, 'to_buy');
  assert.equal(p.dueForCheck()[0].id, a.id);
  assert.ok(events.some((e) => e.type === 'order-to-buy'));
  p.updateFulfilment(f().id, { stage: 'purchased', costActual: 1100 });
  p.syncOrders([order('preparing')]);
  assert.equal(f().stage, 'purchased');
  p.syncOrders([order('cancelled')]);
  assert.equal(f().stage, 'return_stock');
});

test('AI：不洩漏來源開價；同一本書只付費一次；每日上限；憑證錯誤立即停止', async () => {
  assert.ok(!buildPrompt({ title: 'x', price: 98765 }, null).includes('98765'));
  let calls = 0;
  const ok = { appraise: async () => { calls++; return { result: { market_low_jpy: 3500, market_high_jpy: 4500, confidence: 'high', title_ja: '国史', title_zh: '國史 https://a.b/c', description_ja: '', description_zh: '', condition: 'good', needs_human_review: false }, model: 'm', tokensIn: 1, tokensOut: 1 }; } };
  const { p } = make({ aiDailyCap: 2 }, ok);
  seedSold(p);
  p.ingest([item(), item(), item()]);
  await p.run();
  assert.equal(calls, 2);
  await p.run();
  assert.equal(calls, 2);
  assert.ok(p.view().rows.some((r) => r.valuation.weights.ai > 0));

  let tries = 0;
  const bad = make({}, { appraise: async () => { tries++; throw new FatalAiError('無憑證'); } });
  bad.p.ingest([item(), item()]);
  const r = await bad.p.run();
  assert.equal(tries, 1);
  assert.equal(r.aiError, '無憑證');
});

test('執行中再次呼叫：併入並補跑', async () => {
  const { p } = make();
  p.ingest([item()]);
  const first = p.run();
  p.ingest([item()]);
  assert.equal(p.run(), first);
  const r = await first;
  assert.equal(r.list + r.review + r.skip, 2);
});

test('設定驗證', () => {
  const { p } = make();
  assert.throws(() => p.saveSettings({ minMargin: 0.95 }));
  assert.throws(() => p.saveSettings({ minProfitJpy: NaN }));
  assert.throws(() => p.saveSettings({ mode: 'x' }));
  assert.equal(p.saveSettings({ nope: 1, maxCostJpy: 2000 }).maxCostJpy, 2000);
  assert.ok(!('nope' in p.settings()));
});

test('目錄逐列增量儲存', () => {
  const { p } = make();
  p.catalogueSave({ upserts: [{ id: 'a', crawledAt: 1 }, { id: 'b', crawledAt: 2 }] });
  p.catalogueSave({ upserts: [{ id: 'a', crawledAt: 1, x: 1 }], removes: ['b'] });
  assert.deepEqual(p.catalogueLoad(), [{ id: 'a', crawledAt: 1, x: 1, eraVerdict: 'unknown' }]);
});
