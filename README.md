# EREPAW Welfare System

Live site: https://erepaw.pages.dev (Cloudflare Pages). Sign-in and data: Firebase project `makita-935e3`.

| Path | What it is |
| --- | --- |
| `public/index.html` | The app |
| `src/firebase.js` | Firebase sign-in and Firestore code, bundled to `public/firebase.js` |
| `firestore.rules` | Who may read and write what. **Must be published in Firebase.** |
| `tests/` | Tests of the rules |

## Publish the Firestore rules

Firebase console → Firestore Database → Rules → paste `firestore.rules` → Publish. Or: `npx firebase deploy --only firestore:rules --project makita-935e3`.
Publishing replaces the project's current rules. If another app uses this project, merge its `match` blocks in first.

## How accounts work

- The permanent administrator is the verified email address in `firestore.rules` (`isOwner`). It signs in by email.
- Everyone else signs in with a username. The admin (or the Treasurer, for contributors) creates the account and gives out a temporary password.
- A browser cannot change another person's Firebase password, so **Reset** creates a new login for the member and removes access from the old one. Unused logins stay listed in Firebase Authentication without any access.
- Members can read only their own profile and payments, plus the fund totals.

## Online payments

Hidden until `PAY_SERVER` in `public/index.html` is set. Members cannot write payments, so the payment server must save them itself with the Firebase Admin SDK.

## Deploying

Cloudflare Pages publishes the `public` folder on every push to `main`. There is no build step on Cloudflare, so commit `public/firebase.js` after rebuilding it.

## Commands

```bash
npm install
npm run build    # after changing src/firebase.js
npm test         # rules tests, needs Java 21 or newer
```
