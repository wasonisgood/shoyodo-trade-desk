const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../electron/prospectSync.cjs');

const item = (id, o = {}) => ({ id, title: `書 ${id}`, price: 800, externalUrl: `https://jp.mercari.com/item/${id}`, year: 1931, ...o });
const empty = () => ({ prospects: [], books: [], wishes: [] });

test('加入與移除都排入佇列，同一件只留最後動作', () => {
  const d = empty();
  assert.equal(S.addProspect(d, item('mercari-m1'), 10), true);
  assert.equal(S.addProspect(d, item('mercari-m1'), 11), false);
  assert.deepEqual([d.queue.length, d.queue[0].status, d.queue[0].doc.source], [1, 'candidate', 'mercari']);
  S.closeProspect(d, 'mercari-m1', 'dismissed', 20);
  assert.deepEqual([d.prospects.length, d.queue.length, d.queue[0].status, d.queue[0].at], [0, 1, 'dismissed', 20]);
});

test('舊候補會補送一次；不合格的網址不送', () => {
  const d = { ...empty(), prospects: [item('kosho-1'), item('kosho-2', { externalUrl: 'javascript:alert(1)' }), item('crawled-9')] };
  assert.equal(S.seed(d), true);
  assert.equal(S.seed(d), false);
  assert.deepEqual(d.queue.map((q) => q.id), ['kosho-1']);
  S.ack(d, [...d.queue]);
  assert.equal(S.seed(d), false);
});

test('送出期間又改動者不會被當成已送達', () => {
  const d = empty();
  S.addProspect(d, item('kosho-1'), 10);
  const sent = d.queue.map(({ id, at }) => ({ id, at }));
  S.closeProspect(d, 'kosho-1', 'dismissed', 11);
  S.ack(d, sent);
  assert.deepEqual(d.queue.map((q) => q.status), ['dismissed']);
});

test('雲端清單取代本機：別處見送者消失，未送出的動作不被蓋掉', () => {
  const d = empty();
  S.addProspect(d, item('kosho-1'), 10);
  S.addProspect(d, item('kosho-2'), 11);
  S.ack(d, d.queue.filter((q) => q.id === 'kosho-1'));
  S.closeProspect(d, 'kosho-3', 'dismissed', 12);
  S.applyCloud(d, [item('kosho-3', { addedAt: 5 }), item('kosho-4', { addedAt: 6 })]);
  // 1：雲端已無；2：尚未送出；3：本機剛見送；4：別台加入
  assert.deepEqual(d.prospects.map((p) => p.id), ['kosho-2', 'kosho-4']);
});

test('舊版巡回台帳直接寫進共享檔的候補，不會被雲端清單蓋掉', () => {
  const d = { ...empty(), prospects: [item('kosho-9')] };
  assert.equal(S.applyCloud(d, [item('kosho-4', { addedAt: 6 })]), true);
  assert.deepEqual(d.prospects.map((p) => p.id).sort(), ['kosho-4', 'kosho-9']);
  assert.deepEqual(d.queue.map((q) => q.id), ['kosho-9']);
});
