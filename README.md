# EREPAW Welfare System

Live site: https://erepaw.pages.dev (Cloudflare Pages). Sign-in and data: Firebase project `makita-935e3`.

| Path | What it is |
| --- | --- |
| `public/index.html` | The app |
| `src/firebase.js` | Firebase sign-in and Firestore code, bundled to `public/firebase.js` |
| `firestore.rules` | Who may read and write what. **Must be published in Firebase.** |
| `functions/`, `server/api.js` | The server: Paystack, photos, two-step sign-in, reports of failed sign-ins |
| `tests/` | Tests of the rules and the server |

## Publish the Firestore rules

Firebase console → Firestore Database → Rules → paste `firestore.rules` → Publish. Or: `npx firebase deploy --only firestore:rules --project makita-935e3`.
Publishing replaces the project's current rules. If another app uses this project, merge its `match` blocks in first.

## How accounts work

- The permanent administrator is the verified email address in `firestore.rules` (`isOwner`). It signs in by email.
- Everyone else signs in with a username. The admin (or the Treasurer, for contributors) creates the account and gives out a temporary password.
- A browser cannot change another person's Firebase password, so **Reset** creates a new login for the member and removes access from the old one. Unused logins stay listed in Firebase Authentication without any access.
- Members can read only their own profile and payments, plus the fund totals.

## Online payments (Paystack)

Members see **Pay my dues** once `PAYSTACK_SECRET_KEY` is set. `server/api.js` works out the amount, opens the payment with Paystack, checks the result with Paystack and only then saves the payment and receipt. The browser is never trusted with any of that. The member pays on Paystack's own page, which `public/index.html` shows in a frame using Paystack's official script (`js.paystack.co/v2/inline.js`). If the frame cannot open, a button opens the same page in full.

1. Cloudflare → Workers & Pages → `erepaw` → Settings → Variables and Secrets: add the **secrets** below, then redeploy (new values do nothing until then).
   - `PAYSTACK_SECRET_KEY`: the live key (`sk_live_…`).
   - `PAYSTACK_TEST_SECRET_KEY`: the test key (`sk_test_…`). Optional, and can stay there for good.
2. Paystack → Settings → API Keys & Webhooks: set `https://erepaw.pages.dev/api/pay/webhook` as both the live and the test webhook URL.

**Testing:** with both keys set, the admin turns on **Settings → Paystack test mode**. **Everyone** puts all payments on the test key, members included, so use it before launch or when nobody is paying for real. **Staff only** covers just the admin and executives while members keep paying with the live key. Test records are marked TEST, and the admin clears them with **Remove test records**. If only a test key is set, everybody is in test mode.

If a payment arrives for a month already paid, or for the wrong amount, it appears in the Security Centre with the Paystack reference.

## Welfare requests and payouts

- A request needs two different approvers (chosen by the admin; the Chairman and Secretary by default). The admin can decline but not approve.
- Only an executive titled exactly **Treasurer** pays, and never a request they approved. Any other payout is recorded by the Treasurer or Financial Secretary and counts only after an approver accepts it. `firestore.rules` enforces all of this.
- **Send to mobile money** is hidden until the secret `PAYOUT_KEY` is set: a long password that only the Treasurer knows. It uses Paystack Transfers, which must be enabled on the business and need money in the Paystack balance. The server rechecks the approvals, amount and number, and starts each transfer once.
- If Paystack asks for a code (OTP) on every transfer, the admin turns that off in **Settings → Paystack code (OTP) for each transfer**, once for test and once for live. Paystack sends the business owner one last code to confirm it. While it is on, the Treasurer types each transfer's code on the site. Paystack sends no code in test mode, so test payouts (only those) can be finished without one.

- The Treasurer can **send back** an approved request with a reason. The member corrects it and both approvals start again. Payouts are **voided**, never deleted.

## Monthly dues over time

`meta/settings.rates` lists each amount and the month it starts from, so changing the dues never changes what was owed before. The page (`rateFor`) and the server (`rateFor` in `server/api.js`) use the same rule; change both together.

## Fingerprint and Face ID

Each person turns it on per device in **Profile**. The device keeps the password encrypted; the key is in `passkeys/`, which only the server can read, and the server gives it out only after checking a fresh WebAuthn signature. The normal sign-in then runs, so two-step, lockdown and disabled accounts still apply. Changing the password turns it off on every device. It is tied to the site's address, so a new domain means turning it on again.

## Staying inside Firebase's free (Spark) plan

The free plan allows 50,000 document reads, 20,000 writes and 20,000 deletes a day, and the count restarts at midnight Pacific time (07:00 or 08:00 in Ghana). A full reload by staff reads every member, payment and payout once. Because of that:

- Admins load the latest 60 activity and 60 security entries; up to 500 of each load only on the Logs, Security Centre and Settings pages.
- Unfinished payments are swept at most once every 10 minutes per browser tab, and the payment window asks the server rarely, because Paystack reports the result itself.
- If the limit is ever reached, the app says so and asks people to come back the next morning. Nothing is lost.

Usage: Firebase console → Firestore Database → Usage.

## Server settings (Cloudflare Pages → `erepaw`)

| Name | Use |
| --- | --- |
| `SERVER_EMAIL`, `SERVER_PASSWORD` | The server's own Firebase login. Its user ID is `isServer` in `firestore.rules`, which limits what it can do |
| `PAYSTACK_SECRET_KEY` | Online payment, live key |
| `PAYSTACK_TEST_SECRET_KEY` | Online payment, test key (optional) |
| `PAYOUT_KEY` | Turns on sending welfare payouts to mobile money (optional) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Photos of proof on welfare requests, stored privately. The photo field is hidden until all three are set |

## Two-step sign-in and lockdown

Both are enforced by the server and the rules, not only by the page. If an admin loses both their phone and recovery codes, delete the `tfa` field of their document in Firestore under `erepaw/main/logins`.

## Deploying

Cloudflare Pages publishes the `public` folder on every push to `main`. Functions in `functions/` go live with it. There is no build step on Cloudflare, so commit `public/firebase.js` after rebuilding it.

## Commands

```bash
npm install
npm run build    # after changing src/firebase.js
npm test         # rules and server tests, needs Java 21 or newer
```
