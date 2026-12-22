import React, { useCallback, useState } from 'react';
import { useI18n } from '../../i18n';
import type { Availability, ListingState, Stage, Verdict } from '../../lib/trade';

const TONE: Record<string, string> = {
  list: 'good', review: 'warn', skip: 'idle', live: 'good', draft: 'warn', paused: 'bad', withdrawn: 'idle', sold: 'good',
  awaiting_payment: 'idle', to_buy: 'bad', purchased: 'warn', inbound: 'warn', shipped: 'good', done: 'good', failed: 'bad', cancelled: 'idle', return_stock: 'bad',
};
export const Mark: React.FC<{ kind: Verdict | ListingState | Stage; label: string }> = ({ kind, label }) => <span className={`trade-mark ${TONE[kind] || 'idle'}`}>{label}</span>;

export const Head: React.FC<{ title: string; sub: string; en: string }> = ({ title, sub, en }) => (
  <div className="trade-head">
    <div className="section-head"><h2>{title}</h2><span className="en">{en}</span></div>
    <p className="small">{sub}</p>
  </div>
);

export const Cover: React.FC<{ src: string | null }> = ({ src }) => {
  const [bad, setBad] = useState(false);
  return src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} /> : <span className="noimg" aria-hidden="true">書</span>;
};

export const Stock: React.FC<{ v: Availability }> = ({ v }) => {
  const { t } = useI18n();
  return <span style={v === 'available' ? undefined : { color: 'var(--shu)', fontWeight: 600 }}>{t(`av.${v}`)}</span>;
};

/** 執行一個動作：進行中鎖住按鈕，失敗時留下訊息 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e: any) {
      setError(e?.message || String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}
