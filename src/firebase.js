// Firebase layer for the EREPAW Welfare System. Bundled to public/firebase.js (npm run build).
// The web config below is public by design: access is controlled by firestore.rules.
import { initializeApp, deleteApp } from 'firebase/app';
import { getAnalytics, isSupported } from 'firebase/analytics';
import {
  initializeAuth, connectAuthEmulator, inMemoryPersistence, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence,
  setPersistence, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword,
  sendPasswordResetEmail, sendEmailVerification, updatePassword, reauthenticateWithCredential, EmailAuthProvider
} from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, collection, query, where, orderBy, limit,
  getDoc, getDocs, onSnapshot, writeBatch, runTransaction
} from 'firebase/firestore';

const live = {
  apiKey: 'AIzaSyAxnEkCR6sxFmhUmImmNO5N4LIDO-otsmw',
  authDomain: 'makita-935e3.firebaseapp.com',
  projectId: 'makita-935e3',
  storageBucket: 'makita-935e3.firebasestorage.app',
  messagingSenderId: '304905906244',
  appId: '1:304905906244:web:94854ddf25781796ea3411',
  measurementId: 'G-9N9P0KH82P'
};
// Local testing only: http://localhost:PORT/?emulator uses the Firebase emulators (?emulator=9098,8081 for other ports).
const EMU = ['localhost', '127.0.0.1'].includes(location.hostname) && location.search.includes('emulator');
const [AUTH_PORT, DATA_PORT] = (new URLSearchParams(location.search).get('emulator') || '9099,8080').split(',').map(Number);
const config = EMU ? { apiKey: 'demo', projectId: 'demo-erepaw' } : live;

const app = initializeApp(config);
// No popup sign-in is used, so no outside scripts are loaded.
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] });
const db = getFirestore(app);
if (EMU) {
  connectAuthEmulator(auth, 'http://localhost:' + AUTH_PORT, { disableWarnings: true });
  connectFirestoreEmulator(db, 'localhost', DATA_PORT);
} else {
  isSupported().then(ok => ok && getAnalytics(app)).catch(() => {});
}

// All data lives under erepaw/main so it never mixes with other apps in the project.
const ROOT = 'erepaw/main/';
const ref = path => doc(db, ROOT + path);
const col = name => collection(db, ROOT + name);

// Username accounts sign in with a hidden address that can never receive mail (.invalid is reserved).
const HIDDEN = '@erepaw.invalid';
const isHidden = email => String(email || '').endsWith(HIDDEN);

const recent = (n, max) => query(col(n), orderBy('t', 'desc'), limit(max));
const pending = new Set();
const track = p => { pending.add(p); const done = () => pending.delete(p); p.then(done, done); return p; };

// Runs something on a second app instance, so the current session is not touched.
async function aside(fn) {
  const second = initializeApp(config, 'aside-' + Date.now() + Math.random());
  try {
    const a = initializeAuth(second, { persistence: inMemoryPersistence });
    if (EMU) connectAuthEmulator(a, 'http://localhost:' + AUTH_PORT, { disableWarnings: true });
    return await fn(a);
  } finally { await deleteApp(second); }
}

// Parts added after the first release. If the published rules are older than the app, these stay empty
// and the rest keeps working; the app then asks the admin to publish firestore.rules.
// 'pending' (second approval of payouts) and 'meta/execs' came later, so each is judged on its own.
const NEWER = ['requests', 'sec', 'inc', 'meta/contact', 'meta/admin'], closed = new Set();
const part = path => path.startsWith('meta/') ? path : path.split('/')[0];

