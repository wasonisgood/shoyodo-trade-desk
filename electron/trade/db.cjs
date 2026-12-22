/** 商賣台帳本機資料庫（Electron 內建 node:sqlite，單檔、WAL）。所有寫入皆為逐列增量更新 */
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS catalogue(id TEXT PRIMARY KEY, json TEXT NOT NULL, crawled_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, price INTEGER NOT NULL, url TEXT NOT NULL,
  seller TEXT, cover TEXT, year INTEGER, era TEXT, condition TEXT, description TEXT,
  sale_type TEXT NOT NULL DEFAULT 'fixed', shipping_jpy INTEGER, shipping_included INTEGER NOT NULL DEFAULT 0,
  wish_match INTEGER NOT NULL DEFAULT 0, hash TEXT NOT NULL, first_seen INTEGER, last_seen INTEGER,
  availability TEXT NOT NULL DEFAULT 'available', checked_at INTEGER, unknown_streak INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS comps(
  id TEXT PRIMARY KEY, item_id TEXT, kind TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL, price INTEGER NOT NULL,
  url TEXT, at INTEGER NOT NULL, x TEXT NOT NULL, y REAL NOT NULL, w REAL NOT NULL);
CREATE TABLE IF NOT EXISTS valuations(item_id TEXT PRIMARY KEY, hash TEXT NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS decisions(item_id TEXT PRIMARY KEY, verdict TEXT NOT NULL, score INTEGER NOT NULL, json TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ai_cache(hash TEXT PRIMARY KEY, json TEXT NOT NULL, model TEXT, tokens_in INTEGER, tokens_out INTEGER, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS listings(
  item_id TEXT PRIMARY KEY, web_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, text TEXT NOT NULL, sale_jpy INTEGER NOT NULL, sale_twd INTEGER NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0, published_state TEXT, published_hash TEXT, published_at INTEGER, error TEXT, pause_reason TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS fulfilments(
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, item_id TEXT NOT NULL, stage TEXT NOT NULL, order_status TEXT, amount INTEGER, currency TEXT, ship_to TEXT,
  cost_actual INTEGER, note TEXT NOT NULL DEFAULT '', created_at INTEGER, updated_at INTEGER);
CREATE INDEX IF NOT EXISTS comps_item ON comps(item_id);
CREATE INDEX IF NOT EXISTS decisions_v ON decisions(verdict, score DESC);
CREATE INDEX IF NOT EXISTS listings_s ON listings(state);
`;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  db.exec(SCHEMA);
  const cache = new Map();
  const st = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  let depth = 0;
  return {
    get: (sql, ...a) => st(sql).get(...a),
    all: (sql, ...a) => st(sql).all(...a),
    run: (sql, ...a) => st(sql).run(...a),
    /** 交易；巢狀呼叫併入外層。fn 必須是同步函式 */
    tx(fn) {
      if (depth) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth++;
      try {
        const r = fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        depth--;
      }
    },
    getMeta(k, def) {
      const r = st('SELECT v FROM meta WHERE k=?').get(k);
      return r ? JSON.parse(r.v) : def;
    },
    setMeta(k, v) {
      st('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
    },
    close: () => db.close(),
  };
}

module.exports = { openDb };
