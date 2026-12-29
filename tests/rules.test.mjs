// Security rules tests. Run with: npm test
import { test, before } from 'node:test';
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where } from 'firebase/firestore';
import { AP, FP, P, who, d, c, no, makeServer } from './helpers.mjs';

const pay = (o = {}) => ({ id: 'm1_2026-01', userId: 'm1', name: 'M', month: '2026-01', amount: 50, by: 't1', void: false, receipt: 'ERP-1001', ...o });
let server, owner, treas, exec, mem, mem2, off, stranger, anon;

before(async () => {
  await makeServer(); server = await who('server@erepaw.invalid');
  owner = await who('tprincenana@gmail.com', true);
  [treas, exec, mem, mem2, off, stranger] = await Promise.all(['t', 'e', 'm', 'm2', 'o', 's'].map(x => who(x + '@erepaw.invalid')));
  anon = await who();
  const L = (u, memberId, role, treasurer = false, active = true) => setDoc(d(owner, 'logins/' + u.uid), { memberId, role, treasurer, active });
  await Promise.all([L(treas, 't1', 'executive', true), L(exec, 'e1', 'executive'), L(mem, 'm1', 'member'), L(mem2, 'm2', 'member'), L(off, 'o1', 'member', false, false)]);
  const U = (id, role) => setDoc(d(owner, 'users/' + id), { id, name: id, phone: '1', role, title: '', active: true, defaultPw: true });
  await Promise.all([U('t1', 'executive'), U('e1', 'executive'), U('m1', 'member'), U('m2', 'member'),
    setDoc(d(owner, 'meta/settings'), { name: 'X', amount: 50 }), setDoc(d(owner, 'meta/private'), { defaultPassword: 'Secret#123' }),
    setDoc(d(owner, 'meta/fund'), { col: 0, sp: 0 }), setDoc(d(owner, 'meta/counter'), { next: 1000 }), setDoc(d(owner, 'usernames/m1'), { email: 'm@erepaw.invalid' }),
    setDoc(d(owner, 'payments/m2_2026-01'), pay({ id: 'm2_2026-01', userId: 'm2' }))]);
});

