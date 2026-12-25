/**
 * 商賣服務：把流程核心（pipeline）接上瀏覽器、排程、通知與前端 IPC。
 * 對外只開放 METHODS 內列名的操作。
 */
const fs = require('fs');
const path = require('path');
const { openDb } = require('./db.cjs');
const { TradePipeline } = require('./pipeline.cjs');
const { createAppraiser } = require('./aiAppraiser.cjs');
const { titleQuery } = require('./features.cjs');

const SOLD_TTL = 3 * 86400000; // 同一查詢語彙至少隔三日才重查成交相場
const SOLD_KEYWORDS = 4;
const SOLD_TITLES = 6;
const TICK = 10 * 60000;

class TradeService {
  /**
   * opts: { dir, withBrowser(fn), send(channel,data), toast(payload), log(level,msg,site), readWishes(), safeStorage, googleSignIn(config) }
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.db = openDb(path.join(this.dir, 'trade.db'));
    this.keyFile = path.join(this.dir, 'ai-key.bin');
    this.pipeline = new TradePipeline({ db: this.db, getApiKey: () => this.apiKey(), onEvent: (type, data) => this.onEvent(type, data) });
    this.stage = null;
    this.timer = setInterval(() => this.tick(), TICK);
  }

  close() {
    clearInterval(this.timer);
    this.closed = true;
    this.db.close();
  }

  /* ───── AI 憑證：以 Windows 使用者帳戶加密保存，不傳回前端 ───── */
  apiKey() {
    try {
      return this.safeStorage.decryptString(fs.readFileSync(this.keyFile));
    } catch {
      return '';
    }
  }

  setApiKey(key) {
    const k = String(key || '').trim();
    if (!k) {
      fs.rmSync(this.keyFile, { force: true });
      return { hasKey: false };
    }
    if (!/^sk-ant-[\w-]{20,}$/.test(k)) throw new Error('金鑰格式不正確（應以 sk-ant- 開頭）');
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('此電腦無法加密保存金鑰，請改用 ant auth login');
    fs.writeFileSync(this.keyFile, this.safeStorage.encryptString(k));
    return { hasKey: true };
  }

  /* ───── 事件 ───── */
  onEvent(type, data) {
    if (type === 'order-to-buy') {
      const first = data.items[0];
      this.toast({ kicker: 'SHOYODO TRADE DESK ・ 受注', title: first?.title, price: first?.price, body: data.items.length > 1 ? `另有 ${data.items.length - 1} 件待採購` : '買家已付款，請確認來源在庫後採購', siteName: '待採購', eraYear: '已付款', sealText: '採購', iconText: '買', coverImage: first?.cover, actionHint: '前往訂單採購 ➔' });
      setImmediate(() => this.checkStock().catch((e) => this.log('warn', `來源在庫確認失敗：${e.message}`)));
    } else if (type === 'listing-paused') {
      this.log('warn', `〔自動下架〕${data.title}（${{ source_sold: '來源已售出', stock_unknown: '來源在庫無法確認', no_margin: '已無毛利' }[data.reason]}）`);
    }
    this.send('trade-event', { type, ...data });
  }

  setStage(stage) {
    this.stage = stage;
    this.send('trade-event', { type: 'stage', stage });
  }

  /* ───── 流程 ───── */

  markWishes(items) {
    const norm = (s) => String(s || '').replace(/[\s《》〈〉［］[\]（）()]/g, '').toLowerCase();
    const wishes = this.readWishes().filter((w) => w.status === 'searching');
    return items.map((it) => {
      const t = norm(it.title);
      const hit = wishes.some((w) => (norm(w.title).length >= 2 && t.includes(norm(w.title))) || (w.keywords || []).some((k) => k && it.title.includes(k)));
      return { ...it, isWishMatch: hit };
    });
  }

  /** 古本屋「往舊的方向補走」的進度，跨次保存 */
  koshoDeep() {
    const pages = this.db.getMeta('kosho_deep', {});
    return {
      get: (k) => pages[k],
      set: (k, page) => {
        pages[k] = page;
        this.db.setMeta('kosho_deep', pages);
      },
    };
  }

  /** 巡行結束後的商賣流程；同時間只跑一次 */
  afterCrawl(items, config) {
    const r = this.pipeline.ingest(this.markWishes(items));
    this.log('info', `〔商賣〕收載：新增 ${r.added}、變動 ${r.changed}、未變 ${r.same}`);
    return this.process({ config });
  }

  process({ config = null, force = false } = {}) {
    if (this.processing) return this.processing;
    this.processing = (async () => {
      try {
        if (config) this.db.setMeta('crawl_keywords', config.keywords || []);
        this.setStage('valuate');
        await this.pipeline.run({ ai: false });
        this.setStage('sold');
        await this.refreshSold(force);
        this.setStage('ai');
        const s = await this.pipeline.run();
        this.log('success', `〔商賣〕估價完成：重算 ${s.valuated}、沿用 ${s.reused}、AI 鑑定 ${s.aiCalls} 件；可上架 ${s.list}、待審 ${s.review}、略過 ${s.skip}`);
        if (s.aiError) this.log('warn', `〔AI 鑑定〕${s.aiError}`);
        this.setStage('stock');
        await this.checkStock();
        return s;
      } finally {
        this.processing = null;
        this.setStage(null);
      }
    })();
    return this.processing;
  }

