/**
 * Google 登入：Google 不允許在內嵌視窗登入，故於系統瀏覽器開啟一次性的本機頁面完成，
 * 再把 Google 憑證交回本程式。需先在 Firebase Console 的「授權網域」加入 localhost。
 */
const http = require('http');
const crypto = require('crypto');

const SDK = 'https://www.gstatic.com/firebasejs/12.0.0';
const TIMEOUT = 5 * 60000;

const page = (config, nonce) => `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>蕉葉堂 商賣台帳 — Google 登入</title>
<style>body{font-family:'Yu Mincho',serif;background:#f4efe6;color:#221f1a;display:grid;place-items:center;height:100vh;margin:0;text-align:center}button{font:inherit;padding:10px 28px;background:#9a3424;color:#f4efe6;border:0;cursor:pointer}</style>
<main><h1>蕉葉堂 商賣台帳</h1><p id="m">以管理者的 Google 帳號登入</p><button id="b">以 Google 登入</button></main>
<script type="module">
import { initializeApp } from '${SDK}/firebase-app.js';
import { getAuth, signInWithPopup, GoogleAuthProvider, signOut } from '${SDK}/firebase-auth.js';
const auth = getAuth(initializeApp(${JSON.stringify(config).replace(/</g, '\\u003c')}));
const m = document.getElementById('m'), b = document.getElementById('b');
const send = (body) => fetch('/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nonce: '${nonce}', ...body }) });
b.onclick = async () => {
  try {
    const r = await signInWithPopup(auth, new GoogleAuthProvider());
    await send({ idToken: GoogleAuthProvider.credentialFromResult(r).idToken });
    await signOut(auth);
    m.textContent = '登入完成，可以關閉此頁。'; b.remove();
  } catch (e) {
    m.textContent = e.code === 'auth/unauthorized-domain' ? '尚未授權 localhost：請至 Firebase Console → Authentication → 設定 → 授權網域，加入 localhost。' : '登入未完成：' + (e.code || e.message);
  }
};
</script></html>`;

let active = null;

function googleSignIn(config, openExternal) {
  active?.(new Error('已重新開始登入'));
  const pick = Object.fromEntries(['apiKey', 'authDomain', 'projectId', 'appId'].map((k) => [k, String(config?.[k] || '')]));
  const nonce = crypto.randomBytes(24).toString('hex');
  return new Promise((resolve, reject) => {
    let origin = '';
    const finish = (err, token) => {
      if (active !== finish) return;
      active = null;
      clearTimeout(timer);
      server.close();
      server.closeIdleConnections?.();
      err ? reject(err) : resolve(token);
    };
    const server = http.createServer((req, res) => {
      if (req.headers.host !== origin.slice(7)) return res.writeHead(403).end();
      if (req.method === 'GET' && req.url === `/${nonce}`) return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end(page(pick, nonce));
      if (req.method === 'POST' && req.url === '/done' && req.headers.origin === origin) {
        let body = '';
        req.on('data', (c) => {
          body += c;
          if (body.length > 20000) req.destroy();
        });
        req.on('end', () => {
          let d = {};
          try { d = JSON.parse(body); } catch (_) {}
          if (d.nonce !== nonce || typeof d.idToken !== 'string') return res.writeHead(400).end();
          res.writeHead(204).end();
          finish(null, d.idToken);
        });
        return;
      }
      res.writeHead(404).end();
    });
    active = finish;
    const timer = setTimeout(() => finish(new Error('登入逾時')), TIMEOUT);
    server.on('error', finish);
    server.listen(0, '127.0.0.1', () => {
      origin = `http://localhost:${server.address().port}`;
      openExternal(`${origin}/${nonce}`);
    });
  });
}

module.exports = { googleSignIn };