test('unverified admin address, strangers, disabled and signed-out users get nothing', async () => {
  const app = initializeApp({ apiKey: 'demo', projectId: P }, 'fake'), a = getAuth(app), db = getFirestore(app);
  connectAuthEmulator(a, `http://127.0.0.1:${AP}`, { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', FP);
  const { user } = await signInWithEmailAndPassword(a, 'tprincenana@gmail.com', 'Passw0rd!');
  await fetch(`http://127.0.0.1:${AP}/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:update`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ localId: user.uid, emailVerified: false }) });
  await signInWithEmailAndPassword(a, 'tprincenana@gmail.com', 'Passw0rd!');
  const fake = { db, uid: user.uid };
  await no(setDoc(d(fake, 'logins/x'), { role: 'admin' }));
  for (const u of [fake, stranger, off, anon]) {
    await no(getDocs(c(u, 'users'))); await no(getDocs(c(u, 'payments'))); await no(getDoc(d(u, 'meta/settings'))); await no(getDocs(c(u, 'usernames')));
    await no(setDoc(d(u, 'log/z'), { id: 'z', t: '', by: '', text: '', uid: u.uid || '' }));
  }
  await no(setDoc(d(stranger, 'logins/' + stranger.uid), { memberId: 'm1', role: 'member', treasurer: false, active: true }));
  await getDoc(d(anon, 'usernames/m1'));
});
test('member sees only their own records and cannot write money or roles', async () => {
  await getDoc(d(mem, 'users/m1')); await getDoc(d(mem, 'meta/fund')); await getDocs(c(mem, 'announcements'));
  await getDocs(query(c(mem, 'payments'), where('userId', '==', 'm1')));
  await no(getDocs(c(mem, 'payments'))); await no(getDoc(d(mem, 'payments/m2_2026-01'))); await no(getDoc(d(mem, 'users/m2')));
  await no(getDocs(c(mem, 'users'))); await no(getDocs(c(mem, 'expenses'))); await no(getDocs(c(mem, 'log'))); await no(getDoc(d(mem, 'meta/private')));
  await no(setDoc(d(mem, 'payments/m1_2026-01'), pay({ by: 'm1' }))); await no(setDoc(d(mem, 'meta/fund'), { col: 9, sp: 0 }));
  await updateDoc(d(mem, 'users/m1'), { phone: '2', defaultPw: false });
  await no(updateDoc(d(mem, 'users/m1'), { role: 'admin' })); await no(updateDoc(d(mem, 'users/m2'), { phone: '3' }));
  await no(updateDoc(d(mem, 'logins/' + mem.uid), { role: 'admin' }));
  await setDoc(d(mem, 'log/l1'), { id: 'l1', t: 'x', by: 'm', text: 'Signed in', uid: mem.uid });
  await no(setDoc(d(mem, 'log/l2'), { id: 'l2', t: 'x', by: 'm', text: 'x', uid: exec.uid }));
});
test('executive can read and announce but not record money', async () => {
  await Promise.all(['users', 'payments', 'expenses'].map(x => getDocs(c(exec, x))));
  await setDoc(d(exec, 'announcements/a'), { id: 'a', title: 'Hi' });
  await no(setDoc(d(exec, 'payments/m1_2026-01'), pay({ by: 'e1' }))); await no(setDoc(d(exec, 'expenses/x'), { id: 'x', amount: 5 }));
  await no(setDoc(d(exec, 'users/n'), { id: 'n', role: 'member', title: '' })); await no(getDocs(c(exec, 'log'))); await no(getDoc(d(exec, 'meta/private')));
});
test('treasurer records but cannot edit, void, delete or promote', async () => {
  await setDoc(d(treas, 'payments/m1_2026-01'), pay()); await no(setDoc(d(treas, 'payments/m1_2026-01'), pay({ amount: 1 })));
  await no(updateDoc(d(treas, 'payments/m1_2026-01'), { void: true })); await no(deleteDoc(d(treas, 'payments/m1_2026-01')));
  await no(setDoc(d(treas, 'payments/m1_2026-02'), pay({ id: 'm1_2026-02', month: '2026-02', amount: -5 })));
  await no(setDoc(d(treas, 'payments/m1_2026-02'), pay({ id: 'm1_2026-02', month: '2026-02', by: 'e1' })));
  await no(setDoc(d(treas, 'payments/m1_2026-02'), pay({ id: 'm1_2026-02' })));
  await setDoc(d(treas, 'expenses/x'), { id: 'x', amount: 5 }); await no(deleteDoc(d(treas, 'expenses/x')));
  await setDoc(d(treas, 'meta/counter'), { next: 1001 }); await no(setDoc(d(treas, 'meta/counter'), { next: 5 }));
  await setDoc(d(treas, 'users/n'), { id: 'n', role: 'member', title: '' }); await no(setDoc(d(treas, 'users/n2'), { id: 'n2', role: 'admin', title: '' }));
  await setDoc(d(treas, 'logins/nn'), { memberId: 'n', role: 'member', treasurer: false, active: true });
  await no(setDoc(d(treas, 'logins/n3'), { memberId: 'n', role: 'admin', treasurer: false, active: true }));
  await no(setDoc(d(treas, 'usernames/m1'), { email: 'evil@erepaw.invalid' })); await no(setDoc(d(treas, 'meta/settings'), { amount: 1 }));
});
test('admin can void and delete; other collections stay closed', async () => {
  await updateDoc(d(owner, 'payments/m2_2026-01'), { void: true }); await deleteDoc(d(owner, 'users/n')); await getDocs(c(owner, 'log'));
  await no(getDoc(doc(owner.db, 'other/x')));
});

