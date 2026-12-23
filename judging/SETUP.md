# Judging Platform — First-Time Deploy

Same pattern as CMP. ~20 min total.

## Step 1 — Push (will go with the next monorepo push)

```bash
cd ~/Key_Club/moarkkeyclub-monorepo
git push origin main
```

## Step 2 — Deploy the Worker

```bash
cd ~/Key_Club/moarkkeyclub-monorepo/judging
npx wrangler deploy
```

## Step 3 — Set secrets

```bash
cd ~/Key_Club/moarkkeyclub-monorepo/judging
npx wrangler secret put GITHUB_TOKEN   # same ghp_ token the other workers use
npx wrangler secret put JWT_SECRET     # from .generated-secrets.txt
```

Then wipe the secrets file:

```bash
rm ~/Key_Club/moarkkeyclub-monorepo/judging/.generated-secrets.txt
```

Quick test:

```bash
curl -s https://moark-judging-api.moarkkeyclubwebmaster.workers.dev/health
# {"status":"ok","service":"moark-judging-api"}
```

## Step 4 — Vercel project

1. vercel.com → Add New → Project → import `moarkkeyclub`
2. Root Directory → `judging`
3. Framework: Other, no build
4. Deploy
5. Rename to `moarkkeyclub-judging`
6. Settings → Git → Ignored Build Step → `git diff --quiet HEAD^ HEAD -- .`

## Step 5 — DNS + domain

GoDaddy → `moarkkeyclub.org` → DNS → Add:
- CNAME · Name: `judging` · Value: `cname.vercel-dns.com` · TTL: 1h

Vercel → `moarkkeyclub-judging` → Settings → Domains → add `judging.moarkkeyclub.org`.

## Smoke test

1. Open `https://judging.moarkkeyclub.org` → judge sign-in page
2. Click "Admin sign in →" in the bottom-right of the brand column
3. Sign in with your webmaster DCC credentials
4. Create an event ("DCON 2027 Oratorical" / Mar 7 2027)
5. Add a judge: username `jsmith`, name `John Smith`, password `48291`, confirmation ID `MARTY-KEY`, assign the event, timing `9:00-10:00 AM`
6. Open an incognito window → `judging.moarkkeyclub.org` → sign in as `jsmith` + `48291` → confirmation screen shows John + event + timing → enter `MARTY-KEY` → lands on dashboard
7. Back in admin → "Compile PDF" → downloads a PDF with John's info on page 1
8. "Download backup" → JSON snapshot of all judges + events

## Access roles

Who can sign in to `/admin`:
- **webmaster** — read + write (add/edit/delete judges + events + PDF compile)
- **governor, international-trustee, adult-treasurer, district-admin, adult-member, editor, treasurer, secretary** — read-only (see judges + events + compile PDF + download backup, but no editing)

## Data safety

- Every judge write is mirrored to `judging/data/judges-backup/<id>.json`
- Every change appends to `judging/logs/audit.json`
- A nightly cron (3am UTC) writes a full snapshot to `judging/data/snapshots/<yyyy-mm-dd>.json`
- Admin "Download backup" exports the full JSON any time
