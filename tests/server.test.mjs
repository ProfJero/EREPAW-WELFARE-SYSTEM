// Tests of the server side (server/api.js) against the emulators and stand-ins for Paystack and Cloudinary.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { getDoc, getDocs, setDoc, updateDoc, query, where } from 'firebase/firestore';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { AP, FP, P, who, d, c, no, makeServer } from './helpers.mjs';
import { fakes } from './fakes.mjs';
import { handle, totp } from '../server/api.js';

const KEY = 'sk_live_fake', F = fakes(5190, KEY);
const env = { SERVER_EMAIL: 'server@erepaw.invalid', SERVER_PASSWORD: 'Passw0rd!', FB_PROJECT: P, FB_KEY: 'demo', FIRESTORE_URL: `http://127.0.0.1:${FP}`, AUTH_URL: `http://127.0.0.1:${AP}/identitytoolkit.googleapis.com`,
  PAYSTACK_SECRET_KEY: KEY, PAYSTACK_URL: 'http://127.0.0.1:5190', CLOUDINARY_CLOUD_NAME: 'c', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's', CLOUDINARY_URL_BASE: 'http://127.0.0.1:5190', CLOUDINARY_VIEW: 'http://127.0.0.1:5190/view/' };
const call = async (u, path, body, o = {}) => { const r = await handle(new Request('https://erepaw.pages.dev/api/' + path, { method: body ? 'POST' : 'GET', body: body && (body instanceof Uint8Array ? body : JSON.stringify(body)), ...o, headers: { ...(u ? { Authorization: 'Bearer ' + await u.user.getIdToken() } : {}), ...o.headers } }), o.env || env); return { s: r.status, ...(r.headers.get('content-type') === 'image/jpeg' ? { image: true } : await r.json()) }; };
const hook = ref => { const raw = JSON.stringify({ event: 'charge.success', data: { reference: ref } }); return [raw, createHmac('sha512', KEY).update(raw).digest('hex')]; };
const webhook = async (raw, sig) => (await handle(new Request('https://erepaw.pages.dev/api/pay/webhook', { method: 'POST', body: raw, headers: { 'x-paystack-signature': sig } }), env)).status;
let owner, a, b, treas; const Y = new Date().getUTCFullYear(), M = k => `${Y}-${k}`;
const paid = id => getDocs(query(c(owner, 'payments'), where('userId', '==', id))).then(s => s.docs.map(x => x.data()));
const buy = (u, id, months, more) => call(u, 'pay', { memberId: id, months, provider: 'mtn', phone: '0241234567', ...more });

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
  assert.deepEqual(await call(null, 'config'), { s: 200, server: true, pay: true, test: false, photos: true });
  assert.deepEqual(await call(null, 'config', null, { env: {} }), { s: 200, server: false, pay: false, test: false, photos: false });
});
test('mobile money: price set by the server, saved once however often it is reported', async () => {
  assert.equal((await buy(null, 'sa1', [M('01')])).s, 401); assert.equal((await buy(a, 'sb1', [M('01')])).s, 403);
  assert.equal((await buy(a, 'sa1', [`${Y + 3}-01`])).s, 400); assert.equal((await buy(a, 'sa1', [M('01')], { phone: '12' })).s, 400);
  const r = await buy(a, 'sa1', [M('01'), M('02')]); assert.equal(r.status, 'pay_offline'); assert.equal(F.tx[r.reference].amount, 10000);
  assert.equal((await buy(a, 'sa1', [M('03')])).s, 409);
  assert.equal((await call(a, 'pay/status?ref=' + r.reference)).status, 'pay_offline'); assert.equal((await call(b, 'pay/status?ref=' + r.reference)).s, 404); assert.equal((await paid('sa1')).length, 0);
  F.tx[r.reference].status = 'success'; const [raw, sig] = hook(r.reference);
  assert.equal(await webhook(raw, 'bad'), 401); assert.equal((await paid('sa1')).length, 0);
  const all = await Promise.all([webhook(raw, sig), webhook(raw, sig), call(a, 'pay/status?ref=' + r.reference)]); assert.equal(all[2].status, 'success');
  const p = await paid('sa1'); assert.equal(p.length, 2); assert.equal(new Set(p.map(x => x.receipt)).size, 1); assert.equal(p[0].amount, 50);
  assert.equal((await getDoc(d(owner, 'meta/fund'))).data().col, 100); assert.equal((await getDoc(d(owner, 'meta/counter'))).data().next, 2001);
  assert.equal((await buy(a, 'sa1', [M('01')])).s, 409);
});
test('wrong amount, test keys and failures record nothing', async () => {
  const r = await buy(b, 'sb1', [M('01')]); Object.assign(F.tx[r.reference], { status: 'success', amount: 100 }); assert.equal((await call(b, 'pay/status?ref=' + r.reference)).status, 'failed');
  const t = await buy(b, 'sb1', [M('01')]); Object.assign(F.tx[t.reference], { status: 'success', domain: 'test' }); assert.equal((await call(b, 'pay/status?ref=' + t.reference)).test, true);
  assert.match((await buy(b, 'sb1', [M('01')], { phone: '0000000000' })).message, /not registered/); assert.equal((await paid('sb1')).length, 0);
});
test('code step, card page, sweep, and a month already paid in cash', async () => {
  const o = await buy(b, 'sb1', [M('01')], { provider: 'vod' }); assert.equal(o.status, 'send_otp'); assert.equal((await call(b, 'pay/otp', { reference: o.reference, otp: '1' })).status, 'send_otp');
  assert.equal((await call(b, 'pay/otp', { reference: o.reference, otp: '123456' })).status, 'success');
  const k = await call(treas, 'pay', { memberId: 'sb1', months: [M('02'), M('03')], provider: 'card' }); assert.equal(k.status, 'open_url');
  await setDoc(d(owner, 'payments/sb1_' + M('02')), { id: 'sb1_' + M('02'), userId: 'sb1', month: M('02'), amount: 50, void: false });
  F.tx[k.reference].status = 'success'; assert.equal((await call(b, 'pay/sweep', {})).done, 1);
  const p = await paid('sb1'); assert.equal(p.length, 3); const s = (await call(b, 'pay/status?ref=' + k.reference)); assert.deepEqual(s.twice, [M('02')]);
  assert.match((await getDoc(d(owner, 'sec/pay-' + k.reference))).data().text, /Refund due/);
});
test('two-step sign-in is enforced by the server and the rules', async () => {
  const secret = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', now = () => Math.floor(Date.now() / 30000);
  assert.equal((await call(a, 'tfa', { action: 'setup', secret, code: '000000' })).s, 400);
  const { codes } = await call(a, 'tfa', { action: 'setup', secret, code: await totp(secret, now()) }); assert.equal(codes.length, 5); await getDoc(d(a, 'users/sa1'));
  await new Promise(r => setTimeout(r, 1100)); await signInWithEmailAndPassword(a.auth, 'sa@erepaw.invalid', 'Passw0rd!'); a.user = a.auth.currentUser;
  await no(getDoc(d(a, 'users/sa1'))); assert.equal((await buy(a, 'sa1', [M('05')])).s, 403); assert.equal((await call(a, 'tfa', { action: 'off' })).s, 403);
  assert.equal((await call(a, 'tfa', { action: 'verify', code: await totp(secret, now()) })).s, 403, 'a code works once');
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
test('sign-in problems are reported with fixed wording and a limit', async () => {
  assert.equal((await call(null, 'event', { type: 'Hacked', user: 'x' })).s, 400); let last;
  for (let i = 0; i < 12; i++) last = await call(null, 'event', { type: 'Failed sign-in', user: '<b>kofi</b>' }); assert.equal(last.s, 429);
  const s = await getDocs(c(owner, 'sec')); assert.ok(s.docs.some(x => x.data().text === 'Wrong sign-in for "bkofib"'));
});
test('lockdown stops payments', async () => { await updateDoc(d(owner, 'meta/settings'), { lockdown: true }); assert.equal((await buy(a, 'sa1', [M('06')])).s, 403); await updateDoc(d(owner, 'meta/settings'), { lockdown: false }); });