const rq = (o = {}) => ({ id: 'r1', userId: 'm1', type: 'Medical', amount: 300, eventDate: '2026-01-01', note: 'x', proof: '', status: 'submitted', t: 'x', hist: [{ t: 'x', by: 'm', text: 'Submitted' }], ...o });
const step = (status, more = {}) => ({ status, hist: [...rq().hist, { t: 'y', by: 'z', text: status }], ...more });
test('welfare requests: apply, decide, pay, never on your own', async () => {
  await updateDoc(d(owner, 'meta/settings'), { welfare: { minMonths: 1, maxArrears: 0, benefits: { Medical: 300 } }, approvers: ['e1'] });
  await no(setDoc(d(mem, 'requests/r1'), rq({ amount: 9000 }))); await no(setDoc(d(mem, 'requests/r1'), rq({ status: 'approved' }))); await no(setDoc(d(mem, 'requests/r1'), rq({ userId: 'm2' })));
  await no(setDoc(d(mem, 'requests/r1'), rq({ proof: 'https://evil' })));
  await setDoc(d(mem, 'requests/r1'), rq()); await no(getDoc(d(mem2, 'requests/r1'))); await getDocs(query(c(mem, 'requests'), where('userId', '==', 'm1')));
  await no(updateDoc(d(mem, 'requests/r1'), step('approved'))); await no(updateDoc(d(treas, 'requests/r1'), step('approved'))); await no(updateDoc(d(exec, 'requests/r1'), step('approved', { amount: 1 })));
  await no(updateDoc(d(exec, 'requests/r1'), { status: 'approved', hist: [{ text: 'a' }, { text: 'b' }] })); await no(updateDoc(d(treas, 'requests/r1'), step('paid', { expenseId: 'x' })));
  await updateDoc(d(exec, 'requests/r1'), step('approved')); await no(updateDoc(d(mem, 'requests/r1'), { ...step('cancelled') }));
  const h = [...step('approved').hist, { t: 'z', by: 't', text: 'Paid' }];
  await no(updateDoc(d(exec, 'requests/r1'), { status: 'paid', expenseId: 'x', hist: h })); await updateDoc(d(treas, 'requests/r1'), { status: 'paid', expenseId: 'x', hist: h });
  await setDoc(d(exec, 'requests/r2'), rq({ id: 'r2', userId: 'e1' })); await no(updateDoc(d(exec, 'requests/r2'), step('approved'))); await updateDoc(d(exec, 'requests/r2'), step('cancelled'));
});
test('security events, server-only data and contact details', async () => {
  const e = { id: 's1', t: 'x', type: 'Blocked', sev: 'high', text: 'x', uid: mem.uid };
  await setDoc(d(mem, 'sec/s1'), e); await no(getDoc(d(mem, 'sec/s1'))); await no(updateDoc(d(mem, 'sec/s1'), { text: 'y' })); await updateDoc(d(mem, 'sec/s1'), { geo: { lat: 1, lon: 1, city: '', country: '', ip: '' } });
  await no(setDoc(d(mem, 'sec/s2'), { ...e, uid: exec.uid })); await no(setDoc(d(anon, 'sec/s3'), e)); await getDocs(c(owner, 'sec'));
  for (const u of [owner, treas, mem, anon]) for (const p of ['tfa/x', 'mfa/' + (u.uid || 'x'), 'payOrders/x']) { await no(getDoc(d(u, p))); await no(setDoc(d(u, p), { s: [1] })); }
  await no(getDoc(d(treas, 'meta/admin'))); await setDoc(d(treas, 'meta/contact'), { name: 'T', phone: '1' }); await getDoc(d(mem, 'meta/contact')); await no(setDoc(d(mem, 'meta/contact'), { name: 'M' }));
});
test('the server login can do only its own work', async () => {
  await getDoc(d(server, 'logins/' + mem.uid)); await no(updateDoc(d(server, 'logins/' + mem.uid), { role: 'admin' })); await no(getDocs(c(server, 'users'))); await no(deleteDoc(d(server, 'payments/m2_2026-01')));
  await no(updateDoc(d(server, 'users/m1'), { role: 'admin' })); await no(updateDoc(d(server, 'payments/m2_2026-01'), { void: true })); await no(setDoc(d(server, 'meta/settings'), { amount: 1 }));
});
test('two-step: a session without a checked code gets nothing, even for the owner', async () => {
  for (const u of [mem2, owner]) {
    const at = JSON.parse(atob((await u.user.getIdToken()).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).auth_time;
    await setDoc(d(server, 'mfa/' + u.uid), { s: [] }); await setDoc(d(owner, 'logins/' + owner.uid), { memberId: 'admin', role: 'admin', treasurer: false, active: true }).catch(() => {});
    await updateDoc(d(server, 'logins/' + u.uid), { tfa: true });
    await no(getDoc(d(u, 'meta/settings'))); await no(updateDoc(d(u, 'logins/' + u.uid), { tfa: false }));
    await setDoc(d(server, 'mfa/' + u.uid), { s: [at] }); await getDoc(d(u, 'meta/settings')); await updateDoc(d(server, 'logins/' + u.uid), { tfa: false });
  }
});
test('lockdown keeps out everyone except administrators', async () => {
  await updateDoc(d(owner, 'meta/settings'), { lockdown: true });
  await no(getDoc(d(treas, 'meta/settings'))); await no(getDocs(c(exec, 'users'))); await no(getDoc(d(mem, 'users/m1'))); await getDocs(c(owner, 'users'));
  await updateDoc(d(owner, 'meta/settings'), { lockdown: false }); await getDoc(d(mem, 'meta/settings'));
});
