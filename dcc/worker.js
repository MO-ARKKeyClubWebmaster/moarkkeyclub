/**
 * MO-ARK District Portal - Cloudflare Worker
 *
 * Includes:
 *   • The PDF-download fix (servePDF via the GitHub "raw" media type).
 *   • EMAIL NOTIFICATIONS (Resend): sent on new submissions, returns, approvals,
 *     and editor->webmaster handoffs, plus automatic deadline reminders on a
 *     daily schedule. Email is a NO-OP until the RESEND_API_KEY secret is set.
 *   • BOARD MEETINGS + REIMBURSEMENTS: attendance, digital reimbursement forms,
 *     the treasurer -> adult-treasurer approval chain, and reimbursement emails.
 *   • MILEAGE DISTANCE: /distance proxies Google Routes API (keeps the key on
 *     the server). NO-OP that returns {miles:null} until GOOGLE_MAPS_API_KEY set.
 *
 * ── EMAIL SETUP (one time, ~10 min) ──────────────────────────────────────
 *   1. Create a free account at resend.com and add the domain moarkkeyclub.org;
 *      add the DNS records it shows you (in Cloudflare DNS) and wait for "Verified".
 *   2. In Resend, create an API key (copy it).
 *   3. Cloudflare dashboard → this Worker → Settings → Variables and Secrets →
 *      add a SECRET named  RESEND_API_KEY  with that key. Save.
 *   4. (Reminders) Cloudflare dashboard → this Worker → Settings → Triggers →
 *      Cron Triggers → Add:  0 14 * * *
 *   5. Deploy this file. Done.
 *
 * ── MILEAGE SETUP (one time, ~10 min) ────────────────────────────────────
 *   1. In Google Cloud Console, create a project and enable the "Routes API".
 *   2. Create an API key. Restrict it to the Routes API (recommended).
 *   3. Cloudflare dashboard → this Worker → Settings → Variables and Secrets →
 *      add a SECRET named  GOOGLE_MAPS_API_KEY  with that key. Save + deploy.
 *   Until then, the form still works - officers just type the miles by hand.
 *
 *   Recipient addresses are in the CONFIG block below - edit if any are wrong.
 */

const GITHUB_USER    = 'MO-ARKKeyClubWebmaster';
const GITHUB_REPO    = 'moarkkeyclub';
const GITHUB_BRANCH  = 'data';   // data lives on a separate branch so Worker commits never trigger Vercel
const DATA_PATH      = 'dcc/submissions';
const AUDIT_LOG_PATH = 'dcc/logs/audit.json';
const DCM_PATH       = 'dcc/data/dcms.json';
const MRF_PATH       = 'dcc/data/mrfs.json';
const COMMITTEE_PATH = 'dcc/data/committee-reports.json';
const DCM_PDF_PATH   = 'dcc/dcm-reports';
const COMMITTEE_PDF_PATH = 'dcc/committee-pdfs';
const IG_POSTS_PATH  = 'dcc/data/ig-posts.json';
const IG_ART_PATH    = 'dcc/ig-art';
// ── PER-FILE STORAGE (safety: a manual GitHub upload can no longer wipe
//    every record with one stale aggregate file. Each board meeting and
//    reimbursement gets its own <id>.json inside the folders below —
//    the same pattern the newsletter submissions/ folder uses.
//    The legacy aggregate files stay readable for a one-time backfill,
//    but are never written to again.) ─────────────────────────────────
const BOARD_MEETINGS_DIR         = 'dcc/data/board-meetings';
const REIMBURSEMENTS_DIR         = 'dcc/data/reimbursements';
const REIMBURSEMENTS_BACKUP_DIR  = 'dcc/data/reimbursements-backup';   // write-through mirror (data-loss safety)
const REIMB_PDF_PATH             = 'dcc/reimbursement-pdfs';
const REIMB_PDF_BACKUP_PATH      = 'dcc/reimbursement-pdfs-backup';
const BOARD_MEETINGS_PATH_LEGACY = 'dcc/data/board-meetings.json';
const REIMBURSEMENTS_PATH_LEGACY = 'dcc/data/reimbursements.json';
// ── BOARD ROSTER (master list of everyone: names, titles, emails, photos) ──
const ROSTER_PATH    = 'dcc/data/roster.json';
const ROSTER_IMG_DIR = 'dcc/data/roster-images';

// ══════════ VAULT (Account Vault + Secrets) ══════════════════════════════
// Officer login credentials + the Vault app's data. Stored on the private
// `data` branch and served ONLY through token-gated /vault/* endpoints — the
// passwords are NEVER shipped to the browser (unlike the old auth.js).
const VAULT_ACCOUNTS_PATH = 'dcc/data/vault-accounts.json';
const VAULT_SECRETS_PATH  = 'dcc/data/vault-secrets.json';
// Only these roles may log into the Vault or hit any /vault/* endpoint.
const VAULT_ROLES = ['webmaster', 'governor', 'district-admin'];
// Where birthday alerts are emailed (the webmaster).
const WEBMASTER_ALERT_EMAIL = 'webmaster@moarkkeyclub.org';
const MONTHS_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// Fallback login table — used ONLY until the webmaster first saves the Vault
// (which writes vault-accounts.json). `key` = the stable roster/audit identity
// (session.email); `dccUsername`/`dccPassword` = the editable login pair.
const DEFAULT_ACCOUNTS = [
  {
    "id": "acct-moarkkcltg1-gmail-com",
    "key": "moarkkcltg1@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 1,
    "name": "Savannah Scruggs",
    "position": "Division 1 LTG",
    "email": "moarkkcltg1@gmail.com",
    "alias": "ltg.01@moarkkeyclub.org",
    "password": "moarkkc123",
    "platform": "Gmail/Google",
    "birthday": "06/10",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg1@gmail.com",
    "dccPassword": "ServeFirst_Div1",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg002-gmail-com",
    "key": "moarkkcltg002@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 2,
    "name": "Pritam Avuthu",
    "position": "Division 2 LTG",
    "email": "moarkkcltg002@gmail.com",
    "alias": "ltg.02@moarkkeyclub.org",
    "password": "Keyclub123",
    "platform": "Gmail/Google",
    "birthday": "7/17",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg002@gmail.com",
    "dccPassword": "OneFamily_Div2",
    "altLogins": []
  },
  {
    "id": "acct-moarkkeyclubltg3-gmail-com",
    "key": "moarkkeyclubltg3@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 3,
    "name": "Mary Ann Gingerich",
    "position": "Division 3 LTG",
    "email": "moarkkeyclubltg3@gmail.com",
    "alias": "ltg.03@moarkkeyclub.org",
    "password": "KeyClub003",
    "platform": "Gmail/Google",
    "birthday": "05/19",
    "needsUpdate": false,
    "dccUsername": "moarkkeyclubltg3@gmail.com",
    "dccPassword": "BuildBetter_Div3",
    "altLogins": []
  },
  {
    "id": "acct-moarkeyclubltg04-gmail-com",
    "key": "moarkeyclubltg04@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 4,
    "name": "Bethany Liao",
    "position": "Division 4 LTG",
    "email": "moarkeyclubltg04@gmail.com",
    "alias": "ltg.04@moarkkeyclub.org",
    "password": "KeyClub1234",
    "platform": "Gmail/Google",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "moarkeyclubltg04@gmail.com",
    "dccPassword": "GuidingLight_Div4",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg05-gmail-com",
    "key": "moarkkcltg05@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 5,
    "name": "Makenlei Shafferkoetter",
    "position": "Division 5 LTG",
    "email": "moarkkcltg5@gmail.com",
    "alias": "",
    "password": "",
    "platform": "Gmail/Google",
    "birthday": "08/27",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg05@gmail.com",
    "dccPassword": "RiseAndServe5",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg6-gmail-com",
    "key": "moarkkcltg6@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 6,
    "name": "Ava Long",
    "position": "Division 6 LTG",
    "email": "moarkkcltg6@gmail.com",
    "alias": "moarkkcltg6@gmail.com",
    "password": "LTG6keyclub",
    "platform": "Gmail/Google",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg6@gmail.com",
    "dccPassword": "SixStrong_KC6",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg007-gmail-com",
    "key": "moarkkcltg007@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 7,
    "name": "",
    "position": "Division 7 LTG",
    "email": "moarkkcltg007@gmail.com",
    "alias": "ltg.07@moarkkeyclub.org",
    "password": "bandii2010",
    "platform": "Gmail/Google",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg007@gmail.com",
    "dccPassword": "CareActLead_7",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg08-gmail-com",
    "key": "moarkkcltg08@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 8,
    "name": "Andy Santizo",
    "position": "Division 8 LTG",
    "email": "moarkkcltg08@gmail.com",
    "alias": "ltg.08@moarkkeyclub.org",
    "password": "00F_advc11",
    "platform": "Gmail/Google",
    "birthday": "07/18",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg08@gmail.com",
    "dccPassword": "Div8_ServiceAboveAll",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg9-gmail-com",
    "key": "moarkkcltg9@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 9,
    "name": "Amara Miles",
    "position": "Division 9 LTG",
    "email": "moarkkcltg9@gmail.com",
    "alias": "ltg.09@moarkkeyclub.org",
    "password": "KeyClub1234",
    "platform": "Gmail/Google",
    "birthday": "03/17",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg9@gmail.com",
    "dccPassword": "NineForService",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcltg010-gmail-com",
    "key": "moarkkcltg010@gmail.com",
    "username": null,
    "role": "ltg",
    "division": 10,
    "name": "Tanvi Narendhrula",
    "position": "Division 10 LTG",
    "email": "moarkkcltg010@gmail.com",
    "alias": "",
    "password": "",
    "platform": "Gmail/Google",
    "birthday": "01/15",
    "needsUpdate": false,
    "dccUsername": "moarkkcltg010@gmail.com",
    "dccPassword": "Div10_MakeADiff",
    "altLogins": []
  },
  {
    "id": "acct-moarkkeyclubgovernor-gmail-com",
    "key": "moarkkeyclubgovernor@gmail.com",
    "username": null,
    "role": "governor",
    "division": null,
    "name": "Dakota",
    "position": "District Governor",
    "email": "moarkkeyclubgovernor@gmail.com",
    "alias": "governor@moarkkeyclub.org",
    "password": "KeyClub1234",
    "platform": "Gmail/Google",
    "birthday": "05/09",
    "needsUpdate": false,
    "dccUsername": "moarkkeyclubgovernor@gmail.com",
    "dccPassword": "govpass1",
    "altLogins": []
  },
  {
    "id": "acct-momoarkkctreasurer-gmail-com",
    "key": "momoarkkctreasurer@gmail.com",
    "username": null,
    "role": "treasurer",
    "division": null,
    "name": "Abraham",
    "position": "District Treasurer",
    "email": "momoarkkctreasurer@gmail.com",
    "alias": "treasurer@moarkkeyclub.org",
    "password": "KeyClub1234",
    "platform": "Gmail/Google",
    "birthday": "03/27",
    "needsUpdate": false,
    "dccUsername": "momoarkkctreasurer@gmail.com",
    "dccPassword": "trspass1",
    "altLogins": []
  },
  {
    "id": "acct-moarkkcsecretary-gmail-com",
    "key": "moarkkcsecretary@gmail.com",
    "username": null,
    "role": "secretary",
    "division": null,
    "name": "Omar Vargas Garcia",
    "position": "District Secretary",
    "email": "moarkkcsecretary@gmail.com",
    "alias": "secretary@moarkkeyclub.org",
    "password": "Moarkkcsecretary36",
    "platform": "Gmail/Google",
    "birthday": "07/28",
    "needsUpdate": false,
    "dccUsername": "moarkkcsecretary@gmail.com",
    "dccPassword": "secpass1",
    "altLogins": []
  },
  {
    "id": "acct-moarkkeyclubwebmaster-gmail-com",
    "key": "moarkkeyclubwebmaster@gmail.com",
    "username": null,
    "role": "webmaster",
    "division": null,
    "name": "Rahul",
    "position": "Webmaster",
    "email": "moarkkeyclubwebmaster@gmail.com",
    "alias": "webmaster@moarkkeyclub.org",
    "password": "",
    "platform": "Gmail/Google",
    "birthday": "12/02",
    "needsUpdate": false,
    "dccUsername": "moarkkeyclubwebmaster@gmail.com",
    "dccPassword": "webpass1",
    "altLogins": []
  },
  {
    "id": "acct-moarkkceditor1-gmail-com",
    "key": "moarkkceditor1@gmail.com",
    "username": null,
    "role": "editor",
    "division": null,
    "name": "Nandu",
    "position": "District Editor",
    "email": "moarkkceditor1@gmail.com",
    "alias": "editor@moarkkeyclub.org",
    "password": "KeyClub19!",
    "platform": "Gmail/Google",
    "birthday": "01/09",
    "needsUpdate": false,
    "dccUsername": "moarkkceditor1@gmail.com",
    "dccPassword": "edtpass1",
    "altLogins": []
  },
  {
    "id": "acct-districtadmin",
    "key": "districtadmin",
    "username": "DISTRICTADMIN",
    "role": "district-admin",
    "division": null,
    "name": "Cheryl Anderson",
    "position": "District Administrator",
    "email": "",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "DISTRICTADMIN",
    "dccPassword": "Caring-Compass-6274",
    "altLogins": []
  },
  {
    "id": "acct-james-sturch-southsideschools-org",
    "key": "james.sturch@southsideschools.org",
    "username": "ADULTTREASURER",
    "role": "adult-treasurer",
    "division": null,
    "name": "James Sturch",
    "position": "Adult Treasurer",
    "email": "james.sturch@southsideschools.org",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "ADULTTREASURER",
    "dccPassword": "Service-Anchor-8351",
    "altLogins": [
      "james.sturch@southsideschools.org"
    ]
  },
  {
    "id": "acct-mirandayoung",
    "key": "mirandayoung",
    "username": "MIRANDAYOUNG",
    "role": "adult-member",
    "division": null,
    "name": "Miranda Young",
    "position": "Adult Board Member",
    "email": "",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "MIRANDAYOUNG",
    "dccPassword": "1485",
    "altLogins": []
  },
  {
    "id": "acct-carlaobrien",
    "key": "carlaobrien",
    "username": "CARLAOBRIEN",
    "role": "adult-member",
    "division": null,
    "name": "Carla O'Brien",
    "position": "Adult Board Member",
    "email": "",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "CARLAOBRIEN",
    "dccPassword": "8151",
    "altLogins": []
  },
  {
    "id": "acct-hollyhoffman",
    "key": "hollyhoffman",
    "username": "HOLLYHOFFMAN",
    "role": "adult-member",
    "division": null,
    "name": "Holly Hoffman",
    "position": "Adult Board Member",
    "email": "",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "HOLLYHOFFMAN",
    "dccPassword": "7146",
    "altLogins": []
  },
  {
    "id": "acct-carter-stephanie-trojans-k12-mo-us",
    "key": "carter-stephanie@trojans.k12.mo.us",
    "username": "STEPHCARTER",
    "role": "adult-member",
    "division": null,
    "name": "Stephanie Carter",
    "position": "Adult Board Member",
    "email": "carter-stephanie@trojans.k12.mo.us",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "STEPHCARTER",
    "dccPassword": "1741",
    "altLogins": [
      "carter-stephanie@trojans.k12.mo.us"
    ]
  },
  {
    "id": "acct-clintbacon",
    "key": "clintbacon",
    "username": "CLINTBACON",
    "role": "international-trustee",
    "division": null,
    "name": "Clint Bacon",
    "position": "International Trustee",
    "email": "",
    "alias": "",
    "password": "",
    "platform": "",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "CLINTBACON",
    "dccPassword": "Trustee-Beacon-4722",
    "altLogins": []
  },
  {
    "id": "cred-gmail-google-1",
    "key": "cred-gmail-google-1",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkkeyclubwebmaster@gmail.com",
    "alias": "",
    "password": "@webmaster26",
    "platform": "Gmail/Google",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-instagram-2",
    "key": "cred-instagram-2",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkdistrict",
    "alias": "",
    "password": "moarkwebmaster25",
    "platform": "Instagram",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-tiktok-3",
    "key": "cred-tiktok-3",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkkeyclub",
    "alias": "",
    "password": "KeyClubi$dabest0134",
    "platform": "TikTok",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-linktree-4",
    "key": "cred-linktree-4",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkdistrictkcl",
    "alias": "",
    "password": "moarkwebmaster23",
    "platform": "Linktree",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-x-5",
    "key": "cred-x-5",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "@MOARK_KeyClub",
    "alias": "",
    "password": "moarkwebmaster25",
    "platform": "X",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-wix-6",
    "key": "cred-wix-6",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkkeyclubwebmaster@gmail.com",
    "alias": "",
    "password": "moarkwebmaster",
    "platform": "Wix",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-facebook-7",
    "key": "cred-facebook-7",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkkeyclubwebmaster@gmail.com",
    "alias": "",
    "password": "moarkwebmaster25",
    "platform": "Facebook",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-youtube-8",
    "key": "cred-youtube-8",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "@MO-ARKKeyClub",
    "alias": "",
    "password": "",
    "platform": "YouTube",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  },
  {
    "id": "cred-yapp-9",
    "key": "cred-yapp-9",
    "username": null,
    "role": "",
    "division": null,
    "name": "",
    "position": "",
    "email": "moarkkeyclubwebmaster@gmail.com",
    "alias": "",
    "password": "moarkwebmaster24",
    "platform": "Yapp",
    "birthday": "",
    "needsUpdate": false,
    "dccUsername": "",
    "dccPassword": "",
    "altLogins": []
  }
];


