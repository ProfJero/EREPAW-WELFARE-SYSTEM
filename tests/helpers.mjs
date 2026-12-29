import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where } from 'firebase/firestore';

const AP = process.env.AUTH_PORT || 9099, FP = +(process.env.FS_PORT || 8080);
const P = 'demo-erepaw', R = 'erepaw/main/';
let n = 0;
const SERVER_UID = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8').match(/isServer\(\).*uid == '(\w+)'/)[1];
const admin = (path, body) => fetch(`http://127.0.0.1:${AP}/identitytoolkit.googleapis.com/v1/projects/${P}/${path}`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function who(email, verified) {
  const app = initializeApp({ apiKey: 'demo', projectId: P }, 'a' + n++), a = getAuth(app), db = getFirestore(app);
  connectAuthEmulator(a, `http://127.0.0.1:${AP}`, { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', FP);
  if (!email) return { db };
  let { user } = await createUserWithEmailAndPassword(a, email, 'Passw0rd!').catch(() => signInWithEmailAndPassword(a, email, 'Passw0rd!'));
  if (verified) {
    await fetch(`http://127.0.0.1:${AP}/identitytoolkit.googleapis.com/v1/projects/${P}/accounts:update`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ localId: user.uid, emailVerified: true }) });
    ({ user } = await signInWithEmailAndPassword(a, email, 'Passw0rd!')); await user.getIdToken(true);
  }
  return { db, uid: user.uid, user, auth: a };
}
const d = (u, p) => doc(u.db, R + p), c = (u, p) => collection(u.db, R + p);
const no = p => assert.rejects(p, e => e.code === 'permission-denied');
const makeServer = () => admin('accounts', { localId: SERVER_UID, email: 'server@erepaw.invalid', password: 'Passw0rd!' });
export { AP, FP, P, R, admin, who, d, c, no, makeServer, SERVER_UID };
