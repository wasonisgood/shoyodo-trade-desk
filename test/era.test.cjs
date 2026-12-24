const test = require('node:test');
const assert = require('node:assert/strict');
const { judgeEra, acceptEra } = require('../electron/trade/era.cjs');

const v = (title) => judgeEra({ title }).verdict;

// 題名取自 2026-12-24 以預設語彙「戦前 資料」實際查得的結果
test('談戰前的戰後書不收', () => {
  for (const s of [
    '別冊1億人の昭和史　改訂版　日本ニュース映画史　開戦前夜から終戦まで',
    '『ロッパの新婚旅行』黒澤明 DVDコレクション 55[DVD]',
    '70s 絶版 OLYMPIAD オリンピック百科 学習研究社',
    '戦前・戦中期社会事業関係文書資料目録　山口県文書館所蔵 寺脇隆夫／編集・解説',
    '戦前期樺太火災保険特殊地図集成 辻原万規彦／編集・解説',
    '大正・昭和戦前期政治・実業・文化演説・講演集　ＳＰ盤レコード文字化資料 金澤裕之／編',
    '戦前日本社会事業調査資料集成　別巻 社会福祉調査研究会',
    '戦前　朝鮮人間関係警察資料集　全四巻 長澤　秀　編',
    '復刻版 尋常小学国語読本 昭和8年',
    '戦前の鉄道 1985年発行',
    'いま日本人に読ませたい「戦前の教科書」 (祥伝社黄金文庫)',
    '教科書には載っていない！戦前の日本/彩図社/武田知弘（単行本）',
  ]) assert.equal(v(s), 'postwar', s);
});

test('真正的戰前品要留下', () => {
  for (const s of [
    '昭和12年 焼付から引伸まで アルス大衆写真講座 第8巻 鈴木八郎',
    '戦前 徴兵保険申込書 未使用 1枚 富國徴兵保険相互會社 昭和レトロ 戦前資料',
    '戦前絵葉書 富山 黒部峡谷 6枚セット 袋付 昭和初期',
    'ますらを 北鎮歌 軍歌集 七師団 旭川 上川 戦前資料',
    '新議事堂封緘葉書　 5銭　 未使用　郵便史資料　戦前　 コレクション',
    '戦前 絵葉書 台湾総督府 師範学校附属小学校 消印 郷土資料',
    '【戦前レトロ】日本歴史物語 徳川幕府物語 中文館書店 昭和6年 古書',
    '神風 元寇物語 平野直 学習社文庫 昭和18年 1943年 戦前 戦時中',
    '戦前 明治 絵葉書 3枚セット 日露戦争 凱旋記念',
    '尋常小學算術 第五學年',
    '戦前書籍 ロダンへの手紙 リルケ 実業之日本社',
    '戦前版 講談社の絵本 八幡太郎義家',
    '【希少】戦前 昭和レトロ 小学校 教科書 国語読本',
    '戦前の教科書 図画 高等女学校用 古書 （女子新興圖畫）',
  ]) assert.equal(v(s), 'prewar', s);
});

test('機構名與史實用語裡的年號不算年代', () => {
  assert.equal(v('明治大学 入試過去問 国語'), 'unknown');
  assert.equal(v('明治維新の人々'), 'unknown');
  assert.equal(v('ヴィンテージ 缶 2点セット レモン'), 'unknown');
});

test('收錄規則：市場、上限與「年代不明也收」', () => {
  const t = { source: 'yahoo', title: '東亜全局の動揺 松岡洋右' };
  assert.equal(acceptEra(t).ok, false);
  assert.equal(acceptEra(t, { keepUndated: true }).ok, true);
  assert.equal(acceptEra({ source: 'kosho', title: '数学教科書' }).ok, true);
  assert.equal(acceptEra({ source: 'kosho', title: '数学教科書', publishYear: 1950 }).ok, false);
  assert.equal(acceptEra({ source: 'mercari', title: 'DVD' }, { keepUndated: true }).ok, false);
  // 上限改到戰後時，不再以戰前證據篩選
  assert.equal(acceptEra({ source: 'yahoo', title: '別冊1億人の昭和史' }, { maxYear: 1980 }).ok, true);
  assert.equal(acceptEra({ source: 'yahoo', title: '雑誌 1990年' }, { maxYear: 1980 }).ok, false);
});

/* ───── 收載之後 ───── */
const { openDb } = require('../electron/trade/db.cjs');
const { TradePipeline } = require('../electron/trade/pipeline.cjs');
const { BrowserCrawlerEngine } = require('../electron/browserCrawlerEngine.cjs');

const T0 = Date.UTC(2026, 11, 24);
const raw = (id, title, o = {}) => ({ id, source: id.split('-')[0], title, price: 900, externalUrl: `https://${id.startsWith('kosho') ? 'www.kosho.or.jp/products/detail.php?product_id=' : 'jp.mercari.com/item/'}${id}`, ...o });

test('新見出：只給戰前品，以游標續傳，不重複', () => {
  let now = T0;
  const p = new TradePipeline({ db: openDb(':memory:'), now: () => now });
  p.ingest([raw('mercari-m1', '戦前 絵葉書 台北'), raw('mercari-m2', '別冊1億人の昭和史'), raw('kosho-3', '数学教科書')]);
  const a = p.finds();
  assert.deepEqual(a.finds.map((f) => [f.id, f.doc.source]), [['kosho-3', 'kosho'], ['mercari-m1', 'mercari']]);
  p.ackFinds(a.cursor);
  assert.equal(p.finds().cursor, null);
  now += 1000;
  p.ingest([raw('mercari-m4', '昭和5年 地図')]);
  assert.deepEqual(p.finds().finds.map((f) => f.id), ['mercari-m4']);
  assert.throws(() => p.ackFinds('壞的'));
});

test('既有目錄載入時標示戰前判定，不刪除', () => {
  const p = new TradePipeline({ db: openDb(':memory:'), now: () => T0 });
  p.catalogueSave({ upserts: [raw('mercari-m1', '別冊1億人の昭和史'), raw('mercari-m2', '戦前 地図')] });
  assert.deepEqual(p.catalogueLoad().map((i) => i.eraVerdict).sort(), ['postwar', 'prewar']);
});

test('古本屋：新着已知時仍往舊的方向補頁，走到底從頭來', async () => {
  const visited = [];
  const TOTAL = 6;
  const e = new BrowserCrawlerEngine();
  e.init = async () => {};
  e.context = { newPage: async () => ({ goto: async (u) => visited.push(Number(u.match(/pageno=(\d+)/)[1])), waitForTimeout: async () => {}, close: async () => {} }) };
  e.stableContent = async () => {
    const n = visited.at(-1);
    return Array.from({ length: n < TOTAL ? 50 : 10 }, (_, i) => `<div class="product_item"><a href="detail.php?product_id=${n * 100 + i}">本</a><p class="price">￥500</p></div>`).join('');
  };
  const store = new Map();
  const run = async (known) => {
    visited.length = 0;
    await e.crawlKosho('教科書', 1500, 1945, null, null, true, { isKnown: () => known, deep: store });
    return [...visited];
  };
  assert.deepEqual(await run(false), [1, 2, 3, 4, 5]);
  assert.deepEqual(await run(true), [1, 6]);
  assert.deepEqual(await run(true), [1, 4, 5]);
});
