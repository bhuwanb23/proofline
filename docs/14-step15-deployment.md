# Step 15 — Deployment to Firebase Hosting

**Status: prepared and verified as far as the sandbox allows. Not deployed —
no credentials, and deployment is not reversible by me.**

---

## What was wrong before this step

`firebase.json` had **no `functions` block**. `firebase deploy` would have
reported success while silently skipping all three Cloud Functions. The app
would then have shipped without `generateExport` (survivable — the local
fallback covers it) and without `onAllClaimsClassified` (not survivable: the
handoff status would never advance to `classified`, and the export button
would never unlock).

Fixed, and verified end to end:

```json
"functions": [{
  "source": "functions",
  "codebase": "default",
  "runtime": "nodejs22",
  "predeploy": ["pnpm --dir \"$RESOURCE_DIR\" run build"]
}]
```

Verification actually run here:

```
pnpm --dir functions run build   → tsc, clean
functions/lib/index.js           → created
node -e "import('./lib/index.js')"
  exports: generateExport, onAllClaimsClassified, onHandoffCreated
  all three: callable ✓
```

Deploy order in `firebase.json` is `firestore → functions → hosting`, so a
failing function stops the deploy **before** the site is updated. A half-deploy
that updates the site and leaves functions broken is the worst outcome; this
ordering prevents it.

---

## Pre-deployment gate

Run from the repo root. Every line must pass.

```bash
pnpm install
pnpm lint                  # biome check .   → "No fixes applied"
pnpm typecheck             # 6/6 packages
pnpm test                  # 158 unit tests
pnpm test:e2e              # 16 demo-scenario assertions (174 total)
pnpm --filter @proofline/web build
pnpm --dir functions run build
```

Expected build output:

```
dist/index.html                     0.87 kB
dist/assets/index-*.css            33.81 kB │ gzip: 6.41 kB
dist/assets/index-*.js            181.64 kB │ gzip: 53.83 kB
dist/assets/react-*.js            367.55 kB │ gzip: 120.38 kB
dist/assets/firebase-*.js         847.26 kB │ gzip: 207.05 kB
functions/lib/index.js              8.4 kB
```

**If CSS is smaller than ~30 kB, Tailwind did not run.** This exact failure
shipped once (docs/12). A bare `index.html` with a 0.4 kB stylesheet means the
app renders unstyled.

---

## Environment: the two files that must be right

`.env.example` is committed; `.env.local` is gitignored and must be created.

```bash
cp .env.example .env.local
```

### Build-time (Vite, `VITE_*`) — baked into the bundle

```
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_STORAGE_BUCKET
VITE_FIREBASE_MESSAGING_SENDER_ID
VITE_FIREBASE_APP_ID
VITE_APPCHECK_RECAPTCHA_SITE_KEY   ← required for the hosted build
VITE_APPCHECK_DEBUG_TOKEN          ← MUST be empty for the hosted build
```

> **The single most likely deploy-day failure.** A debug token is per-browser.
> An unregistered one is rejected, so shipping it to a public URL makes the demo
> 401 for every judge. Leave `VITE_APPCHECK_DEBUG_TOKEN` empty for the hosted
> build and register the reCAPTCHA v3 site key in the Firebase console. Localhost
> may use the debug token; the hosted URL may not.

### Functions

The functions read no custom env vars — they use the Firestore Admin SDK's
ambient credentials.

---

## Deploy

```bash
firebase login
firebase use proofline-hackathon      # from .firebaserc

# Whole thing, in the safe order
firebase deploy

# Or individually, if one part fails
firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only remoteconfig
firebase deploy --only functions
firebase deploy --only hosting
```

**Blaze is required for `--only functions`.** On Spark, that command fails and
the rest still deploys — the app is fully functional without Cloud Functions,
just with the export generated client-side instead of countersigned.

### Remote Config

`firebase/remoteconfig.template.json` must be published before the first run, or
the app falls back to compiled defaults (which happen to be identical — a test
enforces that). Publish it once:

```bash
firebase deploy --only remoteconfig
```

---

## Post-deployment verification

```
□ Open the Hosting URL in a fresh Chrome profile
□ Auth screen appears for logged-out users (not a blank page)
□ Sign in with Google completes
□ /diagnostics shows all green except expected warnings
□ Complete the full flow on the LIVE URL, not localhost
□ DevTools → Network → filter "wasm" → Content-Type: application/wasm
   (only relevant once the Rust build is wired; the TS parser needs no header)
□ No mixed-content warnings (everything HTTPS)
□ Firebase console → Functions → all three listed
□ Firebase console → Hosting → status "Live"
□ App Check → no rejections in the metrics graph
□ Load the URL from a phone on mobile data — proves it is public
```

### The App Check check

In the Firebase console under **App Check → APIs**, AI Logic and Firestore should
show verified requests. If they show "unverified", the reCAPTCHA key is missing
or the domain is not allowlisted under **App Check → Apps → reCAPTCHA → Manage
allowed domains**. Add the Hosting domain (`*.web.app` and `*.firebaseapp.com`).

---

## Rollback

```bash
firebase hosting:rollback          # reverts to the previous release
firebase deploy --only firestore:rules  # from a known-good commit
```

Roll back hosting first if the site is broken; the rules are independent and
rarely need reverting.

---

## What is not verified here

No deploy has been run. No credentials exist in this environment, and a deploy
writes to a live Google project — not something to do on someone's behalf.

Everything *upstream* of the deploy is verified: the build succeeds, the
functions compile, all three export, the ordering is safe, and the rules are
syntactically valid and match both write paths.
