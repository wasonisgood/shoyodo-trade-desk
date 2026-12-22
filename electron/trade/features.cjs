/**
 * 書目特徵抽取（純函式，無 I/O）。
 * 年代、類別、冊數、品相等皆由題名與書誌文字判讀；判讀不出的一律回 null，不以預設值充數。
 */
const ERA_BASE = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018 };
const ERA_MAX = { 明治: 45, 大正: 15, 昭和: 64, 平成: 31, 令和: 99 };
const KANJI = { 〇: 0, 零: 0, 元: 1, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

const toHalf = (s) => String(s || '').replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');

function kanjiNum(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s.includes('拾')) s = s.replace(/拾/g, '十');
  if (s.includes('廿')) s = s.replace(/廿/g, '二十');
  if (s.includes('十')) {
    const [a, b] = s.split('十');
    return (a ? KANJI[a] ?? NaN : 1) * 10 + (b ? KANJI[b] ?? NaN : 0);
  }
  return [...s].reduce((n, c) => n * 10 + (KANJI[c] ?? NaN), 0);
}

/** 由文字判讀出版年；判讀不出回 { year: null }。biblio＝書誌欄，另接受「明43・4」「大2」與裸西元年 */
function parseEra(raw, { biblio = false } = {}) {
  const text = toHalf(raw);
  const hits = [];
  const re = /(明治|大正|昭和|平成|令和)\s*([0-9]{1,2}|[〇零元一二三四五六七八九十拾廿]{1,4})(?=\s*(?:年|\.|・|\/|-|、|,|\s|\)|$|初|再|発|刊|版|頃))/g;
  let m;
  while ((m = re.exec(text))) {
    const n = kanjiNum(m[2]);
    if (n >= 1 && n <= ERA_MAX[m[1]]) hits.push({ year: ERA_BASE[m[1]] + n, eraString: `${m[1]}${n}年 (${ERA_BASE[m[1]] + n})` });
  }
  const west = /(?<!\d)(1[6-9]\d{2}|20[0-2]\d)\s*年/g;
  while ((m = west.exec(text))) hits.push({ year: parseInt(m[1], 10), eraString: `${m[1]}年` });
  if (biblio) {
    const FULL = { 明: '明治', 大: '大正', 昭: '昭和' };
    const abbr = /(?:^|[、,・\s(])(明|大|昭)\s?([0-9]{1,2}|[元一二三四五六七八九十拾廿]{1,4})(?=\s*(?:[・.、,\s年)]|$))/g;
    while ((m = abbr.exec(text))) {
      const era = FULL[m[1]];
      const n = kanjiNum(m[2]);
      if (n >= 1 && n <= ERA_MAX[era]) hits.push({ year: ERA_BASE[era] + n, eraString: `${era}${n}年 (${ERA_BASE[era] + n})` });
    }
    const bare = /(?:^|[、,\s])(1[6-9]\d{2}|20[0-2]\d)(?=[、,.\s]|$)/g;
    while ((m = bare.exec(text))) hits.push({ year: parseInt(m[1], 10), eraString: `${m[1]}年` });
  }
  if (!hits.length) {
    const era = text.match(/江戸|明治|大正|昭和初期|戦前/);
    return { year: null, eraString: era ? `${era[0]}（年不詳）` : '年代不詳' };
  }
  // 多個年份並存（初版年與重刷年、題材年代）時取最晚者：對「戰前」判定較保守
  return hits.reduce((a, b) => (b.year > a.year ? b : a));
}

const has = (t, re) => (re.test(t) ? 1 : 0);
function volumes(t) {
  const m = t.match(/(\d{1,3})\s*(?:冊|巻|点|枚)\s*(?:セット|揃|組|まとめ|一括)?/) || t.match(/(?:全|揃)\s*(\d{1,3})/);
  const n = m ? parseInt(m[1], 10) : has(t, /上下/) ? 2 : has(t, /上中下/) ? 3 : 1;
  return Math.min(Math.max(n, 1), 200);
}

const FEATURE_NAMES = [
  'bias', 'src_yahoo', 'src_mercari', 'sold',
  'era_edo', 'era_meiji', 'era_taisho', 'era_showa', 'era_post', 'era_unknown', 'age',
  'textbook', 'map', 'postcard', 'taiwan', 'korea', 'manchuria', 'sotokufu', 'military', 'wahon', 'magazine', 'law', 'art',
  'set', 'log_volumes', 'first_edition', 'limited', 'reprint', 'cond_good', 'cond_bad', 'image',
];
/** 特徵版本：欄位或規則變動時 +1，模型會自動重新累積 */
const FEATURE_VERSION = 1;