  /** 查詢成交相場：先查監視語彙，再針對最有希望卻缺乏成交佐證的書目逐件查 */
  async refreshSold(force = false) {
    const cursor = this.db.getMeta('sold_cursor', {});
    const now = Date.now();
    for (const [q, t] of Object.entries(cursor)) if (now - t > 90 * 86400000) delete cursor[q];
    const due = (q) => q && (force || now - (cursor[q] || 0) > SOLD_TTL);
    const kws = this.db.getMeta('crawl_keywords', []).map((k) => (k.includes('戦前') ? k : `戦前 ${k}`)).filter(due)
      .sort((a, b) => (cursor[a] || 0) - (cursor[b] || 0)).slice(0, SOLD_KEYWORDS);
    const titles = this.db.all("SELECT i.title, v.json FROM items i JOIN decisions d ON d.item_id=i.id JOIN valuations v ON v.item_id=i.id WHERE i.availability='available' AND i.sale_type='fixed' AND (d.verdict<>'skip' OR d.json LIKE '%\"no_margin\"%') ORDER BY i.wish_match DESC, d.score DESC, i.first_seen DESC LIMIT 200")
      .filter((r) => !(JSON.parse(r.json)?.comps?.sold > 1)).map((r) => titleQuery(r.title)).filter((q, i, a) => q && a.indexOf(q) === i && !((now - (cursor[q] || 0)) <= SOLD_TTL)).slice(0, SOLD_TITLES);
    const queries = [...new Set([...kws, ...titles])];
    if (!queries.length) return 0;
    let n = 0;
    await this.withBrowser(async (engine) => {
      for (const q of queries) {
        if (this.closed) return;
        const found = await engine.crawlSold(q, {}, this.log);
        n += this.pipeline.ingestSold(found);
        // 完全沒有結果可能是連線問題，隔日即可重試
        cursor[q] = found.length ? now : now - SOLD_TTL + 86400000;
        this.db.setMeta('sold_cursor', cursor);
        await new Promise((r) => setTimeout(r, 2000));
      }
    });
    this.log('success', `〔成交相場〕查詢 ${queries.length} 組，新增成交紀錄 ${n} 筆`);
    return n;
  }

  async checkStock() {
    if (this.checking || this.closed) return 0;
    const due = this.pipeline.dueForCheck(8);
    if (!due.length) return 0;
    this.checking = true;
    try {
      await this.withBrowser((engine) => engine.checkAvailability(due, (t, r) => {
        if (this.closed) return;
        this.pipeline.recordAvailability(t.id, r);
        if (r.status !== 'available') this.log(r.status === 'unknown' ? 'info' : 'warn', `［來源在庫］${t.title}：${{ sold: '已售出', gone: '頁面已移除', unknown: '本次無法判讀' }[r.status]}`, t.source);
      }));
      if (!this.closed) await this.pipeline.run({ ai: false });
      return due.length;
    } finally {
      this.checking = false;
    }
  }

  tick() {
    if (!this.processing) this.checkStock().catch((e) => this.log('warn', `來源在庫確認失敗：${e.message}`));
  }

  /* ───── 前端可呼叫的操作 ───── */
  async call(method, args) {
    if (!Object.hasOwn(METHODS, method)) return { ok: false, error: '不支援的操作' };
    try {
      return { ok: true, data: (await METHODS[method](this, ...(Array.isArray(args) ? args : []))) ?? null };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  }
}

const background = (s, p) => {
  p.catch((e) => s.log('warn', `〔商賣〕處理失敗：${e.message}`));
};

const METHODS = {
  view: (s) => ({ ...s.pipeline.view(), stage: s.stage }),
  modelInfo: (s) => s.pipeline.modelInfo(),
  settings: (s) => ({ ...s.pipeline.settings(), hasKey: fs.existsSync(s.keyFile) }),
  saveSettings: (s, patch) => {
    const next = s.pipeline.saveSettings(patch || {});
    background(s, s.pipeline.run({ ai: false }));
    return { ...next, hasKey: fs.existsSync(s.keyFile) };
  },
  process: (s) => background(s, s.process()),
  listingAction: (s, id, action, patch) => s.pipeline.listingAction(String(id), action, patch || {}),
  outbox: (s) => s.pipeline.outbox(),
  ackPublish: (s, id, ack) => s.pipeline.ackPublish(String(id), ack || {}),
  syncOrders: (s, orders) => s.pipeline.syncOrders(Array.isArray(orders) ? orders : []),
  updateFulfilment: (s, id, patch) => s.pipeline.updateFulfilment(String(id), patch || {}),
  recheck: async (s, id) => {
    s.db.run('UPDATE items SET checked_at=0 WHERE id=?', String(id));
    return s.checkStock();
  },
  setApiKey: (s, key) => s.setApiKey(key),
  testAi: (s) => createAppraiser({ apiKey: s.apiKey(), model: s.pipeline.settings().aiModel }).test(),
  finds: (s) => s.pipeline.finds(),
  ackFinds: (s, cursor) => s.pipeline.ackFinds(cursor),
  catalogueLoad: (s) => s.pipeline.catalogueLoad(),
  catalogueSave: (s, delta) => s.pipeline.catalogueSave(delta || {}),
  googleSignIn: (s, config) => s.googleSignIn(config),
};

module.exports = { TradeService };