/* ── EMAIL CONFIG ─────────────────────────────────────────────────────────
 * FROM must be on the domain you verify in Resend. */
const PORTAL_URL  = 'https://dcc.moarkkeyclub.org';
const EMAIL_FROM  = 'MO-ARK Key Club Portal <portal@moarkkeyclub.org>';
const EMAIL_REPLY = 'webmaster@moarkkeyclub.org';

// Reimbursement approval-chain recipients (exact addresses requested).
const TREASURER_EMAIL       = 'momoarkkctreasurer@gmail.com';       // board treasurer (Abraham)
const ADULT_TREASURER_EMAIL = 'james.sturch@southsideschools.org';  // adult treasurer (James Sturch)

const OFFICER_EMAILS = {
  governor:  'governor@moarkkeyclub.org',
  secretary: 'secretary@moarkkeyclub.org',
  treasurer: 'treasurer@moarkkeyclub.org',
  webmaster: 'webmaster@moarkkeyclub.org',
  editor:    'editor@moarkkeyclub.org',
};
const LTG_EMAILS = {
  1: 'ltg.01@moarkkeyclub.org', 2: 'ltg.02@moarkkeyclub.org', 3: 'ltg.03@moarkkeyclub.org',
  4: null /* vacant */,          5: 'ltg.05@moarkkeyclub.org', 6: 'ltg.06@moarkkeyclub.org',
  7: null /* vacant */,          8: 'ltg.08@moarkkeyclub.org', 9: 'ltg.09@moarkkeyclub.org',
  10: 'ltg.10@moarkkeyclub.org',
};

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: CORS });

    const url    = new URL(request.url);
    const path   = url.pathname;
    const method = request.method;
    const ip     = request.headers.get('CF-Connecting-IP') ||
                   request.headers.get('X-Forwarded-For') ||
                   'unknown';
    const wait = p => { try { ctx && ctx.waitUntil(p); } catch (_) { /* ignore */ } };

    try {
      if (path.startsWith('/pdf/') && method === 'GET')
        return await servePDF(`${DATA_PATH}/${path.split('/')[2]}.pdf`, env);
      if (path.startsWith('/dcm-pdf/') && method === 'GET')
        return await servePDF(`${DCM_PDF_PATH}/${path.split('/')[2]}.pdf`, env);
      if (path.startsWith('/committee-pdf/') && method === 'GET')
        return await servePDF(`${COMMITTEE_PDF_PATH}/${path.split('/')[2]}.pdf`, env);
      if (path.startsWith('/reimb-pdf/') && method === 'GET')
        return await servePDF(`${REIMB_PDF_PATH}/${path.split('/')[2]}.pdf`, env);
      if (path.startsWith('/ig-art/') && method === 'GET')
        return await serveIGArt(path.split('/')[2], env);

      if (path === '/log' && method === 'POST') {
        const body = await request.json();
        await writeLog({ ...body, ip }, env);
        return json({ ok: true });
      }
      if (path === '/logs' && method === 'GET') return await getLogs(env);

      // ── BOARD ROSTER (master list) ──────────────────────────────────────
      if (path === '/roster' && method === 'GET') {
        const { content } = await ghReadJSON(ROSTER_PATH, env);
        return json(content || { members: [], groupImage: null, martyImage: null });
      }
      if (path === '/roster' && method === 'PUT') {
        const body = await request.json();
        const { sha } = await ghReadJSON(ROSTER_PATH, env);
        body.updatedAt = new Date().toISOString();
        await ghWriteJSON(ROSTER_PATH, body, sha, `Roster updated${body._actorName ? ' by ' + body._actorName : ''}`, env);
        wait(writeLog({ actor: body._actor || 'unknown', actorName: body._actorName || 'Unknown',
          actorRole: body._actorRole || 'webmaster', action: 'ROSTER_UPDATED', detail: 'Board Members list updated', ip }, env));
        return json({ ok: true });
      }
      if (path === '/roster-image' && method === 'POST') {
        const body = await request.json();
        const id = String(body.id || '').replace(/[^a-z0-9_-]/gi, '');
        if (!id || !body.dataURL) return json({ error: 'id and dataURL required' }, 400);
        const mt = (body.dataURL.match(/^data:image\/([a-z0-9+]+)/i) || [null, 'png'])[1].toLowerCase();
        const ext = (mt === 'jpeg' || mt === 'jpg') ? 'jpg' : (mt === 'png' ? 'png' : mt === 'webp' ? 'webp' : mt === 'gif' ? 'gif' : 'png');
        const file = `${id}.${ext}`;
        const filePath = `${ROSTER_IMG_DIR}/${file}`;
        const existing = await ghFetch(filePath, 'GET', null, env);
        await ghWritePDF(filePath, body.dataURL, existing && existing.sha, `Roster image: ${file}`, env);
        return json({ ok: true, file });
      }
      if (path.startsWith('/roster-img/') && method === 'GET') {
        const file = (path.split('/')[2] || '').replace(/[^a-z0-9._-]/gi, '');
        return await serveImage(`${ROSTER_IMG_DIR}/${file}`, env);
      }

      // ── MILEAGE DISTANCE (Google Routes API proxy) ──────────────────────
      if (path === '/distance' && method === 'POST') {
        const { from, to } = await request.json();
        return await computeDistance(from, to, env);
      }

      // ── BOARD MEETINGS ──────────────────────────────────────────────────
      if (path === '/board-meetings' && method === 'GET')  return await listBoardMeetings(env);
      if (path === '/board-meetings' && method === 'POST') {
        const body = await request.json();
        const rec  = await createBoardMeeting(body, env);
        await writeLog({ actor: body._actor || 'unknown', actorName: body._actorName || 'Unknown',
          actorRole: body._actorRole || 'webmaster', action: 'BOARD_MEETING_CREATED',
          detail: `Board meeting ${fmtDay(rec.date)}${rec.label ? ' - ' + rec.label : ''}`, ip }, env);
        return json(rec, 201);
      }
      if (path.startsWith('/board-meetings/') && method === 'GET')
        return await getBoardMeeting(path.split('/')[2], env);
      if (path.startsWith('/board-meetings/') && method === 'PATCH') {
        const id = path.split('/')[2];
        const updated = await updateBoardMeeting(id, await request.json(), env);
        if (updated && updated.error) return json(updated, 404);
        return json(updated);
      }
      if (path.startsWith('/board-meetings/') && method === 'DELETE') {
        const id = path.split('/')[2];
        const out = await deleteBoardMeeting(id, env);
        await writeLog({ actor: 'unknown', actorName: 'Unknown', actorRole: 'webmaster',
          action: 'BOARD_MEETING_DELETED', detail: `Deleted board meeting ${id}`, ip }, env);
        return json(out);
      }

      // ── REIMBURSEMENTS ──────────────────────────────────────────────────
      // Officer self-service: ONLY the caller's own records, token-scoped.
      // This is what every signed-in page hits on load, so it never ships one
      // officer another officer's name / address / signature.
      if (path === '/reimbursements/mine' && method === 'POST') {
        const auth = await verifyToken(vBearer(request), env);
        if (!auth) return json({ error: 'Unauthorized' }, 401);
        return await listReimbursementsForOfficer(auth.email, env);
      }
      // Full list is board/console material — require a signed session so the
      // records aren't world-readable from the public Worker URL.
      if (path === '/reimbursements' && method === 'GET') {
        if (!(await verifyToken(vBearer(request), env))) return json({ error: 'Unauthorized' }, 401);
        return await listReimbursements(env);
      }
      if (path === '/reimbursements' && method === 'POST') {
        if (!(await verifyToken(vBearer(request), env))) return json({ error: 'Unauthorized' }, 401);
        const created = await sendReimbursements(await request.json(), env, wait);
        return json(created, 201);
      }
      if (path.startsWith('/reimbursements/') && method === 'GET') {
        if (!(await verifyToken(vBearer(request), env))) return json({ error: 'Unauthorized' }, 401);
        return await getReimbursement(path.split('/')[2], env);
      }
      if (path.startsWith('/reimbursements/') && method === 'PATCH') {
        if (!(await verifyToken(vBearer(request), env))) return json({ error: 'Unauthorized' }, 401);
        const id = path.split('/')[2];
        const updated = await updateReimbursement(id, await request.json(), env, wait, ip);
        // A missing record must surface as a real error, not a 200 with an
        // {error} body — otherwise the form shows a false "submitted" success.
        if (updated && updated.error) return json(updated, 404);
        return json(updated);
      }

      // NEWSLETTER SUBMISSIONS
      if (path === '/submissions' && method === 'GET') return await listSubmissions(env);
      if (path === '/public/newsletters' && method === 'GET') return await publicNewsletters(env);

      if (path === '/submissions' && method === 'POST') {
        const body   = await request.json();
        const result = await createSubmission(body, env);
        await writeLog({
          actor: body.ltgEmail, actorName: body.ltgName, actorRole: 'ltg', actorDiv: body.division,
          action: 'SUBMISSION_UPLOADED',
          detail: `${body.month} ${body.year} - ${body.type === 'newsletter' ? 'Division Newsletter' : 'DC Report'} - ${body.fileName}`,
          ip,
        }, env);
        // Email the editor that something new is waiting.
        wait(sendEmail(OFFICER_EMAILS.editor,
          `New ${typeLabel(body.type)} to review - Division ${body.division}`,
          emailNewSubmission(body), env));
        return result;
      }

      if (path.startsWith('/submissions/') && method === 'GET')
        return await getSubmission(path.split('/')[2], env);

      if (path.startsWith('/submissions/') && method === 'PATCH') {
        const id   = path.split('/')[2];
        const body = await request.json();

        if (body.deleted === true) {
          const result = await deleteSubmission(id, env);
          await writeLog({
            actor: body._logActor || 'unknown', actorName: body._logActorName || 'Unknown',
            actorRole: body._logActorRole || 'webmaster', actorDiv: body._logActorDiv || null,
            action: 'SUBMISSION_DELETED', detail: `Permanently deleted submission ${id}`, ip,
          }, env);
          return result;
        }

        const { response, content } = await updateSubmission(id, body, env);
        if (body.status && body._logActor) {
          const actionMap = {
            'pending-webmaster': 'EDITOR_APPROVED', 'approved': 'WEBMASTER_APPROVED', 'denied': 'SUBMISSION_RETURNED',
          };
          await writeLog({
            actor: body._logActor, actorName: body._logActorName, actorRole: body._logActorRole,
            actorDiv: body._logActorDiv || null, action: actionMap[body.status] || 'STATUS_UPDATED',
            detail: body._logDetail || `Status set to ${body.status}`, ip,
          }, env);
        }
        // Email side-effects on a status change.
        if (body.status && content) wait(notifyStatusChange(content, body, env));
        return response;
      }

      // DCM
      if (path === '/dcm' && method === 'GET') { const { content } = await ghReadJSON(DCM_PATH, env); return json(content || []); }
      if (path === '/dcm' && method === 'POST') {
        const body = await request.json();
        const { content, sha } = await ghReadJSON(DCM_PATH, env);
        const records = content || [];
        const id = `dcm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const now = new Date().toISOString();
        const newRec = { id, createdAt: now, updatedAt: now, reportStatus: 'pending', ...body };
        records.push(newRec);
        await ghWriteJSON(DCM_PATH, records, sha, `DCM scheduled: Div ${body.division} DCM ${body.dcmNumber}`, env);
        await writeLog({ actor: body.ltgEmail, actorName: body.ltgName, actorRole: 'ltg', actorDiv: body.division,
          action: 'DCM_SCHEDULED', detail: `DCM ${body.dcmNumber} scheduled for ${body.date} (${body.format})`, ip }, env);
        return json(newRec, 201);
      }
      if (path.startsWith('/dcm/') && method === 'GET') {
        const { content } = await ghReadJSON(DCM_PATH, env);
        const rec = (content || []).find(d => d.id === path.split('/')[2]);
        return rec ? json(rec) : json({ error: 'Not found' }, 404);
      }
      if (path.startsWith('/dcm/') && method === 'PATCH') {
        const id = path.split('/')[2];
        const body = await request.json();
        const { content, sha } = await ghReadJSON(DCM_PATH, env);
        const records = content || [];
        const idx = records.findIndex(d => d.id === id);
        if (idx === -1) return json({ error: 'Not found' }, 404);
        const now = new Date().toISOString();
        if (body.pdfData) {
          await ghWritePDF(`${DCM_PDF_PATH}/${id}.pdf`, body.pdfData, null, `DCM report PDF: ${id}`, env);
          delete body.pdfData; body.pdfUrl = `/dcm-pdf/${id}`; body.reportSubmittedAt = now; body.reportStatus = 'submitted';
        }
        records[idx] = { ...records[idx], ...body, updatedAt: now };
        await ghWriteJSON(DCM_PATH, records, sha, `DCM updated: ${id}`, env);
        if (body.reportStatus === 'submitted' && body._logActor) {
          await writeLog({ actor: body._logActor, actorName: body._logActorName, actorRole: body._logActorRole || 'ltg',
            actorDiv: body._logActorDiv || null, action: 'DCM_REPORT_SUBMITTED', detail: body._logDetail || `DCM report filed for ${id}`, ip }, env);
        }
        return json(records[idx]);
      }

      // MRF
      if (path === '/mrf' && method === 'GET') { const { content } = await ghReadJSON(MRF_PATH, env); return json(content || []); }
      if (path === '/mrf' && method === 'POST') {
        const body = await request.json();
        const { content, sha } = await ghReadJSON(MRF_PATH, env);
        const records = content || [];
        const id = `mrf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const now = new Date().toISOString();
        records.push({ id, submittedAt: now, updatedAt: now, ...body });
        await ghWriteJSON(MRF_PATH, records, sha, `MRF: Div ${body.division} ${body.month} ${body.calYear || ''}`, env);
        await writeLog({ actor: body.ltgEmail, actorName: body.ltgName, actorRole: 'ltg', actorDiv: body.division,
          action: 'MRF_SUBMITTED', detail: `Monthly Report Form - ${body.month} ${body.calYear || ''}`, ip }, env);
        return json({ id, submittedAt: now, updatedAt: now, ...body }, 201);
      }
      if (path.startsWith('/mrf/') && method === 'GET') {
        const { content } = await ghReadJSON(MRF_PATH, env);
        const rec = (content || []).find(m => m.id === path.split('/')[2]);
        return rec ? json(rec) : json({ error: 'Not found' }, 404);
      }

      // COMMITTEE
      if (path === '/committee' && method === 'GET') { const { content } = await ghReadJSON(COMMITTEE_PATH, env); return json(content || []); }
      if (path === '/committee' && method === 'POST') {
        const body = await request.json();
        const { content, sha } = await ghReadJSON(COMMITTEE_PATH, env);
        const records = content || [];
        const id = `com-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const now = new Date().toISOString();
        if (body.pdfData) {
          await ghWritePDF(`${COMMITTEE_PDF_PATH}/${id}.pdf`, body.pdfData, null, `Committee report PDF: ${id}`, env);
          delete body.pdfData; body.pdfUrl = `/committee-pdf/${id}`;
        }
        records.push({ id, submittedAt: now, updatedAt: now, ...body });
        await ghWriteJSON(COMMITTEE_PATH, records, sha, `Committee report: ${body.submitterName} ${body.month} ${body.year}`, env);
        await writeLog({ actor: body.submitterEmail, actorName: body.submitterName, actorRole: body.submitterRole || 'ltg',
          actorDiv: body.division || null, action: 'COMMITTEE_SUBMITTED',
          detail: `Committee report - ${body.committeeName} - ${body.month} ${body.year}`, ip }, env);
        return json({ id, submittedAt: now, updatedAt: now, ...body }, 201);
      }
      if (path.startsWith('/committee/') && method === 'GET') {
        const { content } = await ghReadJSON(COMMITTEE_PATH, env);
        const rec = (content || []).find(c => c.id === path.split('/')[2]);
        return rec ? json(rec) : json({ error: 'Not found' }, 404);
      }

      // ══════════ IG POST REQUESTS ══════════════════════════════════════════
      // LTGs submit IG post requests; the webmaster approves/denies.
      // Artwork image is written to dcc/ig-art/<id>.<ext>; the record stores
      // artworkUrl = `/ig-art/<id>` which the Worker serves on demand.
      if (path === '/ig-posts' && method === 'GET') {
        const { content } = await ghReadJSON(IG_POSTS_PATH, env);
        return json(content || []);
      }
      if (path === '/ig-posts' && method === 'POST') {
        const body = await request.json();
        if (!body.artworkData || !String(body.artworkData).startsWith('data:image/'))
          return json({ error: 'Artwork image is required.' }, 400);
        const { content, sha } = await ghReadJSON(IG_POSTS_PATH, env);
        const records = content || [];
        const id  = `ig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const now = new Date().toISOString();
        // Pick a sane extension from the data URL's MIME, falling back to png.
        const mimeMatch = String(body.artworkData).match(/^data:([^;,]+)[;,]/);
        const mime = (mimeMatch && mimeMatch[1]) || 'image/png';
        const ext  = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg',
                        'image/gif': 'gif', 'image/webp': 'webp' })[mime] || 'png';
        await ghWritePDF(`${IG_ART_PATH}/${id}.${ext}`, body.artworkData, null,
          `IG post artwork: Div ${body.division} ${body.topic || ''}`, env);
        const record = {
          id,
          division:    body.division,
          ltgEmail:    body.ltgEmail,
          ltgName:     body.ltgName,
          postBy:      body.postBy,
          topic:       body.topic,
          eventDate:   body.eventDate,
          description: body.description,
          artworkUrl:  `/ig-art/${id}`,
          artworkName: body.artworkName,
          artworkMime: mime,
          status:      'pending',
          submittedAt: now,
          updatedAt:   now,
        };
        records.push(record);
        await ghWriteJSON(IG_POSTS_PATH, records, sha,
          `IG post request: Div ${body.division} — ${body.topic}`, env);
        await writeLog({
          actor: body.ltgEmail, actorName: body.ltgName, actorRole: 'ltg', actorDiv: body.division,
          action: 'IG_POST_SUBMITTED',
          detail: `IG post request — ${body.topic} (event ${body.eventDate}, post by ${body.postBy})`, ip,
        }, env);
        wait(sendEmail(OFFICER_EMAILS.webmaster,
          `New IG post request — Division ${body.division}`,
          emailNewIGPost(record), env));
        return json(record, 201);
      }
      if (path.startsWith('/ig-posts/') && method === 'GET') {
        const { content } = await ghReadJSON(IG_POSTS_PATH, env);
        const rec = (content || []).find(p => p.id === path.split('/')[2]);
        return rec ? json(rec) : json({ error: 'Not found' }, 404);
      }
      if (path.startsWith('/ig-posts/') && method === 'PATCH') {
        const body = await request.json();
        const { content, sha } = await ghReadJSON(IG_POSTS_PATH, env);
        const records = content || [];
        const id = path.split('/')[2];
        const idx = records.findIndex(p => p.id === id);
        if (idx === -1) return json({ error: 'Not found' }, 404);
        if (!['approved','denied'].includes(body.decision))
          return json({ error: 'Invalid decision.' }, 400);
        const now = new Date().toISOString();
        records[idx] = {
          ...records[idx],
          status:       body.decision,
          decisionAt:   now,
          decisionNote: body.note || '',
          updatedAt:    now,
        };
        await ghWriteJSON(IG_POSTS_PATH, records, sha,
          `IG post ${body.decision}: ${id}`, env);
        await writeLog({
          actor: OFFICER_EMAILS.webmaster, actorName: 'Webmaster', actorRole: 'webmaster',
          actorDiv: null,
          action: body.decision === 'approved' ? 'IG_POST_APPROVED' : 'IG_POST_DENIED',
          detail: `IG post ${body.decision} — ${records[idx].topic}` + (body.note ? ` (${body.note})` : ''),
          ip,
        }, env);
        // Notify the LTG who submitted it.
        const ltg = LTG_EMAILS[records[idx].division] || records[idx].ltgEmail;
        if (ltg) {
          if (body.decision === 'approved') {
            wait(sendEmail(ltg,
              `Your IG post request has been approved`,
              emailIGPostApproved(records[idx]), env));
          } else {
            wait(sendEmail(ltg,
              `Your IG post request has been denied`,
              emailIGPostDenied(records[idx]), env));
          }
        }
        return json(records[idx]);
      }

      // ══════════ AUTH (server-verified; passwords never reach the browser) ══
      if (path === '/auth/login' && method === 'POST') return await handleLogin(request, env);

      // ══════════ VAULT (token-gated to webmaster / governor / district-admin) ══
      if (path === '/vault/accounts'  && method === 'GET') return await vaultGetAccounts(request, env);
      if (path === '/vault/accounts'  && method === 'PUT') return await vaultPutAccounts(request, env, ip, wait);
      if (path === '/vault/secrets'   && method === 'GET') return await vaultGetSecrets(request, env);
      if (path === '/vault/secrets'   && method === 'PUT') return await vaultPutSecrets(request, env, ip, wait);
      if (path === '/vault/birthdays' && method === 'GET') return await vaultBirthdays(request, env);
      if (path === '/vault/reseed'    && method === 'GET') return await vaultReseed(url, env);

      return json({ error: 'Not found' }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: err.message }, 500);
    }
  },

  // Daily scheduled run — deadline reminders. Add a Cron Trigger (0 14 * * *).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env));
  },
};

