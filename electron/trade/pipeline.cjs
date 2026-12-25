/**
 * 商賣流程：收載 → 估價 → 選品 → 上架佇列 → 接單採購。
 *
 * 全程增量：每一步都比對內容雜湊，只重算輸入真的變了的那幾件。
 *  - 品項：標題・價格・書誌未變 → 只更新 last_seen
 *  - 模型：新觀測以加減充分統計量更新；樣本成長 15% 以上才推進「模型世代」觸發全體重估
 *  - AI ：依書目內容快取，同一本書不重複付費
 *  - 上架：期望內容與已發佈內容雜湊相同 → 不寫雲端
 */
const crypto = require('crypto');
const { extract, parseEra, FEATURE_NAMES, FEATURE_VERSION } = require('./features.cjs');
const V = require('./valuation.cjs');
const { acceptEra } = require('./era.cjs');
const { toDoc } = require('../prospectSync.cjs');
const { DEFAULT_SETTINGS, decide } = require('./policy.cjs');
const { createAppraiser, FatalAiError, PROMPT_VERSION } = require('./aiAppraiser.cjs');

const sha = (o) => crypto.createHash('sha1').update(typeof o === 'string' ? o : JSON.stringify(o)).digest('hex').slice(0, 20);
const MODEL_REV = 1;
const dayOf = (t) => new Date(t).toLocaleDateString('sv-SE');

/** 無在庫揭露：一律附在公開說明之後，介面上無法移除 */
const DISCLOSURE = {
  ja: '【お取り寄せ品】本品は店頭在庫ではなく、ご注文後に日本国内の市場より仕入れてお届けします。確保できない場合、または状態が説明と大きく異なる場合は全額返金いたします。お届けまで通常10〜21日ほどかかります。',
  zh: '【調貨商品】本品並非現貨，於您下單後才向日本市場調貨。若無法取得，或實物狀況與說明明顯不符，將全額退款。到貨通常約需 10～21 天。',
};

