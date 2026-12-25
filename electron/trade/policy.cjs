/**
 * 定價與選品規則（純函式，無 I/O）。
 * 無在庫模式：上架當下書仍在來源賣家手上，賣出後才採購。因此除了毛利，還必須確認「賣出時真的買得到」。
 */
const { toHalf } = require('./features.cjs');
const { judgeEra } = require('./era.cjs');

const DEFAULT_SETTINGS = {
  mode: 'assist', // manual：只估價；assist：自動選品並產生草稿；auto：合格者自動上架
  minProfitJpy: 500,
  minMargin: 0.25,
  minConfidence: 0.55,
  maxCostJpy: 15000,
  priceFactor: 0.95, // 售價＝行情 × 係數（略低於行情以利成交）
  feeRate: 0.036, // 金流手續費
  riskRate: 0.05, // 斷貨退款、退貨準備
  defaultShippingJpy: 300, // 來源賣家 → 集運點，未標示運費時的估計
  handlingJpy: 400, // 檢品・重新包裝・轉運
  fxJpyTwd: 0.21,
  requireKnownYear: true,
  maxYear: 1945,
  dailyListingCap: 10,
  maxLive: 100,
  useSourceImages: false, // 賣家照片有著作權，預設不使用
  shipsTo: ['tw', 'jp'],
  availabilityHours: 6,
  aiEnabled: true,
  aiDailyCap: 30,
  aiModel: 'claude-opus-5-5',
  excludeWords: ['復刻版', 'オンデマンド', '文庫本', 'コピー', '複製'],
};

/** 需人工判斷：可能屬文化財、無法確認內容，或一般商店不宜自動販售 */
const SENSITIVE = /古文書|写本|肉筆|掛軸|真筆|直筆|自筆|重要文化|勲章|刀|位牌|仏像|戸籍|名簿|履歴書|日記|軍事極秘|極秘|春画|ヌード|成人/;

const niceJpy = (n) => (n < 3000 ? Math.ceil(n / 50) * 50 : Math.ceil(n / 100) * 100);

function priceItem(item, val, s) {
  const ship = item.shippingIncluded ? 0 : item.shippingJpy ?? s.defaultShippingJpy;
  const cost = item.price + ship + s.handlingJpy;
  const keep = 1 - s.feeRate - s.riskRate;
  // 滿足最低毛利額與最低毛利率的底價
  const floor = Math.max((cost + s.minProfitJpy) / keep, cost / Math.max(keep - s.minMargin, 0.05));
  const target = val.mid * s.priceFactor;
  const sale = niceJpy(Math.max(target, floor));
  const profit = Math.round(sale * keep - cost);
  return {
    costJpy: cost, floorJpy: niceJpy(floor), saleJpy: sale, saleTwd: Math.ceil((sale * s.fxJpyTwd) / 10) * 10,
    profitJpy: profit, margin: +(profit / sale).toFixed(3), aboveMarket: floor > target,
  };
}

/** 回傳 verdict：list（可上架）／review（人工審）／skip（不選），附理由代碼 */
function decide(item, val, s) {
  if (!val) return { verdict: 'review', reasons: ['no_evidence'], price: null, score: 0 };
  const price = priceItem(item, val, s);
  const hard = [];
  const soft = [];
  const text = toHalf(`${item.title} ${item.description || ''}`);
  if (item.availability === 'sold' || item.availability === 'gone') hard.push('source_sold');
  if ((s.excludeWords || []).some((w) => w && text.includes(toHalf(w)))) hard.push('excluded_word');
  // 讀不出年份但看得出是戰後製品（談戰前的書、復刻、DVD 等）一樣不選
  if ((item.year && item.year > s.maxYear) || (s.maxYear <= 1945 && judgeEra(item, { trusted: item.source === 'kosho' }).verdict === 'postwar')) hard.push('too_recent');
  if (price.costJpy > s.maxCostJpy) hard.push('over_budget');
  if (price.floorJpy > val.mid) hard.push('no_margin');
  if (item.saleType === 'auction') soft.push('auction');
  if (item.availability === 'unknown') soft.push('stock_unknown');
  if (!item.year && s.requireKnownYear) soft.push('year_unknown');
  if (val.confidence < s.minConfidence) soft.push('low_confidence');
  if (val.mid / Math.max(item.price, 1) > 8) soft.push('too_good');
  if (SENSITIVE.test(text) || val.ai?.needs_human_review) soft.push('sensitive');
  const verdict = hard.length ? 'skip' : soft.length ? 'review' : 'list';
  const score = Math.round(Math.max(price.profitJpy, 0) * val.confidence * (item.wishMatch ? 1.5 : 1));
  return { verdict, reasons: [...hard, ...soft], price, score };
}

module.exports = { DEFAULT_SETTINGS, priceItem, decide, niceJpy, SENSITIVE };
