// Server side of EREPAW, run by Cloudflare Pages Functions at /api/*.
// Holds the secrets the browser must never see: Paystack, Cloudinary and the server's own Firebase login.
// Secrets: SERVER_EMAIL, SERVER_PASSWORD (set), PAYSTACK_SECRET_KEY, PAYSTACK_TEST_SECRET_KEY, PAYOUT_KEY, CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET.
const PROJECT = 'makita-935e3', WEB_KEY = 'AIzaSyAxnEkCR6sxFmhUmImmNO5N4LIDO-otsmw';
// How the member paid, in words, from Paystack's own record of the payment.
const how = tx => { const a = tx.authorization || {}; return tx.channel === 'mobile_money' ? `${a.bank || ''} Mobile Money`.trim() : tx.channel === 'card' ? `${a.brand || ''} card`.trim() : tx.channel ? tx.channel.replace(/_/g, ' ') : 'Online'; };
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }
const te = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

/* ===== Firestore over REST, signed in as the server's own limited login (see isServer in firestore.rules) ===== */
const enc = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: fields(v) } };
const fields = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, enc(v)]));
const dec = v => 'integerValue' in v ? +v.integerValue : 'doubleValue' in v ? v.doubleValue : 'mapValue' in v ? undo(v.mapValue.fields) : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : 'nullValue' in v ? null : Object.values(v)[0];
const undo = (f = {}) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, dec(v)]));

const FULL = 'The system has reached its free limit for today. Please try again tomorrow morning.';
let session = null;
function store(env) {
  const project = env.FB_PROJECT || PROJECT, host = env.FIRESTORE_URL || 'https://firestore.googleapis.com', idHost = env.AUTH_URL || 'https://identitytoolkit.googleapis.com', key = env.FB_KEY || WEB_KEY;
  const db = `projects/${project}/databases/(default)/documents`, root = db + '/erepaw/main/';
  async function token() {
    if (session && session.until > Date.now() && session.who === env.SERVER_EMAIL) return session.token;
    if (!env.SERVER_PASSWORD) throw new Fail(503, 'The server is not set up yet');
    const r = await fetch(`${idHost}/v1/accounts:signInWithPassword?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: env.SERVER_EMAIL, password: env.SERVER_PASSWORD, returnSecureToken: true }) });
    const j = await r.json(); if (!r.ok) throw new Error('Server login failed: ' + j.error?.message);
    session = { token: j.idToken, who: env.SERVER_EMAIL, until: Date.now() + 50 * 60000 };
    return session.token;
  }
  async function call(path, body) {
    const r = await fetch(`${host}/v1/${db}:${path}`, { method: 'POST', headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json(), e = j.error || j[0]?.error;
    if (e?.status === 'RESOURCE_EXHAUSTED') throw new Fail(503, FULL);
    if (e) { const x = new Error(`Firestore ${path}: ${e.status} ${e.message}`); x.code = e.status; throw x; }
    return j;
  }
  // `seen` (inside transact) remembers when each document last changed.
  const getMany = async (paths, seen) => {
    const out = {}, r = await call('batchGet', { documents: paths.map(p => root + p) });
    r.forEach(x => { const n = (x.found?.name || x.missing)?.slice(root.length); if (n) { out[n] = x.found ? undo(x.found.fields) : null; seen?.set(n, x.found ? { updateTime: x.found.updateTime } : { exists: false }); } });
    return paths.map(p => out[p]);
  };
  const query = async (collection, where, limit) => {
    const list = Object.entries(where).map(([k, v]) => ({ fieldFilter: { field: { fieldPath: k }, op: 'EQUAL', value: enc(v) } }));
    const r = await fetch(`${host}/v1/${root.slice(0, -1)}:runQuery`, { method: 'POST', headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], where: list.length > 1 ? { compositeFilter: { op: 'AND', filters: list } } : list[0], ...(limit ? { limit } : {}) } }) });
    const j = await r.json(); if (r.status === 429) throw new Fail(503, FULL); if (!r.ok || j[0]?.error) throw new Error('Firestore query: ' + JSON.stringify(j).slice(0, 300));
    return j.filter(x => x.document).map(x => undo(x.document.fields));
  };
  const commit = (writes, seen) => call('commit', { writes: writes.map(([p, data, only]) => ({ update: { name: root + p, fields: fields(data) }, ...(only ? { updateMask: { fieldPaths: Object.keys(data) } } : {}),
    ...(seen?.has(p) ? { currentDocument: seen.get(p) } : seen && /^(payments|expenses)\//.test(p) ? { currentDocument: { exists: false } } : {}) })) });
  const remove = paths => call('commit', { writes: paths.map(p => ({ delete: root + p })) });
  // All or nothing, and only if nothing that was read has changed since. Real Firestore refuses beginTransaction for
  // ordinary logins like the server's (the emulator allows it), so this works the way Google's web library does.
  async function transact(fn) {
    for (let i = 0; ; i++) {
      const seen = new Map();
      try { const { writes, result } = await fn(seen); if (writes.length) await commit(writes, seen); return result; }
      catch (e) {
        // Losing a race can also show up as a refusal, because the rules see the newer data first.
        const lost = async () => { const now = new Map(); await getMany([...seen.keys()], now); return [...seen].some(([k, v]) => v.updateTime !== now.get(k)?.updateTime); };
        if (i > 9 || !(['ABORTED', 'FAILED_PRECONDITION', 'ALREADY_EXISTS', 'NOT_FOUND'].includes(e.code) || (e.code === 'PERMISSION_DENIED' && seen.size && await lost()))) throw e;
        await new Promise(r => setTimeout(r, 80 * 2 ** Math.min(i, 4) + Math.random() * 150));
      }
    }
  }
  async function identify(idToken) {
    const r = await fetch(`${idHost}/v1/accounts:lookup?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
    const j = await r.json(); if (!r.ok || !j.users?.[0]) throw new Fail(401, 'Please sign in again');
    const p = JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return { uid: j.users[0].localId, authTime: p.auth_time };
  }
  return { getMany, get: async (p, t) => (await getMany([p], t))[0], query, commit, remove, transact, identify };
}

/* the signed-in member, checked the same way as in firestore.rules */
async function member(req, fs, { beforeCode = false } = {}) {
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer /, ''); if (!t) throw new Fail(401, 'Please sign in');
  const { uid, authTime } = await fs.identify(t);
  const [login, settings, mfa] = await fs.getMany(['logins/' + uid, 'meta/settings', 'mfa/' + uid]);
  if (!login || login.active !== true) throw new Fail(403, 'This account does not have access');
  if (settings?.lockdown && login.role !== 'admin') throw new Fail(403, 'The system is temporarily locked');
  const verified = !login.tfa || (mfa?.s || []).includes(authTime);
  if (!verified && !beforeCode) throw new Fail(403, 'Two-step check needed');
  const admin = login.role === 'admin', staff = admin || login.role === 'executive';
  return { uid, authTime, login, settings, mfa, verified, id: login.memberId, admin, staff, recorder: admin || (staff && login.treasurer === true) };
}
/* small per-instance limits against flooding */
const hits = new Map();
function limit(key, max, ms) { const now = Date.now(), l = (hits.get(key) || []).filter(t => now - t < ms); if (l.length >= max) return false; l.push(now); hits.set(key, l); if (hits.size > 5000) hits.clear(); return true; }

