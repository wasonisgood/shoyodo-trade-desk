import React, { useState } from 'react';
import { useI18n } from '../../i18n';
import { jpy, trade, twd, when, type Fulfilment, type Stage, type TradeView } from '../../lib/trade';
import { Head, Mark, Stock, useAction } from './bits';

const NEXT: Partial<Record<Stage, Stage[]>> = { to_buy: ['purchased', 'failed'], purchased: ['inbound', 'failed'], failed: ['purchased'] };

const Row: React.FC<{ f: Fulfilment }> = ({ f }) => {
  const { t } = useI18n();
  const { busy, error, run } = useAction();
  const [cost, setCost] = useState(f.cost_actual == null ? '' : String(f.cost_actual));
  const update = (patch: object) => run(() => trade('updateFulfilment', f.id, patch));
  const saveCost = () => {
    const v = cost.trim() === '' ? null : Number(cost);
    if (v !== f.cost_actual) update({ costActual: v });
  };
  const buying = f.stage === 'to_buy';
  return (
    <tr>
      <td><span className="trade-title">{f.title}</span><span className="trade-meta">{t(`src.${f.source}`)}・<Stock v={f.availability} />・{t('li.checked', { t: when(f.checkedAt) })}</span></td>
      <td><span className="trade-meta">{f.order_id.slice(0, 8)}<br />{when(f.created_at)}{f.ship_to ? `・${f.ship_to.toUpperCase()}` : ''}</span></td>
      <td className="num">{f.currency === 'TWD' ? twd(f.amount) : jpy(f.amount)}</td>
      <td className="num">{jpy(f.srcPrice)}</td>
      <td><input className="input" style={{ width: '7em' }} type="number" min={0} aria-label={t('or.actual')} value={cost} disabled={busy || f.stage === 'awaiting_payment'} onChange={(e) => setCost(e.target.value)} onBlur={saveCost} /></td>
      <td><Mark kind={f.stage} label={t(`or.s.${f.stage}`)} />
        <ul className="trade-reasons">
          {f.note && <li>{f.note}</li>}
          {buying && (f.availability === 'sold' || f.availability === 'gone') && <li style={{ color: 'var(--shu)' }}>{t('or.soldWarn')}</li>}
          {f.stage === 'failed' && <li style={{ color: 'var(--shu)' }}>{t('or.refund')}</li>}
          {error && <li role="alert" style={{ color: 'var(--shu)' }}>{error}</li>}
        </ul></td>
      <td><div className="trade-actions">
        <a className={`btn btn-sm ${buying ? 'btn-shu' : 'btn-quiet'}`} href={f.url} target="_blank" rel="noreferrer">{t('ap.open')}</a>
        {buying && <button className="btn btn-sm" disabled={busy} onClick={() => run(() => trade('recheck', f.item_id))}>{t('li.recheck')}</button>}
        {(NEXT[f.stage] || []).map((s) => <button key={s} className="btn btn-sm" disabled={busy} onClick={() => update({ stage: s })}>{t(`or.to.${s}`)}</button>)}
      </div></td>
    </tr>
  );
};

export const OrdersView: React.FC<{ view: TradeView; signedIn: boolean }> = ({ view, signedIn }) => {
  const { t } = useI18n();
  return (
    <div className="page trade-page">
      <Head title={t('or.heading')} sub={t('or.sub')} en="Sourcing" />
      {!signedIn && <p className="notice">{t('or.needLogin')}</p>}
      {view.fulfilments.length === 0 ? <p className="empty">{t('or.empty')}</p> : (
        <div className="table-scroll">
          <table className="ledger">
            <thead><tr><th>{t('ap.item')}</th><th>{t('or.order')}</th><th className="num">{t('or.amount')}</th><th className="num">{t('or.expect')}</th><th>{t('or.actual')}</th><th>{t('or.stage')}</th><th /></tr></thead>
            <tbody>{view.fulfilments.map((f) => <Row key={f.id} f={f} />)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
};
