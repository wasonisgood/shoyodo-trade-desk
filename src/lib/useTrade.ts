import { useCallback, useEffect, useRef, useState } from 'react';
import type { CrawledItem } from '../types';
import { signOutShop, watchShopkeeper, type Shopkeeper } from './firebase';
import { flushOutbox, watchOrders } from './shopSync';
import { flushProspects, watchProspects } from './prospectSync';
import { trade, tradeControl, type TradeView } from './trade';

const EMPTY: TradeView = { rows: [], listings: [], fulfilments: [], count: {}, pending: 0, stage: null };

/** 商賣資料與商店連線狀態；主程序有變動時才重新讀取 */
export function useTrade() {
  const [view, setView] = useState<TradeView>(EMPTY);
  const [shopkeeper, setShopkeeper] = useState<Shopkeeper | null>(null);
  const [shopError, setShopError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const signedIn = useRef(false);

  const refresh = useCallback(async () => {
    if (!tradeControl) return;
    try {
      const v = await trade<TradeView>('view');
      setView(v);
      if (v.pending && signedIn.current) await flushOutbox();
      // 巡行收載後送出新見出；失敗由定時重試處理，錯誤在 watchProspects 回報
      if (signedIn.current) await flushProspects().catch(() => {});
    } catch (e: any) {
      setShopError(e.message);
    }
  }, []);

  useEffect(() => {
    if (!tradeControl) return;
    refresh();
    const unsub = tradeControl.onEvent((e) => {
      if (e.type === 'stage') setView((v) => ({ ...v, stage: e.stage as TradeView['stage'] }));
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(refresh, 250);
    });
    // 發佈失敗（多半是斷線）者每五分鐘重試
    const retry = window.setInterval(refresh, 5 * 60000);
    return () => {
      unsub();
      window.clearInterval(retry);
      window.clearTimeout(timer.current);
    };
  }, [refresh]);

  useEffect(() => {
    if (!tradeControl) return;
    let stopOrders: (() => void) | undefined;
    let stopProspects: (() => void) | undefined;
    const stop = watchShopkeeper((who, error) => {
      stopOrders?.();
      stopOrders = undefined;
      stopProspects?.();
      stopProspects = undefined;
      signedIn.current = Boolean(who);
      setShopkeeper(who);
      setShopError(error ?? null);
      if (!who) return;
      stopOrders = watchOrders(setShopError);
      stopProspects = watchProspects(setShopError);
      refresh();
    });
    return () => {
      stop();
      stopOrders?.();
      stopProspects?.();
    };
  }, [refresh]);

  return { view, shopkeeper, shopError, refresh, signOut: signOutShop };
}

/** 目錄持久化：啟動時自資料庫載入，之後只寫入有變動的品項 */
export function useCatalogue(items: CrawledItem[], setItems: React.Dispatch<React.SetStateAction<CrawledItem[]>>) {
  const saved = useRef(new Map<string, CrawledItem>());
  // 與載入的品項在同一次渲染生效：載入前排定的存檔拿的是空清單，若讓它執行會把整個目錄視為已刪除
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!tradeControl) return;
    trade<CrawledItem[]>('catalogueLoad')
      .then((list) => {
        saved.current = new Map(list.map((i) => [i.id, i]));
        setItems((prev) => {
          const have = new Set(prev.map((i) => i.id));
          return [...prev, ...list.filter((i) => !have.has(i.id))];
        });
        setReady(true);
      })
      .catch((e) => console.error('載入目錄失敗:', e));
  }, [setItems]);

  useEffect(() => {
    if (!ready) return;
    const t = window.setTimeout(() => {
      const prev = saved.current;
      const next = new Map(items.map((i) => [i.id, i]));
      const upserts = items.filter((i) => prev.get(i.id) !== i);
      const removes = [...prev.keys()].filter((id) => !next.has(id));
      if (!upserts.length && !removes.length) return;
      saved.current = next;
      trade('catalogueSave', { upserts, removes }).catch((e) => {
        // 下次變動時重新比對並補寫
        saved.current = prev;
        console.error('儲存目錄失敗:', e);
      });
    }, 400);
    return () => window.clearTimeout(t);
  }, [items, ready]);
}
