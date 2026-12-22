import type { SourceSite } from '../types';

/* ───── 型別（對應 electron/trade/） ───── */
export type Verdict = 'list' | 'review' | 'skip';
export type Availability = 'available' | 'sold' | 'gone' | 'unknown';
export type ListingState = 'draft' | 'live' | 'paused' | 'withdrawn' | 'sold';
export type Stage = 'awaiting_payment' | 'to_buy' | 'purchased' | 'inbound' | 'shipped' | 'done' | 'failed' | 'cancelled' | 'return_stock';

export interface Comp { id: string; title: string; price: number; kind: 'sold' | 'ask'; source: SourceSite; url: string | null; sim: number }
export interface AiAppraisal {
  market_low_jpy: number; market_high_jpy: number; confidence: 'high' | 'medium' | 'low'; demand: 'strong' | 'normal' | 'weak';
  rationale_zh: string; needs_human_review: boolean;
}
export interface Valuation {
  low: number; mid: number; high: number; confidence: number; regN: number;
  weights: Partial<Record<'comps' | 'reg' | 'ai', number>>;
  parts: Partial<Record<'comps' | 'reg' | 'ai', number>>;
  comps: { n: number; sold: number; avgSim: number; top: Comp[] } | null;
  ai: AiAppraisal | null;
}
export interface Pricing { costJpy: number; floorJpy: number; saleJpy: number; saleTwd: number; profitJpy: number; margin: number; aboveMarket: boolean }
export interface Decision { verdict: Verdict; reasons: string[]; price: Pricing | null; score: number }
export interface TradeRow {
  id: string; source: SourceSite; title: string; price: number; url: string; cover: string | null; year: number | null; era: string | null; condition: string | null; seller: string | null;
  saleType: 'fixed' | 'auction'; availability: Availability; checkedAt: number | null; firstSeen: number;
  verdict: Verdict; score: number; decision: Decision; valuation: Valuation | null; listing: ListingState | null;
}
export interface ListingText { titleJa: string; titleZh: string; descJa: string; descZh: string; condition: string }
export interface Listing {
  item_id: string; web_id: string; state: ListingState; text: ListingText; sale_jpy: number; sale_twd: number; locked: number;
  published_state: ListingState | null; published_at: number | null; error: string | null; pause_reason: string | null; updated_at: number;
  srcTitle: string; srcPrice: number; url: string; source: SourceSite; availability: Availability; checkedAt: number | null; cover: string | null; decision: Decision | null;
}
export interface Fulfilment {
  id: string; order_id: string; item_id: string; stage: Stage; order_status: string; amount: number; currency: string | null; ship_to: string | null; cost_actual: number | null; note: string;
  created_at: number; updated_at: number; title: string; url: string; source: SourceSite; srcPrice: number; availability: Availability; checkedAt: number | null;
}
export type ProcessStage = 'valuate' | 'sold' | 'ai' | 'stock' | null;
export interface TradeView { rows: TradeRow[]; listings: Listing[]; fulfilments: Fulfilment[]; count: Partial<Record<Verdict, number>>; pending: number; stage: ProcessStage }

export interface TradeSettings {
  mode: 'manual' | 'assist' | 'auto';
  minProfitJpy: number; minMargin: number; minConfidence: number; maxCostJpy: number; priceFactor: number; feeRate: number; riskRate: number;
  defaultShippingJpy: number; handlingJpy: number; fxJpyTwd: number; requireKnownYear: boolean; maxYear: number; dailyListingCap: number; maxLive: number;
  useSourceImages: boolean; shipsTo: string[]; availabilityHours: number; aiEnabled: boolean; aiDailyCap: number; aiModel: string; excludeWords: string[];
  hasKey: boolean;
}
export interface ModelInfo {
  n: number; sold: number; minN: number; epoch: number; r2: number | null; weights: Array<{ name: string; factor: number }>;
  ai: { cached: number; tokensIn: number; tokensOut: number; usedToday: number };
  lastRun: { at: number; valuated: number; reused: number; aiCalls: number; aiError: string | null } | null;
  backtest: { n: number; medianErrorPct: number; coverage: number } | null;
}
export interface OutboxEntry { itemId: string; webId: string; state: 'live' | 'paused' | 'withdrawn'; prevState: ListingState | null; payload: Record<string, unknown>; hash: string }

/* ───── IPC ───── */
interface TradeControl {
  call(method: string, ...args: unknown[]): Promise<{ ok: boolean; data?: unknown; error?: string }>;
  onEvent(cb: (e: { type: string; [k: string]: unknown }) => void): () => void;
}
export const tradeControl: TradeControl | undefined = (window as any).tradeControl;

/** 呼叫主程序；失敗時擲出可直接顯示的訊息 */
export async function trade<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  if (!tradeControl) throw new Error('此功能僅於桌面程式內可用');
  const r = await tradeControl.call(method, ...args);
  if (!r.ok) throw new Error(r.error || '操作失敗');
  return r.data as T;
}

/* ───── 顯示 ───── */
export const jpy = (n: number | null | undefined) => (n == null ? '—' : `¥${n.toLocaleString()}`);
export const twd = (n: number | null | undefined) => (n == null ? '—' : `NT$${n.toLocaleString()}`);
export const pct = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n * 100)}%`);
export const when = (t: number | null | undefined) => {
  if (!t) return '—';
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
