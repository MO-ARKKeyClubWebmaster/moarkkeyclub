# CMP — First-Time Deploy

Rough total time: 30 minutes. Do these in order. Nothing goes live until Step 4.

Your generated secrets are in `cmp/.generated-secrets.txt`. That file is
`.gitignore`'d — don't commit it, and delete it after Step 2.

---

## Step 1 — Push the code to GitHub

```bash
cd ~/Key_Club/moarkkeyclub-monorepo
git add cmp/ .gitignore
git status            # verify .generated-secrets.txt is NOT staged
git commit -m "Add CMP (Club Management Portal)"
git push origin main
```

(Cowork's proxy blocks pushes, so do this from your Mac Terminal — same as every other CMP/DOP push.)

---

## Step 2 — Deploy the Worker (`moark-cmp-api`)

### Deploy

```bash
cd ~/Key_Club/moarkkeyclub-monorepo/cmp
npx wrangler deploy
```

First run creates the Worker. It'll ask you to log in — do so with the same Cloudflare account that hosts `moark-portal-api`. After, you should see something like:

```
Uploaded moark-cmp-api
Deployed moark-cmp-api triggers (… 1 ms)
  https://moark-cmp-api.moarkkeyclubwebmaster.workers.dev
```

Open that URL — should return `{"status":"ok","service":"moark-cmp-api"}`.

### Set the 4 secrets

```bash
cd ~/Key_Club/moarkkeyclub-monorepo/cmp
npx wrangler secret put GITHUB_TOKEN          # paste the same token moark-portal-api uses
npx wrangler secret put RESEND_API_KEY        # paste the same Resend key moark-portal-api uses
npx wrangler secret put JWT_SECRET            # paste from .generated-secrets.txt
npx wrangler secret put MAGIC_LINK_SECRET     # paste from .generated-secrets.txt
```

To pull the existing secrets from `moark-portal-api`: Cloudflare dashboard → Workers → `moark-portal-api` → Settings → Variables and Secrets. You can only *view* non-secret variables; secrets are write-only. If you don't remember them, click "Edit" on each, re-paste from your own records, and re-deploy that worker — then use the same values for CMP.

**Delete `.generated-secrets.txt` now:**

```bash
rm ~/Key_Club/moarkkeyclub-monorepo/cmp/.generated-secrets.txt
```

### Test the worker

```bash
curl -s https://moark-cmp-api.moarkkeyclubwebmaster.workers.dev/health
# {"status":"ok","service":"moark-cmp-api"}

curl -s https://moark-cmp-api.moarkkeyclubwebmaster.workers.dev/contests
# {"contests":[{"id":"single-service",...}]}
```

If either hangs or 500s: check `npx wrangler tail` for logs.

---

## Step 3 — Create the Vercel project

1. Vercel → **Add New → Project** → import the `moarkkeyclub` repo.
2. **Root Directory** → Edit → choose `cmp`.
3. **Framework Preset:** Other. Leave Build/Output empty.
4. **Deploy.** Open the `*.vercel.app` URL — you should see the CMP landing page.
5. Name the project `moarkkeyclub-cmp`.
6. In **Settings → Git → Ignored Build Step**, paste:

   ```bash
   git diff --quiet HEAD^ HEAD -- .
   ```

   (Runs from `cmp/`, so it only builds when `cmp/` changes.)

---

## Step 4 — Hook up the domain

### GoDaddy DNS

Add a CNAME record:

| Type  | Name  | Value                   | TTL   |
|-------|-------|-------------------------|-------|
| CNAME | `cmp` | `cname.vercel-dns.com`  | 1 hour |

(Same pattern as `dcc`.)

### Vercel

In the `moarkkeyclub-cmp` Vercel project → Settings → Domains → add `cmp.moarkkeyclub.org`. Wait for the cert to issue (usually under 60 seconds once DNS propagates).

**Smoke test:** go to https://cmp.moarkkeyclub.org/ — should show the landing page.

---

## Step 5 — First end-to-end test

Use a test email that isn't one of yours (so you can still sign up as the webmaster for real later).

1. **Sign up as an advisor.** `/signup` → enter name + email → check inbox for 6-digit code → verify → set password (10+ chars) → fill club info → land on dashboard.
2. **Add a president.** Dashboard → Club → Officers tab → Add officer (name, email, role=president). Use a second test inbox. Check the invite email. Click the link, set a password, land on dashboard as president.
3. **Create a project.** Projects → New → fill in title, date, hours → Create. You'll see a `cmp.moarkkeyclub.org/join?p=…&t=…` URL in a dashed gold box. Copy it.
4. **Open the join link in a private window.** Fill in name + email (a 3rd test inbox) → OTP → password → done. You should see the "You're in" screen.
5. **Back as advisor:** Hours page → the student's hours should be in "Verified" (auto-verified from the magic-link flow). Projects page → attendee count went from 0 to 1.
6. **Issue a certificate.** Certificates → pick the student → Issue → PDF downloads. Open it — should show their name, hours, and a MOA-26-000001 ID.
7. **Verify it publicly.** Open `https://cmp.moarkkeyclub.org/verify` in another window → paste the cert ID → should show "Authentic".

If all of that worked, CMP is live. Clean up the test accounts by removing their memberships from the club (Club page → Officers → Remove).

---

## Troubleshooting

- **Email never arrives:** `wrangler tail` shows `[email no-op]` — your `RESEND_API_KEY` isn't set. Re-check the secret. If it says `[resend fail] 403` — the Resend domain isn't verified. Fix in your Resend dashboard.
- **Wrangler can't push:** the wrangler login may have expired. `npx wrangler login` again.
- **GitHub 403 or 404 writes:** `GITHUB_TOKEN` doesn't have write access to the repo, or scope is too narrow. Token must be a fine-grained PAT with Contents: Read/Write on `moarkkeyclub`. Same token that moark-portal-api uses.
- **Magic link says "invalid or expired":** the link has expired (14 days after project date) or the advisor regenerated it. Create a new project, share the new link.
- **"Not authenticated" randomly:** JWT_SECRET changed between deploys. Don't change it after accounts exist — all sessions would be invalidated.

---

## Next up (future passes, not needed to launch)

- Push announcements from DOP → CMP (add a button to DOP's console)
- DOP editor sees CMP competition submissions in the main review flow
- Member self-signup (deliberately not built; magic-link covers it safely)
- Optional KV rate limiting (`wrangler kv:namespace create cmp-rate` and uncomment the `kv_namespaces` block in `wrangler.toml`)