/* ════════════════════════ EMAIL ═══════════════════════════════════════ */
function typeLabel(t) { return t === 'newsletter' ? 'newsletter' : 'DC report'; }

async function sendEmail(to, subject, html, env) {
  if (!env || !env.RESEND_API_KEY) return;      // email not configured yet -> no-op
  const recipients = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!recipients.length) return;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: EMAIL_FROM, to: recipients, reply_to: EMAIL_REPLY, subject, html }),
    });
    if (!res.ok) console.error('Resend error', res.status, await res.text().catch(() => ''));
  } catch (e) { console.error('sendEmail failed:', e.message); }
}

function emailShell(heading, bodyHtml, cta) {
  const btn = cta ? `<tr><td style="padding:8px 0 4px;">
      <a href="${cta.url}" style="display:inline-block;background:#C8962A;color:#0B1B33;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px;font-size:15px;">${cta.text}</a>
    </td></tr>` : '';
  return `<!doctype html><html><body style="margin:0;background:#F6F7FB;font-family:'Segoe UI',Helvetica,Arial,sans-serif;color:#16233B;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F7FB;padding:24px 12px;"><tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #E5E8EF;border-radius:16px;overflow:hidden;">
      <tr><td style="background:linear-gradient(135deg,#0C1E38,#0B1B33);padding:20px 26px;">
        <div style="color:#E8B84B;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;font-weight:700;">MO-ARK Key Club</div>
        <div style="color:#fff;font-size:13px;">Officer Portal</div>
      </td></tr>
      <tr><td style="padding:26px 26px 8px;">
        <h1 style="margin:0 0 12px;font-size:20px;color:#0B1B33;">${heading}</h1>
        <div style="font-size:15px;line-height:1.6;color:#333;">${bodyHtml}</div>
      </td></tr>
      <tr><td style="padding:8px 26px 26px;"><table role="presentation" cellpadding="0" cellspacing="0">${btn}</table></td></tr>
      <tr><td style="padding:16px 26px;background:#F6F7FB;border-top:1px solid #EEF0F5;font-size:12px;color:#98A2B3;">
        You're receiving this because you're an MO-ARK District officer. Manage submissions at
        <a href="${PORTAL_URL}" style="color:#1E50A0;">dcc.moarkkeyclub.org</a>.
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
}

const esc = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function emailNewSubmission(b) {
  return emailShell(`New ${typeLabel(b.type)} to review`,
    `<p><b>Division ${esc(b.division)}</b> (${esc(b.ltgName)}) submitted their <b>${esc(b.month)} ${esc(b.year)}</b> ${typeLabel(b.type)}.</p>
     <p>It's waiting in your review queue.</p>`,
    { text: 'Open review queue', url: `${PORTAL_URL}/review.html` });
}
function emailReturned(s, comment) {
  return emailShell(`Your ${s.month} ${typeLabel(s.type)} needs revision`,
    `<p>Your <b>${esc(s.month)} ${esc(s.year)}</b> ${typeLabel(s.type)} was returned for revision.</p>
     ${comment ? `<p style="margin:14px 0;padding:12px 14px;background:#F8F5EE;border-left:3px solid #C8962A;border-radius:6px;font-style:italic;">${esc(comment)}</p>` : ''}
     <p>Make the changes and resubmit from the portal.</p>`,
    { text: 'Fix and resubmit', url: `${PORTAL_URL}/newsletter.html` });
}
function emailApproved(s) {
  return emailShell(`Your ${s.month} ${typeLabel(s.type)} was approved 🎉`,
    `<p>Great work — your <b>${esc(s.month)} ${esc(s.year)}</b> ${typeLabel(s.type)} has been approved and published.</p>`,
    { text: 'View in the archive', url: `${PORTAL_URL}/newsletter.html` });
}
function emailReadyFinal(s) {
  return emailShell(`A newsletter is ready for final approval`,
    `<p><b>Division ${esc(s.division)}</b>'s <b>${esc(s.month)} ${esc(s.year)}</b> ${typeLabel(s.type)} has been editor-approved and is waiting on your final approval.</p>`,
    { text: 'Review and publish', url: `${PORTAL_URL}/review.html` });
}
function emailDeadline(kind, month, days, dateStr) {
  const what = kind === 'nl' ? `${month} newsletter` : `${month} Monthly Report Form`;
  const url  = kind === 'nl' ? `${PORTAL_URL}/newsletter.html` : `${PORTAL_URL}/mrf.html`;
  return emailShell(`Reminder: ${what} due in ${days} day${days !== 1 ? 's' : ''}`,
    `<p>Your <b>${esc(what)}</b> is due <b>${esc(dateStr)}</b>.</p>
     <p>If you've already submitted, thank you — you can ignore this.</p>`,
    { text: kind === 'nl' ? 'Submit newsletter' : 'Submit MRF', url });
}