function extract(item) {
  const title = toHalf(item.title);
  const t = `${title} ${toHalf(item.description)} ${toHalf(item.condition)}`;
  const y = item.year ?? item.publishYear ?? null;
  const v = volumes(title);
  return [
    1, item.source === 'yahoo' ? 1 : 0, item.source === 'mercari' ? 1 : 0, item.sold ? 1 : 0,
    y && y < 1868 ? 1 : 0, y && y >= 1868 && y <= 1912 ? 1 : 0, y && y > 1912 && y <= 1926 ? 1 : 0,
    y && y > 1926 && y <= 1945 ? 1 : 0, y && y > 1945 ? 1 : 0, y ? 0 : 1, y ? Math.max(-1, Math.min(3, (1945 - y) / 50)) : 0,
    has(title, /教科書|読本|讀本|修身|算術|国語|唱歌/), has(title, /地図|地圖|鳥瞰|案内図|吉田初三郎/), has(title, /絵葉書|絵はがき|写真帖|寫眞|写真/),
    has(t, /台湾|臺灣|台北|臺北|高砂/), has(t, /朝鮮|京城/), has(t, /満洲|満州|滿洲|関東州/), has(t, /総督府|總督府/),
    has(title, /陸軍|海軍|軍事|聯隊|戦史|兵/), has(title, /和本|古典籍|木版|写本|古文書/), has(title, /雑誌|月号|創刊/), has(title, /法規|法令|法律|六法|判例/),
    has(title, /画集|図案|版画|浮世絵|図録/),
    has(title, /セット|揃|一括|まとめ/), Math.log(v), has(t, /初版/), has(t, /限定|署名|サイン|献呈/), has(t, /復刻|複製|覆刻|オンデマンド/),
    has(t, /美品|良好|極美|未使用/), has(t, /難あり|破れ|欠|虫喰|虫食|ジャンク|汚れ|シミ|落書|書込|書き込み/),
    item.coverImage ? 1 : 0,
  ];
}

const NOISE = /戦前|古書|和本|古典籍|貴重|希少|稀少|レア|当時物|送料無料|送料込|即決|美品|中古|歴史|資料|アンティーク|ヴィンテージ|明治|大正|昭和|時代|\d+年|発行|初版|1冊|【|】|\[|\]|[《》〈〉「」『』()（）｜|\/・、。,.★☆◆■●!！?？~〜\-—_:：\s]/g;
const normalizeTitle = (s) => toHalf(s).toLowerCase().replace(NOISE, '');
function bigrams(s) {
  const n = normalizeTitle(s);
  const out = new Set();
  if (n.length === 1) out.add(n);
  for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2));
  return out;
}

const GENERIC = /^(?:戦前(?:の?(?:資料|教科書|古書))?|古書|和本|古典籍|古本|貴重|希少|稀少|レア|当時物|送料.*|即決|美品|中古|資料|歴史資料|アンティーク|まとめ|セット|時代|昔の本|明治|大正|昭和(?:初期)?)$/;
/** 由題名取出最能辨識該書的一兩個詞，作為成交相場查詢語彙；取不出時回空字串 */
function titleQuery(raw) {
  const words = toHalf(raw)
    .replace(/【[^】]*】|\([^)]*\)/g, ' ')
    .replace(/(?:明治|大正|昭和)\s*[0-9〇元一二三四五六七八九十拾廿]+\s*年?(?:\d+月)?(?:\d+日)?|\d{4}年|\d+(?:冊|巻|枚|点|版|頁)/g, ' ')
    .split(/[\s\[\]『』「」《》〈〉|｜\/・、。,.★☆◆■●◎○!?~〜:;_\-—]+/)
    .filter((w) => w.length >= 2 && !GENERIC.test(w) && !/^[\w.]+$/.test(w));
  const out = [];
  for (const w of words) {
    if (out.join(' ').length + w.length > 22) break;
    out.push(w);
    if (out.length === 2 || out.join('').length >= 10) break;
  }
  if (!out.length && words[0]) out.push(words[0].slice(0, 22));
  return out.join('').length >= 4 ? out.join(' ') : '';
}

module.exports = { titleQuery, parseEra, extract, bigrams, normalizeTitle, volumes, toHalf, FEATURE_NAMES, FEATURE_VERSION };
