/**
 * 商店同步：發佈匣 → Firestore items；orders → 本機採購單。
 * 庫存與訂單以網站為準：網站已保留或售出的品項，本程式絕不覆寫。
 */
import { collection, doc, limit, onSnapshot, orderBy, query, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';
import { trade, type OutboxEntry } from './trade';

type Outcome = 'ok' | 'ordered' | 'external';

async function publishOne(o: OutboxEntry): Promise<Outcome> {
  const ref = doc(db, 'items', o.webId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.data();
    // 訂單系統已保留或售出（autoStatus）
    if (cur && cur.autoStatus === true && cur.status !== 'available') return 'ordered';
    // 上次發佈後，有人在網站後台改為售出或刪除：以網站為準
    if (o.prevState === 'live' && (!cur || cur.status !== 'available')) return 'external';
    if (o.state === 'live') {
      const live = { ...o.payload, stock: 1, status: 'available', autoStatus: false, updatedAt: serverTimestamp() };
      if (cur) tx.update(ref, live);
      else tx.set(ref, { ...live, createdAt: serverTimestamp() });
    } else if (cur) {
      if (o.state === 'withdrawn') tx.delete(ref);
      else tx.update(ref, { stock: 0, status: 'reserved', autoStatus: false, updatedAt: serverTimestamp() });
    }
    return 'ok';
  });
}

let flushing: Promise<number> | null = null;

/** 逐筆送出發佈匣；單筆失敗只記錄於該筆，不影響其他 */
export function flushOutbox(): Promise<number> {
  flushing ??= (async () => {
    let failed = 0;
    for (const o of await trade<OutboxEntry[]>('outbox')) {
      let ack: Record<string, unknown>;
      try {
        const r = await publishOne(o);
        ack = { hash: o.hash, state: o.state, ordered: r === 'ordered', external: r === 'external' };
      } catch (e: any) {
        failed++;
        ack = { error: e?.code === 'permission-denied' ? '沒有寫入商店的權限' : e?.message || String(e) };
      }
      await trade('ackPublish', o.itemId, ack);
    }
    return failed;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

const ms = (v: any): number | undefined => (typeof v === 'number' ? v : typeof v?.toMillis === 'function' ? v.toMillis() : undefined);

/** 訂閱近期訂單。僅取採購所需欄位；買家姓名、地址、電話不存入本機 */
export function watchOrders(onError: (msg: string) => void): () => void {
  return onSnapshot(
    query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(200)),
    (snap) => {
      const orders = snap.docs
        .map((d) => ({ id: d.id, o: d.data() }))
        .filter(({ o }) => Array.isArray(o.lines) && o.lines.some((l: any) => String(l?.itemId).startsWith('td-')))
        .map(({ id, o }) => ({
          id,
          status: String(o.status || ''),
          sandbox: o.sandbox === true || o.payment?.simulated === true,
          currency: String(o.currency || ''),
          createdAt: ms(o.createdAt),
          shipTo: o.address?.country ?? o.customer?.country ?? (o.cvs ? 'tw' : null),
          lines: o.lines.map((l: any) => ({ itemId: String(l.itemId), qty: Number(l.qty) || 1, unitPrice: Number(l.unitPrice) || 0 })),
        }));
      trade('syncOrders', orders).catch((e) => onError(e.message));
    },
    (e) => onError(e.message)
  );
}