/* ── IG POST REQUEST EMAILS ───────────────────────────────────────────── */
function fmtEventDate(iso) {
  if (!iso) return '';
  try {
    // Treat YYYY-MM-DD as a local calendar date (don't let UTC shift it a day).
    const [y, m, d] = String(iso).split('T')[0].split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString('en-US',
      { month: 'long', day: 'numeric', year: 'numeric' });
  } catch (_) { return iso; }
}
function emailNewIGPost(r) {
  return emailShell(`New IG post request — Division ${esc(r.division)}`,
    `<p><b>${esc(r.ltgName)}</b> (Division ${esc(r.division)}) submitted an IG post request.</p>
     <table role="presentation" cellpadding="0" cellspacing="0" style="margin:14px 0;font-size:14px;">
       <tr><td style="padding:3px 10px 3px 0;color:#666;">Topic</td><td style="padding:3px 0;"><b>${esc(r.topic)}</b></td></tr>
       <tr><td style="padding:3px 10px 3px 0;color:#666;">Event date</td><td style="padding:3px 0;">${esc(fmtEventDate(r.eventDate))}</td></tr>
       <tr><td style="padding:3px 10px 3px 0;color:#666;">Post by</td><td style="padding:3px 0;">${esc(fmtEventDate(r.postBy))}</td></tr>
     </table>
     <p style="margin:12px 0;padding:10px 12px;background:#F6F7FB;border-radius:6px;font-size:14px;">${esc(r.description)}</p>
     <p>Open the review page to approve or deny.</p>`,
    { text: 'Review IG post requests', url: `${PORTAL_URL}/ig-requests.html` });
}
function emailIGPostApproved(r) {
  return emailShell(`Your IG post request has been approved 🎉`,
    `<p>Your IG post request — <b>${esc(r.topic)}</b> — has been approved.</p>
     <p>It'll be scheduled for posting by <b>${esc(fmtEventDate(r.postBy))}</b>.</p>`,
    { text: 'Open the portal', url: `${PORTAL_URL}/dashboard.html` });
}
function emailIGPostDenied(r) {
  const note = r.decisionNote
    ? `<p style="margin:12px 0;padding:10px 12px;background:#FDECEC;border-left:3px solid #B3261E;border-radius:6px;font-size:14px;">${esc(r.decisionNote)}</p>`
    : '';
  return emailShell(`Your IG post request has been denied`,
    `<p>Your IG post request — <b>${esc(r.topic)}</b> — was denied.</p>${note}
     <p>Submit a revised request from the portal if you'd like.</p>`,
    { text: 'Open the portal', url: `${PORTAL_URL}/dashboard.html` });
}

// Fired after a submission's status changes.
async function notifyStatusChange(content, body, env) {
  const ltg = LTG_EMAILS[content.division] || content.ltgEmail;   // prefer configured address
  if (content.status === 'denied') {
    const comment = body.threadMessage && body.threadMessage.message;
    await sendEmail(ltg, `Revision needed - ${content.month} ${typeLabel(content.type)}`, emailReturned(content, comment), env);
  } else if (content.status === 'approved') {
    await sendEmail(ltg, `Approved - ${content.month} ${typeLabel(content.type)}`, emailApproved(content), env);
  } else if (content.status === 'pending-webmaster') {
    await sendEmail(OFFICER_EMAILS.webmaster, `Ready for final approval - Division ${content.division}`, emailReadyFinal(content), env);
  }
}

/* ── REIMBURSEMENT EMAILS ─────────────────────────────────────────────── */
function meetingDatesText(r) {
  const a = fmtDay(r.boardMeetingDate);
  const b = r.boardMeetingEndDate ? ' – ' + fmtDay(r.boardMeetingEndDate) : '';
  return a + b;
}
function emailReimbRequest(r) {
  return emailShell(`Reimbursement form — immediate attention`,
    `<p>You've been sent a reimbursement form for the Key Club board meeting on <b>${esc(meetingDatesText(r))}</b>.</p>
     <p>Please fill it in as soon as you can — it takes just a couple of minutes. If you did not attend, the form lets you say so.</p>`,
    { text: 'Fill in your form now', url: `${PORTAL_URL}/reimbursement.html?rf=${r.id}` });
}
function emailReimbToTreasurer(r) {
  return emailShell(`New reimbursement to review — ${esc(r.officerName)}`,
    `<p><b>${esc(r.officerName)}</b> (${esc(r.officerTitle)}) submitted a reimbursement form for the board meeting on <b>${esc(meetingDatesText(r))}</b>.</p>
     <p>Open the console to review it, then approve or deny.</p>`,
    { text: 'Open Board Meetings console', url: `${PORTAL_URL}/console.html` });
}
function emailReimbToAdult(r) {
  return emailShell(`Reimbursement ready for final approval — ${esc(r.officerName)}`,
    `<p><b>${esc(r.officerName)}</b> (${esc(r.officerTitle)}) has a reimbursement form ready for your final approval (board meeting ${esc(meetingDatesText(r))}).</p>
     <p>Open the console to review, sign, and approve — or reject it back for changes.</p>`,
    { text: 'Open Board Meetings console', url: `${PORTAL_URL}/console.html` });
}
function emailReimbDenied(r, comment, byLabel) {
  return emailShell(`Reimbursement form denied`,
    `<p>Your reimbursement form for the board meeting on <b>${esc(meetingDatesText(r))}</b> was <b>denied</b> by the ${esc(byLabel)}.</p>
     ${comment ? `<p style="margin:14px 0;padding:12px 14px;background:#FDECEC;border-left:3px solid #C0392B;border-radius:6px;"><b>Reason:</b> ${esc(comment)}</p>` : ''}
     <p>Please review the comment, make the corrections, and resubmit.</p>`,
    { text: 'Resubmit your form', url: `${PORTAL_URL}/reimbursement.html?rf=${r.id}` });
}
function emailReimbFinalApproved(r) {
  return emailShell(`Reimbursement approved ✓`,
    `<p>Your reimbursement form for the board meeting on <b>${esc(meetingDatesText(r))}</b> has been approved by the adult treasurer and filed. Thank you!</p>`,
    { text: 'View the portal', url: `${PORTAL_URL}/dashboard.html` });
}

/* ════════════════════ MILEAGE DISTANCE (Google Routes API) ════════════ */
async function computeDistance(from, to, env) {
  if (!from || !to) return json({ error: 'from and to are required', miles: null }, 400);
  if (!env || !env.GOOGLE_MAPS_API_KEY) return json({ miles: null, meters: null, configured: false });
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY,
        'X-Goog-FieldMask': 'routes.distanceMeters',
      },
      body: JSON.stringify({
        origin:      { address: String(from) },
        destination: { address: String(to) },
        travelMode:  'DRIVE',
        units:       'IMPERIAL',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return json({ miles: null, meters: null, configured: true, error: data.error?.message || `Routes API ${res.status}` }, 200);
    const meters = data?.routes?.[0]?.distanceMeters;
    if (meters == null) return json({ miles: null, meters: null, configured: true, error: 'No route found' });
    return json({ meters, miles: Math.round((meters / 1609.344) * 10) / 10, configured: true });
  } catch (e) {
    return json({ miles: null, meters: null, configured: true, error: e.message }, 200);
  }
}

/* ════════════════════ BOARD MEETINGS (per-file storage) ═══════════════
 * Each meeting is stored as data/board-meetings/<id>.json — pushing a
 * stale aggregate file cannot wipe them, and one-off record loss is now
 * limited to that single file. On first read the old aggregate is
 * back-filled into per-file records automatically. */
