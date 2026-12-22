/**
 * 估價模型（純函式，無 I/O）。三個獨立估計在對數價格空間依「變異數倒數」合成：
 *
 *  1. 相場比對 comps ── 題名雙字組 IDF 餘弦相似的成交／開價，成交權重較高
 *  2. 統計迴歸 ridge ── 特徵 → 對數價格；以充分統計量 (XᵀX, Xᵀy) 增量累加，新觀測不必重訓
 *  3. AI 鑑定     ai ── Claude 對題名與書誌的判斷（可關閉）
 *
 * 每個估計都附變異數；證據越少、彼此越矛盾，區間越寬、信心越低。
 */
const { extract, bigrams, FEATURE_NAMES, FEATURE_VERSION } = require('./features.cjs');

const D = FEATURE_NAMES.length;
const SOLD_IDX = FEATURE_NAMES.indexOf('sold');
const LAMBDA = 2;
const ASK_TO_SOLD = Math.log(0.85); // 開價折算成交價的先驗；僅在成交樣本不足時使用
const MIN_REG_N = 40;

/* ───── 增量迴歸 ───── */

const emptyModel = () => ({ v: FEATURE_VERSION, n: 0, sold: 0, A: new Array(D * D).fill(0), b: new Array(D).fill(0), yy: 0, sw: 0 });

/** sign=+1 加入觀測、-1 撤回（價格變動時先撤舊再加新） */
function accumulate(m, x, y, w, sold, sign = 1) {
  const s = sign * w;
  for (let i = 0; i < D; i++) {
    if (!x[i]) continue;
    m.b[i] += s * x[i] * y;
    for (let j = 0; j < D; j++) if (x[j]) m.A[i * D + j] += s * x[i] * x[j];
  }
  m.yy += s * y * y;
  m.sw += s;
  m.n += sign;
  if (sold) m.sold += sign;
  return m;
}

