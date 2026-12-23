# MO-ARK Judging Platform

Judge sign-in + admin console for DCON (and other) judging events.

- **Judge domain:** https://judging.moarkkeyclub.org
- **Admin:** /admin (authenticates via the DCC Vault — webmaster = edit; governor / international-trustee / adult-* = read-only)
- **Worker:** moark-judging-api on Cloudflare
- **Data:** monorepo `data` branch under `judging/`

## Data safety
- Every judge write is mirrored into `judging/data/judges-backup/<id>.json`
- Every change appends to `judging/logs/audit.json`
- A nightly cron writes a full snapshot of all judges + events into `judging/data/snapshots/<yyyy-mm-dd>.json`
- Admin can download a complete JSON backup at any time via `GET /admin/backup`