async function listBoardMeetings(env) {
  const list = await readAllRecords(BOARD_MEETINGS_DIR, BOARD_MEETINGS_PATH_LEGACY, env);
  list.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
  return json(list);
}
async function getBoardMeeting(id, env) {
  const rec = await readOneRecord(BOARD_MEETINGS_DIR, id, BOARD_MEETINGS_PATH_LEGACY, env);
  return rec ? json(rec) : json({ error: 'Not found' }, 404);
}
async function createBoardMeeting(body, env) {
  const id  = `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const rec = {
    id,
    date: body.date || '',
    endDate: body.endDate || null,
    label: body.label || '',
    createdAt: now, updatedAt: now,
    attendance: { frozen: false, savedAt: null, present: [] },
    reimb: { sent: false, sentAt: null },
  };
  await ghWriteJSON(`${BOARD_MEETINGS_DIR}/${id}.json`, rec, null, `Board meeting created: ${rec.date}`, env);
  return rec;
}
async function updateBoardMeeting(id, body, env) {
  const filePath = `${BOARD_MEETINGS_DIR}/${id}.json`;
  // Read → apply → write, retrying on a 409 sha conflict. The board-meeting
  // file is shared (attendance saves, "mark sent", edits) so two admins acting
  // at once used to collide into a 500. Re-reading fresh each attempt means a
  // concurrent change to OTHER fields is preserved instead of clobbered.
  for (let attempt = 0; attempt < 4; attempt++) {
    const read = await ghReadJSON(filePath, env);
    let rec = read.content, sha = read.sha;
    // Back-fill from legacy aggregate if this per-file record hasn't been created yet.
    if (!rec) {
      rec = await legacyFindOne(BOARD_MEETINGS_PATH_LEGACY, id, env);
      if (!rec) return { error: 'Not found' };
      sha = null;
    }
    const now = new Date().toISOString();
    if (body.date !== undefined)       rec.date = body.date;
    if (body.endDate !== undefined)    rec.endDate = body.endDate;
    if (body.label !== undefined)      rec.label = body.label;
    if (body.attendance !== undefined) rec.attendance = { ...rec.attendance, ...body.attendance };
    if (body.reimb !== undefined)      rec.reimb = { ...rec.reimb, ...body.reimb };
    rec.updatedAt = now;
    try {
      await ghWriteJSON(filePath, rec, sha, `Board meeting updated: ${id}`, env);
      return rec;
    } catch (e) {
      if (isShaConflict(e) && attempt < 3) continue;   // re-read fresh and retry
      throw e;
    }
  }
  return { error: 'Conflict' };
}
// A GitHub write rejected because the sha moved under us (concurrent edit).
function isShaConflict(e) {
  const m = String(e && e.message || '');
  return m.includes('GitHub API 409') || m.includes('GitHub API 422');
}
async function deleteBoardMeeting(id, env) {
  const filePath = `${BOARD_MEETINGS_DIR}/${id}.json`;
  const existing = await ghFetch(filePath, 'GET', null, env);
  if (existing && existing.sha) {
    await ghDelete(filePath, existing.sha, `Board meeting deleted: ${id}`, env);
  }
  // Remove its reimbursements EXCEPT ones already archived (keep them forever).
  const reimb = await readAllRecords(REIMBURSEMENTS_DIR, REIMBURSEMENTS_PATH_LEGACY, env);
  for (const r of reimb) {
    if (r.boardMeetingId === id && r.status !== 'archived') {
      const rf = `${REIMBURSEMENTS_DIR}/${r.id}.json`;
      const meta = await ghFetch(rf, 'GET', null, env);
      if (meta && meta.sha) await ghDelete(rf, meta.sha, `Removed reimbursement for deleted meeting ${id}`, env);
    }
  }
  return { ok: true };
}

/* ════════════════════ REIMBURSEMENTS (per-file storage) ═══════════════
 * One record = one file: data/reimbursements/<id>.json.
 * Archived records also keep their filled PDF at reimbursement-pdfs/<id>.pdf.
 * A stale local push cannot overwrite the whole set anymore — the worst
 * that can happen is a single record for a single officer. Legacy
 * aggregate file is still readable so nothing already stored is lost. */
async function listReimbursements(env) {
  const list = await readAllRecords(REIMBURSEMENTS_DIR, REIMBURSEMENTS_PATH_LEGACY, env);
  return json(list);
}
// Just the caller's own records. The read is still batched (one GraphQL call
// per ~75 files), but the filtering happens server-side so the browser only
// ever receives that one officer's forms.
async function listReimbursementsForOfficer(email, env) {
  const key = (email || '').toLowerCase();
  const list = await readAllRecords(REIMBURSEMENTS_DIR, REIMBURSEMENTS_PATH_LEGACY, env);
  return json(list.filter(r => (r.officerEmail || '').toLowerCase() === key));
}
async function getReimbursement(id, env) {
  const rec = await readOneRecord(REIMBURSEMENTS_DIR, id, REIMBURSEMENTS_PATH_LEGACY, env);
  return rec ? json(rec) : json({ error: 'Not found' }, 404);
}

/* Body: { boardMeetingId, boardMeetingDate, boardMeetingEndDate, boardMeetingLabel,
 *         treasurerAttending, treasurerEmailKey,
 *         recipients: [{ email, name, title, role, division, contactEmail }],
 *         _actor, _actorName, _actorRole } */
async function sendReimbursements(body, env, wait) {
  // Read the full set once (per-file + legacy) so we can dedupe.
  const list = await readAllRecords(REIMBURSEMENTS_DIR, REIMBURSEMENTS_PATH_LEGACY, env);
  const now = new Date().toISOString();
  const created = [];

  for (const p of (body.recipients || [])) {
    // Don't duplicate: one active record per (meeting, officer).
    const dupe = list.find(r => r.boardMeetingId === body.boardMeetingId &&
      (r.officerEmail || '').toLowerCase() === (p.email || '').toLowerCase());
    if (dupe) continue;

    const routeToTreasurer = !!body.treasurerAttending &&
      (p.email || '').toLowerCase() !== (body.treasurerEmailKey || '').toLowerCase();

    const rec = {
      id: `rf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      boardMeetingId: body.boardMeetingId,
      boardMeetingDate: body.boardMeetingDate || '',
      boardMeetingEndDate: body.boardMeetingEndDate || null,
      boardMeetingLabel: body.boardMeetingLabel || '',
      officerEmail: p.email,
      officerName: p.name,
      officerTitle: p.title || '',
      officerRole: p.role || '',
      officerDivision: p.division || null,
      contactEmail: p.contactEmail || (String(p.email).includes('@') ? p.email : null),
      status: 'sent',
      routeToTreasurer,
      attendedAnswer: null,
      form: null,
      pdfUrl: null,
      submittedAt: null,
      treasurer: { decision: null, comment: '', at: null, by: '' },
      adult: { decision: null, comment: '', signature: '', at: null, by: '' },
      createdAt: now, updatedAt: now,
      history: [{ at: now, event: 'sent', by: body._actorName || '' }],
    };
    await ghWriteJSONHardened(`${REIMBURSEMENTS_DIR}/${rec.id}.json`, rec, null, `Reimbursement sent: ${rec.officerName} for ${body.boardMeetingId}`, env, `${REIMBURSEMENTS_BACKUP_DIR}/${rec.id}.json`);
    created.push(rec);
    if (rec.contactEmail) wait(sendEmail(rec.contactEmail, 'Reimbursement form — immediate attention', emailReimbRequest(rec), env));
  }

  // Mark the meeting as "sent".
  if (created.length && body.boardMeetingId) {
    try { await updateBoardMeeting(body.boardMeetingId, { reimb: { sent: true, sentAt: now } }, env); } catch (_) {}
  }
  if (created.length) {
    wait(writeLog({ actor: body._actor || 'unknown', actorName: body._actorName || 'Unknown',
      actorRole: body._actorRole || 'webmaster', action: 'REIMB_SENT',
      detail: `Sent reimbursement form to ${created.length} member(s) for board meeting ${fmtDay(body.boardMeetingDate)}` }, env));
  }
  return created;
}

/* Body variants:
 *  { action:'submit', form, pdfData }        pdfData optional: filled-PDF base64
 *  { action:'not-attended', _actor }
 *  { action:'treasurer', decision:'approved'|'denied', comment, by }
 *  { action:'adult', decision:'approved'|'rejected', comment, signature, by, pdfData }
 *  { action:'resend', by } */
async function updateReimbursement(id, body, env, wait, ip) {
  const filePath = `${REIMBURSEMENTS_DIR}/${id}.json`;
  const read     = await ghReadJSON(filePath, env);
  let rec = read.content, sha = read.sha;
  if (!rec) {
    // Fall back to legacy aggregate; write forward as its own file.
    rec = await legacyFindOne(REIMBURSEMENTS_PATH_LEGACY, id, env);
    if (!rec) return { error: 'Not found' };
    sha = null;
  }
  const now = new Date().toISOString();
  if (!Array.isArray(rec.history)) rec.history = [];

  if (body.action === 'submit') {
    rec.form = body.form || {};
    rec.attendedAnswer = true;
    rec.submittedAt = now;
    rec.status = rec.routeToTreasurer ? 'pending-treasurer' : 'pending-adult';
    rec.history.push({ at: now, event: 'submitted', by: rec.officerName });
    // Snapshot the filled PDF (unsigned) alongside the record.
    if (body.pdfData) {
      try {
        await ghWritePDFHardened(`${REIMB_PDF_PATH}/${id}.pdf`, body.pdfData, null, `Reimbursement PDF: ${rec.officerName}`, env, `${REIMB_PDF_BACKUP_PATH}/${id}.pdf`);
        rec.pdfUrl = `/reimb-pdf/${id}`;
      } catch (e) { console.error('reimb pdf write failed:', e.message); }
    }
    if (rec.status === 'pending-treasurer') wait(sendEmail(TREASURER_EMAIL, `New reimbursement to review — ${rec.officerName}`, emailReimbToTreasurer(rec), env));
    else                                    wait(sendEmail(ADULT_TREASURER_EMAIL, `Reimbursement ready for final approval — ${rec.officerName}`, emailReimbToAdult(rec), env));
    wait(writeLog({ actor: rec.officerEmail, actorName: rec.officerName, actorRole: rec.officerRole, actorDiv: rec.officerDivision,
      action: 'REIMB_SUBMITTED', detail: `Reimbursement submitted for board meeting ${fmtDay(rec.boardMeetingDate)}`, ip }, env));

  } else if (body.action === 'not-attended') {
    rec.attendedAnswer = false;
    rec.status = 'not-attended';
    rec.history.push({ at: now, event: 'not-attended', by: rec.officerName });
    wait(writeLog({ actor: rec.officerEmail, actorName: rec.officerName, actorRole: rec.officerRole, actorDiv: rec.officerDivision,
      action: 'REIMB_NOT_ATTENDED', detail: `Marked "did not attend" for board meeting ${fmtDay(rec.boardMeetingDate)}`, ip }, env));

  } else if (body.action === 'attended-no-reimb') {
    // Officer was PRESENT but is not filing for reimbursement (didn't drive
    // themselves, or has no expenses to claim). Terminal state — no form,
    // no approval chain, but they're recorded as attending.
    rec.attendedAnswer = true;
    rec.didNotDrive = true;
    rec.status = 'no-reimb';
    rec.history.push({ at: now, event: 'attended-no-reimb', by: rec.officerName });
    wait(writeLog({ actor: rec.officerEmail, actorName: rec.officerName, actorRole: rec.officerRole, actorDiv: rec.officerDivision,
      action: 'REIMB_ATTENDED_NO_DRIVE', detail: `Marked "attended, no reimbursement" for board meeting ${fmtDay(rec.boardMeetingDate)}`, ip }, env));

  } else if (body.action === 'treasurer') {
    rec.treasurer = { decision: body.decision, comment: body.comment || '', at: now, by: body.by || 'Treasurer' };
    if (body.decision === 'approved') {
      rec.status = 'pending-adult';
      rec.history.push({ at: now, event: 'treasurer-approved', by: body.by || 'Treasurer' });
      wait(sendEmail(ADULT_TREASURER_EMAIL, `Reimbursement ready for final approval — ${rec.officerName}`, emailReimbToAdult(rec), env));
    } else {
      rec.status = 'treasurer-denied';
      rec.history.push({ at: now, event: 'treasurer-denied', by: body.by || 'Treasurer', note: body.comment || '' });
      if (rec.contactEmail) wait(sendEmail(rec.contactEmail, 'Reimbursement form denied', emailReimbDenied(rec, body.comment, 'treasurer'), env));
    }
    wait(writeLog({ actor: TREASURER_EMAIL, actorName: body.by || 'Treasurer', actorRole: 'treasurer',
      action: body.decision === 'approved' ? 'REIMB_TREASURER_APPROVED' : 'REIMB_TREASURER_DENIED',
      detail: `${body.decision === 'approved' ? 'Approved' : 'Denied'} ${rec.officerName}'s reimbursement (${fmtDay(rec.boardMeetingDate)})${body.comment ? ' - ' + body.comment : ''}`, ip }, env));

  } else if (body.action === 'adult') {
    rec.adult = { decision: body.decision, comment: body.comment || '', signature: body.signature || '', at: now, by: body.by || 'James Sturch' };
    if (body.decision === 'approved') {
      rec.status = 'archived';
      rec.archivedAt = now;
      rec.history.push({ at: now, event: 'adult-approved', by: body.by || 'James Sturch' });
      if (body.pdfData) {
        try {
          // Overwrite with signed copy.
          const existing = await ghFetch(`${REIMB_PDF_PATH}/${id}.pdf`, 'GET', null, env);
          const existingSha = existing && existing.sha ? existing.sha : null;
          await ghWritePDFHardened(`${REIMB_PDF_PATH}/${id}.pdf`, body.pdfData, existingSha, `Signed reimbursement PDF: ${rec.officerName}`, env, `${REIMB_PDF_BACKUP_PATH}/${id}.pdf`);
          rec.pdfUrl = `/reimb-pdf/${id}`;
        } catch (e) { console.error('signed reimb pdf write failed:', e.message); }
      }
      if (rec.contactEmail) wait(sendEmail(rec.contactEmail, 'Reimbursement approved ✓', emailReimbFinalApproved(rec), env));
    } else {
      rec.status = 'adult-rejected';
      rec.history.push({ at: now, event: 'adult-rejected', by: body.by || 'James Sturch', note: body.comment || '' });
      if (rec.contactEmail) wait(sendEmail(rec.contactEmail, 'Reimbursement form denied', emailReimbDenied(rec, body.comment, 'adult treasurer'), env));
    }
    wait(writeLog({ actor: ADULT_TREASURER_EMAIL, actorName: body.by || 'James Sturch', actorRole: 'adult-treasurer',
      action: body.decision === 'approved' ? 'REIMB_ADULT_APPROVED' : 'REIMB_ADULT_REJECTED',
      detail: `${body.decision === 'approved' ? 'Approved & archived' : 'Rejected'} ${rec.officerName}'s reimbursement (${fmtDay(rec.boardMeetingDate)})${body.comment ? ' - ' + body.comment : ''}`, ip }, env));

  } else if (body.action === 'resend') {
    rec.status = 'sent';
    rec.history.push({ at: now, event: 'resent', by: body.by || '' });
    if (rec.contactEmail) wait(sendEmail(rec.contactEmail, 'Reimbursement form — immediate attention', emailReimbRequest(rec), env));
    wait(writeLog({ actor: body.by || 'unknown', actorName: body.by || 'Unknown', actorRole: 'webmaster',
      action: 'REIMB_RESENT', detail: `Re-sent reimbursement form to ${rec.officerName} (${fmtDay(rec.boardMeetingDate)})`, ip }, env));
  }

  rec.updatedAt = now;
  // Hardened write: sha-conflict retry + read-back verification + backup mirror.
  // Side effects (emails/log/PDF) already ran via waitUntil above, so this only
  // retries the write itself — it never re-runs the handler or re-sends emails.
  await ghWriteJSONHardened(filePath, rec, sha, `Reimbursement ${body.action}: ${id}`, env, `${REIMBURSEMENTS_BACKUP_DIR}/${id}.json`);
  return rec;
}

