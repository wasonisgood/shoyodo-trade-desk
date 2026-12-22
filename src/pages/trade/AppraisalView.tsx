import React, { useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import { jpy, pct, trade, twd, type TradeRow, type TradeView, type Verdict } from '../../lib/trade';
import { Cover, Head, Mark, Stock, useAction } from './bits';

const PAGE = 40;

const Basis: React.FC<{ row: TradeRow }> = ({ row }) => {
  const { t } = useI18n();
  const v = row.valuation;
  if (!v) return <p className="small muted">{t('r.no_evidence')}</p>;
  const w = (k: 'comps' | 'reg' | 'ai') => (v.parts[k] ? `${jpy(v.parts[k])}（${t('ap.weight')} ${pct(v.weights[k])}）` : '—');
  return (
    <div className="trade-basis">
      <div>
        <h3>{t('ap.comps')}</h3>
        <span className="trade-sub">{w('comps')}</span>
        {v.comps ? (
          <ul>
            {v.comps.top.map((c) => (
              <li key={c.id}>
                {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.title}</a> : c.title}
                <span className="trade-sub">{c.kind === 'sold' ? t('ap.sold') : t('ap.ask')} {jpy(c.price)}・{t(`src.${c.source}`)}・{t('ap.sim')} {pct(c.sim)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="small muted">{t('ap.compsNone')}</p>}
      </div>
      <div>
        <h3>{t('ap.reg')}</h3>
        <span className="trade-sub">{w('reg')}</span>
      </div>
      <div>
        <h3>{t('ap.ai')}</h3>
        <span className="trade-sub">{w('ai')}</span>
        {v.ai && <p className="small" style={{ margin: '6px 0 0' }}>{jpy(v.ai.market_low_jpy)}–{jpy(v.ai.market_high_jpy)}。{v.ai.rationale_zh}</p>}
      </div>
    </div>
  );
};

export const AppraisalView: React.FC<{ view: TradeView }> = ({ view }) => {
  const { t } = useI18n();
  const [picked, setTab] = useState<Verdict | null>(null);
  // 未指定時顯示第一個有內容的分類
  const tab: Verdict = picked ?? (!view.count.list && view.count.review ? 'review' : 'list');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const { busy, error, run } = useAction();
  const rows = useMemo(() => view.rows.filter((r) => r.verdict === tab && (!q || r.title.toLowerCase().includes(q.toLowerCase()))), [view.rows, tab, q]);
  const running = view.stage !== null;

  return (
    <div className="page trade-page">
      <Head title={t('ap.heading')} sub={t('ap.sub')} en="Appraisal" />
      <div className="trade-bar">
        <div className="chips" role="group" aria-label={t('ap.verdict')}>
          {(['list', 'review', 'skip'] as const).map((k) => (
            <button key={k} className={`chip ${tab === k ? 'on' : ''}`} aria-pressed={tab === k} onClick={() => { setTab(k); setShown(PAGE); }}>
              {t(`v.${k}`)}<span className="n">{view.count[k] ?? 0}</span>
            </button>
          ))}
        </div>
        <input className="input" type="search" value={q} placeholder={t('ap.search')} aria-label={t('ap.search')} onChange={(e) => setQ(e.target.value)} />
        <span className="grow" />
        {running && <span className="small muted" role="status">{t(`stage.${view.stage}`)}</span>}
        <button className="btn btn-ink" disabled={busy || running} onClick={() => run(() => trade('process'))}>{running ? t('ap.running') : t('ap.run')}</button>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {rows.length === 0 ? <p className="empty">{view.rows.length === 0 ? t('ap.empty') : t('ap.none')}</p> : (
        <div className="table-scroll">
          <table className="ledger">
            <thead><tr>
              <th>{t('ap.item')}</th><th className="num">{t('ap.cost')}</th><th className="num">{t('ap.market')}</th><th className="num">{t('ap.conf')}</th>
              <th className="num">{t('ap.sale')}</th><th className="num">{t('ap.profit')}</th><th>{t('ap.verdict')}</th><th />
            </tr></thead>
            <tbody>
              {rows.slice(0, shown).map((r) => {
                const p = r.decision.price;
                const v = r.valuation;
                return (
                  <React.Fragment key={r.id}>
                    <tr>
                      <td><div className="trade-item"><Cover src={r.cover} /><div>
                        <button className="trade-title" aria-expanded={open === r.id} title={t('ap.basis')} onClick={() => setOpen(open === r.id ? null : r.id)}>{r.title}</button>
                        <span className="trade-meta">{t(`src.${r.source}`)}・{r.era || t('r.year_unknown')}・<Stock v={r.availability} /></span>
                      </div></div></td>
                      <td className="num">{jpy(p?.costJpy)}<span className="trade-sub">{t('ap.costNote', { p: jpy(r.price) })}</span></td>
                      <td className="num">{jpy(v?.mid)}{v && <span className="trade-sub">{v.low.toLocaleString()}–{v.high.toLocaleString()}</span>}</td>
                      <td className="num">{pct(v?.confidence)}</td>
                      <td className="num">{jpy(p?.saleJpy)}<span className="trade-sub">{twd(p?.saleTwd)}</span></td>
                      <td className="num">{jpy(p?.profitJpy)}<span className="trade-sub">{pct(p?.margin)}</span></td>
                      <td><Mark kind={r.verdict} label={t(`v.${r.verdict}`)} />
                        {r.decision.reasons.length > 0 && <ul className="trade-reasons">{r.decision.reasons.map((x) => <li key={x}>{t(`r.${x}`)}</li>)}</ul>}</td>
                      <td><div className="trade-actions">
                        {r.listing && r.listing !== 'withdrawn' ? <Mark kind={r.listing} label={t(`li.st.${r.listing}`)} />
                          : p && r.availability === 'available' && <button className="btn btn-sm" disabled={busy} onClick={() => run(() => trade('listingAction', r.id, 'draft'))}>{t('ap.draft')}</button>}
                        <a className="btn btn-sm btn-quiet" href={r.url} target="_blank" rel="noreferrer">{t('ap.open')}</a>
                      </div></td>
                    </tr>
                    {open === r.id && <tr className="trade-detail"><td colSpan={8}><Basis row={r} /></td></tr>}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown && <p style={{ textAlign: 'center' }}><button className="btn" onClick={() => setShown(shown + PAGE)}>{t('ap.more')}（{rows.length - shown}）</button></p>}
    </div>
  );
};