window.FB = {
  oldRules: () => closed.size > 0,
  token: () => auth.currentUser ? auth.currentUser.getIdToken() : null,
  checkPassword: p => aside(a => signInWithEmailAndPassword(a, auth.currentUser.email, p)).then(() => true, e => { if (/invalid-credential|wrong-password/.test(e.code)) return false; throw e; }),
  isHidden,
  onUser: cb => onAuthStateChanged(auth, cb),

  async login(id, password, keep) {
    let email = id;
    if (!id.includes('@')) {
      const s = await getDoc(ref('usernames/' + id));
      if (!s.exists()) { const e = new Error('Unknown username'); e.code = 'auth/invalid-credential'; throw e; }
      email = s.data().email;
    }
    await setPersistence(auth, keep ? browserLocalPersistence : browserSessionPersistence);
    return (await signInWithEmailAndPassword(auth, email, password)).user;
  },
  settled: () => Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, 4000))]),
  async logout() {
    await Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, 3000))]);
    await signOut(auth);
  },
  sendReset: email => sendPasswordResetEmail(auth, email),
  sendVerify: () => sendEmailVerification(auth.currentUser),
  setPassword: p => updatePassword(auth.currentUser, p),
  async changePassword(current, next) {
    const u = auth.currentUser;
    await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, current));
    await updatePassword(u, next);
  },
  // Creates a sign-in for someone else, on a second app instance so the current user stays signed in.
  createLogin: password => aside(async a => {
    const id = [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join('');
    const { user } = await createUserWithEmailAndPassword(a, 'u-' + id + HIDDEN, password);
    return { uid: user.uid, loginEmail: user.email };
  }),

  async profile(uid) { const s = await getDoc(ref('logins/' + uid)); return s.exists() ? s.data() : null; },
  // False while a lockdown keeps this account out.
  canOpen: () => getDoc(ref('meta/settings')).then(() => true, e => { if (e.code === 'permission-denied') return false; throw e; }),
  // First sign-in of the owner. The rules only allow this for the verified admin address.
  async bootstrapAdmin(user, settings) {
    const [u, s] = await Promise.all([getDoc(ref('users/admin')), getDoc(ref('meta/settings'))]);
    const b = writeBatch(db);
    b.set(ref('users/admin'), {
      name: 'System Administrator', username: 'admin', phone: '', office: '', title: 'Administrator', contributes: false,
      joined: settings.startMonth, ...(u.exists() ? u.data() : {}),
      id: 'admin', role: 'admin', active: true, defaultPw: false, uid: user.uid, loginEmail: user.email
    });
    b.set(ref('logins/' + user.uid), { memberId: 'admin', role: 'admin', treasurer: false, active: true });
    if (!s.exists()) b.set(ref('meta/settings'), settings);
    await b.commit();
  },

  // Live data, limited to what the role may read. Resolves once every part has loaded from the server.
  listen(uid, p, onData, onError) {
    closed.clear();
    const staff = p.role !== 'member', admin = p.role === 'admin', rec = admin || p.treasurer, stops = new Map();
    const one = path => ['doc', path, ref(path)], many = (name, q = col(name)) => ['col', name, q];
    const parts = [one('logins/' + uid), one('meta/settings'), one('meta/fund'), one('meta/contact'), one('meta/execs'), many('announcements')];
    if (staff) parts.push(many('users'), many('payments'), many('expenses'), many('requests'), many('pending'));
    else parts.push(['self', 'users', ref('users/' + p.memberId)], ...['payments', 'requests'].map(n => many(n, query(col(n), where('userId', '==', p.memberId)))));
    if (rec) parts.push(one('meta/private'), one('meta/counter'));
    if (admin) parts.push(one('meta/admin'), many('inc'), ...['log', 'sec'].map(n => many(n, recent(n, 60))));
    let opened = false, full = false;
    const open = ([kind, name, target]) => new Promise((res, rej) => {
      stops.get(name)?.(); stops.set(name, onSnapshot(target, { includeMetadataChanges: true }, s => {
        const data = kind === 'col' ? s.docs.map(d => d.data()) : kind === 'self' ? (s.exists() ? [s.data()] : []) : (s.exists() ? s.data() : null);
        onData(name.startsWith('logins/') ? 'login' : name, data, s.metadata.hasPendingWrites);
        if (!s.metadata.fromCache) res();
      }, e => {
        if (e.code === 'permission-denied' && ['pending', 'meta/execs'].includes(name) && !opened) { closed.add(name); return res(); }
        if (e.code === 'permission-denied' && NEWER.includes(name) && !opened) { NEWER.forEach(n => closed.add(n)); return res(); /* they are published together */ }
        rej(e); onError(e);
      }));
    });
    const ready = Promise.all(parts.map(open)).then(() => { opened = true; });
    // The free plan counts every document read, so older log entries load only when a page needs them.
    const history = () => {
      if (!admin || full || closed.has('sec')) return Promise.resolve();
      full = true; return Promise.all(['log', 'sec'].map(n => open(['col', n, recent(n, 500)]))).catch(() => {});
    };
    return { ready, history, stop: () => { full = true; stops.forEach(f => f()); } };
  },

  // Deletes entries older than a moment, including those not loaded on this page.
  async purge(name, before) {
    if (closed.has(name)) return;
    for (;;) {
      const s = await getDocs(query(col(name), where('t', '<', before), limit(400)));
      if (s.empty) return;
      const b = writeBatch(db); s.docs.forEach(d => b.delete(d.ref)); await b.commit();
    }
  },

  // Everything is under erepaw/main. Login documents are merged so the server's two-step flag is kept.
  // writes: [path, data] to set, [path, null] to delete
  commit(writes) {
    if (['requests', 'pending'].some(n => (closed.has(n) || closed.has('pending')) && writes.some(([p]) => p.startsWith(n + '/')))) return Promise.reject(new Error('the updated security rules have not been published yet'));
    writes = writes.filter(([p]) => !closed.has(part(p)));
    const jobs = [];
    for (let i = 0; i < writes.length; i += 400) {
      const b = writeBatch(db);
      writes.slice(i, i + 400).forEach(([path, data]) => data === null ? b.delete(ref(path)) : b.set(ref(path), data, { merge: path.startsWith('logins/') }));
      jobs.push(b.commit());
    }
    return track(Promise.all(jobs));
  },

  // Receipt number and payments are saved together, so two people recording at once
  // can neither share a receipt number nor record the same month twice.
  pay(rows, start) {
    const tried = new Set();
    const once = () => runTransaction(db, async t => {
      const c = await t.get(ref('meta/counter'));
      const found = await Promise.all(rows.map(r => t.get(ref('payments/' + r.id))));
      // an earlier try was saved, but its answer got lost on the way back
      if (found.every(s => s.exists() && tried.has(s.data().receipt) && s.data().by === rows[0].by)) return found.map(s => s.data());
      if (found.some(s => s.exists())) throw new Error('One of these months has just been recorded by someone else. Please check and try again.');
      const next = (c.exists() ? c.data().next : start) + 1, receipt = 'ERP-' + next;
      const out = rows.map(r => ({ ...r, receipt })); tried.add(receipt);
      out.forEach(r => t.set(ref('payments/' + r.id), r));
      t.set(ref('meta/counter'), { next });
      return out;
    });
    // When somebody else takes the number first, Firestore may answer "not allowed" instead of "try again". Nothing was saved, so it is safe to repeat.
    const go = left => once().catch(e => { if (!['permission-denied', 'aborted', 'failed-precondition', 'already-exists'].includes(e.code) || !left) throw e; return new Promise(r => setTimeout(r, 100 + Math.random() * 300)).then(() => go(left - 1)); });
    return track(go(6));
  }
};