/** 高斯－若爾當求逆（對稱正定，附 λ 正則；截距不正則） */
function invert(A) {
  const M = [];
  for (let i = 0; i < D; i++) {
    M.push(new Float64Array(2 * D));
    for (let j = 0; j < D; j++) M[i][j] = A[i * D + j] + (i === j ? (i === 0 ? 1e-6 : LAMBDA) : 0);
    M[i][D + i] = 1;
  }
  for (let c = 0; c < D; c++) {
    let p = c;
    for (let r = c + 1; r < D; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    for (let j = 0; j < 2 * D; j++) M[c][j] /= d;
    for (let r = 0; r < D; r++) {
      const f = r === c ? 0 : M[r][c];
      if (f) for (let j = 0; j < 2 * D; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((r) => r.slice(D));
}

function solve(m) {
  if (m.n < MIN_REG_N) return null;
  const inv = invert(m.A);
  if (!inv) return null;
  const w = inv.map((r) => r.reduce((s, v, j) => s + v * m.b[j], 0));
  let sse = m.yy;
  for (let i = 0; i < D; i++) {
    sse -= 2 * w[i] * m.b[i];
    for (let j = 0; j < D; j++) sse += w[i] * m.A[i * D + j] * w[j];
  }
  const mean = m.b[0] / m.sw;
  const sst = m.yy - m.sw * mean * mean;
  return { w, inv, s2: Math.max(sse, 0) / Math.max(m.sw - D / 2, 1), n: m.n, sold: m.sold, r2: sst > 0 ? 1 - Math.max(sse, 0) / sst : 0 };
}

function predictReg(sol, item) {
  if (!sol) return null;
  const useSold = sol.sold >= 20;
  // 市場來源取平均，得到與通路無關的「成交行情」
  const xs = ['kosho', 'yahoo', 'mercari'].map((source) => extract({ ...item, source, sold: useSold }));
  const x = xs[0].map((_, i) => (xs[0][i] + xs[1][i] + xs[2][i]) / 3);
  const mean = x.reduce((s, v, i) => s + v * sol.w[i], 0) + (useSold ? 0 : ASK_TO_SOLD);
  let h = 0;
  for (let i = 0; i < D; i++) if (x[i]) for (let j = 0; j < D; j++) h += x[i] * sol.inv[i][j] * x[j];
  return { mean, var: sol.s2 * (1 + h) + (useSold ? 0 : 0.05), n: sol.n };
}

/* ───── 相場比對 ───── */

/** comps：{ id, kind:'sold'|'ask', title, price, at }；建立一次索引供整批估價共用 */
function buildIndex(comps) {
  const df = new Map();
  const docs = comps.map((c) => ({ ...c, g: bigrams(c.title) }));
  docs.forEach((d) => d.g.forEach((g) => df.set(g, (df.get(g) || 0) + 1)));
  const idf = (g) => Math.log(1 + docs.length / (1 + (df.get(g) || 0)));
  const post = new Map();
  docs.forEach((d, i) => {
    let s = 0;
    d.g.forEach((g) => {
      s += idf(g) ** 2;
      if (!post.has(g)) post.set(g, []);
      post.get(g).push(i);
    });
    d.norm = Math.sqrt(s) || 1;
  });
  return { docs, idf, post };
}

const DAY = 86400000;
function matchComps(index, item, now = Date.now()) {
  const g = bigrams(item.title);
  if (g.size < 2) return null;
  let norm = 0;
  const dot = new Map();
  g.forEach((k) => {
    const w = index.idf(k) ** 2;
    norm += w;
    (index.post.get(k) || []).forEach((i) => dot.set(i, (dot.get(i) || 0) + w));
  });
  norm = Math.sqrt(norm) || 1;
  const hits = [];
  dot.forEach((v, i) => {
    const d = index.docs[i];
    // 排除自己，以及同一賣家重複刊登造成的同名同價
    if (d.itemId === item.id || d.id === item.id) return;
    const sim = v / (norm * d.norm);
    if (sim >= 0.42) hits.push({ d, sim });
  });
  if (!hits.length) return null;
  hits.sort((a, b) => b.sim - a.sim);
  const top = hits.slice(0, 12).map(({ d, sim }) => ({
    id: d.id, title: d.title, price: d.price, kind: d.kind, source: d.source, url: d.url, sim,
    y: Math.log(d.price) + (d.kind === 'ask' ? ASK_TO_SOLD : 0),
    w: sim ** 3 * (d.kind === 'sold' ? 1 : 0.5) * Math.exp(-Math.max(0, now - d.at) / (540 * DAY)),
  }));
  // 加權中位數：不受單一離群價影響
  const byY = [...top].sort((a, b) => a.y - b.y);
  const W = top.reduce((s, t) => s + t.w, 0);
  let acc = 0;
  const mean = byY.find((t) => (acc += t.w) >= W / 2).y;
  const spread = top.reduce((s, t) => s + t.w * (t.y - mean) ** 2, 0) / W;
  const neff = W ** 2 / top.reduce((s, t) => s + t.w ** 2, 0);
  const avgSim = top.reduce((s, t) => s + t.w * t.sim, 0) / W;
  // 相似度不足代表「不是同一本書」，以額外變異數表示
  const v = (spread + 0.12) / neff + 0.05 + 0.9 * (1 - avgSim) ** 2;
  return { mean, var: v, n: top.length, sold: top.filter((t) => t.kind === 'sold').length, avgSim, top: top.slice(0, 6).map(({ y, w, ...r }) => ({ ...r, sim: +r.sim.toFixed(2) })) };
}

/* ───── 合成 ───── */

const AI_VAR = { high: 0.1, medium: 0.25, low: 0.6 };
function aiEstimate(ai) {
  if (!ai || !(ai.market_low_jpy > 0) || !(ai.market_high_jpy >= ai.market_low_jpy)) return null;
  const lo = Math.log(ai.market_low_jpy);
  const hi = Math.log(ai.market_high_jpy);
  return { mean: (lo + hi) / 2, var: Math.max(AI_VAR[ai.confidence] ?? 0.6, ((hi - lo) / 2.56) ** 2) };
}

function combine(parts) {
  const list = Object.entries(parts).filter(([, p]) => p && Number.isFinite(p.mean) && p.var > 0);
  if (!list.length) return null;
  const W = list.reduce((s, [, p]) => s + 1 / p.var, 0);
  const mean = list.reduce((s, [, p]) => s + p.mean / p.var, 0) / W;
  const disagree = list.reduce((s, [, p]) => s + (p.mean - mean) ** 2 / p.var, 0) / W;
  const sd = Math.sqrt(1 / W + disagree);
  let confidence = Math.exp(-1.1 * sd);
  // 只有統計迴歸時，沒有任何「這本書」的直接證據
  if (!parts.comps && !parts.ai) confidence = Math.min(confidence, 0.4);
  const r = (v) => Math.round(Math.exp(v) / 10) * 10;
  return {
    low: r(mean - 1.28 * sd), mid: r(mean), high: r(mean + 1.28 * sd), sd, confidence: +confidence.toFixed(3),
    weights: Object.fromEntries(list.map(([k, p]) => [k, +(1 / p.var / W).toFixed(3)])),
    parts: Object.fromEntries(list.map(([k, p]) => [k, r(p.mean)])),
  };
}

module.exports = { D, SOLD_IDX, emptyModel, accumulate, solve, predictReg, buildIndex, matchComps, aiEstimate, combine, MIN_REG_N };