/* ===== Paystack ===== */
const monthIdx = k => { const [y, m] = k.split('-').map(Number); return y * 12 + m - 1; };
const today = () => new Date().toISOString().slice(0, 10); // Ghana is on UTC all year
// Two keys can be set at once: PAYSTACK_SECRET_KEY and PAYSTACK_TEST_SECRET_KEY. Each is recognised by its own start, so they cannot be mixed up.
const keys = env => { const all = [env.PAYSTACK_SECRET_KEY, env.PAYSTACK_TEST_SECRET_KEY].map(k => (k || '').trim()).filter(Boolean); return { live: all.find(k => !k.startsWith('sk_test')) || '', test: all.find(k => k.startsWith('sk_test')) || '' }; };
// settings.payTest: true = everybody uses the test key, 'staff' = only the admin and executives do, anything else = live.
const modeFor = (env, me) => { const k = keys(env); return k.test && (!k.live || me.settings?.payTest === true || (me.staff && me.settings?.payTest === 'staff')) ? 'test' : 'live'; };
async function paystack(env, mode, path, body) {
  const key = keys(env)[mode]; if (!key) throw new Fail(502, 'Transaction reference not found: that Paystack key is no longer set');
  const r = await fetch((env.PAYSTACK_URL || 'https://api.paystack.co') + path, { method: body !== undefined ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); // null: a POST with nothing in it
  const raw = await r.text(); let j = {}; try { j = JSON.parse(raw) || {}; } catch {}
  if (!r.ok || j.status === false) {
    const e = new Fail(502, j.data?.message || j.message || 'Paystack did not accept the request');
    e.detail = [`Paystack answer ${r.status}`, j.code || j.type, j.meta?.nextStep, !j.message && !/^\s*</.test(raw) && raw.slice(0, 120)].filter(Boolean).join(', '); console.error(path.split('?')[0].replace(/\/\d+$/, ''), e.message, e.detail); e.refused = r.status === 403; throw e;
  }
  return j.data;
}
const FEE = 1; // GHS added to each month at Paystack. It is not part of the dues, so the records and the fund never include it.
// Dues can change from a given month on (settings.rates), so each month keeps its own price. Same rule as rateFor in the page.
const rateFor = (s, month) => { let a = s.rates?.length ? s.rates[0].amount : s.amount; for (const r of s.rates || []) if (r.from <= month) a = r.amount; return Number(a); };
const priceOf = (o, month) => o.prices?.[month] ?? o.each;
const taken = o => o.pesewas / 100;
/* saves a confirmed payment exactly once, however many times it is reported */
async function settle(env, fs, ref, tx) {
  if (tx.status !== 'success' || tx.reference !== ref) return null;
  return fs.transact(async t => {
    const order = await fs.get('payOrders/' + ref, t);
    if (!order) return { writes: [], result: null };
    const test = tx.domain === 'test';
    if (order.status === 'paid') return { writes: [], result: order };
    if (tx.currency !== 'GHS' || tx.amount !== order.pesewas) {
      const id = 'pay-' + ref;
      return { writes: [['payOrders/' + ref, { ...order, status: 'mismatch' }], ['sec/' + id, { id, t: new Date().toISOString(), type: 'Payment', sev: 'high', uid: 'server', text: `Paystack ${ref}: ${tx.currency} ${tx.amount / 100} received but GHS ${taken(order)} expected. Nothing was recorded` }]], result: { ...order, status: 'mismatch' } };
    }
    const [counter, fund, u] = await fs.getMany(['meta/counter', 'meta/fund', 'users/' + order.memberId], t);
    const old = await fs.query('payments', { userId: order.memberId });
    if (!u) { // deleted before the money arrived
      const o = { ...order, status: 'mismatch' }, id = 'pay-' + ref;
      return { writes: [['payOrders/' + ref, o], ['sec/' + id, { id, t: new Date().toISOString(), type: 'Payment', sev: 'high', uid: 'server', text: `Refund due: GHS ${taken(order)} from Paystack ${ref} arrived for ${order.name}, whose account was deleted` }]], result: o };
    }
    const paid = new Set(old.filter(p => !p.void).map(p => p.month)), fresh = order.months.filter(m => !paid.has(m)), twice = order.months.filter(m => paid.has(m));
    const writes = [], next = (counter?.next ?? 1000) + (fresh.length ? 1 : 0), receipt = fresh.length ? 'ERP-' + next : '', name = u?.name || order.name;
    const rows = fresh.map(month => { const n = old.filter(p => p.month === month).length;
      return { id: `${order.memberId}_${month}${n ? '_' + (n + 1) : ''}`, userId: order.memberId, name, month, amount: priceOf(order, month), date: today(), method: `Paystack${test ? ' TEST' : ''} · ${how(tx)}`, note: ref, receipt, by: order.by, byName: 'Paystack online', void: false, paystackRef: ref, ...(test ? { test: true } : {}) }; });
    rows.forEach(r => writes.push(['payments/' + r.id, r]));
    if (fresh.length) { writes.push(['meta/counter', { next }]); if (fund) writes.push(['meta/fund', { col: Math.round((fund.col + fresh.reduce((n, m) => n + priceOf(order, m), 0)) * 100) / 100, sp: fund.sp }]); }
    const at = new Date().toISOString();
    writes.push(['log/pay-' + ref, { id: 'pay-' + ref, t: at, by: 'Paystack', uid: 'server', text: `${receipt || 'No receipt'}: ${name} paid ${fresh.length} month(s) online${test ? ', test payment' : ''} (${ref})` }]);
    if (twice.length && !test) writes.push(['sec/pay-' + ref, { id: 'pay-' + ref, t: at, type: 'Payment', sev: 'high', uid: 'server', text: `Refund due to ${name}: ${twice.join(', ')} already paid when Paystack ${ref} arrived (GHS ${twice.reduce((n, m) => n + priceOf(order, m) + (order.fee || 0), 0)})` }]);
    const o = { ...order, status: 'paid', receipt, twice: test ? [] : twice, paidAt: at, ...(test ? { test: true } : {}) };
    writes.push(['payOrders/' + ref, o]);
    return { writes, result: { ...o, rows } };
  });
}
const DEAD = ['failed', 'reversed'], message = { abandoned: 'The payment was not finished.', pending: 'Waiting for your network. This can take a minute.' };
async function check(env, fs, order) {
  if (['paid', 'mismatch'].includes(order.status)) return order;
  let tx;
  try { tx = await paystack(env, order.mode || (keys(env).live ? 'live' : 'test'), '/transaction/verify/' + encodeURIComponent(order.ref)); }
  catch (e) { // unknown to Paystack: started with another key (test, then live), so it must not block new payments
    if (!/not found/i.test(e.message)) throw e;
    tx = { status: Date.now() - new Date(order.t) > 120000 ? 'failed' : 'abandoned' };
  }
  if (tx.status === 'success') return settle(env, fs, order.ref, tx);
  const old = Date.now() - new Date(order.t) > 864e5;
  if (DEAD.includes(tx.status) || old) { const o = { ...order, status: 'closed', message: tx.gateway_response || '' }; await fs.commit([['payOrders/' + order.ref, o]]); return o; }
  return { ...order, live: tx.status };
}
const view = o => o.status === 'paid' ? { status: 'success', memberId: o.memberId, months: o.months, receipt: o.receipt, twice: o.twice || [], test: !!o.test, reference: o.ref }
  : o.status === 'closed' ? { status: 'failed', message: o.message || 'The payment was not completed. No money was recorded.' }
  : o.status === 'mismatch' ? { status: 'failed', message: 'The amount received was different from the amount due. Give the Treasurer this reference: ' + o.ref }
  : { status: o.live || 'pending', message: message[o.live] || message.pending, reference: o.ref };

async function pay(req, env, fs, path) {
  const K = keys(env); if (!K.live && !K.test) throw new Fail(503, 'Online payment is not set up yet');
  if (path === 'pay/webhook') {
    const raw = await req.text(), sig = req.headers.get('x-paystack-signature') || ''; let mode = '';
    for (const m of ['live', 'test']) if (K[m]) {
      const key = await crypto.subtle.importKey('raw', te.encode(K[m]), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
      if (same(hex(await crypto.subtle.sign('HMAC', key, te.encode(raw))), sig)) mode = m;
    }
    if (!mode) throw new Fail(401, 'Bad signature');
    const e = JSON.parse(raw), ref = String(e.data?.reference || '');
    // The same Paystack account may serve other sites, so unknown references are simply ignored.
    if (e.event === 'charge.success' && /^erepaw-[0-9a-f]{24}$/.test(ref)) await settle(env, fs, ref, await paystack(env, mode, '/transaction/verify/' + ref));
    if (/^transfer\./.test(e.event) && /^wf-[0-9a-f]{24}$/.test(ref)) await closePayout(fs, ref, await paystack(env, mode, '/transfer/verify/' + ref));
    return json({ ok: true });
  }
  const me = await member(req, fs);
  const own = o => { if (!o || (o.memberId !== me.id && !me.recorder)) throw new Fail(404, 'Payment not found'); return o; };
  if (path === 'pay/status') return json(view(await check(env, fs, own(await fs.get('payOrders/' + cleanRef(new URL(req.url).searchParams.get('ref')))))));
  if (path === 'pay/name') { // the registered name of a mobile money number
    const q = new URL(req.url).searchParams, number = q.get('number') || '', bank = BANK[q.get('net')];
    if (!/^0\d{9}$/.test(number) || !bank) throw new Fail(400, 'Check the number and network');
    if (!limit('name:' + me.uid, 20, 600000)) throw new Fail(429, 'Too many checks. Wait a few minutes');
    const n = await paystack(env, K.live ? 'live' : 'test', `/bank/resolve?account_number=${number}&bank_code=${bank}`); if (!n?.account_name) throw new Fail(404, 'No name found');
    return json({ name: String(n.account_name).slice(0, 60) });
  }
  const b = await req.json().catch(() => ({}));
  if (path === 'pay/sweep') { // finish payments whose owner closed the app before the answer came
    const list = await fs.query('payOrders', { status: 'pending', ...(me.recorder ? {} : { memberId: me.id }) }, 15); let done = 0;
    for (const o of list) try { if ((await check(env, fs, o)).status === 'paid') done++; } catch (e) { console.error(e.message); }
    return json({ done });
  }
  if (path !== 'pay') throw new Fail(404, 'Not found');
  const id = String(b.memberId || '');
  if (id !== me.id && !me.recorder) throw new Fail(403, 'You can only pay your own dues');
  if (!/^[\w-]{1,60}$/.test(id) || !limit('pay:' + me.uid, me.recorder ? 60 : 8, 600000)) throw new Fail(429, 'Too many attempts. Wait a few minutes and try again');
  const mode = modeFor(env, me);
  // The page says which kind of payment it showed, so nobody is charged for real behind a TEST notice, or the other way round.
  if (typeof b.test === 'boolean' && b.test !== (mode === 'test')) throw new Fail(409, 'Paystack test mode was just changed. Refresh the page and try again');
  const [u, waiting, paid] = await Promise.all([fs.get('users/' + id), fs.query('payOrders', { status: 'pending', memberId: id }), fs.query('payments', { userId: id })]);
  if (!u || !u.contributes || u.active === false) throw new Fail(400, 'This account does not pay dues');
  for (const o of waiting) { // never charge twice while an earlier prompt is still open
    const s = await check(env, fs, o);
    if (s.status === 'paid') return json(view(s));
    if (s.status === 'pending' && (o.mode || 'live') === mode && s.live !== 'abandoned' && Date.now() - new Date(o.t) < 300000) throw new Fail(409, 'A payment is still waiting for approval. Approve it on the phone, or try again in 5 minutes');
  }
  const lastMonth = Number(today().slice(0, 4)) * 12 + 23, from = Math.max(monthIdx(me.settings.startMonth), monthIdx(u.joined)), done = new Set(paid.filter(p => !p.void).map(p => p.month));
  const months = [...new Set((Array.isArray(b.months) ? b.months : []).map(String))].sort();
  if (!months.length || months.length > 60 || months.some(m => !/^\d{4}-(0[1-9]|1[0-2])$/.test(m) || monthIdx(m) < from || monthIdx(m) > lastMonth)) throw new Fail(400, 'Choose the months to pay for');
  if (months.some(m => done.has(m))) throw new Fail(409, 'One of these months is already paid. Close this and open it again');
  const prices = Object.fromEntries(months.map(m => [m, rateFor(me.settings, m)])), dues = months.reduce((n, m) => n + Math.round(prices[m] * 100), 0), pesewas = dues + FEE * 100 * months.length, ref = 'erepaw-' + rand(12);
  if (!months.every(m => prices[m] > 0)) throw new Fail(400, 'The monthly amount is not set');
  if (typeof b.dues === 'number' && Math.round(b.dues * 100) !== dues) throw new Fail(409, 'The monthly dues were just changed. Refresh the page and try again');
  const order = { ref, memberId: id, name: u.name, months, prices, fee: FEE, amount: dues / 100, pesewas, by: me.id, uid: me.uid, mode, status: 'pending', t: new Date().toISOString() };
  await fs.commit([['payOrders/' + ref, order]]);
  const origin = new URL(req.url).origin;
  // Paystack needs an email address. Members have none, so a placeholder on this site is used.
  const site = new URL(origin).hostname, email = `${(u.username || id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'member'}@${/\./.test(site) ? site : 'erepaw.pages.dev'}`;
  const field = (display_name, value) => ({ display_name, variable_name: display_name.toLowerCase().replace(/ /g, '_'), value });
  try {
    const d = await paystack(env, mode, '/transaction/initialize', { email, amount: String(pesewas), currency: 'GHS', reference: ref, callback_url: origin + '/', metadata: { memberId: id, custom_fields: [field('Member', u.name), field('Months', months.join(', ')), field('Dues', `GHS ${dues / 100}`), field('Charge', `GHS ${FEE * months.length}`)] } });
    return json({ status: 'open', access: d.access_code, url: d.authorization_url, reference: ref });
  } catch (e) { if (e instanceof Fail) await fs.commit([['payOrders/' + ref, { ...order, status: 'closed', message: e.message }]]); throw e; }
}
const cleanRef = r => { if (!/^erepaw-[0-9a-f]{24}$/.test(r || '')) throw new Fail(404, 'Payment not found'); return r; };

/* ===== welfare payouts to mobile money (Paystack transfers). Off until PAYOUT_KEY is set.
   The page only asks: who may pay, how much and to whom are all decided here from the saved request. ===== */
const BANK = { mtn: 'MTN', vod: 'VOD', atl: 'ATL' }, NET = { mtn: 'MTN Mobile Money', vod: 'Telecel Cash', atl: 'AT Money' };
const GONE = ['failed', 'reversed', 'abandoned', 'blocked', 'rejected', 'not_found'];
const entry = (id, text) => ['log/' + id, { id, t: new Date().toISOString(), by: 'Paystack', uid: 'server', text }];
async function closePayout(fs, ref, tx) {
  if (tx.status !== 'success' && !GONE.includes(tx.status)) return tx.status;
  const [found] = await fs.query('requests', { 'payout.ref': ref }); if (!found) return null;
  return fs.transact(async t => {
    const at = new Date().toISOString(), path = 'requests/' + found.id, [r, fund, u] = await fs.getMany([path, 'meta/fund', 'users/' + found.userId], t), p = r?.payout;
    if (!p || p.ref !== ref) return { writes: [], result: null };
    const said = text => [...r.hist, { t: at, by: p.by, text }], name = u?.name || 'Removed member';
    if (r.status === 'paid') return { result: 'success', writes: tx.status === 'reversed' ? [['sec/' + ref + '-r', { id: ref + '-r', t: at, type: 'Payment', sev: 'high', uid: 'server', text: `Paystack returned the payout ${ref} to ${name} (GHS ${r.amount}) after it was recorded as paid. Check it and correct Welfare Payouts` }]] : [] };
    if (r.status !== 'approved') return { writes: [], result: null };
    if (tx.status !== 'success') { const { payout, ...rest } = r; return { result: 'failed', writes: [[path, { ...rest, hist: said('Transfer did not go through, ref ' + ref) }], entry(ref + '-x', `Transfer to ${name} did not go through (${ref})`)] }; }
    if (tx.amount !== Math.round(r.amount * 100)) throw new Error('Payout amount differs for ' + ref);
    const test = p.mode === 'test', id = 'wfp-' + ref.slice(3), self = p.byId === r.userId ? ` (Treasurer paid own request; approved by ${(r.approvals || []).map(a => a.name).join(' and ')})` : '';
    const writes = [['expenses/' + id, { id, office: u?.office || '', date: today(), category: r.type, beneficiary: name, amount: r.amount, note: `${test ? 'TEST, no real money. ' : ''}${NET[p.net]} ${p.phone}, ref ${ref}${self}`, by: p.by, requestId: r.id, ...(test ? { test: true } : {}) }],
      [path, { ...r, status: 'paid', expenseId: id, hist: said(`${test ? 'Test payout, no money sent' : 'Paid by mobile money'}, ref ${ref}`) }], entry(ref + '-ok', `Welfare payout GHS ${r.amount} to ${name} sent by mobile money${test ? ' (test)' : ''} (${ref})`)];
    if (fund) writes.push(['meta/fund', { col: fund.col, sp: Math.round((fund.sp + r.amount) * 100) / 100 }]);
    return { writes, result: 'success' };
  });
}
// asks Paystack what happened to a transfer that was started
async function checkPayout(env, fs, p) {
  let tx; try { tx = await paystack(env, p.mode, '/transfer/verify/' + p.ref); }
  catch (e) { if (!/not found/i.test(e.message)) throw e; if (Date.now() - new Date(p.t) < 120000) return 'pending'; tx = { status: 'not_found' }; }
  return await closePayout(fs, p.ref, tx) || tx.status;
}
// Paystack's own code for every transfer. Turning it off is approved with one last code that Paystack sends to the business owner.
async function transferCode(req, env, fs) {
  const me = await member(req, fs); if (!me.admin) throw new Fail(403, 'Only the admin can change this');
  const b = await req.json().catch(() => ({})), mode = String(b.mode), code = String(b.code || '').trim();
  if (req.method !== 'POST' || !['test', 'live'].includes(mode) || !['ask', 'off', 'on'].includes(b.step)) throw new Fail(400, 'Choose test or live');
  if (!keys(env)[mode]) throw new Fail(400, `The ${mode} Paystack key is not set`);
  if (b.step === 'off' && !/^\d{4,10}$/.test(code)) throw new Fail(400, 'Enter the code Paystack sent');
  if (!limit('otp:' + me.uid, 12, 900000)) throw new Fail(429, 'Too many tries. Wait 15 minutes');
  try { await paystack(env, mode, { ask: '/transfer/disable_otp', off: '/transfer/disable_otp_finalize', on: '/transfer/enable_otp' }[b.step], b.step === 'off' ? { otp: code } : null); }
  catch (e) { throw e.detail ? new Fail(502, `${e.message} (${e.detail})`) : e; }
  if (b.step !== 'ask') { const id = 'otp-' + rand(8); await fs.commit([['sec/' + id, { id, t: new Date().toISOString(), type: 'Payment', sev: b.step === 'off' ? 'high' : 'low', uid: 'server', text: `Admin turned Paystack's transfer code ${b.step} (${mode} mode)` }]]); }
  return json({ ok: true });
}
async function payout(req, env, fs, path) {
  const me = await member(req, fs), user = await fs.get('users/' + me.id);
  if (me.login.role !== 'executive' || user?.active === false || (user?.title || '').trim().toLowerCase() !== 'treasurer') throw new Fail(403, 'Only the Treasurer can pay a welfare request');
  if (path === 'payout/status') {
    const r = await fs.get('requests/' + (new URL(req.url).searchParams.get('request') || '').replace(/[^\w-]/g, '_')); if (!r?.payout) throw new Fail(404, 'No transfer has been started for this request');
    return json({ status: r.status === 'paid' ? 'success' : await checkPayout(env, fs, r.payout), test: r.payout.mode === 'test' });
  }
  if (path === 'payout/code' && req.method === 'POST') { // the code Paystack asked for, typed here instead of in its dashboard
    const b = await req.json().catch(() => ({})), r = await fs.get('requests/' + String(b.requestId || '').replace(/[^\w-]/g, '_')), p = r?.payout, code = String(b.code || '').trim();
    if (!p || r.status !== 'approved') throw new Fail(409, 'No transfer is waiting for a code');
    if (b.skip && p.mode !== 'test') throw new Fail(403, 'Only a test payout can be finished without the code');
    if (!b.resend && !b.skip && !/^\d{4,10}$/.test(code)) throw new Fail(400, 'Enter the code Paystack sent');
    if (!limit('code:' + me.uid, 10, 900000)) throw new Fail(429, 'Too many tries. Wait 15 minutes');
    const tx = await paystack(env, p.mode, '/transfer/verify/' + p.ref); if (tx.status !== 'otp') return json({ status: await closePayout(fs, p.ref, tx) || tx.status });
    // Paystack sends no real code in test mode, and no money is involved, so the rest of the journey can still be tried.
    if (b.skip) return json({ status: await closePayout(fs, p.ref, { status: 'success', amount: tx.amount }) });
    try {
    if (b.resend) { await paystack(env, p.mode, '/transfer/resend_otp', { transfer_code: tx.transfer_code, reason: 'resend_otp' }); return json({ status: 'otp' }); }
    await paystack(env, p.mode, '/transfer/finalize_transfer', { transfer_code: tx.transfer_code, otp: code });
    } catch (e) { throw e.refused ? new Fail(502, 'Paystack has not allowed codes to be handled outside its own dashboard for this business (403). The business owner can confirm the transfer in Paystack, or ask Paystack support to turn transfer codes off') : e; }
    return json({ status: await checkPayout(env, fs, p) });
  }
  if (path !== 'payout' || req.method !== 'POST') throw new Fail(404, 'Not found');
  if (!env.PAYOUT_KEY || !(keys(env).live || keys(env).test)) throw new Fail(503, 'Sending to mobile money is not set up yet');
  if (!limit('payout:' + me.uid, 6, 900000)) throw new Fail(429, 'Too many tries. Wait 15 minutes');
  if (!same(await sha1(req.headers.get('X-Payout-Key') || ''), await sha1(env.PAYOUT_KEY.trim()))) throw new Fail(403, 'The payout key is wrong');
  const b = await req.json().catch(() => ({})), id = String(b.requestId || ''), net = String(b.net || ''), phone = String(b.phone || ''), mode = modeFor(env, me), ref = 'wf-' + rand(12);
  if (!/^[\w-]{1,60}$/.test(id) || !Object.hasOwn(BANK, net) || !/^0\d{9}$/.test(phone)) throw new Fail(400, 'Check the number and network');
  if (typeof b.test === 'boolean' && b.test !== (mode === 'test')) throw new Fail(409, 'Paystack test mode was just changed. Refresh the page and try again');
  // Saved before any money moves, so a lost connection can never cause a second transfer.
  const r = await fs.transact(async t => {
    const [r, fund] = await fs.getMany(['requests/' + id, 'meta/fund'], t), ok = r?.approvals || [];
    if (!r || r.status !== 'approved') throw new Fail(409, 'This request is not waiting for payment');
    if (r.payout) throw new Fail(409, 'A transfer was already started. Tap Check transfer status');
    if (new Set(ok.map(a => a.id).filter(x => x !== r.userId)).size < 2) throw new Fail(403, 'Two executives must approve this request first');
    if (ok.some(a => a.id === me.id)) throw new Fail(403, 'You approved this request, so you cannot pay it');
    if (r.userId === me.id && (phone !== r.phone || net !== r.net)) throw new Fail(403, 'Your own request can only be paid to the number that was approved');
    const held = (await fs.query('requests', { status: 'approved' })).reduce((n, x) => n + (x.payout ? x.amount : 0), 0);
    if (!fund || fund.col - fund.sp - held < r.amount) throw new Fail(409, 'The fund balance is too low for this payment');
    const next = { ...r, tries: (r.tries || 0) + 1, payout: { ref, net, phone, by: user.name, byId: me.id, mode, t: new Date().toISOString() } }, moved = r.phone && (phone !== r.phone || net !== r.net) ? ` instead of the approved ${NET[r.net] || ''} ${r.phone}` : '';
    next.hist = [...r.hist, { t: next.payout.t, by: user.name, text: `${mode === 'test' ? 'Test transfer' : 'Transfer'} started to ${NET[net]} ${phone}${moved}, ref ${ref}` }];
    return { writes: [['requests/' + id, next], ['log/' + ref, { id: ref, t: next.payout.t, by: user.name, uid: 'server', text: `Welfare payout GHS ${r.amount} started to ${NET[net]} ${phone}${moved} (${ref})` }]], result: next };
  });
  let to;
  try { to = await paystack(env, mode, '/transferrecipient', { type: 'mobile_money', name: r.momoName || user.name, account_number: phone, bank_code: BANK[net], currency: 'GHS' }); }
  catch (e) { await closePayout(fs, ref, { status: 'failed' }); throw e; } // nothing was sent
  try {
    const tx = await paystack(env, mode, '/transfer', { source: 'balance', amount: Math.round(r.amount * 100), currency: 'GHS', recipient: to.recipient_code, reference: ref, reason: `Welfare support: ${r.type}`.slice(0, 100) });
    return json({ status: await closePayout(fs, ref, tx) || tx.status, test: mode === 'test' });
  } catch (e) { // refused, or the answer was lost: ask Paystack which it was before allowing another try
    console.error('transfer', ref, e.message);
    const gone = e instanceof Fail && await paystack(env, mode, '/transfer/verify/' + ref).then(() => false, x => /not found/i.test(x.message));
    if (gone) { await closePayout(fs, ref, { status: 'failed' }); throw e; }
    throw new Fail(502, 'Paystack has not confirmed this transfer. Tap Check transfer status before trying again');
  }
}

/* ===== welfare proof photos on Cloudinary, stored privately ("authenticated") and shown only through this server ===== */
const sha1 = async (s, as = 'hex') => { const b = await crypto.subtle.digest('SHA-1', te.encode(s)); return as === 'hex' ? hex(b) : btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_'); };
export const photoUrl = async (cloud, id, secret) => `https://res.cloudinary.com/${cloud}/image/authenticated/s--${(await sha1(id + '.jpg' + secret, 'b64')).slice(0, 8)}--/v1/${id}.jpg`;
async function photo(req, env, fs) {
  const cloud = env.CLOUDINARY_CLOUD_NAME, secret = env.CLOUDINARY_API_SECRET, me = await member(req, fs);
  if (!cloud || !secret || !env.CLOUDINARY_API_KEY) throw new Fail(503, 'Photo upload is not set up yet');
  const send = async (action, params, file) => {
    const p = { ...params, timestamp: String(Math.floor(Date.now() / 1000)) }, f = new FormData();
    p.signature = await sha1(Object.keys(p).sort().map(k => `${k}=${p[k]}`).join('&') + secret); p.api_key = env.CLOUDINARY_API_KEY;
    Object.entries(p).forEach(([k, v]) => f.append(k, v)); if (file) f.append('file', file, 'proof.jpg');
    const r = await fetch(`${env.CLOUDINARY_URL_BASE || 'https://api.cloudinary.com'}/v1_1/${cloud}/image/${action}`, { method: 'POST', body: f }), j = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('Cloudinary', j.error?.message); throw new Fail(502, 'The photo could not be saved'); } return j;
  };
  if (req.method === 'POST') {
    if (!limit('photo:' + me.uid, 10, 3600000)) throw new Fail(429, 'Too many photos. Try again later');
    const buf = await req.arrayBuffer(), h = new Uint8Array(buf);
    if (buf.byteLength > 3e6 || h[0] !== 0xff || h[1] !== 0xd8) throw new Fail(400, 'That photo cannot be used');
    let id = 'erepaw/' + rand(16), again = {}; const fix = new URL(req.url).searchParams.get('request');
    if (fix) { // correcting a returned request: the new photo takes the place of the old one
      const q = await fs.get('requests/' + fix.replace(/[^\w-]/g, '_')); if (!q || q.userId !== me.id || q.status !== 'returned') throw new Fail(403, 'This request cannot be changed now');
      if (/^erepaw\/[0-9a-f]{32}$/.test(q.proof || '')) { id = q.proof; again = { overwrite: 'true', invalidate: 'true' }; }
    }
    await send('upload', { public_id: id, type: 'authenticated', ...again }, new Blob([buf], { type: 'image/jpeg' })); return json({ id });
  }
  const r = await fs.get('requests/' + (new URL(req.url).searchParams.get('request') || '').replace(/[^\w-]/g, '_'));
  if (!r || !/^erepaw\/[0-9a-f]{32}$/.test(r.proof || '') || (r.userId !== me.id && !me.staff)) throw new Fail(404, 'Photo not found');
  if (req.method === 'DELETE') { if (!me.staff || (!me.admin && ['submitted', 'returned', 'approved'].includes(r.status))) throw new Fail(403, 'You cannot remove this photo'); await send('destroy', { public_id: r.proof, type: 'authenticated', invalidate: 'true' }); return json({ ok: true }); }
  const img = await fetch(env.CLOUDINARY_VIEW ? env.CLOUDINARY_VIEW + r.proof : await photoUrl(cloud, r.proof, secret)); if (!img.ok) throw new Fail(502, 'The photo could not be opened');
  return new Response(img.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' } });
}

/* ===== two-step sign-in: the secret stays here, and firestore.rules refuse a session until this server has approved it ===== */
const A32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export async function totp(secret, step) {
  const bits = [...secret].map(c => A32.indexOf(c).toString(2).padStart(5, '0')).join(''), key = new Uint8Array(bits.match(/.{8}/g).map(b => parseInt(b, 2))), m = new DataView(new ArrayBuffer(8)); m.setUint32(4, step);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']), m.buffer)), o = h[19] & 15;
  return String((new DataView(h.buffer).getUint32(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const match = async (s, code) => { const now = Math.floor(Date.now() / 30000); for (const d of [0, -1, 1]) if (same(await totp(s, now + d), code)) return now + d; return 0; };
async function twoStep(req, fs) {
  const me = await member(req, fs, { beforeCode: true });
  if (req.method === 'GET') return json({ on: !!me.login.tfa, ok: me.verified });
  const b = await req.json().catch(() => ({})), code = String(b.code || '').replace(/\s/g, '').toUpperCase(), T = 'tfa/' + me.uid, M = 'mfa/' + me.uid, L = 'logins/' + me.uid;
  const allow = { s: [...(me.mfa?.s || []).slice(-9), me.authTime] };
  if (b.action === 'setup') {
    if (me.login.tfa) throw new Fail(409, 'Two-step sign-in is already on');
    if (!/^[A-Z2-7]{32}$/.test(b.secret || '')) throw new Fail(400, 'Bad setup key');
    const last = await match(b.secret, code); if (!last) throw new Fail(400, 'That code did not match. Check your phone’s clock and try again');
    const codes = Array.from({ length: 5 }, () => [...crypto.getRandomValues(new Uint8Array(10))].map(x => A32[x & 31]).join(''));
    await fs.commit([[T, { s: b.secret, last, fails: 0, until: 0, rc: await Promise.all(codes.map(c => sha1(me.uid + c))) }], [M, allow], [L, { tfa: true }, true]]);
    return json({ codes });
  }
  if (b.action === 'off') { if (!me.verified) throw new Fail(403, 'Enter your code first'); await fs.commit([[L, { tfa: false }, true], [T, { s: '', last: 0, rc: [], fails: 0, until: 0 }], [M, { s: [] }]]); return json({ ok: true }); }
  if (b.action !== 'verify') throw new Fail(404, 'Not found');
  const r = await fs.transact(async t => {
    const k = await fs.get(T, t); if (!k?.s) return { writes: [], result: { bad: 'Two-step sign-in is not set up' } };
    if (k.until > Date.now()) return { writes: [], result: { bad: `Too many wrong codes. Wait ${Math.ceil((k.until - Date.now()) / 60000)} min, then enter a new code`, stop: true } };
    const step = await match(k.s, code), i = k.rc.indexOf(await sha1(me.uid + code));
    if (step > k.last) return { writes: [[T, { ...k, last: step, fails: 0 }], [M, allow]], result: {} };
    if (i >= 0) return { writes: [[T, { ...k, rc: k.rc.filter((_, n) => n !== i), fails: 0 }], [M, allow]], result: { recovery: true } };
    // The right code, but it has been used once already, usually by signing out and straight back in. Not counted as a wrong one.
    if (step) return { writes: [], result: { bad: 'You have already used that code. Wait for your app to show a new one', used: true } };
    const fails = (k.fails || 0) + 1;
    return { writes: [[T, { ...k, fails: fails % 5, until: fails >= 5 ? Date.now() + 900000 : 0 }]], result: { bad: fails >= 5 ? 'Too many wrong codes. Wait 15 min, then enter a new code' : 'That code is not right', stop: fails >= 5 } };
  });
  if (r.bad) return json({ message: r.bad, used: !!r.used, stop: !!r.stop }, 403); return json({ ok: true, ...r });
}

/* ===== fingerprint and Face ID sign-in =====
   The device keeps the password encrypted; this side keeps the key (passkeys/, readable by the server only) and gives it
   out only for a fresh signature from that device's own fingerprint or face check. Neither half is of use alone. */
const unb = t => Uint8Array.from(atob(String(t || '').replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = async b => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const mac = async (env, t) => hex(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', te.encode('passkey:' + env.SERVER_PASSWORD), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), te.encode(t)));
/* browsers sign with DER; the verifier needs two 32-byte numbers */
const rawSig = d => { const o = new Uint8Array(64); let i = d[1] & 128 ? 3 : 2; for (const at of [0, 32]) { const n = d[i + 1]; let v = d.slice(i + 2, i + 2 + n); i += 2 + n; while (v.length > 32 && v[0] === 0) v = v.slice(1); if (v.length > 32) throw new Error('bad signature'); o.set(v, at + 32 - v.length); } return o; };
/* checks what the browser signed: our challenge, our address, this purpose, and that a finger, face or screen lock was used */
async function ceremony(req, env, b, type, purpose) {
  const url = new URL(req.url), client = unb(b.client), auth = unb(b.auth), c = JSON.parse(new TextDecoder().decode(client));
  const [at, nonce, sum] = new TextDecoder().decode(unb(c.challenge)).split('.');
  if (c.type !== type || c.origin !== url.origin || !same(String(sum), await mac(env, `${purpose}.${at}.${nonce}`)) || hex(auth.slice(0, 32)) !== hex(await sha256(te.encode(url.hostname))) || (auth[32] & 5) !== 5) throw new Error('bad ceremony');
  if (Date.now() - Number(at) > 150000) throw new Fail(403, 'That took too long. Please try again');
  return { at: Number(at), auth, signed: new Uint8Array([...auth, ...await sha256(client)]), count: new DataView(auth.buffer).getUint32(33) };
}
async function passkey(req, env, fs) {
  const b = await req.json().catch(() => ({})), ip = req.headers.get('CF-Connecting-IP') || '', NO = 'Fingerprint or Face ID did not work. Use your password';
  if (!env.SERVER_PASSWORD) throw new Fail(503, 'The server is not set up yet');
  const doc = async id => { if (!/^[\w-]{16,1400}$/.test(id || '')) throw new Fail(400, NO); return 'passkeys/' + hex(await sha256(te.encode(id))); };
  const start = async p => { const t = `${Date.now()}.${rand(16)}`; return json({ challenge: `${t}.${await mac(env, `${p}.${t}`)}` }); };
  const checked = async (...a) => { try { return await ceremony(req, env, b, ...a); } catch (e) { if (e instanceof Fail) throw e; throw new Fail(403, NO); } };
  try {
    if (b.action === 'start' && !b.add) { if (!limit('pk:' + ip, 30, 600000)) throw new Fail(429, 'Too many attempts. Use your password'); return await start('open'); }
    if (b.action === 'open') {
      if (!limit('pko:' + ip, 30, 600000)) throw new Fail(429, 'Too many attempts. Use your password');
      const path = await doc(b.id), c = await checked('webauthn.get', 'open');
      return json(await fs.transact(async t => {
        const k = await fs.get(path, t); if (!k) throw new Fail(403, 'Fingerprint sign-in was turned off for this device. Use your password');
        let good = false;
        try {
          const ec = k.alg === -7, key = await crypto.subtle.importKey('spki', unb(k.pk), ec ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']), sig = unb(b.sig);
          good = await crypto.subtle.verify(ec ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', key, ec ? rawSig(sig) : sig, c.signed);
        } catch (e) { /* not a signature */ }
        // A signature works once: each needs a newer challenge than the last, and a higher count where the device counts.
        if (!good || c.at <= k.last || ((c.count || k.count) && c.count <= k.count)) throw new Fail(403, NO);
        const login = await fs.get('logins/' + k.uid); if (login?.active !== true) throw new Fail(403, 'This account no longer has access');
        return { writes: [[path, { ...k, last: c.at, count: c.count }]], result: { key: k.key } };
      }));
    }
    const me = await member(req, fs);
    if (b.action === 'start') return await start('add:' + me.uid);
    const own = async id => { const p = await doc(id); return (await fs.get(p))?.uid === me.uid ? [p] : []; };
    if (b.action === 'add') {
      if (!limit('pka:' + me.uid, 10, 3600000)) throw new Fail(429, 'Too many attempts. Try again later');
      const path = await doc(b.id), c = await checked('webauthn.create', 'add:' + me.uid), n = new DataView(c.auth.buffer).getUint16(53);
      if (!(c.auth[32] & 64) || b64u(c.auth.slice(55, 55 + n)) !== b.id || ![-7, -257].includes(b.alg) || String(b.pk).length > 1000) throw new Fail(400, NO);
      if (await fs.get(path)) throw new Fail(409, NO);
      const key = b64u(crypto.getRandomValues(new Uint8Array(32)));
      await fs.commit([[path, { id: path.slice(9), uid: me.uid, pk: b.pk, alg: b.alg, key, count: c.count, last: c.at, t: new Date().toISOString() }]]);
      if (b.old && b.old !== b.id) { const o = await own(b.old); if (o.length) await fs.remove(o); }
      return json({ key });
    }
    if (b.action === 'remove') { const o = await own(b.id); if (o.length) await fs.remove(o); return json({ ok: true }); }
    if (b.action === 'clear') { // the password changed
      const ids = await fs.query('passkeys', { uid: me.uid }, 50); if (ids.length) await fs.remove(ids.map(x => 'passkeys/' + x.id)); return json({ ok: true });
    }
    throw new Fail(404, 'Not found');
  } catch (e) { if (e.code === 'PERMISSION_DENIED' || /PERMISSION_DENIED/.test(e.message)) throw new Fail(503, 'Fingerprint sign-in starts working once the administrator publishes the updated security rules'); throw e; }
}

/* sign-in problems happen before anyone is signed in, so the page reports them here for the Security Centre */
const EVENTS = { 'Failed sign-in': ['low', n => `Wrong sign-in for "${n}"`], Lockout: ['high', n => `Repeated wrong passwords for "${n}"`], Blocked: ['med', n => `Sign-in attempt on locked username "${n}"`], 'Failed code': ['med', n => `Two-step check not passed for "${n}"`], Lockdown: ['med', n => `Sign-in refused during lockdown for "${n}"`] };
async function event(req, fs) {
  const b = await req.json().catch(() => ({})), e = Object.hasOwn(EVENTS, b.type) && EVENTS[b.type]; if (!e) throw new Fail(400, 'Bad event');
  if (!limit('ev:' + (req.headers.get('CF-Connecting-IP') || ''), 10, 60000) || !limit('ev', 150, 3600000)) throw new Fail(429, 'Slow down');
  const id = 'ev-' + rand(8), who = String(b.user || '').toLowerCase().replace(/[^\w.@+-]/g, '').slice(0, 40), s = await fs.get('meta/settings'), c = req.cf || {};
  const geo = s?.geo && Number(c.latitude) ? { lat: Number(c.latitude), lon: Number(c.longitude), city: c.city || '', country: c.country || '', ip: req.headers.get('CF-Connecting-IP') || '' } : undefined;
  await fs.commit([['sec/' + id, { id, t: new Date().toISOString(), type: b.type, sev: e[0], text: e[1](who), uid: 'server', geo }]]); return json({ ok: true });
}

export async function handle(req, env) {
  const path = new URL(req.url).pathname.replace(/^\/api\/?/, '').replace(/\/$/, ''), fs = store(env);
  try {
    if (path === 'config') { const up = !!env.SERVER_PASSWORD, k = keys(env), any = up && !!(k.live || k.test); return json({ server: up, pay: any, live: up && !!k.live, testKey: up && !!k.test, test: any && !k.live, payouts: any && !!env.PAYOUT_KEY, photos: up && !!(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET) }); }
    if (!['pay/status', 'pay/name', 'payout/status', 'photo', 'tfa'].includes(path) && req.method !== 'POST') throw new Fail(405, 'Not allowed');
    if (path === 'event') return await event(req, fs);
    if (path === 'tfa') return await twoStep(req, fs);
    if (path === 'passkey') return await passkey(req, env, fs);
    if (path === 'photo') return await photo(req, env, fs);
    if (path === 'payout/otp') return await transferCode(req, env, fs);
    if (['payout', 'payout/status', 'payout/code'].includes(path)) return await payout(req, env, fs, path);
    if (path === 'pay' || path.startsWith('pay/')) return await pay(req, env, fs, path);
    throw new Fail(404, 'Not found');
  } catch (e) {
    if (e instanceof Fail) return json({ message: e.message }, e.status);
    console.error(e.stack || e); return json({ message: 'Something went wrong on the server. Please try again.' }, 500);
  }
}
