import React, { useState } from 'react';
import { useI18n } from '../../i18n';
import { jpy, trade, twd, when, type Listing, type ListingState, type TradeView } from '../../lib/trade';
import { Cover, Head, Mark, Stock, useAction } from './bits';

const FILTERS: ListingState[] = ['draft', 'live', 'paused', 'sold', 'withdrawn'];

const Editor: React.FC<{ l: Listing; onClose: () => void }> = ({ l, onClose }) => {
  const { t } = useI18n();
  const [f, setF] = useState({ titleJa: l.text.titleJa, titleZh: l.text.titleZh, descJa: l.text.descJa, descZh: l.text.descZh, saleJpy: String(l.sale_jpy) });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(() => trade('listingAction', l.item_id, 'edit', { ...f, saleJpy: Number(f.saleJpy) }))) onClose();
  };
  return (
    <form onSubmit={save}>
      <div className="trade-form two">
        <label className="field"><span>{t('li.titleJa')}</span><input type="text" required value={f.titleJa} onChange={set('titleJa')} /></label>
        <label className="field"><span>{t('li.titleZh')}</span><input type="text" required value={f.titleZh} onChange={set('titleZh')} /></label>
        <label className="field"><span>{t('li.descJa')}</span><textarea value={f.descJa} onChange={set('descJa')} /></label>
        <label className="field"><span>{t('li.descZh')}</span><textarea value={f.descZh} onChange={set('descZh')} /></label>
        <label className="field"><span>{t('li.priceJpy')}</span><input type="number" min={1} required value={f.saleJpy} onChange={set('saleJpy')} /></label>
      </div>
      <p className="small muted">{t('li.disclosure')}</p>
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="trade-foot">
        <button className="btn btn-ink" disabled={busy}>{t('li.save')}</button>
        <button type="button" className="btn" onClick={onClose}>{t('li.cancel')}</button>
      </div>
    </form>
  );
};

export const ListingsView: React.FC<{ view: TradeView; signedIn: boolean }> = ({ view, signedIn }) => {
  const { t } = useI18n();
  const [tab, setTab] = useState<ListingState>('draft');
  const [editing, setEditing] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const rows = view.listings.filter((l) => l.state === tab);
  const act = (l: Listing, a: string) => run(() => trade('listingAction', l.item_id, a));

  return (
    <div className="page trade-page">
      <Head title={t('li.heading')} sub={t('li.sub')} en="Listings" />
      {!signedIn && <p className="notice">{t('li.needLogin')}</p>}
      <div className="trade-bar">
        <div className="chips" role="group">
          {FILTERS.map((k) => (
            <button key={k} className={`chip ${tab === k ? 'on' : ''}`} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {t(`li.st.${k}`)}<span className="n">{view.listings.filter((l) => l.state === k).length}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        <span className="small muted" role="status">{view.pending ? t('li.pending', { n: view.pending }) : signedIn ? t('li.synced') : ''}</span>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {rows.length === 0 ? <p className="empty">{t('li.empty')}</p> : (
        <div className="table-scroll">
          <table className="ledger">
            <thead><tr><th>{t('ap.item')}</th><th className="num">{t('ap.cost')}</th><th className="num">{t('ap.sale')}</th><th className="num">{t('ap.profit')}</th><th>{t('or.stage')}</th><th /></tr></thead>
            <tbody>
              {rows.map((l) => (
                <React.Fragment key={l.item_id}>
                  <tr>
                    <td><div className="trade-item"><Cover src={l.cover} /><div>
                      <span className="trade-title">{l.text.titleZh}</span>
                      <span className="trade-meta">{l.srcTitle !== l.text.titleZh && <>{l.srcTitle}<br /></>}{t(`src.${l.source}`)}・<Stock v={l.availability} />・{t('li.checked', { t: when(l.checkedAt) })}</span>
                    </div></div></td>
                    <td className="num">{jpy(l.decision?.price?.costJpy)}</td>
                    <td className="num">{jpy(l.sale_jpy)}<span className="trade-sub">{twd(l.sale_twd)}{l.locked ? `・${t('li.locked')}` : ''}</span></td>
                    <td className="num">{l.locked ? '—' : jpy(l.decision?.price?.profitJpy)}</td>
                    <td><Mark kind={l.state} label={t(`li.st.${l.state}`)} />
                      <ul className="trade-reasons">
                        {l.pause_reason && <li>{t(`r.${l.pause_reason}`)}</li>}
                        {l.published_state === 'live' && l.state === 'live' && <li>{when(l.published_at)}</li>}
                        {l.error && <li style={{ color: 'var(--shu)' }}>{l.error}</li>}
                      </ul></td>
                    <td><div className="trade-actions">
                      {(l.state === 'draft' || l.state === 'paused') && <button className="btn btn-sm btn-shu" disabled={busy || l.availability !== 'available'} onClick={() => act(l, 'publish')}>{t('li.publish')}</button>}
                      {l.state === 'live' && <button className="btn btn-sm" disabled={busy} onClick={() => act(l, 'pause')}>{t('li.pause')}</button>}
                      {(l.state === 'draft' || l.state === 'live' || l.state === 'paused') && <>
                        <button className="btn btn-sm" onClick={() => setEditing(editing === l.item_id ? null : l.item_id)}>{t('li.edit')}</button>
                        <button className="btn btn-sm" disabled={busy} onClick={() => act(l, 'withdraw')}>{t('li.withdraw')}</button>
                      </>}
                      {l.state === 'withdrawn' && l.availability === 'available' && <button className="btn btn-sm" disabled={busy} onClick={() => act(l, 'draft')}>{t('ap.draft')}</button>}
                      <a className="btn btn-sm btn-quiet" href={l.url} target="_blank" rel="noreferrer">{t('ap.open')}</a>
                    </div></td>
                  </tr>
                  {editing === l.item_id && <tr className="trade-detail"><td colSpan={6}><Editor l={l} onClose={() => setEditing(null)} /></td></tr>}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
