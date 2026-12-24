/**
 * 候補共享的本機端（純函式，無 I/O）。共享檔 shoyodo-shared-data.json 的內容為 data。
 *
 * 本機的每個動作先排進 data.queue，登入商店後由前端送往 Firestore prospects/{id}；
 * 送完後再以雲端的候補清單取代本機清單，因此離線時的動作不會遺失，別台電腦或網站的處理也會反映過來。
 */
const ID = /^(kosho|yahoo|mercari)-[\w-]{1,80}$/;
const text = (v, n) => (v ? String(v).slice(0, n) : '');

/** 雲端文件的欄位；讀不出者省略，不以預設值充數。收不進雲端的品項回 null */
function toDoc(p) {
  const url = p.externalUrl || p.url || '';
  const price = Math.round(Number(p.price));
  if (!ID.test(p.id || '') || !p.title || !url.startsWith('https://') || !(price > 0)) return null;
  const d = {
    title: text(p.title, 300), price, source: p.id.split('-')[0], externalUrl: text(url, 500),
    year: Number.isInteger(p.year) ? p.year : null, addedAt: Number(p.addedAt) || Date.now(),
  };
  const opt = { author: text(p.author, 200), publisher: text(p.publisher, 200), eraString: text(p.eraString || p.era, 60), sellerName: text(p.sellerName, 200), description: text(p.description, 1000) };
  if (/^https:\/\//.test(p.coverImage || '')) opt.coverImage = text(p.coverImage, 500);
  for (const [k, v] of Object.entries(opt)) if (v) d[k] = v;
  return d;
}

function enqueue(data, id, status, at, doc) {
  // 同一件只留最後一個動作
  data.queue = (data.queue || []).filter((q) => q.id !== id);
  data.queue.push({ id, status, at, ...(doc ? { doc } : {}) });
}

const same = (a, b) => a.id === b.id || (a.externalUrl && a.externalUrl === b.externalUrl);

function addProspect(data, item, now = Date.now()) {
  if (data.prospects.some((p) => same(p, item))) return false;
  const p = { ...item, addedAt: now };
  data.prospects.unshift(p);
  const doc = toDoc({ ...p, sellerName: item.sellerName });
  if (doc) enqueue(data, p.id, 'candidate', now, doc);
  return true;
}

function closeProspect(data, id, status, now = Date.now()) {
  const p = data.prospects.find((x) => x.id === id);
  data.prospects = data.prospects.filter((x) => x.id !== id);
  if (ID.test(id)) enqueue(data, id, status, now, p ? toDoc(p) || undefined : undefined);
}

/** 還沒上過雲端的候補一併排入：升級前留下的，以及共用同一檔案的舊版巡回台帳加入的 */
function seed(data) {
  const queued = new Set((data.queue || []).map((q) => q.id));
  let n = 0;
  for (const p of data.prospects) {
    const doc = p.cloud || queued.has(p.id) ? null : toDoc(p);
    if (doc) n++, enqueue(data, p.id, 'candidate', p.addedAt || 0, doc);
  }
  return n > 0;
}

/** 已送達者移出佇列；送出期間又有新動作（at 不同）者留下 */
function ack(data, done) {
  const at = new Map(done.map((d) => [d.id, d.at]));
  data.queue = (data.queue || []).filter((q) => at.get(q.id) !== q.at);
  data.prospects.forEach((p) => { if (at.has(p.id)) p.cloud = true; });
}

/** 以雲端候補取代本機清單；尚未送出的本機動作優先，雲端收不進的品項保留 */
function applyCloud(data, cloud) {
  let queue;
  const before = JSON.stringify(data.prospects);
  seed(data);
  queue = new Map((data.queue || []).map((q) => [q.id, q]));
  const inCloud = new Set(cloud.map((p) => p.id));
  data.prospects = [
    ...cloud.filter((p) => !queue.has(p.id) || queue.get(p.id).status === 'candidate').map((p) => ({ ...p, cloud: true })),
    ...data.prospects.filter((p) => !inCloud.has(p.id) && (queue.get(p.id)?.status === 'candidate' || !toDoc(p))),
  ].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return JSON.stringify(data.prospects) !== before;
}

module.exports = { toDoc, addProspect, closeProspect, seed, ack, applyCloud };
