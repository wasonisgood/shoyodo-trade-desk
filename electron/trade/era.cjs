/**
 * 戰前品判定（純函式，無 I/O）。
 *
 * ヤフオク與メルカリ沒有出版年篩選，查「戦前 資料」會連「談戰前的戰後書」一起帶回來
 * （《戦前期○○資料集成》《1億人の昭和史》、DVD 等），而這類題名多半讀不出年份。
 * 因此不能只看「年份是否晚於 1945」：要有戰前的證據才收，沒有證據就當作年代不明。
 *
 * 回傳 { verdict, reason }。verdict：prewar（有戰前證據）／postwar（有戰後證據）／unknown（兩者皆無）
 */
const { parseEra, toHalf } = require('./features.cjs');

/** 出現即為戰後製品；即使題名另有戰前年份（復刻原本的年份、題材的年份）也不改判 */
const MODERN = [
  [/復刻|覆刻|複製版|複製本|リプリント|レプリカ|オンデマンド|影印/, 'reprint'],
  [/DVD|Blu-?ray|ブルーレイ|VHS|ビデオテープ|(?<![A-Z])CD(?![A-Z])|ISBN|電子書籍/i, 'modern_media'],
  [/(?:ちくま|学術|黄金|現代|知恵の森|光人社NF|中公|河出|朝日|小学館|集英社|彩図社|PHP)\s*(?:学芸)?(?:文庫|新書)|彩図社/i, 'modern_imprint'],
  [/平成|令和|戦後|戰後|(?<!\d)(?:19[5-9]\d|20[0-2]\d)\s*(?:年|s)|(?<!\d)[5-9]0\s*(?:年代|'?s(?![a-z]))/i, 'postwar_date'],
];

/** 「談戰前」的書才會有的寫法；題名若另有明確的戰前年份則不採計 */
const ABOUT_PREWAR = [
  /戦前期|戦前[・･\/~〜、]?\s*(?:戦中|戦時|戦後)|戦中[・･]?戦後|戦前(?:から|まで|と戦|日本|の日本|昭和史|派|を)|開戦前夜|終戦まで/,
  /昭和史|明治史|大正史|億人の|の時代展|回顧展|特別展|企画展|図説|ムック|別冊/,
  /資料集成|史料集成|著作集成|地図集成|総目次|書誌書目|関係資料集|警察資料集|研究序説|の研究史|アーカイブ/,
  /[\/]\s*(?:編|編著|編集|監修|共編|共著|校注)|編集[・･]?解説|編\/解説/,
];

/** 現存的機構、企業或史實用語；其中的「明治」「大正」不是年代 */
const NOT_ERA = /明治(?:大学|大學|学院|神宮|座|村|通り|製菓|乳業|安田|生命|屋|維新|天皇|時代|期|史|以来|以降|以後|から)|大正(?:大学|大學|製薬|琴|天皇|時代|期|史|デモクラシー|ロマン|浪漫|から)/g;

/** 只在戰前（含戰時）使用或極少見於戰後出版品的寫法 */
const PREWAR = [
  /江戸(?:期|後期|中期|末期|時代の?(?:和本|版本|古文書))|幕末(?:の?(?:和本|版本|古文書))|明治|大正|昭和(?:初期|初年|戦前)/,
  /【\s*戦前|戦前\s*】|(?:^|[\s\/・｜|\[(「】★◆■●])戦前(?=$|[\s\/・｜|\])」★◆■●]|の?(?:古書|和本|教科書|絵葉書|絵はがき|地図|写真|資料|雑誌|古い|物|品|レトロ|記念|郵便|切手|書籍|版(?!画)|初版|本|当時))|戦時中|戦中(?=$|[\s\/・])/,
  /尋常小|高等小[學学]|國民[學学]校|国民学校|國定教科書|国定教科書|中等学校教科書|師範学校/,
  /紀元(?:二千)?二?千?六百年|皇紀|大東亜|大東亞|支那|銃後|出征|軍事郵便|軍隊手帳|徴兵|千人針|八紘/,
  /臺灣|[總総]督府(?:発行|編|刊|\s|$)|朝鮮総督府|滿洲|関東州|南満洲鉄道|日露[戦戰][争爭役]|日清[戦戰][争爭役]/,
];

const LIMIT = 1945;

/**
 * item：{ title, description, publishYear | year }；maxYear 為巡行設定的年代上限。
 * trusted：來源網站已依出版年篩選（日本の古本屋），讀不出年份時不視為可疑
 */
function judgeEra(item, { maxYear = LIMIT, trusted = false } = {}) {
  const title = toHalf(item.title);
  const year = item.publishYear ?? item.year ?? parseEra(title).year;
  if (year && year > maxYear) return { verdict: 'postwar', reason: 'year' };
  if (trusted) return { verdict: 'prewar', reason: 'site' };
  for (const [re, reason] of MODERN) if (re.test(title)) return { verdict: 'postwar', reason };
  if (year) return { verdict: 'prewar', reason: 'year' };
  if (ABOUT_PREWAR.some((re) => re.test(title))) return { verdict: 'postwar', reason: 'about_prewar' };
  const text = title.replace(NOT_ERA, ' ');
  if (PREWAR.some((re) => re.test(text))) return { verdict: 'prewar', reason: 'wording' };
  return { verdict: 'unknown', reason: 'no_evidence' };
}

/** 日本の古本屋以外的品項，須有戰前證據才算數。keepUndated：連年代不明者也收 */
const acceptEra = (item, { maxYear = LIMIT, keepUndated = false } = {}) => {
  const j = judgeEra(item, { maxYear, trusted: item.source === 'kosho' });
  // 上限設在戰後時，使用者本來就要戰後品：只看明確的年份
  const ok = maxYear > LIMIT ? j.reason !== 'year' || j.verdict === 'prewar' : j.verdict === 'prewar' || (keepUndated && j.verdict === 'unknown');
  return { ...j, ok };
};

module.exports = { judgeEra, acceptEra };