function fmtDay(d) {
  if (!d) return '';
  try { return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  catch (_) { return String(d); }
}

/* ════════════════════ DEADLINE REMINDERS (cron) ═══════════════════════ */
const MONTHS_FULL = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const NL_MONTHNUMS = new Set([8, 9, 10, 11, 0, 1, 2]); // Sep..Mar

function academicYear(d) { const y = d.getUTCFullYear(); return d.getUTCMonth() >= 7 ? `${y}-${y + 1}` : `${y - 1}-${y}`; }
function nextNewsletterDeadline(now) {
  for (let i = 0; i < 13; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 10, 23, 59, 59));
    if (NL_MONTHNUMS.has(d.getUTCMonth()) && d >= now) return d;
  }
  return null;
}
function nextMRFDeadline(now) {
  let d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 30, 23, 59, 59));
  if (d < now) d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 30, 23, 59, 59));
  return d;
}
const daysBetween = (a, b) => Math.ceil((a - b) / 86400000);

async function runReminders(env) {
  if (!env.RESEND_API_KEY) return;
  const now = new Date();

  const nl = nextNewsletterDeadline(now);
  if (nl) {
    const days = daysBetween(nl, now);
    if (days === 3 || days === 1) {
      const month = MONTHS_FULL[nl.getUTCMonth()], yr = academicYear(nl);
      const dateStr = nl.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
      const subs = await listSubmissionsRaw(env);
      const done = new Set(subs.filter(s => s.type === 'newsletter' && s.month === month && s.year === yr && !s.deleted).map(s => s.division));
      for (let div = 1; div <= 10; div++) {
        const to = LTG_EMAILS[div];
        if (to && !done.has(div)) await sendEmail(to, `Reminder: ${month} newsletter due in ${days} day${days !== 1 ? 's' : ''}`, emailDeadline('nl', month, days, dateStr), env);
      }
    }
  }

  // MRF reminders: 3 & 1 days before, day of, and 1 & 3 days after the 30th.
  await runMrfReminders(env, now);

  // Birthday alerts to the webmaster: 3 days before + day of.
  await runBirthdayReminders(env, now);
}

async function runMrfReminders(env, now) {
  const todayUTC = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  const cands = [{ y: y, m: m }, { y: (m === 0 ? y - 1 : y), m: (m === 0 ? 11 : m - 1) }];
  for (const c of cands) {
    const deadlineUTC = Date.UTC(c.y, c.m, 30);
    const offset = Math.round((deadlineUTC - todayUTC) / 86400000);
    if (offset !== 3 && offset !== 1 && offset !== 0 && offset !== -1 && offset !== -3) continue;
    const month = MONTHS_FULL[c.m];
    const dateStr = new Date(Date.UTC(c.y, c.m, 30)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
    const { content } = await ghReadJSON(MRF_PATH, env);
    const done = new Set((content || []).filter(x => x.month === month).map(x => x.division));

    for (let div = 1; div <= 10; div++) {
      const to = LTG_EMAILS[div];
      if (!to || done.has(div)) continue;
      const r = mrfReminderEmail(offset, month, dateStr);
      await sendEmail(to, r.subject, r.html, env);
    }

    if (offset === -1 || offset === -3) {
      const names = await rosterDivisionNames(env);
      const submitted = [], missing = [];
      for (let div = 1; div <= 10; div++) {
        if (!LTG_EMAILS[div]) continue;
        (done.has(div) ? submitted : missing).push({ div: div, name: names[div] || ('Division ' + div + ' LTG') });
      }
      const leaders = [OFFICER_EMAILS.governor, OFFICER_EMAILS.secretary, OFFICER_EMAILS.webmaster].filter(Boolean);
      if (leaders.length) {
        const L = mrfLeadershipEmail(offset, month, submitted, missing);
        await sendEmail(leaders, L.subject, L.html, env);
      }
    }
  }
}

function mrfReminderEmail(offset, month, dateStr) {
  const cta = { text: 'Submit your MRF', url: `${PORTAL_URL}/mrf.html` };
  if (offset === 3) return { subject: `Reminder: ${month} MRF due in 3 days`,
    html: emailShell(`${month} MRF due in 3 days`, `<p>Your <b>${month} Monthly Report Form</b> is due <b>${dateStr}</b>, about three days from now.</p><p>Already submitted? Thank you &mdash; you can ignore this.</p>`, cta) };
  if (offset === 1) return { subject: `Reminder: ${month} MRF due tomorrow`,
    html: emailShell(`${month} MRF due tomorrow`, `<p>Your <b>${month} Monthly Report Form</b> is due <b>${dateStr}</b> &mdash; tomorrow.</p><p>Please get it in before the deadline.</p>`, cta) };
  if (offset === 0) return { subject: `Today: your ${month} MRF is due`,
    html: emailShell(`${month} MRF is due today`, `<p>Your <b>${month} Monthly Report Form</b> is due <b>today (${dateStr})</b>.</p><p>Submit it before the day is out.</p>`, cta) };
  if (offset === -1) return { subject: `Late: your ${month} MRF was due yesterday`,
    html: emailShell(`Your ${month} MRF is late`, `<p>Your <b>${month} Monthly Report Form</b> was due <b>${dateStr}</b> and still has not been submitted.</p><p>Submit it now. Turning it in late does not erase that it was missed &mdash; it only helps your standing a little. The Governor, Secretary, and Webmaster have been sent the list of officers with outstanding reports, and your name is on it.</p>`, cta) };
  return { subject: `Overdue: your ${month} MRF &mdash; you have been flagged for removal review`,
    html: emailShell(`Your ${month} MRF is 3 days overdue`, `<p>Your <b>${month} Monthly Report Form</b> is now <b>three days overdue</b> and still has not been submitted.</p><p><b>You</b> &mdash; the officer, not the report &mdash; <b>have been flagged for removal review</b>, and the Governor, Secretary, and Webmaster have been notified.</p><p>Submit the report now. To be clear: turning it in late does <b>not</b> clear the flag &mdash; it only shows you are willing to correct course. Filing your monthly report on time is one of the core duties of your office, and it cannot happen again. Repeated misses move this from a flag to a removal decision.</p>`, cta) };
}

function mrfLeadershipEmail(offset, month, submitted, missing) {
  const total = submitted.length + missing.length;
  const list = (arr) => arr.length
    ? `<ul style="margin:6px 0 0;padding-left:18px;">${arr.map(o => `<li>Division ${o.div} &mdash; ${esc(o.name)}</li>`).join('')}</ul>`
    : `<p style="margin:6px 0 0;color:#667085;">None</p>`;
  const heading = offset === -1
    ? `${month} MRF: ${submitted.length} of ${total} divisions submitted`
    : `${month} MRF: ${missing.length} division${missing.length !== 1 ? 's' : ''} still overdue`;
  const intro = offset === -1
    ? `<p>One day past the ${month} 30th deadline. You three &mdash; <b>Governor, Secretary, and Webmaster</b> &mdash; are all copied here, so you're working from the same list.</p>`
    : `<p>Three days past the ${month} deadline. The officers still missing below have been <b>flagged for removal review</b>. You three are all copied here.</p>`;
  const body = `${intro}
    <p style="margin-top:14px;"><b>Submitted (${submitted.length}/${total}):</b></p>${list(submitted)}
    <p style="margin-top:14px;color:#7f1d1d;"><b>Not submitted (${missing.length}/${total}):</b></p>${list(missing)}`;
  return { subject: heading, html: emailShell(heading, body, { text: 'View the compliance archive', url: `${PORTAL_URL}/console.html` }) };
}

async function rosterDivisionNames(env) {
  try {
    const { content } = await ghReadJSON(ROSTER_PATH, env);
    const map = {};
    ((content && content.members) || []).forEach((mem) => { if (mem.role === 'ltg' && mem.division) map[mem.division] = mem.name; });
    return map;
  } catch (e) { return {}; }
}

async function listSubmissionsRaw(env) {
  const files = await ghList(env);
  return await ghBatchReadJSON(files.map(f => f.path), env);
}

// Public, read-only: only APPROVED division newsletters, with safe fields only
// (no threads, emails, or internal status). Served to the public site.
async function publicNewsletters(env) {
  const subs = await listSubmissionsRaw(env);
  const out = (subs || [])
    .filter((s) => s && s.type === 'newsletter' && s.status === 'approved' && !s.deleted)
    .map((s) => ({ id: s.id, division: s.division, month: s.month, year: s.year, author: s.ltgName || null, fileName: s.fileName || null, submittedAt: s.submittedAt || s.updatedAt || null }))
    .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
  return json(out);
}

/* ════════════════════════ AUDIT LOG ═══════════════════════════════════ */
async function writeLog(entry, env) {
  const now = new Date();
  const log = {
    id: `log-${now.getTime()}-${Math.random().toString(36).slice(2, 6)}`, timestamp: now.toISOString(),
    actor: entry.actor || 'unknown', actorName: entry.actorName || 'Unknown', actorRole: entry.actorRole || 'unknown',
    actorDiv: entry.actorDiv || null, action: entry.action || 'UNKNOWN', detail: entry.detail || '', ip: entry.ip || 'unknown',
  };
  try {
    const existing = await ghFetch(AUDIT_LOG_PATH, 'GET', null, env);
    let entries = [], sha = null;
    if (existing) { sha = existing.sha; try { entries = JSON.parse(decodeURIComponent(atob(existing.content.replace(/\n/g, '')))); } catch { entries = []; } }
    entries.push(log);
    if (entries.length > 2000) entries = entries.slice(-2000);
    const body = { message: `Log: ${log.action} by ${log.actorName}`, content: btoa(encodeURIComponent(JSON.stringify(entries))), branch: GITHUB_BRANCH };
    if (sha) body.sha = sha;
    await ghFetch(AUDIT_LOG_PATH, 'PUT', body, env);
  } catch (e) { console.error('Log write failed:', e.message); }
  return log;
}
async function getLogs(env) {
  try {
    const existing = await ghFetch(AUDIT_LOG_PATH, 'GET', null, env);
    if (!existing) return json([]);
    return json([...JSON.parse(decodeURIComponent(atob(existing.content.replace(/\n/g, ''))))].reverse());
  } catch (e) { console.error('getLogs failed:', e.message); return json([]); }
}

/* ════════════════════════ GITHUB HELPERS ══════════════════════════════ */
async function ghFetch(path, method, body, env) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}` + (method === 'GET' ? `?ref=${GITHUB_BRANCH}` : '');
  const opts = { method, headers: {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`, 'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'moark-portal-worker', 'Content-Type': 'application/json',
  } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  if (!res.ok && res.status !== 404) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  if (res.status === 404) return null;
  return res.json();
}
async function ghReadJSON(filePath, env) {
  const data = await ghFetch(filePath, 'GET', null, env);
  if (!data) return { content: null, sha: null };
  try {
    if (data.content && data.content.trim().length) {
      return { content: JSON.parse(decodeURIComponent(escape(atob(data.content.replace(/\s+/g, ''))))), sha: data.sha };
    }
    if (data.download_url) { const raw = await fetch(data.download_url); if (raw.ok) return { content: JSON.parse(await raw.text()), sha: data.sha }; }
    return { content: null, sha: data.sha };
  } catch { return { content: null, sha: data.sha }; }
}
async function ghWriteJSON(filePath, content, sha, message, env) {
  const body = { message, content: btoa(unescape(encodeURIComponent(JSON.stringify(content, null, 2)))), branch: GITHUB_BRANCH };
  if (sha) body.sha = sha;
  return ghFetch(filePath, 'PUT', body, env);
}
async function ghWritePDF(filePath, dataURL, sha, message, env) {
  const clean = (dataURL.includes(',') ? dataURL.split(',')[1] : dataURL).replace(/\s+/g, '');
  if (!clean) throw new Error('PDF base64 is empty');
  const body = { message, content: clean, branch: GITHUB_BRANCH };
  if (sha) body.sha = sha;
  return ghFetch(filePath, 'PUT', body, env);
}
async function ghDelete(filePath, sha, message, env) { return ghFetch(filePath, 'DELETE', { message, sha, branch: GITHUB_BRANCH }, env); }

