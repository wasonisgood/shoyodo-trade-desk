import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { authMessage, signInEmail, signInGoogle, type Shopkeeper } from '../../lib/firebase';
import { trade, when, type ModelInfo, type TradeSettings, type TradeView } from '../../lib/trade';
import { Head, useAction } from './bits';

type NumKey = 'minProfitJpy' | 'minMargin' | 'minConfidence' | 'maxCostJpy' | 'priceFactor' | 'feeRate' | 'riskRate' | 'defaultShippingJpy' | 'handlingJpy' | 'fxJpyTwd' | 'dailyListingCap' | 'maxLive' | 'availabilityHours';
const PERCENT = new Set<NumKey>(['minMargin', 'minConfidence', 'priceFactor', 'feeRate', 'riskRate']);
const NUMS: NumKey[] = ['minProfitJpy', 'minMargin', 'minConfidence', 'maxCostJpy', 'priceFactor', 'feeRate', 'riskRate', 'defaultShippingJpy', 'handlingJpy', 'fxJpyTwd', 'dailyListingCap', 'maxLive', 'availabilityHours'];
const show = (k: NumKey, v: number) => String(PERCENT.has(k) ? +(v * 100).toFixed(2) : v);

const Shop: React.FC<{ shopkeeper: Shopkeeper | null; shopError: string | null; onSignOut: () => void }> = ({ shopkeeper, shopError, onSignOut }) => {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [waiting, setWaiting] = useState(false);
  const { busy, error, run } = useAction();
  const wrap = (fn: () => Promise<unknown>) => run(() => fn().catch((e) => { throw new Error(authMessage(e)); }));
  return (
    <section className="settings-box">
      <h2 className="settings-box-title">{t('ru.shop')}</h2>
      {shopkeeper ? (
        <div className="trade-bar"><span>{t('ru.shopIn', { name: shopkeeper.name })}</span><button className="btn btn-sm" onClick={onSignOut}>{t('ru.signOut')}</button></div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); wrap(() => signInEmail(email, password)).then(() => setPassword('')); }}>
          <p className="small muted">{t('ru.shopNote')}</p>
          <div className="trade-form">
            <label className="field"><span>{t('ru.email')}</span><input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label className="field"><span>{t('ru.password')}</span><input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          </div>
          <div className="trade-foot">
            <button className="btn btn-ink" disabled={busy && !waiting}>{t('ru.signIn')}</button>
            <button type="button" className="btn" onClick={() => { setWaiting(true); wrap(signInGoogle).finally(() => setWaiting(false)); }}>{t('ru.google')}</button>
            {waiting && <span className="small muted" role="status">{t('ru.googleWait')}</span>}
          </div>
        </form>
      )}
      {(error || shopError) && <p className="notice" role="alert" style={{ marginTop: 16 }}>{error || shopError}</p>}
    </section>
  );
};