const HOSTS = { kosho: ['www.kosho.or.jp'], yahoo: ['auctions.yahoo.co.jp', 'page.auctions.yahoo.co.jp'], mercari: ['jp.mercari.com'] };
/** 只接受已知市場的 https 網址；其餘回 null */
function safeUrl(source, url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (HOSTS[source] || []).includes(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

const COMP_COLS = 'SELECT id,item_id itemId,kind,source,title,price,url,at FROM comps';

class TradePipeline {
  /** opts: { db, getApiKey, onEvent, now, createAppraiser } */
  constructor(opts) {
    this.db = opts.db;
    this.getApiKey = opts.getApiKey || (() => '');
    this.onEvent = opts.onEvent || (() => {});
    this.now = opts.now || Date.now;
    this.makeAppraiser = opts.createAppraiser || createAppraiser;
    this.running = null;
    this.again = null;
    this.model = this.db.getMeta('model', null);
    if (!this.model || this.model.v !== FEATURE_VERSION) this.rebuildModel();
  }

  /* ───── 設定 ───── */
  settings() {
    return { ...DEFAULT_SETTINGS, ...this.db.getMeta('settings', {}) };
  }

  saveSettings(patch) {
    const clean = {};
    for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
      if (!(k in patch)) continue;
      const v = patch[k];
      const ok = typeof def === 'number' ? Number.isFinite(v) && v >= 0 : Array.isArray(def) ? Array.isArray(v) && v.every((s) => typeof s === 'string') : typeof v === typeof def;
      if (!ok) throw new Error(`設定值不正確：${k}`);
      clean[k] = v;
    }
    const next = { ...this.settings(), ...clean };
    if (next.feeRate + next.riskRate + next.minMargin >= 0.95) throw new Error('手續費、風險準備與毛利率合計過高，無法定價');
    if (!(next.fxJpyTwd > 0) || !(next.priceFactor > 0)) throw new Error('匯率與售價係數必須大於零');
    if (!['manual', 'assist', 'auto'].includes(next.mode)) throw new Error('未知的運作模式');
    this.db.setMeta('settings', next);
    return next;
  }

  /* ───── 收載 ───── */

  /** 相場觀測；同一筆未變動時不動模型 */
  observe(c) {
    const old = this.db.get('SELECT x,y,w,kind,price,title FROM comps WHERE id=?', c.id);
    if (old && old.price === c.price && old.kind === c.kind && old.title === c.title) return false;
    if (old) this.unlearn(old);
    const x = extract({ ...c, sold: c.kind === 'sold' });
    const y = Math.log(c.price);
    const w = c.kind === 'sold' ? 1 : 0.6;
    V.accumulate(this.model, x, y, w, c.kind === 'sold');
    this.db.run(
      `INSERT INTO comps(id,item_id,kind,source,title,price,url,at,x,y,w) VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,price=excluded.price,at=excluded.at,x=excluded.x,y=excluded.y,w=excluded.w`,
      c.id, c.itemId ?? null, c.kind, c.source, c.title, c.price, c.url ?? null, c.at ?? this.now(), JSON.stringify(x), y, w
    );
    return true;
  }

  unlearn(comp) {
    V.accumulate(this.model, JSON.parse(comp.x), comp.y, comp.w, comp.kind === 'sold', -1);
  }

  /** 交易失敗時記憶體中的模型必須一併還原，否則會與資料庫脫節 */
  learnTx(fn) {
    const backup = JSON.stringify(this.model);
    try {
      return this.db.tx(() => {
        const r = fn();
        this.db.setMeta('model', this.model);
        return r;
      });
    } catch (e) {
      this.model = JSON.parse(backup);
      throw e;
    }
  }

  ingest(list) {
    const now = this.now();
    const out = { added: 0, changed: 0, same: 0, rejected: 0 };
    this.learnTx(() => {
      for (const it of list) {
        const url = safeUrl(it.source, it.externalUrl);
        const price = Math.round(Number(it.price));
        if (!it.id || !it.title || !url || !(price > 0)) { out.rejected++; continue; }
        const era = it.publishYear ? { year: it.publishYear, eraString: it.eraString } : parseEra(`${it.title} ${it.description || ''}`);
        const hash = sha([it.title, price, it.description || '', it.condition || '', era.year, it.saleType || 'fixed', it.shippingJpy ?? null, !!it.shippingIncluded, !!it.isWishMatch]);
        const old = this.db.get('SELECT hash FROM items WHERE id=?', it.id);
        if (old && old.hash === hash) {
          // 再次出現在搜尋結果＝仍在售
          this.db.run("UPDATE items SET last_seen=?, checked_at=?, availability='available', unknown_streak=0 WHERE id=?", now, now, it.id);
          out.same++;
          continue;
        }
        this.db.run(
          `INSERT INTO items(id,source,title,price,url,seller,cover,year,era,condition,description,sale_type,shipping_jpy,shipping_included,wish_match,hash,first_seen,last_seen,checked_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET title=excluded.title,price=excluded.price,url=excluded.url,seller=excluded.seller,cover=excluded.cover,year=excluded.year,era=excluded.era,
             condition=excluded.condition,description=excluded.description,sale_type=excluded.sale_type,shipping_jpy=COALESCE(excluded.shipping_jpy,items.shipping_jpy),
             shipping_included=excluded.shipping_included,wish_match=excluded.wish_match,hash=excluded.hash,last_seen=excluded.last_seen,checked_at=excluded.checked_at,availability='available',unknown_streak=0`,
          it.id, it.source, it.title, price, url, it.sellerName ?? null, it.coverImage ?? null, era.year ?? null, era.eraString ?? null, it.condition ?? null, it.description ?? null,
          it.saleType || 'fixed', it.shippingJpy ?? null, it.shippingIncluded ? 1 : 0, it.isWishMatch ? 1 : 0, hash, now, now, now
        );
        // 競標中的現價不是行情，不納入觀測
        if (it.saleType !== 'auction')
          this.observe({ id: `ask:${it.id}`, itemId: it.id, kind: 'ask', source: it.source, title: it.title, price, url, year: era.year, description: it.description, condition: it.condition, coverImage: it.coverImage });
        if (old) out.changed++;
        else out.added++;
      }
    });
    return out;
  }

  /** 成交紀錄：{ id（與在售品相同的 id 規則）, source, title, price, url, soldAt } */
  ingestSold(list) {
    let n = 0;
    this.learnTx(() => {
      for (const c of list) {
        const price = Math.round(Number(c.price));
        if (!c.id || !c.title || !(price > 0)) continue;
        // 曾以「開價」記錄的同一件，成交後以成交價取代
        const ask = this.db.get('SELECT x,y,w,kind FROM comps WHERE id=?', `ask:${c.id}`);
        if (ask) {
          this.unlearn(ask);
          this.db.run('DELETE FROM comps WHERE id=?', `ask:${c.id}`);
        }
        const year = parseEra(c.title).year;
        if (this.observe({ source: c.source, title: c.title, url: safeUrl(c.source, c.url), coverImage: c.coverImage, id: `sold:${c.id}`, itemId: c.id, kind: 'sold', price, year, at: c.soldAt || this.now() })) n++;
        this.db.run("UPDATE items SET availability='sold', checked_at=? WHERE id=?", this.now(), c.id);
      }
    });
    return n;
  }

  /** 特徵規則改版時，由已存觀測重新累積 */
  rebuildModel() {
    this.model = V.emptyModel();
    this.db.tx(() => {
      for (const c of this.db.all('SELECT c.*, i.year iy, i.description d, i.condition cond, i.cover FROM comps c LEFT JOIN items i ON i.id=c.item_id')) {
        const x = extract({ source: c.source, title: c.title, sold: c.kind === 'sold', year: c.iy ?? parseEra(c.title).year, description: c.d, condition: c.cond, coverImage: c.cover });
        V.accumulate(this.model, x, c.y, c.w, c.kind === 'sold');
        this.db.run('UPDATE comps SET x=? WHERE id=?', JSON.stringify(x), c.id);
      }
      this.db.setMeta('model', this.model);
    });
  }

  epoch() {
    const e = this.db.getMeta('epoch', { id: 0, n: 0 });
    const n = this.model.n;
    if (e.id && Math.abs(n - e.n) < Math.max(50, e.n * 0.15)) return e.id;
    this.db.setMeta('epoch', { id: e.id + 1, n });
    return e.id + 1;
  }

  /* ───── 估價與選品 ───── */
  toItem(r) {
    return {
      id: r.id, source: r.source, title: r.title, price: r.price, url: r.url, year: r.year, era: r.era, condition: r.condition, description: r.description, coverImage: r.cover,
      saleType: r.sale_type, shippingJpy: r.shipping_jpy, shippingIncluded: !!r.shipping_included, availability: r.availability, wishMatch: !!r.wish_match,
    };
  }

  aiHash(item, s) {
    return sha(['ai', PROMPT_VERSION, s.aiModel, item.title, item.description, item.condition, item.year]);
  }

  valuate(item, sol, index, ai) {
    const comps = V.matchComps(index, item, this.now());
    const reg = this.regressionFor(item, sol);
    const est = V.combine({ comps, reg, ai: V.aiEstimate(ai) });
    return est && { ...est, comps: comps && { n: comps.n, sold: comps.sold, avgSim: +comps.avgSim.toFixed(2), top: comps.top }, regN: reg?.n ?? 0, ai: ai || null };
  }

  /** 移除一筆觀測後的模型副本 */
  without(comp) {
    const m = { ...this.model, A: this.model.A.slice(), b: this.model.b.slice() };
    return V.accumulate(m, JSON.parse(comp.x), comp.y, comp.w, comp.kind === 'sold', -1);
  }

  /** 先撤回本件自己的開價再預測，避免模型「看著答案估價」 */
  regressionFor(item, sol) {
    if (!sol) return null;
    if (this.model.n > 1500) return V.predictReg(sol, item); // 樣本夠大時單件影響可忽略
    const own = this.db.get('SELECT x,y,w,kind FROM comps WHERE id=?', `ask:${item.id}`);
    return V.predictReg(own ? V.solve(this.without(own)) : sol, item);
  }

  /** 執行一輪；進行中再呼叫會併入，於本輪結束後補跑一次以納入期間的新資料 */
  run(opts = {}) {
    if (this.running) {
      this.again = { ai: Boolean(this.again?.ai || opts.ai !== false) };
      return this.running;
    }
    this.running = (async () => {
      let r = await this.runOnce(opts);
      while (this.again) {
        const next = this.again;
        this.again = null;
        r = await this.runOnce(next);
      }
      return r;
    })().finally(() => {
      this.running = null;
      this.again = null;
    });
    return this.running;
  }

  async runOnce({ ai = true } = {}) {
    const s = this.settings();
    const epoch = this.epoch();
    const stats = { valuated: 0, reused: 0, aiCalls: 0, aiError: null, list: 0, review: 0, skip: 0, queued: 0 };
    let sol;
    let index;

    const evaluate = (row) => {
      const item = this.toItem(row);
      const cached = this.db.get('SELECT json FROM ai_cache WHERE hash=?', this.aiHash(item, s));
      const vHash = sha([MODEL_REV, epoch, row.hash, !!cached, s.aiModel]);
      const prev = this.db.get('SELECT hash,json FROM valuations WHERE item_id=?', item.id);
      let val;
      if (prev && prev.hash === vHash) {
        val = JSON.parse(prev.json);
        stats.reused++;
      } else {
        if (!index) {
          sol = V.solve(this.model);
          index = V.buildIndex(this.db.all(COMP_COLS));
        }
        val = this.valuate(item, sol, index, cached ? JSON.parse(cached.json) : null);
        this.db.run('INSERT INTO valuations(item_id,hash,json,at) VALUES(?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET hash=excluded.hash,json=excluded.json,at=excluded.at', item.id, vHash, JSON.stringify(val), this.now());
        stats.valuated++;
      }
      const d = decide(item, val, s);
      const json = JSON.stringify(d);
      if (this.db.get('SELECT json FROM decisions WHERE item_id=?', item.id)?.json !== json)
        this.db.run('INSERT INTO decisions(item_id,verdict,score,json,at) VALUES(?,?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET verdict=excluded.verdict,score=excluded.score,json=excluded.json,at=excluded.at', item.id, d.verdict, d.score, json, this.now());
      return { item, val, d };
    };

    // 分批讓出事件迴圈，避免大量估價時視窗卡住
    const rows = this.db.all('SELECT * FROM items');
    const evaluated = new Map();
    for (let i = 0; i < rows.length; i += 50) {
      this.db.tx(() => rows.slice(i, i + 50).forEach((r) => evaluated.set(r.id, evaluate(r))));
      await new Promise((r) => setImmediate(r));
    }

    if (ai && s.aiEnabled) await this.appraiseCandidates(evaluated, evaluate, s, stats);

    // AI 鑑定期間庫存可能已變動：以最新狀態重算決策後才決定上架
    for (const r of this.db.all('SELECT * FROM items')) {
      const e = evaluated.get(r.id);
      if (!e || e.item.availability === r.availability) continue;
      evaluated.set(r.id, evaluate(r));
    }
    evaluated.forEach(({ d }) => stats[d.verdict]++);
    stats.queued = this.syncListings(evaluated, s);
    this.db.setMeta('last_run', { at: this.now(), epoch, ...stats });
    this.onEvent('trade-updated', { reason: 'run', stats });
    return stats;
  }

  /** AI 只鑑定「值得花錢看」的：未被硬性條件淘汰、尚無快取，依潛在利潤排序，受每日上限約束 */
  async appraiseCandidates(evaluated, evaluate, s, stats) {
    const today = dayOf(this.now());
    const usage = this.db.getMeta('ai_usage', {});
    let used = usage.day === today ? usage.n : 0;
    // 沒有成交紀錄時，「無利可圖」只是跟著同行開價推得的弱結論，不足以剝奪 AI 鑑定的機會
    const weakSkip = ({ d, val }) => d.reasons.includes('no_margin') && !val?.comps?.sold && !d.reasons.some((r) => ['source_sold', 'excluded_word', 'too_recent', 'over_budget'].includes(r));
    const targets = [...evaluated.values()]
      .filter((e) => (e.d.verdict !== 'skip' || weakSkip(e)) && e.item.saleType !== 'auction' && !e.val?.ai)
      .sort((a, b) => b.d.score - a.d.score || (b.val?.high ?? 0) / b.item.price - (a.val?.high ?? 0) / a.item.price)
      .slice(0, Math.max(s.aiDailyCap - used, 0));
    if (!targets.length) return;
    const appraiser = this.makeAppraiser({ apiKey: this.getApiKey(), model: s.aiModel });
    for (const t of targets) {
      try {
        const r = await appraiser.appraise(t.item, t.val?.comps);
        used++;
        stats.aiCalls++;
        this.db.tx(() => {
          this.db.run('INSERT OR REPLACE INTO ai_cache(hash,json,model,tokens_in,tokens_out,at) VALUES(?,?,?,?,?,?)', this.aiHash(t.item, s), JSON.stringify(r.result), r.model, r.tokensIn, r.tokensOut, this.now());
          this.db.setMeta('ai_usage', { day: today, n: used });
          const row = this.db.get('SELECT * FROM items WHERE id=?', t.item.id);
          if (row) evaluated.set(row.id, evaluate(row));
        });
      } catch (e) {
        stats.aiError = String(e?.message || e).slice(0, 300);
        if (e instanceof FatalAiError) break;
      }
    }
  }

  /* ───── 上架 ───── */
  listingText(item, val) {
    const ai = val?.ai;
    const strip = (t) => String(t || '').replace(/https?:\/\/\S+/g, '').trim();
    const cond = item.condition || '';
    return {
      titleJa: strip(ai?.title_ja) || item.title.slice(0, 120),
      titleZh: strip(ai?.title_zh) || item.title.slice(0, 120),
      descJa: strip(ai?.description_ja) || (item.year ? `刊行：${item.era}` : ''),
      descZh: strip(ai?.description_zh) || (item.year ? `出版：${item.era}` : ''),
      condition: ai?.condition || (/美品|良好|目立った傷や汚れなし/.test(cond) ? 'good' : /全体的に|悪い|難|破|欠/.test(cond) ? 'worn' : 'fair'),
    };
  }

  createListing(item, val, d, state) {
    const now = this.now();
    this.db.run(
      'INSERT INTO listings(item_id,web_id,state,text,sale_jpy,sale_twd,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(item_id) DO NOTHING',
      item.id, `td-${sha(item.id).slice(0, 16)}`, state, JSON.stringify(this.listingText(item, val)), d.price.saleJpy, d.price.saleTwd, now, now
    );
  }

  /** state：draft（草稿）／live（應上架）／paused（應下架）／withdrawn（撤回）／sold（已有訂單） */
  syncListings(evaluated, s) {
    let made = 0;
    this.db.tx(() => {
      const now = this.now();
      for (const l of this.db.all("SELECT * FROM listings WHERE state IN ('draft','live','paused')")) {
        const e = evaluated.get(l.item_id);
        if (!e) continue;
        const av = e.item.availability;
        const price = e.d.price;
        // 手動定價者以實際售價檢查是否已低於成本；自動定價者看是否仍有毛利空間
        const loss = price && (l.locked ? l.sale_jpy < price.costJpy : e.d.reasons.includes('no_margin'));
        const block = av === 'sold' || av === 'gone' ? 'source_sold' : av === 'unknown' ? 'stock_unknown' : loss ? 'no_margin' : null;
        if (l.state === 'live' && block) {
          this.setState(l.item_id, 'paused', block);
          this.onEvent('listing-paused', { itemId: l.item_id, title: e.item.title, reason: block });
          continue;
        }
        if (l.state === 'draft' && block === 'source_sold') {
          this.setState(l.item_id, 'withdrawn', block);
          continue;
        }
        // 因系統判斷而下架者，條件恢復即自動復架；人工下架者不動
        if (l.state === 'paused' && l.pause_reason !== 'manual' && !block) this.setState(l.item_id, 'live');
        if (!l.locked && !block && price && Math.abs(price.saleJpy - l.sale_jpy) / l.sale_jpy > 0.05)
          this.db.run('UPDATE listings SET sale_jpy=?,sale_twd=?,updated_at=? WHERE item_id=?', price.saleJpy, price.saleTwd, now, l.item_id);
      }
      if (s.mode === 'manual') return;
      const today = dayOf(now);
      const rec = this.db.getMeta('auto_listed', {});
      let auto = rec.day === today ? rec.n : 0;
      let live = this.db.get("SELECT COUNT(*) n FROM listings WHERE state='live'").n;
      const picks = [...evaluated.values()].filter((e) => e.d.verdict === 'list').sort((a, b) => b.d.score - a.d.score);
      for (const e of picks) {
        const l = this.db.get('SELECT state FROM listings WHERE item_id=?', e.item.id);
        const publish = s.mode === 'auto' && auto < s.dailyListingCap && live < s.maxLive;
        if (l) {
          // 自動模式下，先前因額度留在草稿的合格品於額度釋出後上架
          if (l.state !== 'draft' || !publish) continue;
          this.setState(e.item.id, 'live');
        } else {
          this.createListing(e.item, e.val, e.d, publish ? 'live' : 'draft');
          made++;
        }
        if (publish) { auto++; live++; }
      }
      this.db.setMeta('auto_listed', { day: today, n: auto });
    });
    return made;
  }

  setState(itemId, state, reason = null) {
    this.db.run('UPDATE listings SET state=?, pause_reason=?, error=NULL, updated_at=? WHERE item_id=?', state, reason, this.now(), itemId);
  }

  listingAction(itemId, action, patch = {}) {
    const l = this.db.get('SELECT * FROM listings WHERE item_id=?', itemId);
    const row = this.db.get('SELECT * FROM items WHERE id=?', itemId);
    if (!row) throw new Error('找不到品項');
    if (action === 'draft') {
      if (l && l.state !== 'withdrawn') return;
      const parse = (r) => (r ? JSON.parse(r.json) : null);
      const val = parse(this.db.get('SELECT json FROM valuations WHERE item_id=?', itemId));
      const dec = parse(this.db.get('SELECT json FROM decisions WHERE item_id=?', itemId));
      if (!dec?.price) throw new Error('尚無足夠證據估價，請先更新成交相場或啟用 AI 鑑定');
      if (l) this.db.run("UPDATE listings SET state='draft',pause_reason=NULL,text=?,sale_jpy=?,sale_twd=?,locked=0,updated_at=? WHERE item_id=?", JSON.stringify(this.listingText(this.toItem(row), val)), dec.price.saleJpy, dec.price.saleTwd, this.now(), itemId);
      else this.createListing(this.toItem(row), val, dec, 'draft');
    } else {
      if (!l) throw new Error('尚未建立草稿');
      if (l.state === 'sold') throw new Error('此品已有訂單，請至訂單採購處理');
      if (action === 'publish') {
        if (row.availability !== 'available') throw new Error('來源已售出或庫存未確認，無法上架');
        this.setState(itemId, 'live');
      } else if (action === 'pause') this.setState(itemId, 'paused', 'manual');
      else if (action === 'withdraw') this.setState(itemId, 'withdrawn', 'manual');
      else if (action === 'edit') this.editListing(l, patch);
      else throw new Error('未知的操作');
    }
    this.onEvent('trade-updated', { reason: 'listing' });
  }

  editListing(l, patch) {
    const text = JSON.parse(l.text);
    for (const k of ['titleJa', 'titleZh', 'descJa', 'descZh']) if (typeof patch[k] === 'string') text[k] = patch[k].trim().slice(0, k.startsWith('title') ? 200 : 3000);
    if (!text.titleJa || !text.titleZh) throw new Error('標題不可空白');
    const jpy = patch.saleJpy === undefined ? l.sale_jpy : Math.round(Number(patch.saleJpy));
    if (!(jpy > 0)) throw new Error('售價不正確');
    const changed = jpy !== l.sale_jpy;
    const twd = changed ? Math.ceil((jpy * this.settings().fxJpyTwd) / 10) * 10 : l.sale_twd;
    this.db.run('UPDATE listings SET text=?,sale_jpy=?,sale_twd=?,locked=?,updated_at=? WHERE item_id=?', JSON.stringify(text), jpy, twd, changed ? 1 : l.locked, this.now(), l.item_id);
  }

  /** 商店商品文件（japan-old-thing 的 ShopItem）。此集合任何人都讀得到：來源網址、賣家與成本絕不寫入 */
  payload(l, row, s) {
    const t = JSON.parse(l.text);
    const text = row.title;
    const y = row.year;
    return {
      title: { ja: t.titleJa, zh: t.titleZh },
      description: { ja: `${t.descJa}\n\n${DISCLOSURE.ja}`.trim(), zh: `${t.descZh}\n\n${DISCLOSURE.zh}`.trim() },
      kind: /絵葉書|絵はがき|地図|地圖|ポスター|チラシ/.test(text) ? 'paper' : /写真帖|古写真|生写真/.test(text) ? 'photo' : 'book',
      origin: /台湾|臺灣|台北|臺北/.test(text) ? 'taiwan' : /朝鮮|京城/.test(text) ? 'korea' : /満洲|満州|滿洲/.test(text) ? 'china' : 'japan',
      period: !y ? 'unknown' : y < 1868 ? 'edo' : y <= 1912 ? 'meiji' : y <= 1926 ? 'taisho' : y <= 1945 ? 'showa_prewar' : 'unknown',
      year: y ?? null, yearApprox: false, material: '', maker: '', dimensions: { h: null, w: null, d: null }, box: 'none',
      condition: t.condition, conditionNote: '', provenance: '', culturalProperty: false, acquiredIn: 'jp', shipsFrom: 'jp',
      priceTWD: l.sale_twd, priceJPY: l.sale_jpy, shipsTo: s.shipsTo, images: s.useSourceImages && row.cover ? [row.cover] : [],
    };
  }

  /** 尚未與雲端一致的上架項目（發佈匣）。登入中的前端逐筆寫入後以 ackPublish 回報 */
  outbox() {
    const s = this.settings();
    const out = [];
    for (const l of this.db.all("SELECT * FROM listings WHERE state IN ('live','paused','withdrawn')")) {
      if (l.state !== 'live' && (!l.published_state || l.published_state === 'withdrawn')) continue; // 雲端沒有東西要改
      const row = this.db.get('SELECT * FROM items WHERE id=?', l.item_id);
      if (!row) continue;
      const payload = this.payload(l, row, s);
      const hash = sha([l.state, payload]);
      if (hash !== l.published_hash) out.push({ itemId: l.item_id, webId: l.web_id, state: l.state, prevState: l.published_state, payload, hash });
    }
    // 下架優先於上架：避免賣出買不到的書
    return out.sort((a, b) => (a.state === 'live') - (b.state === 'live'));
  }

  /** external：雲端文件已被人在網站後台改動（手動售出或刪除）——以網站為準，不覆寫 */
  ackPublish(itemId, { hash, state, error, ordered, external }) {
    if (error) this.db.run('UPDATE listings SET error=? WHERE item_id=?', String(error).slice(0, 300), itemId);
    else if (ordered) this.setState(itemId, 'sold');
    else if (external) {
      this.setState(itemId, 'withdrawn', 'external');
      this.db.run("UPDATE listings SET published_state='withdrawn',published_hash=NULL WHERE item_id=?", itemId);
    }
    else this.db.run('UPDATE listings SET published_hash=?,published_state=?,published_at=?,error=NULL WHERE item_id=?', hash, state, this.now(), itemId);
    this.onEvent('trade-updated', { reason: 'publish' });
  }

  /* ───── 來源庫存監視 ───── */
  dueForCheck(limit = 6) {
    // 已付款待採購者最優先，其次為上架中，最後才是草稿
    return this.db.all(
      `SELECT i.id,i.source,i.url,i.title, MIN(CASE WHEN f.stage='to_buy' THEN 0 WHEN l.state='live' THEN 1 ELSE 2 END) pr FROM items i
       LEFT JOIN listings l ON l.item_id=i.id LEFT JOIN fulfilments f ON f.item_id=i.id AND f.stage IN ('awaiting_payment','to_buy')
       WHERE (l.state IN ('live','draft') OR (l.state='paused' AND l.pause_reason IN ('stock_unknown','no_margin')) OR f.id IS NOT NULL)
         AND i.availability NOT IN ('sold','gone') AND COALESCE(i.checked_at,0) < ?
       GROUP BY i.id ORDER BY pr, i.checked_at LIMIT ?`,
      this.now() - this.settings().availabilityHours * 3600000, limit
    );
  }

  /** r：{ status:'available'|'sold'|'gone'|'unknown', price?, shippingJpy? } */
  recordAvailability(id, r) {
    const row = this.db.get('SELECT unknown_streak,price,sale_type FROM items WHERE id=?', id);
    if (!row) return;
    if (r.status === 'unknown') {
      const n = row.unknown_streak + 1;
      // 單次讀不到可能只是網路問題；連續兩次才視為庫存存疑
      this.db.run("UPDATE items SET unknown_streak=?,checked_at=?,availability=CASE WHEN ?>=2 THEN 'unknown' ELSE availability END WHERE id=?", n, this.now(), n, id);
      return;
    }
    this.db.run('UPDATE items SET availability=?,unknown_streak=0,checked_at=?,shipping_jpy=COALESCE(?,shipping_jpy) WHERE id=?', r.status, this.now(), r.shippingJpy ?? null, id);
    // 雜湊改為失效值，下次收載時會重新比對並更新模型觀測
    if (r.price > 0 && r.price !== row.price) this.db.run("UPDATE items SET price=?,hash='price-changed' WHERE id=?", Math.round(r.price), id);
  }

  /* ───── 訂單 → 採購 ───── */

  /** orders：{ id, status, sandbox, currency, createdAt, shipTo, lines:[{itemId,qty,unitPrice}] }，不含買家個資 */
  syncOrders(orders) {
    const fresh = [];
    let touched = 0;
    this.db.tx(() => {
      for (const o of orders) for (const line of o.lines || []) {
        const l = this.db.get('SELECT item_id FROM listings WHERE web_id=?', String(line.itemId));
        if (!l) continue;
        const id = `${o.id}:${line.itemId}`;
        const old = this.db.get('SELECT stage,order_status FROM fulfilments WHERE id=?', id);
        if (old && old.order_status === o.status) continue;
        touched++;
        let stage = old?.stage ?? 'awaiting_payment';
        if (o.status === 'cancelled') stage = ['purchased', 'inbound'].includes(stage) ? 'return_stock' : 'cancelled';
        else if (o.status === 'delivered') stage = 'done';
        else if (o.status === 'shipped') stage = 'shipped';
        else if (['paid', 'preparing'].includes(o.status) && stage === 'awaiting_payment' && !o.sandbox) stage = 'to_buy';
        this.db.run(
          `INSERT INTO fulfilments(id,order_id,item_id,stage,order_status,amount,currency,ship_to,note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET stage=excluded.stage,order_status=excluded.order_status,updated_at=excluded.updated_at`,
          id, o.id, l.item_id, stage, o.status, Math.round((line.unitPrice || 0) * (line.qty || 1)), o.currency ?? null, o.shipTo ?? null, o.sandbox ? '測試付款的訂單，請勿採購' : '', o.createdAt || this.now(), this.now()
        );
        if (stage === 'cancelled') {
          // 取消後商店會自行回補庫存；來源仍在售才維持上架
          const ok = this.db.get('SELECT availability FROM items WHERE id=?', l.item_id)?.availability === 'available';
          this.setState(l.item_id, ok ? 'live' : 'paused', ok ? null : 'source_sold');
          if (!ok) this.db.run('UPDATE listings SET published_hash=NULL WHERE item_id=?', l.item_id);
        } else this.setState(l.item_id, 'sold');
        if (stage === 'to_buy' && old?.stage !== 'to_buy') {
          this.db.run('UPDATE items SET checked_at=0 WHERE id=?', l.item_id);
          fresh.push(l.item_id);
        }
      }
    });
    if (fresh.length) this.onEvent('order-to-buy', { items: fresh.map((id) => this.db.get('SELECT id,title,price,cover FROM items WHERE id=?', id)) });
    if (touched) this.onEvent('trade-updated', { reason: 'orders' });
    return fresh.length;
  }

  updateFulfilment(id, patch) {
    const f = this.db.get('SELECT * FROM fulfilments WHERE id=?', id);
    if (!f) throw new Error('找不到採購紀錄');
    if (patch.stage) {
      if (!['to_buy', 'purchased', 'inbound', 'shipped', 'done', 'failed'].includes(patch.stage)) throw new Error('未知的階段');
      if (f.stage === 'awaiting_payment') throw new Error('買家尚未付款，請勿先行採購');
      if (f.stage === 'cancelled' || f.stage === 'return_stock') throw new Error('訂單已取消');
    }
    const cost = patch.costActual === undefined ? f.cost_actual : patch.costActual === null ? null : Math.round(Number(patch.costActual));
    if (cost !== null && !(cost >= 0)) throw new Error('實際成本不正確');
    this.db.run('UPDATE fulfilments SET stage=?,cost_actual=?,note=?,updated_at=? WHERE id=?', patch.stage ?? f.stage, cost, String(patch.note ?? f.note).slice(0, 1000), this.now(), id);
    if (patch.stage === 'failed') this.db.run("UPDATE items SET availability='sold',checked_at=? WHERE id=?", this.now(), f.item_id);
    this.onEvent('trade-updated', { reason: 'fulfilment' });
  }

  /* ───── 畫面查詢 ───── */
  view() {
    const parse = (j) => (j ? JSON.parse(j) : null);
    const rows = this.db.all(
      `SELECT i.id,i.source,i.title,i.price,i.url,i.cover,i.year,i.era,i.condition,i.seller,i.sale_type saleType,i.availability,i.checked_at checkedAt,i.first_seen firstSeen,
              d.verdict,d.score,d.json dj,v.json vj,l.state listing
       FROM items i JOIN decisions d ON d.item_id=i.id LEFT JOIN valuations v ON v.item_id=i.id LEFT JOIN listings l ON l.item_id=i.id
       ORDER BY CASE d.verdict WHEN 'list' THEN 0 WHEN 'review' THEN 1 ELSE 2 END, d.score DESC, i.first_seen DESC LIMIT 600`
    ).map(({ dj, vj, ...r }) => ({ ...r, decision: parse(dj), valuation: parse(vj) }));
    const listings = this.db.all(
      `SELECT l.*, i.title srcTitle,i.price srcPrice,i.url,i.source,i.availability,i.checked_at checkedAt,i.cover, d.json dj
       FROM listings l JOIN items i ON i.id=l.item_id LEFT JOIN decisions d ON d.item_id=i.id ORDER BY l.updated_at DESC LIMIT 500`
    ).map(({ dj, text, ...r }) => ({ ...r, text: parse(text), decision: parse(dj) }));
    const fulfilments = this.db.all(
      'SELECT f.*, i.title,i.url,i.source,i.price srcPrice,i.availability,i.checked_at checkedAt FROM fulfilments f JOIN items i ON i.id=f.item_id ORDER BY f.created_at DESC LIMIT 300'
    ).map((r) => ({ ...r }));
    const count = Object.fromEntries(this.db.all('SELECT verdict,COUNT(*) n FROM decisions GROUP BY verdict').map((r) => [r.verdict, r.n]));
    return { rows, listings, fulfilments, count, pending: this.outbox().length };
  }

  modelInfo() {
    const sol = V.solve(this.model);
    const ai = this.db.get('SELECT COUNT(*) n, COALESCE(SUM(tokens_in),0) i, COALESCE(SUM(tokens_out),0) o FROM ai_cache');
    const usage = this.db.getMeta('ai_usage', {});
    return {
      n: this.model.n, sold: this.model.sold, minN: V.MIN_REG_N, epoch: this.db.getMeta('epoch', { id: 0 }).id, r2: sol ? +sol.r2.toFixed(3) : null,
      weights: sol ? FEATURE_NAMES.map((name, i) => ({ name, factor: +Math.exp(sol.w[i]).toFixed(2) })).slice(1) : [],
      ai: { cached: ai.n, tokensIn: ai.i, tokensOut: ai.o, usedToday: usage.day === dayOf(this.now()) ? usage.n : 0 },
      lastRun: this.db.getMeta('last_run', null),
      backtest: this.backtest(),
    };
  }

  /** 以既有成交紀錄回測：逐筆移除自身後估價，與實際成交價比較（不含 AI） */
  backtest(max = 60) {
    const sold = this.db.all("SELECT * FROM comps WHERE kind='sold' ORDER BY at DESC LIMIT ?", max);
    if (sold.length < 10) return null;
    const index = V.buildIndex(this.db.all(COMP_COLS));
    const errs = [];
    let inside = 0;
    for (const c of sold) {
      const item = { id: c.item_id, source: c.source, title: c.title, year: parseEra(c.title).year };
      const est = V.combine({ comps: V.matchComps(index, item, this.now()), reg: V.predictReg(V.solve(this.without(c)), item) });
      if (!est) continue;
      errs.push(Math.abs(Math.log(est.mid / c.price)));
      if (c.price >= est.low && c.price <= est.high) inside++;
    }
    if (errs.length < 10) return null;
    errs.sort((a, b) => a - b);
    return { n: errs.length, medianErrorPct: Math.round((Math.exp(errs[errs.length >> 1]) - 1) * 100), coverage: Math.round((inside / errs.length) * 100) };
  }

  /* ───── 目錄（取代 localStorage，逐列增量寫入） ───── */
  catalogueLoad() {
    return this.db.all('SELECT json FROM catalogue ORDER BY crawled_at DESC').map((r) => {
      const it = JSON.parse(r.json);
      // 判準改版前收進來的品項也一併標示；不刪除，只供清單隱藏
      return { ...it, eraVerdict: acceptEra(it).verdict };
    });
  }

  /**
   * 尚未上傳雲端的新見出（僅戰前品）。以 first_seen＋id 為游標分批取出；
   * 初次使用只回溯 14 日，避免把整個舊目錄一次送出
   */
  finds(size = 200) {
    const [at, id] = String(this.db.getMeta('finds_cursor', `${this.now() - 14 * 86400000}|`)).split('|');
    const rows = this.db.all("SELECT * FROM items WHERE first_seen > ? OR (first_seen = ? AND id > ?) ORDER BY first_seen, id LIMIT ?", Number(at), Number(at), id, size);
    const finds = rows
      .filter((r) => r.availability === 'available' && acceptEra(r).ok)
      .map((r) => ({ id: r.id, doc: toDoc({ id: r.id, title: r.title, price: r.price, url: r.url, year: r.year, era: r.era, sellerName: r.seller, coverImage: r.cover, description: r.description, addedAt: r.first_seen }) }))
      .filter((f) => f.doc);
    const last = rows[rows.length - 1];
    return { finds, cursor: last ? `${last.first_seen}|${last.id}` : null };
  }

  ackFinds(cursor) {
    if (!/^\d+\|.+$/.test(String(cursor))) throw new Error('游標不正確');
    this.db.setMeta('finds_cursor', String(cursor));
  }

  catalogueSave({ upserts = [], removes = [] }) {
    this.db.tx(() => {
      upserts.forEach((it) => this.db.run('INSERT INTO catalogue(id,json,crawled_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json,crawled_at=excluded.crawled_at', it.id, JSON.stringify(it), it.crawledAt || 0));
      removes.forEach((id) => this.db.run('DELETE FROM catalogue WHERE id=?', id));
    });
  }
}

module.exports = { TradePipeline, DISCLOSURE, safeUrl };