/* ════════════════════ HARDENED WRITES (financial data) ════════════════
 * Used for reimbursements — the money path. A write is not considered done
 * until it has: (1) landed on the primary file (with sha-conflict retry),
 * (2) been read back and byte-verified, and (3) been mirrored to a backup
 * path. If the primary ever corrupts or a stale manual upload clobbers it,
 * the backup still holds the last good copy. */
async function ghWriteJSONHardened(filePath, content, sha, message, env, backupPath) {
  const want = JSON.stringify(content);
  // 1 — write primary, retrying on sha conflict
  let curSha = sha;
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { await ghWriteJSON(filePath, content, curSha, message, env); lastErr = null; break; }
    catch (e) {
      lastErr = e;
      if (isShaConflict(e) && attempt < 3) { const fresh = await ghReadJSON(filePath, env); curSha = fresh.sha; continue; }
      throw e;
    }
  }
  if (lastErr) throw lastErr;
  // 2 — read back and verify it actually persisted intact
  let ok = false;
  for (let v = 0; v < 2; v++) {
    const check = await ghReadJSON(filePath, env);
    if (check.content && JSON.stringify(check.content) === want) { ok = true; break; }
    // mismatch/empty → force a rewrite against the latest sha, then re-verify
    await ghWriteJSON(filePath, content, check.sha, message + ' (reverify)', env);
  }
  if (!ok) throw new Error('Write verification failed for ' + filePath);
  // 3 — mirror to backup (best-effort; a backup failure never blocks the primary)
  if (backupPath) {
    try { const b = await ghReadJSON(backupPath, env); await ghWriteJSON(backupPath, content, b.sha, message + ' (backup)', env); }
    catch (e) { console.error('backup mirror failed for ' + backupPath + ':', e.message); }
  }
  return true;
}

async function ghWritePDFHardened(filePath, dataURL, sha, message, env, backupPath) {
  await ghWritePDF(filePath, dataURL, sha, message, env);
  // verify the blob is present and non-empty
  const check = await ghFetch(filePath, 'GET', null, env);
  if (!check || !(check.size > 0 || (check.content && check.content.trim().length))) {
    throw new Error('PDF write verification failed for ' + filePath);
  }
  if (backupPath) {
    try { const b = await ghFetch(backupPath, 'GET', null, env); await ghWritePDF(backupPath, dataURL, b && b.sha ? b.sha : null, message + ' (backup)', env); }
    catch (e) { console.error('PDF backup mirror failed:', e.message); }
  }
  return true;
}
async function ghList(env) {
  const data = await ghFetch(DATA_PATH, 'GET', null, env);
  return (data && Array.isArray(data)) ? data.filter(f => f.name.endsWith('.json')) : [];
}
// List .json files in any directory (returns [{ name, path, sha }, ...] or []).
async function ghListDir(dirPath, env) {
  const data = await ghFetch(dirPath, 'GET', null, env);
  return (data && Array.isArray(data)) ? data.filter(f => f.name.endsWith('.json')) : [];
}

/* ── BATCH READ (GraphQL) ──────────────────────────────────────────────
 * Reads many per-file JSON records in ONE subrequest per ~75 files using the
 * GitHub GraphQL API, instead of one REST fetch per file. This is what keeps
 * the list endpoints (newsletters, board meetings, reimbursements) under the
 * Cloudflare Workers per-invocation subrequest cap as records accumulate.
 * Falls back to per-file REST reads only if GraphQL is unavailable. */
async function ghBatchReadJSON(paths, env) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return [];
  const CHUNK = 75;
  const out = [];
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK);
    let got;
    try {
      got = await ghGraphQLBlobs(chunk, env);
    } catch (e) {
      console.error('ghBatchReadJSON GraphQL failed, falling back to per-file reads:', e.message);
      got = await Promise.all(chunk.map(async pth => (await ghReadJSON(pth, env)).content));
    }
    for (const c of got) if (c) out.push(c);
  }
  return out;
}
// One GraphQL request -> the text of up to ~75 blobs, in the same order as `paths`.
async function ghGraphQLBlobs(paths, env) {
  const fields = paths.map((p, i) =>
    `f${i}: object(expression: ${JSON.stringify(GITHUB_BRANCH + ':' + p)}) { ... on Blob { text } }`
  ).join(' ');
  const query = `query { repository(owner: ${JSON.stringify(GITHUB_USER)}, name: ${JSON.stringify(GITHUB_REPO)}) { ${fields} } }`;
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'moark-portal-worker',
    },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`GitHub GraphQL ${res.status}: ${await res.text().catch(() => '')}`);
  const data = await res.json();
  if (data.errors && data.errors.length) throw new Error('GraphQL: ' + data.errors.map(e => e.message).join('; '));
  const repo = (data.data && data.data.repository) || {};
  return paths.map((p, i) => {
    const node = repo[`f${i}`];
    if (!node || node.text == null) return null;
    try { return JSON.parse(node.text); } catch (_) { return null; }
  });
}

/* ── PER-FILE RECORD HELPERS ───────────────────────────────────────────
 * Read every record from a per-file folder (data/reimbursements/*.json,
 * data/board-meetings/*.json). If the folder is empty or missing, the
 * legacy aggregate JSON file is used as a fallback so existing records
 * remain visible during the transition. */
async function readAllRecords(dirPath, legacyPath, env) {
  const files = await ghListDir(dirPath, env);
  if (files.length) {
    return await ghBatchReadJSON(files.map(f => f.path), env);
  }
  // Nothing (yet) in per-file storage — read the legacy aggregate.
  const { content } = await ghReadJSON(legacyPath, env);
  return Array.isArray(content) ? content : [];
}
// Read one record by id, per-file first then legacy fallback.
async function readOneRecord(dirPath, id, legacyPath, env) {
  const perFile = await ghReadJSON(`${dirPath}/${id}.json`, env);
  if (perFile.content) return perFile.content;
  return await legacyFindOne(legacyPath, id, env);
}
async function legacyFindOne(legacyPath, id, env) {
  const { content } = await ghReadJSON(legacyPath, env);
  if (!Array.isArray(content)) return null;
  return content.find(r => r && r.id === id) || null;
}

/* FIXED PDF SERVING — raw media type works for files up to 100 MB. */
async function servePDF(filePath, env) {
  try {
    const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${filePath}?ref=${GITHUB_BRANCH}`;
    const res = await fetch(url, { headers: {
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.raw',
      'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'moark-portal-worker',
    } });
    if (res.status === 404) return new Response('PDF not found', { status: 404, headers: CORS });
    if (!res.ok) return new Response(`Error fetching PDF: ${res.status} ${await res.text().catch(() => '')}`, { status: 500, headers: CORS });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) return new Response('PDF content is empty', { status: 500, headers: CORS });
    if (bytes.length < 4 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46)
      return new Response('Stored file is not a valid PDF', { status: 500, headers: CORS });
    return new Response(bytes, { status: 200, headers: {
      ...CORS, 'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${filePath.split('/').pop()}"`,
      'Cache-Control': 'private, max-age=3600', 'Content-Length': bytes.length.toString(),
    } });
  } catch (e) { return new Response(`Error: ${e.message}`, { status: 500, headers: CORS }); }
}

/* IG post artwork serving. The file extension lives in dcc/ig-art/<id>.<ext>;
 * try the ones we use in POST (png, jpg, gif, webp) in order and return the
 * first one GitHub has, with its matching Content-Type. */
async function serveIGArt(id, env) {
  const EXTS = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
  for (const ext of Object.keys(EXTS)) {
    const filePath = `${IG_ART_PATH}/${id}.${ext}`;
    try {
      const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${filePath}?ref=${GITHUB_BRANCH}`;
      const res = await fetch(url, { headers: {
        'Authorization': `Bearer ${env.GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.raw',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'moark-portal-worker',
      } });
      if (res.status === 404) continue;
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0) continue;
      return new Response(bytes, { status: 200, headers: {
        ...CORS, 'Content-Type': EXTS[ext],
        'Content-Disposition': `inline; filename="${id}.${ext}"`,
        'Cache-Control': 'private, max-age=3600', 'Content-Length': bytes.length.toString(),
      } });
    } catch (_) { /* try next extension */ }
  }
  return new Response('Artwork not found', { status: 404, headers: CORS });
}

