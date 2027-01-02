// Tests of the server side (server/api.js) against the emulators and stand-ins for Paystack and Cloudinary.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, generateKeyPairSync, sign as nodeSign, randomBytes } from 'node:crypto';
import { getDoc, getDocs, setDoc, updateDoc, query, where } from 'firebase/firestore';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { AP, FP, P, who, d, c, no, makeServer } from './helpers.mjs';
import { fakes } from './fakes.mjs';
import { handle, totp } from '../server/api.js';

// Real Firestore refuses these for ordinary logins; the emulator does not, so refuse them here.
const realFetch = globalThis.fetch;
globalThis.fetch = (u, o) => /:beginTransaction/.test(String(u)) || (/firestore|:8080|:batchGet|:runQuery|:commit/.test(String(u)) && /"(newT|t)ransaction":/.test(String(o?.body || ''))) ? Promise.resolve(Response.json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions.' } }, { status: 403 })) : realFetch(u, o);
const KEY = 'sk_live_fake', F = fakes(5190, KEY);
const env = { SERVER_EMAIL: 'server@erepaw.invalid', SERVER_PASSWORD: 'Passw0rd!', FB_PROJECT: P, FB_KEY: 'demo', FIRESTORE_URL: `http://127.0.0.1:${FP}`, AUTH_URL: `http://127.0.0.1:${AP}/identitytoolkit.googleapis.com`,
  PAYSTACK_SECRET_KEY: KEY, PAYSTACK_URL: 'http://127.0.0.1:5190', CLOUDINARY_CLOUD_NAME: 'c', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's', CLOUDINARY_URL_BASE: 'http://127.0.0.1:5190', CLOUDINARY_VIEW: 'http://127.0.0.1:5190/view/' };
const call = async (u, path, body, o = {}) => { const r = await (o.handle || handle)(new Request('https://erepaw.pages.dev/api/' + path, { method: body ? 'POST' : 'GET', body: body && (body instanceof Uint8Array ? body : JSON.stringify(body)), ...o, headers: { ...(u ? { Authorization: 'Bearer ' + await u.user.getIdToken() } : {}), ...o.headers } }), o.env || env); return { s: r.status, ...(r.headers.get('content-type') === 'image/jpeg' ? { image: true } : await r.json()) }; };
const hook = ref => { const raw = JSON.stringify({ event: 'charge.success', data: { reference: ref } }); return [raw, createHmac('sha512', KEY).update(raw).digest('hex')]; };
const webhook = async (raw, sig) => (await handle(new Request('https://erepaw.pages.dev/api/pay/webhook', { method: 'POST', body: raw, headers: { 'x-paystack-signature': sig } }), env)).status;
const serverUser = () => who('server@erepaw.invalid');
let owner, a, b, treas; const Y = new Date().getUTCFullYear(), M = k => `${Y}-${k}`;
const paid = id => getDocs(query(c(owner, 'payments'), where('userId', '==', id))).then(s => s.docs.map(x => x.data()));
const buy = (u, id, months, more) => call(u, 'pay', { memberId: id, months, ...more });

before(async () => {
  await makeServer(); owner = await who('tprincenana@gmail.com', true);
  [a, b, treas] = await Promise.all(['sa', 'sb', 'st'].map(x => who(x + '@erepaw.invalid')));
  await setDoc(d(owner, 'meta/settings'), { amount: 50, startMonth: M('01') }); await setDoc(d(owner, 'meta/fund'), { col: 0, sp: 0 }); await setDoc(d(owner, 'meta/counter'), { next: 2000 });
  for (const [u, id, role, t] of [[a, 'sa1', 'member', false], [b, 'sb1', 'member', false], [treas, 'st1', 'executive', true]]) {
    await setDoc(d(owner, 'logins/' + u.uid), { memberId: id, role, treasurer: t, active: true });
    await setDoc(d(owner, 'users/' + id), { id, name: 'N ' + id, contributes: true, active: true, joined: M('01'), role });
  }
});
after(() => F.close());

test('config shows what is set up, never the keys', async () => {
  assert.deepEqual(await call(null, 'config'), { s: 200, server: true, pay: true, live: true, testKey: false, test: false, payouts: false, photos: true });
  assert.deepEqual(await call(null, 'config', null, { env: {} }), { s: 200, server: false, pay: false, live: false, testKey: false, test: false, payouts: false, photos: false });
});
test('payment: price set by the server, saved once however often it is reported', async () => {
  assert.equal((await buy(null, 'sa1', [M('01')])).s, 401); assert.equal((await buy(a, 'sb1', [M('01')])).s, 403);
  assert.equal((await buy(a, 'sa1', [`${Y + 3}-01`])).s, 400); assert.equal((await buy(a, 'sa1', [])).s, 400);
  const r = await buy(a, 'sa1', [M('01'), M('02')]); assert.equal(r.status, 'open'); assert.ok(r.access); assert.equal(F.tx[r.reference].amount, 10200, 'GHS 1 is added per month at Paystack only'); assert.match(F.tx[r.reference].email, /^[\w-]+@erepaw\.pages\.dev$/);
  F.tx[r.reference].status = 'ongoing'; assert.equal((await buy(a, 'sa1', [M('03')])).s, 409, 'never two at once');
  assert.equal((await call(a, 'pay/status?ref=' + r.reference)).status, 'ongoing'); assert.equal((await call(b, 'pay/status?ref=' + r.reference)).s, 404); assert.equal((await paid('sa1')).length, 0);
  F.tx[r.reference].status = 'success'; const [raw, sig] = hook(r.reference);
  assert.equal(await webhook(raw, 'bad'), 401); assert.equal((await paid('sa1')).length, 0);
  const all = await Promise.all([webhook(raw, sig), webhook(raw, sig), call(a, 'pay/status?ref=' + r.reference)]); assert.equal(all[2].status, 'success');
  const p = await paid('sa1'); assert.equal(p.length, 2); assert.equal(new Set(p.map(x => x.receipt)).size, 1); assert.equal(p[0].amount, 50); assert.equal(p[0].method, 'Paystack · MTN Mobile Money'); assert.equal(p[0].test, undefined);
  assert.equal((await getDoc(d(owner, 'meta/fund'))).data().col, 100); assert.equal((await getDoc(d(owner, 'meta/counter'))).data().next, 2001);
  assert.equal((await buy(a, 'sa1', [M('01')])).s, 409);
});
test('wrong amount, refusals and failures record nothing', async () => {
  const r = await buy(b, 'sb1', [M('01')]); Object.assign(F.tx[r.reference], { status: 'success', amount: 100 }); assert.equal((await call(b, 'pay/status?ref=' + r.reference)).status, 'failed');
  const f = await buy(b, 'sb1', [M('01')]); F.tx[f.reference].status = 'failed'; assert.equal((await call(b, 'pay/status?ref=' + f.reference)).status, 'failed');
  fakes.refuse = 'Currency not supported by merchant'; assert.match((await buy(b, 'sb1', [M('01')])).message, /Currency not supported/); fakes.refuse = '';
  assert.equal((await paid('sb1')).length, 0);
});
test('test keys: payment is saved, marked as a test, and marked as such in every record', async () => {
  const K = 'sk_test_fake', T = fakes(5189, K), o = { env: { ...env, PAYSTACK_SECRET_KEY: K, PAYSTACK_URL: 'http://127.0.0.1:5189' } };
  try {
    assert.equal((await call(null, 'config', null, o)).test, true);
    const r = await call(a, 'pay', { memberId: 'sa1', months: [M('07')] }, o); T.tx[r.reference].status = 'success';
    const s = await call(a, 'pay/status?ref=' + r.reference, null, o); assert.equal(s.test, true); assert.ok(s.receipt);
    const x = (await paid('sa1')).find(p => p.month === M('07')); assert.equal(x.test, true); assert.match(x.method, /^Paystack TEST/);
  } finally { T.close(); }
});
test('different members paying at the same moment each get their own receipt', async () => {
  const [x, y] = await Promise.all([buy(a, 'sa1', [M('10'), M('11')]), buy(treas, 'st1', [M('10')])]); const f0 = (await getDoc(d(owner, 'meta/fund'))).data().col, n0 = (await getDoc(d(owner, 'meta/counter'))).data().next;
  for (const r of [x, y]) F.tx[r.reference].status = 'success';
  const rs = await Promise.all([x, x, y, y].map((r, i) => i % 2 ? webhook(...hook(r.reference)) : call(r === x ? a : treas, 'pay/status?ref=' + r.reference)));
  assert.notEqual(rs[0].receipt, rs[2].receipt); assert.deepEqual([rs[1], rs[3]], [200, 200]);
  assert.equal((await getDoc(d(owner, 'meta/fund'))).data().col, f0 + 150); assert.equal((await getDoc(d(owner, 'meta/counter'))).data().next, n0 + 2);
});
test('both keys: test mode for everyone, or for staff while members pay for real', async () => {
  const K = 'sk_test_fake', T = fakes(5187, K), two = { ...env, PAYSTACK_TEST_SECRET_KEY: K };
  // one address serves both keys here, so send each key to its own stand-in
  const f0 = globalThis.fetch; globalThis.fetch = (u, q) => q?.headers?.Authorization === 'Bearer ' + K ? f0(String(u).replace(':5190', ':5187'), q) : f0(u, q); const o = { env: two, handle: (await import('../server/api.js?modes')).handle }; // own copy, so the attempt limit starts at zero
  try {
    const cf = await call(null, 'config', null, o); assert.deepEqual([cf.live, cf.testKey, cf.test], [true, true, false]);
    const l0 = await call(treas, 'pay', { memberId: 'st1', months: [M('03')] }, o); assert.ok(F.tx[l0.reference], 'live until switched on'); F.tx[l0.reference].status = 'failed';
    await updateDoc(d(owner, 'meta/settings'), { payTest: 'staff' });
    const t = await call(treas, 'pay', { memberId: 'st1', months: [M('03')] }, o), m = await call(a, 'pay', { memberId: 'sa1', months: [M('03')] }, o); assert.ok(T.tx[t.reference]); assert.ok(F.tx[m.reference], 'members stay live'); F.tx[m.reference].status = 'failed';
    // an unfinished live payment must not block a test one, and the page and server must agree on the mode
    const open = await call(a, 'pay', { memberId: 'sa1', months: [M('03')], test: false }, o); assert.ok(F.tx[open.reference]); F.tx[open.reference].status = 'ongoing';
    await updateDoc(d(owner, 'meta/settings'), { payTest: true });
    assert.match((await call(a, 'pay', { memberId: 'sa1', months: [M('03')], test: false }, o)).message, /Refresh/);
    const mt = await call(a, 'pay', { memberId: 'sa1', months: [M('03')], test: true }, o); assert.ok(T.tx[mt.reference], 'members test too'); T.tx[mt.reference].status = 'failed'; F.tx[open.reference].status = 'failed';
    await updateDoc(d(owner, 'meta/settings'), { payTest: false });
    assert.match((await call(a, 'pay', { memberId: 'sa1', months: [M('03')], test: true }, o)).message, /Refresh/);
    T.tx[t.reference].status = 'success'; const raw = JSON.stringify({ event: 'charge.success', data: { reference: t.reference } }), sig = createHmac('sha512', K).update(raw).digest('hex');
    assert.equal((await handle(new Request('https://erepaw.pages.dev/api/pay/webhook', { method: 'POST', body: raw, headers: { 'x-paystack-signature': sig } }), two)).status, 200);
    assert.equal((await paid('st1')).find(p => p.month === M('03')).test, true);
  } finally { globalThis.fetch = f0; T.close(); }
});
test('registered mobile money name', async () => {
  assert.equal((await call(null, 'pay/name?number=0241234567&net=mtn')).s, 401); assert.equal((await call(a, 'pay/name?number=0241234567&net=mtn')).name, 'KOFI ASANTE');
  assert.equal((await call(a, 'pay/name?number=0249999999&net=mtn')).s, 502); assert.equal((await call(a, 'pay/name?number=1&net=mtn')).s, 400);
});
test('payouts to mobile money: approved requests only, once, and never without the key', async () => {
  const o = k => ({ env: { ...env, PAYOUT_KEY: 'open sesame' }, headers: { 'X-Payout-Key': k ?? 'open sesame' } }), send = (u, id, more = {}, k) => call(u, 'payout', { requestId: id, net: 'mtn', phone: '0241234567', ...more }, o(k));
  const [e1, e2] = [{ id: 'x1', name: 'X1' }, { id: 'x2', name: 'X2' }], req = (id, more) => setDoc(d(owner, 'requests/' + id), { id, userId: 'sa1', type: 'Medical', amount: 60, phone: '0241234567', net: 'mtn', momoName: 'KOFI', note: '', proof: '', status: 'approved', t: 'x', hist: [{ t: 'x', by: 'k', text: 'Submitted' }], approvals: [e1, e2], ...more });
  const get = id => getDoc(d(owner, 'requests/' + id)).then(x => x.data()), fund = () => getDoc(d(owner, 'meta/fund')).then(x => x.data());
  await setDoc(d(owner, 'users/st1'), { id: 'st1', name: 'Yaw', title: 'Treasurer', role: 'executive', contributes: true, active: true, joined: M('01') }); await setDoc(d(owner, 'meta/fund'), { col: 1000, sp: 0 });
  await req('w1'); assert.equal((await call(treas, 'payout', { requestId: 'w1', net: 'mtn', phone: '0241234567' })).s, 503, 'off without PAYOUT_KEY');
  assert.match((await send(treas, 'w1', { test: true })).message, /Refresh/, 'never real money behind a test notice'); assert.equal((await send(a, 'w1')).s, 403); assert.equal((await send(owner, 'w1')).s, 403); assert.equal((await send(treas, 'w1', {}, 'guess')).s, 403); assert.equal(Object.keys(F.tr).length, 0);
  const all = await Promise.all([send(treas, 'w1'), send(treas, 'w1')]); assert.equal(all.filter(x => x.status === 'success').length, 1, 'two clicks, one transfer'); assert.equal(Object.keys(F.tr).length, 1);
  let r = await get('w1'); assert.equal(r.status, 'paid'); assert.equal((await getDoc(d(owner, 'expenses/' + r.expenseId))).data().amount, 60); assert.equal((await fund()).sp, 60); assert.equal(Object.values(F.tr)[0].amount, 6000);
  const more = { env: { ...o().env }, headers: o().headers }; const { handle: fresh } = await import('../server/api.js?fresh'); const go = async (id, b = {}) => { const x = await fresh(new Request('https://erepaw.pages.dev/api/payout', { method: 'POST', body: JSON.stringify({ requestId: id, net: 'mtn', phone: '0241234567', ...b }), headers: { Authorization: 'Bearer ' + await treas.user.getIdToken(), ...more.headers } }), more.env); return { s: x.status, ...await x.json() }; };
  await req('w2', { approvals: [e1] }); assert.equal((await go('w2')).s, 403); await req('w2', { status: 'submitted' }); assert.equal((await go('w2')).s, 409); await req('w2', { approvals: [e1, { id: 'st1', name: 'Yaw' }] }); assert.equal((await go('w2')).s, 403);
  await req('w3', { userId: 'st1' }); assert.equal((await go('w3', { phone: '0249999999' })).s, 403, 'own request only to the approved number'); await req('w4', { amount: 5000 }); assert.equal((await go('w4')).s, 409);
  assert.equal(Object.keys(F.tr).length, 1);
});
test('only the admin can turn off the Paystack transfer code, with the code Paystack sends', async () => {
  const go = (u, b) => call(u, 'payout/otp', { mode: 'live', ...b });
  for (const u of [a, treas]) assert.equal((await go(u, { step: 'ask' })).s, 403); assert.equal((await go(null, { step: 'ask' })).s, 401);
  assert.equal((await go(owner, { step: 'ask', mode: 'test' })).s, 400, 'no test key here'); assert.equal((await go(owner, { step: 'ask' })).ok, true); assert.match((await go(owner, { step: 'off', code: '111111' })).message, /Invalid OTP/);
  assert.equal((await go(owner, { step: 'off', code: '' })).s, 400); assert.equal((await go(owner, { step: 'off', code: '928783' })).ok, true); assert.equal(fakes.otpOff, KEY); assert.equal((await go(owner, { step: 'on' })).ok, true); assert.equal(fakes.otpOff, '');
});
test('a payout that needs the Paystack code is finished with the code, by the Treasurer only', async () => {
  const { handle } = await import('../server/api.js?code'), o = { env: { ...env, PAYOUT_KEY: 'k' }, handle, headers: { 'X-Payout-Key': 'k' } }, s0 = (await getDoc(d(owner, 'meta/fund'))).data().sp;
  await setDoc(d(owner, 'requests/c1'), { id: 'c1', userId: 'sa1', type: 'Medical', amount: 15, phone: '0241234567', net: 'mtn', status: 'approved', t: 'x', hist: [{ t: 'x', by: 'k', text: 'S' }], approvals: [{ id: 'x1', name: 'A' }, { id: 'x2', name: 'B' }] });
  assert.equal((await call(treas, 'payout/code', { requestId: 'c1', code: '928783' }, o)).s, 409); fakes.transfer = 'otp';
  assert.equal((await call(treas, 'payout', { requestId: 'c1', net: 'mtn', phone: '0241234567' }, o)).status, 'otp'); fakes.transfer = '';
  assert.equal((await call(a, 'payout/code', { requestId: 'c1', code: '928783' }, o)).s, 403); assert.equal((await call(treas, 'payout/code', { requestId: 'c1', resend: true }, o)).status, 'otp');
  fakes.noCodes = true; for (const b of [{ resend: true }, { code: '928783' }]) assert.match((await call(treas, 'payout/code', { requestId: 'c1', ...b }, o)).message, /own dashboard/); fakes.noCodes = false;
  assert.equal((await call(treas, 'payout/code', { requestId: 'c1', skip: true }, o)).s, 403, 'real payouts can never skip the code');
  assert.match((await call(treas, 'payout/code', { requestId: 'c1', code: '111111' }, o)).message, /Invalid OTP/); assert.equal((await getDoc(d(owner, 'requests/c1'))).data().status, 'approved');
  assert.equal((await call(treas, 'payout/code', { requestId: 'c1', code: '928783' }, o)).status, 'success'); assert.equal((await getDoc(d(owner, 'requests/c1'))).data().status, 'paid'); assert.equal((await getDoc(d(owner, 'meta/fund'))).data().sp, s0 + 15);
  assert.equal((await call(treas, 'payout/code', { requestId: 'c1', code: '928783' }, o)).s, 409);
});
test('payouts that fail, wait or lose their answer', async () => {
  const { handle: fresh } = await import('../server/api.js?again'), e = { ...env, PAYOUT_KEY: 'k' }, hit = async (path, b) => { const x = await fresh(new Request('https://erepaw.pages.dev/api/' + path, { method: b ? 'POST' : 'GET', body: b && JSON.stringify({ net: 'mtn', phone: '0241234567', ...b }), headers: { Authorization: 'Bearer ' + await treas.user.getIdToken(), 'X-Payout-Key': 'k' } }), e); return { s: x.status, ...await x.json() }; };
  const get = id => getDoc(d(owner, 'requests/' + id)).then(x => x.data()), sp = () => getDoc(d(owner, 'meta/fund')).then(x => x.data().sp), s0 = await sp();
  await setDoc(d(owner, 'requests/v1'), { id: 'v1', userId: 'sa1', type: 'Medical', amount: 20, phone: '0241234567', net: 'mtn', status: 'approved', t: 'x', hist: [{ t: 'x', by: 'k', text: 'Submitted' }], approvals: [{ id: 'x1', name: 'A' }, { id: 'x2', name: 'B' }] });
  assert.equal((await hit('payout', { requestId: 'v1', phone: '0240000000' })).s, 502); assert.equal((await get('v1')).payout, undefined);
  fakes.noTransfer = true; assert.match((await hit('payout', { requestId: 'v1' })).message, /balance/); fakes.noTransfer = false; assert.equal((await get('v1')).payout, undefined);
  fakes.lost = true; fakes.transfer = 'pending'; assert.match((await hit('payout', { requestId: 'v1' })).message, /has not confirmed/); fakes.lost = false; const p = (await get('v1')).payout; assert.ok(p.ref);
  assert.equal((await hit('payout', { requestId: 'v1' })).s, 409, 'no second transfer while the first is unknown'); assert.equal((await hit('payout/status?request=v1')).status, 'pending'); assert.equal(await sp(), s0);
  F.tr[p.ref].status = 'success'; const raw = JSON.stringify({ event: 'transfer.success', data: { reference: p.ref } }), sig = createHmac('sha512', KEY).update(raw).digest('hex'); assert.deepEqual(await Promise.all([webhook(raw, sig), webhook(raw, sig)]), [200, 200]);
  assert.equal((await get('v1')).status, 'paid'); assert.equal(await sp(), s0 + 20); assert.equal((await hit('payout/status?request=v1')).status, 'success');
  F.tr[p.ref].status = 'reversed'; assert.equal(await webhook(raw.replace('success', 'reversed'), createHmac('sha512', KEY).update(raw.replace('success', 'reversed')).digest('hex')), 200); assert.ok((await getDoc(d(owner, 'sec/' + p.ref + '-r'))).exists()); fakes.transfer = '';
});
test('switching from the test key to the live key: unfinished test payments do not block real ones', async () => {
  const K = 'sk_test_fake', T = fakes(5188, K), o = { env: { ...env, PAYSTACK_SECRET_KEY: K, PAYSTACK_URL: 'http://127.0.0.1:5188' } }, su = await serverUser();
  try {
    const t = await call(b, 'pay', { memberId: 'sb1', months: [M('09')] }, o); T.tx[t.reference].status = 'ongoing';
    const l = await buy(b, 'sb1', [M('09')]); assert.equal(l.status, 'open'); assert.ok(F.tx[l.reference]);
    await updateDoc(d(su, 'payOrders/' + t.reference), { t: new Date(Date.now() - 3e5).toISOString() });
    await call(b, 'pay/sweep', {}); assert.equal((await getDoc(d(su, 'payOrders/' + t.reference))).data().status, 'closed');
  } finally { T.close(); }
});
test('sweep by the treasurer, and a month already paid in cash', async () => {
  const k = await buy(treas, 'sb1', [M('02'), M('03')]); assert.equal(k.status, 'open');
  await setDoc(d(owner, 'payments/sb1_' + M('02')), { id: 'sb1_' + M('02'), userId: 'sb1', month: M('02'), amount: 50, void: false });
  F.tx[k.reference].status = 'success'; assert.equal((await call(b, 'pay/sweep', {})).done, 1);
  const p = await paid('sb1'); assert.equal(p.length, 2); const s = (await call(b, 'pay/status?ref=' + k.reference)); assert.deepEqual(s.twice, [M('02')]);
  assert.match((await getDoc(d(owner, 'sec/pay-' + k.reference))).data().text, /Refund due.*GHS 51\)/);
});
test('two-step sign-in is enforced by the server and the rules', async () => {
  const secret = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', now = () => Math.floor(Date.now() / 30000);
  assert.equal((await call(a, 'tfa', { action: 'setup', secret, code: '000000' })).s, 400);
  const { codes } = await call(a, 'tfa', { action: 'setup', secret, code: await totp(secret, now()) }); assert.equal(codes.length, 5); await getDoc(d(a, 'users/sa1'));
  await new Promise(r => setTimeout(r, 1100)); await signInWithEmailAndPassword(a.auth, 'sa@erepaw.invalid', 'Passw0rd!'); a.user = a.auth.currentUser;
  await no(getDoc(d(a, 'users/sa1'))); assert.equal((await buy(a, 'sa1', [M('05')])).s, 403); assert.equal((await call(a, 'tfa', { action: 'off' })).s, 403);
  for (let i = 0; i < 6; i++) { const u = await call(a, 'tfa', { action: 'verify', code: await totp(secret, now() - 1) }); assert.ok(u.s === 403 && u.used && !u.stop, 'a code works once, and using it again is not a wrong code'); }
  for (let i = 0; i < 5; i++) { const w = await call(a, 'tfa', { action: 'verify', code: 'nope' }); assert.equal(w.s, 403); assert.equal(w.stop, i === 4); }
  { const l = await call(a, 'tfa', { action: 'verify', code: await totp(secret, now() + 1) }); assert.ok(l.stop && /1[45] min/.test(l.message), 'locked after five wrong codes'); }
  await setDoc(d(await serverUser(), 'tfa/' + a.uid), { until: 0 }, { merge: true });
  assert.equal((await call(a, 'tfa', { action: 'verify', code: codes[0] })).recovery, true); await getDoc(d(a, 'users/sa1')); assert.equal((await call(a, 'tfa')).ok, true);
  assert.equal((await call(a, 'tfa', { action: 'off' })).ok, true); await getDoc(d(a, 'users/sa1'));
});
test('proof photos stay private', async () => {
  const jpg = new Uint8Array([0xff, 0xd8, 1, 2]); assert.equal((await call(null, 'photo', jpg)).s, 401); assert.equal((await call(a, 'photo', new Uint8Array([1, 2]))).s, 400);
  const { id } = await call(a, 'photo', jpg); assert.match(id, /^erepaw\/[0-9a-f]{32}$/);
  await setDoc(d(owner, 'requests/p1'), { id: 'p1', userId: 'sa1', status: 'paid', proof: id });
  assert.equal((await call(a, 'photo?request=p1')).image, true); assert.equal((await call(treas, 'photo?request=p1')).image, true); assert.equal((await call(b, 'photo?request=p1')).s, 404);
  const del = u => call(u, 'photo?request=p1', null, { method: 'DELETE' }); assert.equal((await del(a)).s, 403); assert.equal((await del(treas)).ok, true); assert.equal(F.photos[id], undefined);
});
test('correcting a returned request replaces its photo, and only then', async () => {
  const jpg = n => new Uint8Array([0xff, 0xd8, n]), { id } = await call(a, 'photo', jpg(1)); const put = (u, n) => call(u, 'photo?request=p2', jpg(n));
  await setDoc(d(owner, 'requests/p2'), { id: 'p2', userId: 'sa1', status: 'submitted', proof: id }); assert.equal((await put(a, 2)).s, 403);
  await updateDoc(d(owner, 'requests/p2'), { status: 'returned' }); assert.equal((await put(b, 2)).s, 403); const was = F.photos[id]; assert.equal((await put(a, 2)).id, id); assert.notDeepEqual(F.photos[id], was);
});
test('dues that changed: every month is charged, saved and refunded at its own price', async () => {
  await updateDoc(d(owner, 'meta/settings'), { amount: 80, rates: [{ from: '0000-00', amount: 50 }, { from: M('06'), amount: 80 }] }); await setDoc(d(owner, 'users/sr1'), { id: 'sr1', name: 'R', contributes: true, active: true, joined: M('01') });
  const r = await buy(treas, 'sr1', [M('05'), M('06')], { dues: 130 }); assert.equal(F.tx[r.reference].amount, 13200); assert.equal((await buy(treas, 'sr1', [M('05')], { dues: 80 })).s, 409, 'the page showed another amount');
  const before = (await getDoc(d(owner, 'meta/fund'))).data().col; F.tx[r.reference].status = 'success'; await call(treas, 'pay/status?ref=' + r.reference);
  assert.deepEqual((await paid('sr1')).sort((x, y) => x.month.localeCompare(y.month)).map(x => x.amount), [50, 80]); assert.equal((await getDoc(d(owner, 'meta/fund'))).data().col, before + 130);
  assert.equal((await buy(treas, 'sr1', [`${Y + 1}-12`])).status, 'open', 'to the end of next year'); assert.equal((await buy(treas, 'sr1', [`${Y + 2}-01`])).s, 400);
  await updateDoc(d(owner, 'meta/settings'), { amount: 50, rates: [] });
});
test('fingerprint sign-in: only a fresh signature from that device opens its key', async () => {
  const b64 = x => Buffer.from(x).toString('base64url'), sha = x => createHash('sha256').update(x).digest(), SITE = 'https://erepaw.pages.dev';
  const device = (rsa) => { const k = rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' }), id = randomBytes(32); let n = 0;
    const client = (type, ch, origin = SITE) => Buffer.from(JSON.stringify({ type, challenge: b64(ch), origin })), auth = (flags, host = 'erepaw.pages.dev', more = Buffer.alloc(0)) => { const c = Buffer.alloc(4); c.writeUInt32BE(++n); return Buffer.concat([sha(host), Buffer.from([flags]), c, more]); };
    return { id: b64(id),
      add: (ch, o = {}) => ({ action: 'add', id: b64(id), client: b64(client('webauthn.create', ch, o.origin)), auth: b64(auth(o.flags ?? 0x45, o.host, Buffer.concat([Buffer.alloc(16), Buffer.from([0, 32]), id]))), pk: b64(k.publicKey.export({ type: 'spki', format: 'der' })), alg: rsa ? -257 : -7 }),
      open: (ch, o = {}) => { const c = client(o.type || 'webauthn.get', ch, o.origin), x = auth(o.flags ?? 5, o.host); return { action: 'open', id: b64(id), client: b64(c), auth: b64(x), sig: b64(nodeSign('sha256', Buffer.concat([x, sha(c)]), (o.as || k).privateKey)) }; }, k }; };
  const go = (u, body) => call(u, 'passkey', body), ask = async (u, add) => (await go(u, { action: 'start', add })).challenge, one = device(), two = device(true);
  assert.equal((await go(null, { action: 'start', add: true })).s, 401); assert.equal((await go(null, one.add('x'))).s, 401);
  assert.equal((await go(a, one.add(await ask(null)))).s, 403, 'a sign-in challenge cannot enrol'); assert.equal((await go(a, one.add(await ask(b, true)))).s, 403, 'nor one made for someone else'); assert.equal((await go(a, one.add(await ask(a, true), { flags: 0x41 }))).s, 403, 'finger or face is required');
  const { key } = await go(a, one.add(await ask(a, true))); assert.equal(Buffer.from(key, 'base64url').length, 32); assert.equal((await go(b, one.add(await ask(b, true)))).s, 409, 'nobody can take over a device'); assert.ok((await go(b, two.add(await ask(b, true)))).key);
  const good = one.open(await ask()), got = await go(null, good); assert.equal(got.key, key); assert.equal((await go(null, good)).s, 403, 'works once'); assert.ok((await go(null, two.open(await ask()))).key, 'RSA devices too');
  for (const [why, o] of [['another key', { as: device().k }], ['another site', { origin: 'https://evil.example' }], ['another address', { host: 'evil.example' }], ['no finger or face', { flags: 1 }], ['another purpose', { type: 'webauthn.create' }]]) { const r = await go(null, one.open(await ask(), o)); assert.equal(r.s, 403, why); assert.equal(r.key, undefined); }
  assert.equal((await go(null, one.open(`${Date.now()}.00.ff`))).s, 403, 'made-up challenge');
  const ch = await ask(), now = Date.now; Date.now = () => now() + 200000; try { assert.match((await go(null, one.open(ch))).message, /too long/); } finally { Date.now = now; }
  for (const junk of [{ action: 'open' }, { action: 'open', id: one.id, client: '!!', auth: '', sig: '' }, { ...one.open(await ask()), sig: 'AAAA' }, { ...one.open(await ask()), id: device().id }]) assert.ok([400, 403].includes((await go(null, junk)).s));
  await updateDoc(d(owner, 'logins/' + a.uid), { active: false }); assert.match((await go(null, one.open(await ask()))).message, /no longer/); await updateDoc(d(owner, 'logins/' + a.uid), { active: true });
  await go(b, { action: 'remove', id: one.id }); assert.ok((await go(null, one.open(await ask()))).key, 'others cannot remove it'); await go(a, { action: 'clear' }); assert.match((await go(null, one.open(await ask()))).message, /turned off/); assert.ok((await go(null, two.open(await ask()))).key);
});
test('sign-in problems are reported with fixed wording and a limit', async () => {
  assert.equal((await call(null, 'event', { type: 'Hacked', user: 'x' })).s, 400); let last;
  for (let i = 0; i < 12; i++) last = await call(null, 'event', { type: 'Failed sign-in', user: '<b>kofi</b>' }); assert.equal(last.s, 429);
  const s = await getDocs(c(owner, 'sec')); assert.ok(s.docs.some(x => x.data().text === 'Wrong sign-in for "bkofib"'));
});
test('lockdown stops payments', async () => { await updateDoc(d(owner, 'meta/settings'), { lockdown: true }); assert.equal((await buy(a, 'sa1', [M('06')])).s, 403); await updateDoc(d(owner, 'meta/settings'), { lockdown: false }); });
