# Phase 0 Runbook — the parts that need your machine

Everything the sandbox could do is done and verified (`docs/05-phase0-execution.md`). These are the
five steps that need a Google account, a desktop Chrome, and root on your own machine.

**Do §5 first if you only have ten minutes.** It is the single highest-risk item in the project and
the only one that cannot be recovered later in the weekend.

---

## §0 — Get the repo green locally (5 min)

```bash
git init && git add -A && git commit -m "Phase 0: foundation"
corepack enable            # provides pnpm
pnpm install
pnpm lint && pnpm typecheck && pnpm build
pnpm dev                   # → http://localhost:5173
```

You should see the Proofline shell with the five-stage routing ledger.

Then push to GitHub and **confirm the license is visible in the About panel**:

> Repo → ⚙️ next to "About" → License → should read **Apache-2.0**

If it says "Unknown" or is blank, GitHub could not detect the file. Check that `LICENSE` is at the
**root** and starts with `Apache License`. This is a pass/fail submission requirement.

---

## §5 — Verify on-device works (DO THIS FIRST) · 10 min

This determines whether the product's central claim can be demonstrated at all.

1. Update Chrome to **139 or newer**: `chrome://settings/help`
2. Open `chrome://flags`, search **"Gemma 4 for Built-in AI"**, set **Enabled**, restart Chrome.
   (Not `prompt-api-for-gemini-nano-multimodal-input` — that is the older flag name and several
   tutorials still show it. It does nothing on current builds.)
3. Open DevTools → Console on `http://localhost:5173` and run:

```js
await LanguageModel.availability()
```

| Result | Meaning | Action |
|---|---|---|
| `"available"` | Ready | ✅ proceed |
| `"downloading"` | In progress | wait, re-check |
| `"downloadable"` | Not downloaded yet | `await LanguageModel.create()` and let it finish — this can be hundreds of MB |
| `undefined` / throws | Prompt API unavailable | flag wrong, Chrome too old, or unsupported device — **resolve before Phase 1** |

4. **Record a 20-second screen capture** of `availability()` returning `available`. Keep it. It is
   insurance if the demo machine misbehaves on recording day.

> If this cannot be made to work, the honest fallback is to build the cloud path only and **change
> the pitch** — do not claim an on-device tier you cannot show. Tell me and I will rework
> `docs/03-hybrid-routing.md` around a cloud-only variant.

---

## §1 — Firebase project (15 min)

1. <https://console.firebase.google.com> → **Create project** → name `proofline-hackathon`.
2. Enable Analytics: **yes** (free, and useful later).
3. Enable each product:

| Product | Where | Configuration |
|---|---|---|
| **Firestore** | Build → Firestore Database | Create → **Production mode** → region `us-central1` |
| **Authentication** | Build → Authentication | Get started → Sign-in method → **Google** → Enable → set support email |
| **Remote Config** | Build → Remote Config | Get started (parameters deployed in §3) |
| **Hosting** | Build → Hosting | Get started (do not deploy yet) |
| **App Check** | Build → App Check | Apps → your web app → **reCAPTCHA v3** (see §2) |
| **AI Logic** | AI Services → AI Logic | Get started → **Gemini Developer API** → follow the workflow |

The AI Logic workflow auto-enforces App Check. That is expected and is what §2 handles.

---

## §2 — App Check: both providers (10 min)

You need **two**, because localhost and the hosted demo have different trust models.

### reCAPTCHA v3 (for the hosted build — this is what judges hit)

1. <https://www.google.com/recaptcha/admin/create>
2. Label `proofline`, type **v3**, domains: `localhost` **and** `proofline-hackathon.web.app`
   (add `firebaseapp.com` too if you use that domain)
3. Copy the **site key** → `VITE_APPCHECK_RECAPTCHA_SITE_KEY` in `.env.local`
4. Firebase console → App Check → Apps → register web app with that site key + secret

### Debug token (for localhost only)

1. Run the app locally with `VITE_APPCHECK_DEBUG_TOKEN` **empty**; the SDK prints a token to console
2. Copy it into `VITE_APPCHECK_DEBUG_TOKEN` in `.env.local`
3. Firebase console → App Check → Apps → ⋮ → **Manage debug tokens** → add it

> **Do not** put the debug token in the hosted build. It is per-browser; it will 401 for every
> visitor who is not you. `planAppCheck()` in `packages/firebase-layer` already routes by hostname —
> just leave the variable empty in CI, which `deploy.yml` does.

---

## §3 — Deploy rules, indexes, Remote Config (10 min)

```bash
npm install -g firebase-tools
firebase login
firebase use --add            # pick proofline-hackathon, alias "default"

firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only remoteconfig
```

Verify in the console:

- **Firestore → Rules**: the owner-scoped rules are live
- **Firestore → Indexes**: 2 composite indexes show as *Building* then *Enabled*
- **Remote Config**: all 6 parameters present and **Published** (parameters do not exist until
  published; an unpublished config silently returns defaults and looks like a code bug)

---

## §4 — Rust / WASM toolchain (20 min)

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
rustup update stable
rustup target add wasm32-unknown-unknown

curl https://rustwasm.github.io/wasm-pack/installer/init.sh -sSf | sh

# wasm-opt (optional, size only)
#   macOS:  brew install binaryen
#   Linux:  sudo apt-get install binaryen

rustup show            # stable + wasm32-unknown-unknown listed
wasm-pack --version
```

Build and test the crate:

```bash
cd packages/evidence-parser
cargo test             # runs the native unit tests — must pass
wasm-pack build --target web --out-dir pkg --release
ls -lh pkg/*.wasm      # expect well under 100 kB for the stub
```

**Then, and only then**, enable the Vite alias — there is a commented block in
`apps/web/vite.config.ts` showing exactly what to add. Verify in the browser console:

```js
const m = await import("/@fs" + "/absolute/path/to/packages/evidence-parser/pkg/proofline_evidence_parser.js");
await m.default();
m.version();          // → "0.1.0"
m.probe_pipeline("diff --git a/x b/x\n");
```

Expected: `{ok: true, bytes_received: 22, file_headers_seen: 1, ...}` and **zero network requests**
in the Network tab after the initial `.wasm` load. That zero is the proof the parser runs locally.

> If `wasm-pack` fights you for more than 45 minutes, **stop**. The TypeScript parser is the
> reference implementation and the submission does not depend on Rust. Note it in the README and
> move to Phase 1.

---

## §6 — Close the gate

Run this and paste the result back to me:

```bash
pnpm lint && pnpm typecheck && pnpm build && echo "GREEN"
firebase deploy --only hosting        # then open the URL in an INCOGNITO window
```

The incognito test matters: it has no debug token, so it exercises the reCAPTCHA path a judge
would hit. If that window works, the hosted demo is safe.

Then update `docs/05-phase0-execution.md`'s gate table and we start Phase 1.

---

## Definition of done

- [ ] Repo public, **Apache-2.0** visible in the About panel
- [ ] `pnpm lint && pnpm typecheck && pnpm build` green locally
- [ ] Firebase: six products on, rules + indexes + Remote Config deployed
- [ ] reCAPTCHA site key registered for `localhost` **and** the hosted domain
- [ ] Hosted URL loads in an **incognito** window
- [ ] `LanguageModel.availability()` returns `available` — with a screen recording of it
- [ ] Rust: `cargo test` passes, `wasm-pack build` produces a sub-100 kB `.wasm` (or explicitly
      deferred with a note)
- [ ] Vite alias enabled **only after** `pkg/` exists