/* ════════════════════════ SUBMISSIONS ═════════════════════════════════ */
async function listSubmissions(env) {
  const subs = await listSubmissionsRaw(env);
  return json(subs.filter(s => !s.deleted).sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt)));
}
async function getSubmission(id, env) {
  const { content } = await ghReadJSON(`${DATA_PATH}/${id}.json`, env);
  if (!content) return json({ error: 'Not found' }, 404);
  if (content.deleted) return json({ error: 'Submission has been deleted' }, 410);
  return json(content);
}
async function createSubmission(body, env) {
  const id = `moark-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  if (!body.fileData || !body.fileData.startsWith('data:')) throw new Error('Invalid or missing PDF data');
  await ghWritePDF(`${DATA_PATH}/${id}.pdf`, body.fileData, null, `PDF: Div ${body.division} ${body.month} ${body.year}`, env);
  const submission = {
    id, division: body.division, ltgEmail: body.ltgEmail, ltgName: body.ltgName, year: body.year, month: body.month,
    type: body.type, fileName: body.fileName, fileSize: body.fileSize, pdfUrl: `/pdf/${id}`, status: 'pending-editor',
    submittedAt: now, updatedAt: now, deleted: false,
    thread: body.initialNote ? [{ from: 'ltg', fromName: body.ltgName, to: 'editor', message: body.initialNote, timestamp: now }] : [],
  };
  await ghWriteJSON(`${DATA_PATH}/${id}.json`, submission, null, `Submit: Div ${body.division} ${body.month} ${body.year}`, env);
  return json(submission, 201);
}
async function updateSubmission(id, body, env) {
  const { content, sha } = await ghReadJSON(`${DATA_PATH}/${id}.json`, env);
  if (!content) return { response: json({ error: 'Not found' }, 404), content: null };
  if (content.deleted) return { response: json({ error: 'Submission has been deleted' }, 410), content: null };
  const now = new Date().toISOString();
  if (body.status) content.status = body.status;
  if (body.threadMessage) content.thread.push({ ...body.threadMessage, timestamp: now });
  content.updatedAt = now;
  await ghWriteJSON(`${DATA_PATH}/${id}.json`, content, sha, `Update: ${id} -> ${content.status}`, env);
  return { response: json(content), content };
}
async function deleteSubmission(id, env) {
  const { content, sha } = await ghReadJSON(`${DATA_PATH}/${id}.json`, env);
  if (!content) return json({ error: 'Not found' }, 404);
  content.deleted = true; content.deletedAt = new Date().toISOString();
  await ghWriteJSON(`${DATA_PATH}/${id}.json`, content, sha, `Delete: ${id}`, env);
  try {
    const pdfData = await ghFetch(`${DATA_PATH}/${id}.pdf`, 'GET', null, env);
    if (pdfData && pdfData.sha) await ghDelete(`${DATA_PATH}/${id}.pdf`, pdfData.sha, `Delete PDF: ${id}`, env);
  } catch (e) { console.error(`PDF deletion failed for ${id}:`, e.message); }
  return json({ ok: true, message: 'Submission deleted successfully' });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

/* ════════════════════════ AUTH + VAULT ════════════════════════════════════
 * Server-side credential store + HMAC-signed session tokens. This replaces the
 * old client-side plaintext password list: the browser now POSTs to /auth/login
 * and receives a signed token; /vault/* endpoints require that token to prove
 * the caller is a webmaster / governor / district-admin. ────────────────── */

function vTE(s){ return new TextEncoder().encode(String(s)); }
function vB64FromBytes(buf){
  const b = new Uint8Array(buf); let bin = '';
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function vB64FromStr(s){ return vB64FromBytes(vTE(s)); }
function vBytesFromB64(str){
  str = String(str).replace(/-/g,'+').replace(/_/g,'/'); while (str.length % 4) str += '=';
  const bin = atob(str); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out;
}
function vStrFromB64(str){ return new TextDecoder().decode(vBytesFromB64(str)); }
function vAuthSecret(env){ return (env && env.AUTH_SECRET) ? env.AUTH_SECRET : 'moark-dcc-bootstrap-secret-set-AUTH_SECRET-2026'; }
async function vHmac(msg, env){
  const key = await crypto.subtle.importKey('raw', vTE(vAuthSecret(env)), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, vTE(msg));
  return vB64FromBytes(sig);
}
async function signToken(payload, env){
  const body = vB64FromStr(JSON.stringify(payload));
  return body + '.' + (await vHmac(body, env));
}
async function verifyToken(token, env){
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  if (sig !== (await vHmac(body, env))) return null;
  let p; try { p = JSON.parse(vStrFromB64(body)); } catch(_) { return null; }
  if (p && p.exp && Date.now() > p.exp) return null;
  return p;
}
function vBearer(request){
  const h = request.headers.get('Authorization') || request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i); return m ? m[1].trim() : '';
}
async function requireVault(request, env){
  const p = await verifyToken(vBearer(request), env);
  if (!p || !VAULT_ROLES.includes(p.role)) return null;
  return p;
}

function vSlug(s){ return String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40); }

async function loadAccounts(env){
  const { content, sha } = await ghReadJSON(VAULT_ACCOUNTS_PATH, env);
  if (Array.isArray(content) && content.length) return { accounts: content, sha, seeded: true };
  if (content && Array.isArray(content.accounts) && content.accounts.length) return { accounts: content.accounts, sha, seeded: true };
  return { accounts: DEFAULT_ACCOUNTS, sha, seeded: false };
}

async function handleLogin(request, env){
  let b; try { b = await request.json(); } catch(_) { return json({ error: 'Bad request' }, 400); }
  const id = String((b && b.identifier) || '').trim().toLowerCase();
  const pw = String((b && b.password) || '');
  if (!id || !pw) return json({ error: 'Missing username or password' }, 400);
  const { accounts } = await loadAccounts(env);
  const row = accounts.find(a => {
    if (!a.role) return false;                       // stored-credential rows are not logins
    if (String(a.dccPassword || '') !== pw) return false;
    const ids = [a.dccUsername].concat(a.altLogins || []).filter(Boolean).map(x => String(x).toLowerCase());
    return ids.includes(id);
  });
  if (!row) return json({ error: 'Invalid username or password' }, 401);
  const session = {
    email:    String(row.key || row.dccUsername || '').toLowerCase(),
    username: row.username || null,
    role:     row.role || '',
    division: (row.division === 0 || row.division) ? row.division : null,
    name:     row.name || 'Officer',
  };
  const token = await signToken({
    email: session.email, role: session.role, division: session.division,
    name: session.name, username: session.username,
    exp: Date.now() + 1000*60*60*24*30,
  }, env);
  return json({ session, token });
}

function normalizeAccount(r){
  if (!r || typeof r !== 'object') return null;
  const dccUsername = String(r.dccUsername || '').trim();
  const name = String(r.name || '').trim();
  const email = String(r.email || '').trim();
  const platform = String(r.platform || '').trim();
  const password = String(r.password || '');
  const dccPassword = String(r.dccPassword || '');
  // Keep any row with real content — social / shared-platform rows have no name
  // and no DCC login, only email + password + platform. Drop only empty rows.
  if (!dccUsername && !name && !email && !platform && !password && !dccPassword) return null;
  let key = String(r.key || '').trim().toLowerCase();
  if (!key) {
    if (dccUsername) key = dccUsername.toLowerCase();
    else if (name) key = 'row-' + vSlug(name);
    else if (platform || email) key = 'cred-' + vSlug(platform || 'x') + '-' + vSlug(email || Math.random().toString(36).slice(2,6));
    else key = 'row-' + Math.random().toString(36).slice(2,8);
  }
  return {
    id: r.id || ('acct-' + vSlug(key) + '-' + Math.random().toString(36).slice(2,6)),
    key,
    username: r.username || null,
    role: r.role || '',
    division: (r.division === 0 || r.division) ? r.division : null,
    name,
    position: String(r.position || '').trim(),
    email,
    alias: String(r.alias || '').trim(),
    password,
    platform,
    birthday: String(r.birthday || '').trim(),
    needsUpdate: !!r.needsUpdate,
    dccUsername,
    dccPassword,
    altLogins: Array.isArray(r.altLogins) ? r.altLogins.filter(Boolean).map(String) : [],
  };
}

async function vaultGetAccounts(request, env){
  const auth = await requireVault(request, env); if (!auth) return json({ error: 'Forbidden' }, 403);
  const { accounts, seeded } = await loadAccounts(env);
  return json({ accounts, seeded });
}
async function vaultPutAccounts(request, env, ip, wait){
  const auth = await requireVault(request, env); if (!auth) return json({ error: 'Forbidden' }, 403);
  let b; try { b = await request.json(); } catch(_) { return json({ error: 'Bad request' }, 400); }
  const incoming = Array.isArray(b) ? b : (b && Array.isArray(b.accounts) ? b.accounts : null);
  if (!incoming) return json({ error: 'accounts array required' }, 400);
  const clean = incoming.map(normalizeAccount).filter(Boolean);
  if (!clean.length) return json({ error: 'refusing to save an empty account table' }, 400);
  const { sha } = await ghReadJSON(VAULT_ACCOUNTS_PATH, env);
  await ghWriteJSON(VAULT_ACCOUNTS_PATH, clean, sha, `Vault accounts updated by ${auth.name || auth.email}`, env);
  wait(writeLog({ actor: auth.email, actorName: auth.name, actorRole: auth.role,
    action: 'VAULT_ACCOUNTS_UPDATED', detail: `Account Vault saved (${clean.length} rows)`, ip }, env));
  return json({ ok: true, count: clean.length });
}
async function vaultGetSecrets(request, env){
  const auth = await requireVault(request, env); if (!auth) return json({ error: 'Forbidden' }, 403);
  const { content } = await ghReadJSON(VAULT_SECRETS_PATH, env);
  const secrets = Array.isArray(content) ? content : (content && Array.isArray(content.secrets) ? content.secrets : []);
  return json({ secrets });
}
async function vaultPutSecrets(request, env, ip, wait){
  const auth = await requireVault(request, env); if (!auth) return json({ error: 'Forbidden' }, 403);
  let b; try { b = await request.json(); } catch(_) { return json({ error: 'Bad request' }, 400); }
  const incoming = Array.isArray(b) ? b : (b && Array.isArray(b.secrets) ? b.secrets : null);
  if (!incoming) return json({ error: 'secrets array required' }, 400);
  const clean = incoming.map(s => ({
    id: (s && s.id) || ('sec-' + Math.random().toString(36).slice(2,8)),
    name: String((s && s.name) || '').trim(),
    platform: String((s && s.platform) || '').trim(),
    secret: String((s && s.secret) || ''),
  })).filter(s => s.name || s.platform || s.secret);
  const { sha } = await ghReadJSON(VAULT_SECRETS_PATH, env);
  await ghWriteJSON(VAULT_SECRETS_PATH, clean, sha, `Vault secrets updated by ${auth.name || auth.email}`, env);
  wait(writeLog({ actor: auth.email, actorName: auth.name, actorRole: auth.role,
    action: 'VAULT_SECRETS_UPDATED', detail: `Secrets saved (${clean.length})`, ip }, env));
  return json({ ok: true, count: clean.length });
}

function parseBirthday(s){
  s = String(s || '').trim(); if (!s) return null;
  let m, d, mm;
  if ((mm = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/))) { m = +mm[2]; d = +mm[3]; }
  else if ((mm = s.match(/^(\d{1,2})[-\/](\d{1,2})(?:[-\/]\d{2,4})?$/))) { m = +mm[1]; d = +mm[2]; }
  else return null;
  if (!m || !d || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { month: m, day: d };
}
function daysUntilBirthday(bd, now){
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let next = Date.UTC(now.getUTCFullYear(), bd.month - 1, bd.day);
  if (next < today) next = Date.UTC(now.getUTCFullYear() + 1, bd.month - 1, bd.day);
  return Math.round((next - today) / 86400000);
}
async function vaultBirthdays(request, env){
  const auth = await requireVault(request, env); if (!auth) return json({ error: 'Forbidden' }, 403);
  const now = new Date();
  const { accounts } = await loadAccounts(env);
  const out = [];
  for (const a of accounts) {
    const bd = parseBirthday(a.birthday); if (!bd) continue;
    const days = daysUntilBirthday(bd, now);
    if (days >= 0 && days <= 3) out.push({
      id: a.id || a.key, name: a.name || a.dccUsername, position: a.position || '',
      days, dateLabel: MONTHS_ABBR[bd.month - 1] + ' ' + bd.day, phase: days === 0 ? 'today' : 'soon',
    });
  }
  out.sort((x, y) => x.days - y.days);
  return json({ birthdays: out });
}

// One-time helper: overwrite vault-accounts.json with the server DEFAULT_ACCOUNTS.
// Used to push a fresh seed (e.g. the enriched officer + platform data) over an
// older saved file. Gated on the AUTH_SECRET secret being set AND matching the
// ?key= query, so it can't run until you've set AUTH_SECRET. Visit once:
//   /vault/reseed?key=<your AUTH_SECRET>
async function vaultReseed(url, env){
  if (!env.AUTH_SECRET) return json({ error: 'Set the AUTH_SECRET secret on this Worker first, then retry.' }, 403);
  if (url.searchParams.get('key') !== env.AUTH_SECRET) return json({ error: 'Forbidden' }, 403);
  const { sha } = await ghReadJSON(VAULT_ACCOUNTS_PATH, env);
  await ghWriteJSON(VAULT_ACCOUNTS_PATH, DEFAULT_ACCOUNTS, sha, 'Vault: reseed accounts from server defaults', env);
  return json({ ok: true, count: DEFAULT_ACCOUNTS.length, note: 'vault-accounts.json overwritten with server defaults' });
}
async function runBirthdayReminders(env, now){
  let accounts;
  try { ({ accounts } = await loadAccounts(env)); } catch(_) { return; }
  for (const a of accounts) {
    const bd = parseBirthday(a.birthday); if (!bd) continue;
    const days = daysUntilBirthday(bd, now);
    if (days !== 3 && days !== 0) continue;
    const dateLabel = MONTHS_ABBR[bd.month - 1] + ' ' + bd.day;
    const who = a.name || a.dccUsername || 'A district officer';
    const subj = days === 0 ? `Today is ${who}'s birthday` : `${who}'s birthday is in 3 days`;
    await sendEmail(WEBMASTER_ALERT_EMAIL, subj, birthdayEmail(a, days, dateLabel), env);
  }
}
function birthdayEmail(a, days, dateLabel){
  const who = esc(a.name || a.dccUsername || 'A district officer');
  const when = days === 0 ? 'today' : `in 3 days`;
  return emailShell(days === 0 ? 'A district birthday is today' : 'A district birthday is coming up',
    `<p><b>${who}</b>${a.position ? ` — ${esc(a.position)}` : ''}</p>
     <p>Birthday: <b>${esc(dateLabel)}</b> (${when}).</p>
     <p>A quick note or shout-out goes a long way.</p>`,
    { text: 'Open the Vault', url: `${PORTAL_URL}/vault.html` });
}



/* Serve a roster image from the repo with the right content-type (raw media type). */
async function serveImage(filePath, env) {
  try {
    const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${filePath}?ref=${GITHUB_BRANCH}`;
    const res = await fetch(url, { headers: {
      'Authorization': `Bearer ${env.GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.raw',
      'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'moark-portal-worker',
    } });
    if (res.status === 404) return new Response('Image not found', { status: 404, headers: CORS });
    if (!res.ok) return new Response('Error fetching image', { status: 500, headers: CORS });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const ext = filePath.split('.').pop().toLowerCase();
    const ct = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
    return new Response(bytes, { headers: { ...CORS, 'Content-Type': ct, 'Cache-Control': 'public, max-age=300' } });
  } catch (e) {
    return new Response('Image error: ' + e.message, { status: 500, headers: CORS });
  }
}