const Ai: React.FC<{ s: TradeSettings; info: ModelInfo | null; patch: (p: Partial<TradeSettings>) => void }> = ({ s, info, patch }) => {
  const { t } = useI18n();
  const [key, setKey] = useState('');
  const [hasKey, setHasKey] = useState(s.hasKey);
  const [ok, setOk] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const store = (k: string) => run(async () => { setHasKey((await trade<{ hasKey: boolean }>('setApiKey', k)).hasKey); setKey(''); setOk(null); });
  return (
    <section className="settings-box">
      <h2 className="settings-box-title">{t('ru.ai')}</h2>
      <label className="trade-check"><input type="checkbox" checked={s.aiEnabled} onChange={(e) => patch({ aiEnabled: e.target.checked })} />{t('ru.aiEnabled')}（{s.aiModel}）</label>
      <p className="small muted">{t('ru.aiNote')}</p>
      <div className="trade-form">
        <label className="field"><span>{t('ru.aiDailyCap')}</span><input type="number" min={0} value={s.aiDailyCap} onChange={(e) => patch({ aiDailyCap: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>
        {!hasKey && <label className="field"><span>{t('ru.aiKey')}</span><input type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} /></label>}
      </div>
      <p className="small muted">{hasKey ? t('ru.aiKeySaved') : t('ru.aiKeyHint')}</p>
      <div className="trade-foot">
        {hasKey ? <button className="btn btn-sm" disabled={busy} onClick={() => store('')}>{t('ru.aiKeyDelete')}</button>
          : key && <button className="btn btn-sm" disabled={busy} onClick={() => store(key)}>{t('li.save')}</button>}
        <button className="btn btn-sm" disabled={busy} onClick={() => { setOk(null); run(async () => setOk(await trade<string>('testAi'))); }}>{t('ru.aiTest')}</button>
        {ok && <span className="small" role="status" style={{ color: 'var(--matcha)' }}>{t('ru.aiOk', { m: ok })}</span>}
        {info && <span className="small muted">{t('ru.aiUsage', { d: info.ai.usedToday, n: info.ai.cached, i: info.ai.tokensIn.toLocaleString(), o: info.ai.tokensOut.toLocaleString() })}</span>}
      </div>
      {(error || info?.lastRun?.aiError) && <p className="notice" role="alert" style={{ marginTop: 16 }}>{error || info?.lastRun?.aiError}</p>}
    </section>
  );
};

const Model: React.FC<{ m: ModelInfo }> = ({ m }) => {
  const { t } = useI18n();
  const weights = [...m.weights].filter((w) => Math.abs(Math.log(w.factor)) >= 0.05).sort((a, b) => b.factor - a.factor);
  return (
    <section className="settings-box">
      <h2 className="settings-box-title">{t('ru.model')}</h2>
      <dl className="dl">
        <dt>{t('ru.obs')}</dt><dd>{t('ru.obsV', { n: m.n, s: m.sold })}</dd>
        <dt>{t('ru.r2')}</dt><dd>{m.r2 == null ? t('ru.regWait', { n: m.minN }) : m.r2}</dd>
        <dt>{t('ru.backtest')}</dt><dd>{m.backtest ? t('ru.backtestV', { n: m.backtest.n, e: m.backtest.medianErrorPct, c: m.backtest.coverage }) : t('ru.backtestNone')}</dd>
        <dt>{t('ru.lastRun')}</dt><dd>{m.lastRun ? t('ru.lastRunV', { t: when(m.lastRun.at), v: m.lastRun.valuated, r: m.lastRun.reused }) : '—'}</dd>
      </dl>
      {weights.length > 0 && <>
        <h3 style={{ fontSize: '1rem', margin: '24px 0 0' }}>{t('ru.weights')}</h3>
        <p className="small muted" style={{ margin: 0 }}>{t('ru.weightsNote')}</p>
        <ul className="trade-weights">{weights.map((w) => <li key={w.name}><span>{t(`f.${w.name}`)}</span><span>×{w.factor.toFixed(2)}</span></li>)}</ul>
      </>}
    </section>
  );
};

export const RulesView: React.FC<{ view: TradeView; shopkeeper: Shopkeeper | null; shopError: string | null; onSignOut: () => void }> = ({ view, ...shop }) => {
  const { t } = useI18n();
  const [s, setS] = useState<TradeSettings | null>(null);
  const [nums, setNums] = useState<Record<string, string>>({});
  const [words, setWords] = useState('');
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    run(async () => {
      const v = await trade<TradeSettings>('settings');
      setS(v);
      setNums(Object.fromEntries(NUMS.map((k) => [k, show(k, v[k])])));
      setWords(v.excludeWords.join('、'));
    });
  }, [run]);
  // 估價資料更新後重讀模型狀態
  useEffect(() => {
    trade<ModelInfo>('modelInfo').then(setInfo).catch(() => {});
  }, [view.rows]);

  const patch = (p: Partial<TradeSettings>) => { setSaved(false); setS((v) => v && { ...v, ...p }); };
  const save = () => run(async () => {
    if (!s) return;
    const { hasKey, ...rest } = s;
    const values = Object.fromEntries(NUMS.map((k) => [k, nums[k].trim() === '' ? NaN : PERCENT.has(k) ? Number(nums[k]) / 100 : Number(nums[k])]));
    await trade('saveSettings', { ...rest, ...values, excludeWords: words.split(/[、,，\n]/).map((w) => w.trim()).filter(Boolean) });
    setSaved(true);
  });

  return (
    <div className="page trade-page">
      <Head title={t('ru.heading')} sub={t('ru.sub')} en="Rules & Model" />
      <Shop {...shop} />
      {s && <>
        <section className="settings-box">
          <h2 className="settings-box-title">{t('ru.mode')}</h2>
          <fieldset className="trade-modes" aria-label={t('ru.mode')}>
            {(['manual', 'assist', 'auto'] as const).map((m) => (
              <label key={m} className={s.mode === m ? 'on' : ''}>
                <input type="radio" name="mode" checked={s.mode === m} onChange={() => patch({ mode: m })} />{t(`ru.mode.${m}`)}<small>{t(`ru.mode.${m}D`)}</small>
              </label>
            ))}
          </fieldset>
        </section>
        <section className="settings-box">
          <h2 className="settings-box-title">{t('ru.pricing')}</h2>
          <div className="trade-form">
            {NUMS.map((k) => (
              <label key={k} className="field"><span>{t(`ru.${k}`)}</span>
                <input type="number" min={0} step="any" value={nums[k] ?? ''} onChange={(e) => { setSaved(false); setNums({ ...nums, [k]: e.target.value }); }} /></label>
            ))}
            <label className="field wide"><span>{t('ru.excludeWords')}</span><input type="text" value={words} onChange={(e) => { setSaved(false); setWords(e.target.value); }} /></label>
            <label className="trade-check wide"><input type="checkbox" checked={s.requireKnownYear} onChange={(e) => patch({ requireKnownYear: e.target.checked })} />{t('ru.requireKnownYear')}</label>
            <label className="trade-check wide"><input type="checkbox" checked={s.useSourceImages} onChange={(e) => patch({ useSourceImages: e.target.checked })} />{t('ru.useSourceImages')}</label>
          </div>
        </section>
        <Ai s={s} info={info} patch={patch} />
        <div className="trade-foot" style={{ marginBottom: 32 }}>
          <button className="btn btn-shu" disabled={busy} onClick={save}>{t('ru.save')}</button>
          {saved && <span className="small" role="status" style={{ color: 'var(--matcha)' }}>{t('ru.saved')}</span>}
        </div>
      </>}
      {error && <p className="notice" role="alert">{error}</p>}
      {info && <Model m={info} />}
    </div>
  );
};
