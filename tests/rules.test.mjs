// Security rules tests. Run with: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where } from 'firebase/firestore';

const AP = process.env.AUTH_PORT || 9099, FP = +(process.env.FS_PORT || 8080);
const P = 'demo-erepaw', R = 'erepaw/main/';
let n = 0;
async function who(email, verified) {
  const app = initializeApp({ apiKey: 'demo', projectId: P }, 'a' + n++), a = getAuth(app), db = getFirestore(app);
  connectAuthEmulator(a, `http://127.0.0.1:${AP}`, { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', FP);
  if (!email) return { db };
  let { user } = await createUserWithEmailAndPassword(a, email, 'Passw0rd!');
  if (verified) {
    await fetch(`http://127.0.0.1:${AP}/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:update`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ localId: user.uid, emailVerified: true }) });
    ({ user } = await signInWithEmailAndPassword(a, email, 'Passw0rd!')); await user.getIdToken(true);
  }
  return { db, uid: user.uid };
}
const d = (u, p) => doc(u.db, R + p), c = (u, p) => collection(u.db, R + p);
const no = p => assert.rejects(p, e => e.code === 'permission-denied');
const pay = (o = {}) => ({ id: 'm1_2026-01', userId: 'm1', name: 'M', month: '2026-01', amount: 50, by: 't1', void: false, receipt: 'ERP-1001', ...o });
let owner, treas, exec, mem, mem2, off, stranger, anon;

before(async () => {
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
