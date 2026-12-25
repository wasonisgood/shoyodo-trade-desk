/**
 * 候補與新見出的雲端共享（Firestore prospects，僅管理者可讀寫）。
 *  - found：巡行新找到的戰前品；candidate：候補；dismissed：見送；acquired：已購得
 * 本機佇列與合併規則在 electron/prospectSync.cjs，這裡只負責讀寫雲端。
 */
import { collection, doc, onSnapshot, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { db } from './firebase';
import { trade } from './trade';

interface Queued { id: string; status: 'candidate' | 'dismissed' | 'acquired'; at: number; doc?: Record<string, unknown> }
interface Find { id: string; doc: Record<string, unknown> }

const bridge = () => (window as any).bridgeControl;
const millis = (v: any): number => (typeof v?.toMillis === 'function' ? v.toMillis() : typeof v === 'number' ? v : 0);

/** 以較晚的動作為準：排隊期間若網站或別台電腦已處理過，不覆寫 */
const push = (q: Queued) =>
  runTransaction(db, async (tx) => {
    const ref = doc(db, 'prospects', q.id);
    const cur = (await tx.get(ref)).data();
    if (cur && millis(cur.updatedAt) > q.at) return;
    if (cur) tx.update(ref, { status: q.status, updatedAt: serverTimestamp() });
    else if (q.doc) tx.set(ref, { ...q.doc, status: q.status, updatedAt: serverTimestamp() });
  });

/** 新見出只新增，不動已有的（可能已被列為候補或見送） */
const announce = (f: Find) =>
  runTransaction(db, async (tx) => {
    const ref = doc(db, 'prospects', f.id);
    if ((await tx.get(ref)).exists()) return;
    tx.set(ref, { ...f.doc, status: 'found', updatedAt: serverTimestamp() });
  });

let running: Promise<void> | null = null;
let again = false;

/** 送出佇列與新見出。進行中再呼叫會在結束後補跑一次 */
export function flushProspects(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      for (const q of (await bridge().cloudQueue()) as Queued[]) {
        await push(q);
        await bridge().cloudAck([{ id: q.id, at: q.at }]);
      }
      for (;;) {
        const { finds, cursor } = await trade<{ finds: Find[]; cursor: string | null }>('finds');
        if (!cursor) break;
        for (let i = 0; i < finds.length; i += 10) await Promise.all(finds.slice(i, i + 10).map(announce));
        await trade('ackFinds', cursor);
      }
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

const describe = (e: any) => (e?.code === 'permission-denied' ? '雲端尚未允許讀寫候補，請確認網站的安全規則已更新' : e?.message || String(e));

/** 登入後開始同步；回傳停止函式 */
export function watchProspects(onError: (msg: string) => void): () => void {
  if (!bridge()?.cloudQueue) return () => {};
  const flush = () => void flushProspects().catch((e) => onError(describe(e)));
  const fail = (e: any) => onError(describe(e));
  let stopped = false;
  let stopCloud = () => {};
  // 先送出本機的動作再接收，否則尚未上傳的候補會被雲端清單蓋掉
  flushProspects()
    .catch(fail)
    .finally(() => {
      if (stopped) return;
      stopCloud = onSnapshot(
        query(collection(db, 'prospects'), where('status', '==', 'candidate')),
        (snap) => {
          if (snap.metadata.fromCache) return;
          void bridge().cloudApply(snap.docs.map((d) => { const { updatedAt: _, ...p } = d.data(); return { ...p, id: d.id }; }));
        },
        fail
      );
    });
  // 尋找中的許願：只取比對書名所需，不把客人的姓名與信箱存進本機
  const stopWishes = onSnapshot(
    query(collection(db, 'wishes'), where('status', '==', 'searching')),
    (snap) => {
      if (snap.metadata.fromCache) return;
      void bridge().cloudWishes(snap.docs.map((d) => {
        const w = d.data();
        return { id: d.id, title: String(w.title || ''), keywords: [], budget: w.budget ?? { amount: null, currency: 'JPY' }, status: 'searching', description: '' };
      }));
    },
    fail
  );
  const stopLocal = bridge().onDataUpdated((d: { queue?: Queued[] }) => { if (d.queue?.length) flush(); });
  const retry = window.setInterval(flush, 5 * 60000);
  return () => {
    stopped = true;
    stopCloud();
    stopWishes();
    stopLocal();
    window.clearInterval(retry);
  };
}
