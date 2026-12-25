/**
 * MO-ARK Club Management Portal (CMP) - Cloudflare Worker
 *
 * Serves https://moark-cmp-api.moarkkeyclubwebmaster.workers.dev
 * Data store: the `data` branch of MO-ARKKeyClubWebmaster/moarkkeyclub,
 * under cmp/.
 *
 * SECRETS (wrangler secret put <name>):
 *   GITHUB_TOKEN        write access to the monorepo's data branch
 *   RESEND_API_KEY      transactional email
 *   JWT_SECRET          HS256 session signing (random 64-hex)
 *   MAGIC_LINK_SECRET   HMAC magic-link signing (random 64-hex)
 */

const GITHUB_USER   = 'MO-ARKKeyClubWebmaster';
const GITHUB_REPO   = 'moarkkeyclub';
const GITHUB_BRANCH = 'data';
const PORTAL_URL    = 'https://cmp.moarkkeyclub.org';
const PORTAL_NAME   = 'MO-ARK Club Management Portal';
const EMAIL_FROM    = 'MO-ARK Key Club <cmp@moarkkeyclub.org>';
const ADMIN_EMAIL   = 'webmaster@moarkkeyclub.org';

const P = {
  accounts:       'cmp/data/accounts',
  clubs:          'cmp/data/clubs',
  projects:       'cmp/data/projects',
  hours:          'cmp/data/hours',
  nominations:    'cmp/data/nominations',
  competitions:   'cmp/data/competitions',
  forms:          'cmp/data/forms',
  formSubs:       'cmp/data/form-submissions',
  announcements:  'cmp/data/announcements',
  contacts:       'cmp/data/contacts',
  dlcSubs:        'cmp/data/dlc-submissions',
  dlcSubPdfs:     'cmp/data/dlc-submission-pdfs',
  certificates:   'cmp/data/certificates',
  otp:            'cmp/data/otp',
  audit:          'cmp/logs/audit.json',
  emailIndex:     'cmp/data/accounts/_index.json',
};

const ROLES = ['advisor', 'president', 'co-president', 'vp', 'student'];
const OFFICER_ROLES = ['advisor', 'president', 'co-president', 'vp'];
const VERIFIER_ROLES = ['advisor', 'president', 'co-president', 'vp'];
const ADVISOR_ONLY = ['advisor'];

const DCON_CONTESTS = [
  { id: 'single-service',   name: 'Single Service',             open: true  },
  { id: 'major-emphasis',   name: 'Major Emphasis',             open: true  },
  { id: 'non-traditional',  name: 'Non-Traditional Service',    open: true  },
  { id: 'scrapbook',        name: 'Scrapbook',                  open: true  },
  { id: 'club-video',       name: 'Club Video',                 open: true  },
  { id: 'oratorical',       name: 'Oratorical',                 open: true  },
  { id: 'impromptu',        name: 'Impromptu Speaking',         open: true  },
  { id: 'talent',           name: 'Talent',                     open: true  },
  { id: 'visual-arts',      name: 'Visual Arts',                open: true  },
  { id: 'digital-media',    name: 'Digital Media Design',       open: true  },
  { id: 'website',          name: 'Website',                    open: true  },
];

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age':       '86400',
};
const JSON_H = { 'Content-Type': 'application/json', ...CORS };

function ok(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: JSON_H }); }
function err(message, status = 400) { return new Response(JSON.stringify({ error: message }), { status, headers: JSON_H }); }

async function ghHeaders(env, accept = 'application/vnd.github+json') {
  return {
    'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
    'Accept': accept,
    'User-Agent': 'moark-cmp-api',
  };
}

async function ghGetJson(env, path) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: await ghHeaders(env, 'application/vnd.github.raw') });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub GET ${path} ${res.status}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch (_) { return null; }
}

async function ghGetSha(env, path) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: await ghHeaders(env) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub SHA ${path} ${res.status}`);
  const j = await res.json();
  return j.sha || null;
}

async function ghPutJson(env, path, obj, message) {
  const existing = await ghGetSha(env, path);
  const content = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj, null, 2))));
  const body = { message: message || `cmp: update ${path}`, content, branch: GITHUB_BRANCH };
  if (existing) body.sha = existing;
  const res = await fetch(
    `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}`,
    { method: 'PUT', headers: { ...(await ghHeaders(env)), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`GitHub PUT ${path} ${res.status}: ${t.slice(0, 200)}`);
  }
  return true;
}

// Store already-base64 content (e.g. a generated PDF) as a file.
async function ghPutB64(env, path, b64, message) {
  const existing = await ghGetSha(env, path);
  const body = { message: message || `cmp: ${path}`, content: b64, branch: GITHUB_BRANCH };
  if (existing) body.sha = existing;
  const res = await fetch(
    `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}`,
    { method: 'PUT', headers: { ...(await ghHeaders(env)), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  if (!res.ok) { const t = await res.text(); throw new Error(`GitHub PUT ${path} ${res.status}: ${t.slice(0, 150)}`); }
  return true;
}

async function ghDelete(env, path, message) {
  const sha = await ghGetSha(env, path);
  if (!sha) return false;
  const res = await fetch(
    `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}`,
    { method: 'DELETE', headers: { ...(await ghHeaders(env)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: message || `cmp: delete ${path}`, sha, branch: GITHUB_BRANCH }) }
  );
  return res.ok;
}

async function ghListDir(env, dirPath) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${dirPath}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: await ghHeaders(env) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub LS ${dirPath} ${res.status}`);
  const arr = await res.json();
  return Array.isArray(arr) ? arr : [];
}

async function ghListAll(env, dirPath) {
  const refRes = await fetch(
    `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/git/refs/heads/${GITHUB_BRANCH}`,
    { headers: await ghHeaders(env) }
  );
  if (!refRes.ok) return [];
  const ref = await refRes.json();
  const treeRes = await fetch(
    `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/git/trees/${ref.object.sha}?recursive=1`,
    { headers: await ghHeaders(env) }
  );
  if (!treeRes.ok) return [];
  const tree = await treeRes.json();
  const prefix = dirPath.endsWith('/') ? dirPath : dirPath + '/';
  return (tree.tree || []).filter(e => e.type === 'blob' && e.path.startsWith(prefix) && e.path.endsWith('.json'));
}

const te = new TextEncoder();
const td = new TextDecoder();

function b64u(bytes) {
  const b = typeof bytes === 'string' ? bytes : btoa(String.fromCharCode(...bytes));
  return (typeof bytes === 'string' ? btoa(bytes) : b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64uToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return new Uint8Array([...bin].map(c => c.charCodeAt(0)));
}
function toHex(bytes) { return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(''); }

function randomId(prefix = '') {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return (prefix ? prefix + '_' : '') + toHex(b);
}

async function hashPassword(password, saltB64) {
  const salt = saltB64 ? b64uToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 10000, hash: 'SHA-256' }, key, 256
  );
  return { salt: b64u(new Uint8Array(salt)), hash: b64u(new Uint8Array(bits)), iter: 10000 };
}
async function verifyPassword(password, stored) {
  if (!stored || !stored.salt || !stored.hash) return false;
  const h = await hashPassword(password, stored.salt);
  const a = te.encode(h.hash), b = te.encode(stored.hash);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hmacSign(secret, data) {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(data));
  return b64u(new Uint8Array(sig));
}

async function signJWT(payload, secret, ttlSec = 60 * 60 * 24 * 7) {
  const now = Math.floor(Date.now() / 1000);
  const body = { iat: now, exp: now + ttlSec, ...payload };
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(body));
  const sig = await hmacSign(secret, `${h}.${p}`);
  return `${h}.${p}.${sig}`;
}

async function verifyJWT(token, secret) {
  if (!token || token.split('.').length !== 3) return null;
  const [h, p, sig] = token.split('.');
  const expected = await hmacSign(secret, `${h}.${p}`);
  if (expected !== sig) return null;
  try {
    const payload = JSON.parse(td.decode(b64uToBytes(p)));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (_) { return null; }
}

async function signMagicLink(payload, secret) {
  const body = b64u(JSON.stringify(payload));
  const sig = await hmacSign(secret, body);
  return `${body}.${sig}`;
}
async function verifyMagicLink(token, secret) {
  if (!token || token.split('.').length !== 2) return null;
  const [body, sig] = token.split('.');
  const expected = await hmacSign(secret, body);
  if (expected !== sig) return null;
  try {
    const p = JSON.parse(td.decode(b64uToBytes(body)));
    if (p.exp && p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch (_) { return null; }
}

function makeOtpCode() {
  const b = crypto.getRandomValues(new Uint8Array(4));
  const n = (b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]) >>> 0;
  return String(n % 1000000).padStart(6, '0');
}
async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', te.encode(s));
  return toHex(new Uint8Array(buf));
}

async function sendEmail(env, to, subject, html, text) {
  if (!env.RESEND_API_KEY) {
    console.log('[email no-op]', to, subject);
    return { noop: true };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: EMAIL_FROM, to: Array.isArray(to) ? to : [to], subject, html, text }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    console.error('[resend fail]', res.status, t.slice(0, 200));
    return { error: t };
  }
  return await res.json();
}

const emailFrame = (title, body) => `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #ffffff; padding: 32px; color: #1a2a3a; line-height: 1.55;">
  <div style="border-bottom: 3px solid #c9a961; padding-bottom: 16px; margin-bottom: 24px;">
    <div style="font-size: 12px; letter-spacing: 1.5px; text-transform: uppercase; color: #c9a961; font-weight: 600;">MO-ARK Key Club</div>
    <div style="font-size: 22px; font-weight: 700; color: #1a2a3a; margin-top: 4px;">${title}</div>
  </div>
  ${body}
  <div style="margin-top: 36px; padding-top: 20px; border-top: 1px solid #e8e8e8; font-size: 12px; color: #777;">
    MO-ARK District &middot; Key Club International &middot; <a href="${PORTAL_URL}" style="color: #c9a961;">cmp.moarkkeyclub.org</a>
  </div>
</div>`;

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function audit(env, entry) {
  try {
    const log = (await ghGetJson(env, P.audit)) || [];
    log.push({ ts: new Date().toISOString(), ...entry });
    const trimmed = log.length > 5000 ? log.slice(log.length - 5000) : log;
    await ghPutJson(env, P.audit, trimmed, `cmp: audit ${entry.action}`);
  } catch (e) { console.error('audit fail', e); }
}

async function getEmailIndex(env) {
  return (await ghGetJson(env, P.emailIndex)) || {};
}
async function setEmailIndex(env, idx) {
  await ghPutJson(env, P.emailIndex, idx, 'cmp: email index');
}
async function findAccountByEmail(env, email) {
  const idx = await getEmailIndex(env);
  const id = idx[(email || '').toLowerCase()];
  if (!id) return null;
  return await ghGetJson(env, `${P.accounts}/${id}.json`);
}
async function saveAccount(env, account) {
  await ghPutJson(env, `${P.accounts}/${account.id}.json`, account, `cmp: account ${account.id}`);
  const idx = await getEmailIndex(env);
  if (idx[account.email.toLowerCase()] !== account.id) {
    idx[account.email.toLowerCase()] = account.id;
    await setEmailIndex(env, idx);
  }
}
function scrubAccount(a) {
  if (!a) return null;
  const { password, ...rest } = a;
  return rest;
}

async function getAuth(env, request) {
  const h = request.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || !payload.aid) return null;
  const acct = await ghGetJson(env, `${P.accounts}/${payload.aid}.json`);
  if (!acct || !acct.verified) return null;
  return acct;
}

function roleOnClub(account, clubId) {
  if (!account || !account.memberships) return null;
  const m = account.memberships.find(m => m.clubId === clubId);
  return m ? m.role : null;
}

// ══ AUTH ROUTES ═════════════════════════════════════════════════════════
async function routeSignup(env, body) {
  const { email, name } = body;
  if (!email || !name) return err('Email and name are required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('Invalid email.');
  const existing = await findAccountByEmail(env, email);
  if (existing && existing.verified) return err('An account with that email already exists. Try logging in or reset your password.');

  const account = existing || {
    id: randomId('acct'),
    email: email.toLowerCase(),
    name: name.trim(),
    verified: false,
    password: null,
    memberships: [],
    createdAt: new Date().toISOString(),
  };
  account.name = name.trim();
  await saveAccount(env, account);

  const code = makeOtpCode();
  const codeHash = await sha256Hex(code + ':' + account.email);
  const otp = {
    id: randomId('otp'),
    purpose: 'signup',
    accountId: account.id,
    email: account.email,
    codeHash,
    attempts: 0,
    expiresAt: Date.now() + 10 * 60 * 1000,
    createdAt: new Date().toISOString(),
  };
  await ghPutJson(env, `${P.otp}/${otp.id}.json`, otp, 'cmp: otp signup');

  await sendEmail(env, account.email,
    'Your MO-ARK CMP verification code',
    emailFrame('Verify your email', `
      <p>Hi ${escapeHtml(account.name)},</p>
      <p>Your verification code is:</p>
      <p style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #1a2a3a; background: #f7f3ea; padding: 16px 20px; border-radius: 8px; text-align: center; margin: 24px 0;">${code}</p>
      <p style="color: #666; font-size: 14px;">This code expires in 10 minutes. If you didn't request it, you can ignore this email.</p>
    `),
    `Your MO-ARK CMP verification code is ${code}. It expires in 10 minutes.`
  );

  await audit(env, { action: 'SIGNUP_START', email: account.email });
  return ok({ otpId: otp.id, email: account.email });
}

async function routeVerifyOtp(env, body) {
  const { otpId, code } = body;
  if (!otpId || !code) return err('Missing code.');
  const otp = await ghGetJson(env, `${P.otp}/${otpId}.json`);
  if (!otp) return err('Invalid or expired code.');
  if (otp.expiresAt < Date.now()) { await ghDelete(env, `${P.otp}/${otpId}.json`); return err('Code expired. Request a new one.'); }
  if (otp.attempts >= 5) { await ghDelete(env, `${P.otp}/${otpId}.json`); return err('Too many attempts. Request a new code.'); }
  const expected = await sha256Hex(String(code).trim() + ':' + otp.email);
  if (expected !== otp.codeHash) {
    otp.attempts++;
    await ghPutJson(env, `${P.otp}/${otpId}.json`, otp, 'cmp: otp attempt');
    return err('Incorrect code.');
  }
  const setupToken = await signJWT({ aid: otp.accountId, kind: 'setup', email: otp.email }, env.JWT_SECRET, 15 * 60);
  await ghDelete(env, `${P.otp}/${otpId}.json`);
  await audit(env, { action: 'OTP_VERIFY_OK', email: otp.email, purpose: otp.purpose });
  return ok({ setupToken, purpose: otp.purpose, accountId: otp.accountId });
}

async function routeSetPassword(env, body) {
  const { setupToken, password } = body;
  if (!setupToken || !password) return err('Missing fields.');
  if (password.length < 10) return err('Password must be at least 10 characters.');
  const payload = await verifyJWT(setupToken, env.JWT_SECRET);
  if (!payload || payload.kind !== 'setup') return err('Invalid or expired setup token.');
  const account = await ghGetJson(env, `${P.accounts}/${payload.aid}.json`);
  if (!account) return err('Account not found.');
  account.password = await hashPassword(password);
  account.verified = true;
  account.verifiedAt = new Date().toISOString();
  await saveAccount(env, account);
  const token = await signJWT({ aid: account.id, email: account.email }, env.JWT_SECRET);
  await audit(env, { action: 'SET_PASSWORD', email: account.email });
  return ok({ token, account: scrubAccount(account) });
}

async function routeLogin(env, body) {
  const { email, password } = body;
  if (!email || !password) return err('Email and password required.');
  const account = await findAccountByEmail(env, email);
  if (!account || !account.verified || !account.password) {
    return err('Incorrect email or password.', 401);
  }
  const good = await verifyPassword(password, account.password);
  if (!good) {
    await audit(env, { action: 'LOGIN_FAIL', email });
    return err('Incorrect email or password.', 401);
  }
  account.lastLogin = new Date().toISOString();
  await saveAccount(env, account);
  const token = await signJWT({ aid: account.id, email: account.email }, env.JWT_SECRET);
  await audit(env, { action: 'LOGIN_OK', email: account.email });
  return ok({ token, account: scrubAccount(account) });
}

async function routePasswordResetRequest(env, body) {
  const { email } = body;
  if (!email) return err('Email required.');
  const account = await findAccountByEmail(env, email);
  if (account && account.verified) {
    const code = makeOtpCode();
    const codeHash = await sha256Hex(code + ':' + account.email);
    const otp = {
      id: randomId('otp'),
      purpose: 'reset',
      accountId: account.id,
      email: account.email,
      codeHash,
      attempts: 0,
      expiresAt: Date.now() + 10 * 60 * 1000,
      createdAt: new Date().toISOString(),
    };
    await ghPutJson(env, `${P.otp}/${otp.id}.json`, otp, 'cmp: otp reset');
    await sendEmail(env, account.email,
      'Reset your MO-ARK CMP password',
      emailFrame('Reset your password', `
        <p>Hi ${escapeHtml(account.name)},</p>
        <p>Your password reset code is:</p>
        <p style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #1a2a3a; background: #f7f3ea; padding: 16px 20px; border-radius: 8px; text-align: center; margin: 24px 0;">${code}</p>
        <p style="color: #666; font-size: 14px;">This code expires in 10 minutes. If you didn't request a reset, you can ignore this email and your password will not change.</p>
      `),
      `Your MO-ARK CMP password reset code is ${code}.`
    );
    return ok({ otpId: otp.id });
  }
  return ok({ otpId: 'otp_noop' });
}

async function routeOfficerAccept(env, body) {
  const { inviteToken, password } = body;
  if (!inviteToken || !password) return err('Missing fields.');
  if (password.length < 10) return err('Password must be at least 10 characters.');
  const payload = await verifyJWT(inviteToken, env.JWT_SECRET);
  if (!payload || payload.kind !== 'invite') return err('Invalid or expired invite.');
  const account = await ghGetJson(env, `${P.accounts}/${payload.aid}.json`);
  if (!account) return err('Account not found.');
  account.password = await hashPassword(password);
  account.verified = true;
  account.verifiedAt = new Date().toISOString();
  await saveAccount(env, account);
  const token = await signJWT({ aid: account.id, email: account.email }, env.JWT_SECRET);
  await audit(env, { action: 'OFFICER_ACCEPT', email: account.email, clubId: payload.cid });
  return ok({ token, account: scrubAccount(account) });
}

async function routeMe(env, request) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const clubs = [];
  for (const m of me.memberships || []) {
    const c = await ghGetJson(env, `${P.clubs}/${m.clubId}.json`);
    if (c) clubs.push({ ...c, myRole: m.role });
  }
  return ok({ account: scrubAccount(me), clubs });
}

// ══ CLUBS ═══════════════════════════════════════════════════════════════
async function routeCreateClub(env, request, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const { name, school, state, kciCode } = body;
  if (!name || !school || !state) return err('Club name, school, and state are required.');
  if (!['MO', 'AR'].includes(state)) return err('State must be MO or AR.');
  const club = {
    id: randomId('club'),
    name: name.trim(),
    school: school.trim(),
    state,
    kciCode: kciCode ? String(kciCode).trim() : null,
    createdBy: me.id,
    createdAt: new Date().toISOString(),
    options: { memberHoursEnabled: true, autoVerifyMagicLink: true },
  };
  await ghPutJson(env, `${P.clubs}/${club.id}.json`, club, `cmp: club ${club.name}`);
  me.memberships = me.memberships || [];
  me.memberships.push({ clubId: club.id, role: 'advisor', since: new Date().toISOString() });
  await saveAccount(env, me);
  await audit(env, { action: 'CLUB_CREATE', clubId: club.id, by: me.email });
  return ok({ club });
}

async function routeGetClub(env, request, clubId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const role = roleOnClub(me, clubId);
  if (!role) return err('Not a member of this club', 403);
  const club = await ghGetJson(env, `${P.clubs}/${clubId}.json`);
  if (!club) return err('Club not found', 404);
  return ok({ club, myRole: role });
}

async function routeUpdateClub(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const role = roleOnClub(me, clubId);
  if (!ADVISOR_ONLY.includes(role)) return err('Only advisors can edit the club.', 403);
  const club = await ghGetJson(env, `${P.clubs}/${clubId}.json`);
  if (!club) return err('Club not found', 404);
  ['name', 'school', 'state', 'kciCode', 'options'].forEach(f => { if (body[f] !== undefined) club[f] = body[f]; });
  club.updatedAt = new Date().toISOString();
  await ghPutJson(env, `${P.clubs}/${clubId}.json`, club, `cmp: club update ${clubId}`);
  await audit(env, { action: 'CLUB_UPDATE', clubId, by: me.email });
  return ok({ club });
}

// ══ MEMBERS ═════════════════════════════════════════════════════════════
async function routeListMembers(env, request, clubId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!roleOnClub(me, clubId)) return err('Not a member of this club', 403);
  const files = await ghListDir(env, P.accounts);
  const members = [];
  for (const f of files) {
    if (f.name === '_index.json' || !f.name.endsWith('.json')) continue;
    const a = await ghGetJson(env, `${P.accounts}/${f.name}`);
    if (!a || !a.memberships) continue;
    const m = a.memberships.find(x => x.clubId === clubId);
    if (!m) continue;
    members.push({ id: a.id, name: a.name, email: a.email, role: m.role, verified: !!a.verified, since: m.since });
  }
  return ok({ members });
}

async function routeAddOfficer(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!ADVISOR_ONLY.includes(roleOnClub(me, clubId))) return err('Only advisors can add officers.', 403);
  const { email, name, role } = body;
  if (!email || !name || !role) return err('Email, name, and role are required.');
  if (!['president', 'co-president', 'vp'].includes(role)) return err('Invalid role.');
  let account = await findAccountByEmail(env, email);
  const isNew = !account;
  if (!account) {
    account = {
      id: randomId('acct'), email: email.toLowerCase(), name: name.trim(),
      verified: false, password: null, memberships: [], createdAt: new Date().toISOString(),
    };
  }
  if ((account.memberships || []).find(m => m.clubId === clubId)) {
    return err('That person is already on this club.');
  }
  account.memberships = account.memberships || [];
  account.memberships.push({ clubId, role, since: new Date().toISOString(), addedBy: me.email });
  await saveAccount(env, account);
  const club = await ghGetJson(env, `${P.clubs}/${clubId}.json`);
  if (isNew) {
    const invite = await signJWT({ aid: account.id, kind: 'invite', cid: clubId }, env.JWT_SECRET, 7 * 24 * 60 * 60);
    const setupUrl = `${PORTAL_URL}/officer-accept?t=${encodeURIComponent(invite)}`;
    await sendEmail(env, account.email, `You've been added as a Key Club officer`,
      emailFrame(`Welcome to ${escapeHtml(club.name)}`, `
        <p>Hi ${escapeHtml(account.name)},</p>
        <p><strong>${escapeHtml(me.name)}</strong>, the advisor for <strong>${escapeHtml(club.name)}</strong>, has added you to the MO-ARK Club Management Portal as <strong>${escapeHtml(role)}</strong>.</p>
        <p>Set your password to get started (this link expires in 7 days):</p>
        <p style="margin: 28px 0;"><a href="${setupUrl}" style="display: inline-block; background: #1a2a3a; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600;">Set your password</a></p>
        <p style="color: #666; font-size: 13px;">Or paste this URL into your browser:<br><span style="word-break: break-all;">${setupUrl}</span></p>
      `),
      `${me.name} has added you as ${role} of ${club.name}. Set your password: ${setupUrl}`
    );
  }
  await audit(env, { action: 'OFFICER_ADD', clubId, by: me.email, email: account.email, role });
  return ok({ memberId: account.id, invited: isNew });
}

async function routeUpdateMember(env, request, clubId, memberId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!ADVISOR_ONLY.includes(roleOnClub(me, clubId))) return err('Only advisors can edit members.', 403);
  const account = await ghGetJson(env, `${P.accounts}/${memberId}.json`);
  if (!account) return err('Member not found', 404);
  const m = (account.memberships || []).find(x => x.clubId === clubId);
  if (!m) return err('Not a member of this club', 404);
  if (body.role && ROLES.includes(body.role)) m.role = body.role;
  await saveAccount(env, account);
  await audit(env, { action: 'MEMBER_UPDATE', clubId, by: me.email, memberId, role: m.role });
  return ok({ ok: true });
}

async function routeRemoveMember(env, request, clubId, memberId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!ADVISOR_ONLY.includes(roleOnClub(me, clubId))) return err('Only advisors can remove members.', 403);
  const account = await ghGetJson(env, `${P.accounts}/${memberId}.json`);
  if (!account) return err('Member not found', 404);
  account.memberships = (account.memberships || []).filter(m => m.clubId !== clubId);
  await saveAccount(env, account);
  await audit(env, { action: 'MEMBER_REMOVE', clubId, by: me.email, memberId });
  return ok({ ok: true });
}

// ══ PROJECTS + MAGIC LINKS ══════════════════════════════════════════════
async function routeListProjects(env, request, clubId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!roleOnClub(me, clubId)) return err('Forbidden', 403);
  const files = await ghListDir(env, P.projects);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const p = await ghGetJson(env, `${P.projects}/${f.name}`);
    if (p && p.clubId === clubId) items.push(p);
  }
  items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return ok({ projects: items });
}

async function routeCreateProject(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!OFFICER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const { title, date, location, description, defaultHours } = body;
  if (!title || !date) return err('Title and date are required.');
  const project = {
    id: randomId('proj'), clubId,
    title: title.trim(), date, location: (location || '').trim(),
    description: (description || '').trim(),
    defaultHours: Number(defaultHours) || 2,
    createdBy: me.id, createdAt: new Date().toISOString(),
    magicLinkEnabled: true, attendees: [],
  };
  const expDate = new Date(date + 'T23:59:59');
  expDate.setDate(expDate.getDate() + 14);
  const tokenPayload = { pid: project.id, cid: clubId, exp: Math.floor(expDate.getTime() / 1000) };
  const token = await signMagicLink(tokenPayload, env.MAGIC_LINK_SECRET);
  project.joinUrl = `${PORTAL_URL}/join?p=${encodeURIComponent(project.id)}&t=${encodeURIComponent(token)}`;
  await ghPutJson(env, `${P.projects}/${project.id}.json`, project, `cmp: project ${project.title}`);
  await audit(env, { action: 'PROJECT_CREATE', clubId, by: me.email, projectId: project.id });
  return ok({ project });
}

async function routeUpdateProject(env, request, clubId, pid, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!OFFICER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const project = await ghGetJson(env, `${P.projects}/${pid}.json`);
  if (!project || project.clubId !== clubId) return err('Project not found', 404);
  ['title', 'date', 'location', 'description', 'defaultHours', 'magicLinkEnabled'].forEach(k => {
    if (body[k] !== undefined) project[k] = body[k];
  });
  project.updatedAt = new Date().toISOString();
  await ghPutJson(env, `${P.projects}/${pid}.json`, project, `cmp: project update ${pid}`);
  return ok({ project });
}

async function routeRegenerateMagicLink(env, request, clubId, pid) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!OFFICER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const project = await ghGetJson(env, `${P.projects}/${pid}.json`);
  if (!project || project.clubId !== clubId) return err('Project not found', 404);
  const expDate = new Date((project.date || new Date().toISOString().slice(0, 10)) + 'T23:59:59');
  expDate.setDate(expDate.getDate() + 14);
  const tokenPayload = { pid: project.id, cid: clubId, exp: Math.floor(expDate.getTime() / 1000), v: (project.linkVersion || 0) + 1 };
  const token = await signMagicLink(tokenPayload, env.MAGIC_LINK_SECRET);
  project.joinUrl = `${PORTAL_URL}/join?p=${encodeURIComponent(project.id)}&t=${encodeURIComponent(token)}`;
  project.linkVersion = tokenPayload.v;
  await ghPutJson(env, `${P.projects}/${pid}.json`, project, `cmp: regen link ${pid}`);
  return ok({ joinUrl: project.joinUrl });
}

async function routeJoinStart(env, body) {
  const { token, projectId, name, email } = body;
  if (!token || !projectId || !name || !email) return err('All fields are required.');
  const payload = await verifyMagicLink(token, env.MAGIC_LINK_SECRET);
  if (!payload || payload.pid !== projectId) return err('This link is invalid or expired.', 410);
  const project = await ghGetJson(env, `${P.projects}/${projectId}.json`);
  if (!project || !project.magicLinkEnabled) return err('This link is no longer active.', 410);
  if (project.linkVersion && payload.v !== project.linkVersion) return err('This link has been superseded.', 410);

  let account = await findAccountByEmail(env, email);
  const isNew = !account;
  if (!account) {
    account = {
      id: randomId('acct'), email: email.toLowerCase(), name: name.trim(),
      verified: false, password: null, memberships: [], createdAt: new Date().toISOString(),
    };
  }
  await saveAccount(env, account);

  const code = makeOtpCode();
  const codeHash = await sha256Hex(code + ':' + account.email);
  const otp = {
    id: randomId('otp'), purpose: 'join',
    accountId: account.id, email: account.email, codeHash, attempts: 0,
    expiresAt: Date.now() + 15 * 60 * 1000,
    claim: { clubId: payload.cid, projectId, hours: project.defaultHours || 2 },
    createdAt: new Date().toISOString(),
  };
  await ghPutJson(env, `${P.otp}/${otp.id}.json`, otp, 'cmp: otp join');

  const club = await ghGetJson(env, `${P.clubs}/${payload.cid}.json`);
  await sendEmail(env, account.email, 'Confirm your email to log your service hours',
    emailFrame('One last step', `
      <p>Hi ${escapeHtml(account.name)},</p>
      <p>You're joining <strong>${escapeHtml(club ? club.name : 'a Key Club')}</strong> for <strong>${escapeHtml(project.title)}</strong>. Your confirmation code is:</p>
      <p style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #1a2a3a; background: #f7f3ea; padding: 16px 20px; border-radius: 8px; text-align: center; margin: 24px 0;">${code}</p>
      <p style="color: #666; font-size: 14px;">Enter this on the join page to confirm. Expires in 15 minutes.</p>
    `),
    `Confirmation code for ${club ? club.name : 'Key Club'}: ${code}`
  );

  await audit(env, { action: 'JOIN_START', email: account.email, projectId, clubId: payload.cid, isNew });
  return ok({ otpId: otp.id, email: account.email, isNew });
}

async function routeJoinVerify(env, body) {
  const { otpId, code, password } = body;
  if (!otpId || !code) return err('Missing code.');
  const otp = await ghGetJson(env, `${P.otp}/${otpId}.json`);
  if (!otp || otp.purpose !== 'join') return err('Invalid or expired code.');
  if (otp.expiresAt < Date.now()) { await ghDelete(env, `${P.otp}/${otpId}.json`); return err('Code expired.'); }
  if (otp.attempts >= 5) { await ghDelete(env, `${P.otp}/${otpId}.json`); return err('Too many attempts.'); }
  const expected = await sha256Hex(String(code).trim() + ':' + otp.email);
  if (expected !== otp.codeHash) {
    otp.attempts++; await ghPutJson(env, `${P.otp}/${otpId}.json`, otp, 'cmp: otp attempt');
    return err('Incorrect code.');
  }

  const account = await ghGetJson(env, `${P.accounts}/${otp.accountId}.json`);
  if (!account) return err('Account not found.');

  account.memberships = account.memberships || [];
  if (!account.memberships.find(m => m.clubId === otp.claim.clubId)) {
    account.memberships.push({ clubId: otp.claim.clubId, role: 'student', since: new Date().toISOString(), via: 'magic-link' });
  }
  if (!account.verified) {
    if (!password || password.length < 10) return err('Choose a password of 10+ characters.');
    account.password = await hashPassword(password);
    account.verified = true;
    account.verifiedAt = new Date().toISOString();
  }
  await saveAccount(env, account);

  const project = await ghGetJson(env, `${P.projects}/${otp.claim.projectId}.json`);
  const club = await ghGetJson(env, `${P.clubs}/${otp.claim.clubId}.json`);
  const autoVerify = club && club.options && club.options.autoVerifyMagicLink !== false;
  const entry = {
    id: randomId('hr'),
    memberId: account.id, memberName: account.name,
    clubId: otp.claim.clubId, projectId: otp.claim.projectId,
    projectTitle: project ? project.title : null,
    date: project ? project.date : new Date().toISOString().slice(0, 10),
    hours: otp.claim.hours,
    description: project ? `Attended: ${project.title}` : 'Service event',
    status: autoVerify ? 'verified' : 'pending',
    source: 'magic-link',
    submittedAt: new Date().toISOString(),
    verifiedAt: autoVerify ? new Date().toISOString() : null,
    verifiedBy: autoVerify ? 'magic-link' : null,
  };
  await writeHour(env, entry);

  if (project && !project.attendees.includes(account.id)) {
    project.attendees.push(account.id);
    await ghPutJson(env, `${P.projects}/${project.id}.json`, project, `cmp: attendee ${project.id}`);
  }

  await ghDelete(env, `${P.otp}/${otpId}.json`);
  const token = await signJWT({ aid: account.id, email: account.email }, env.JWT_SECRET);
  await audit(env, { action: 'JOIN_COMPLETE', email: account.email, projectId: otp.claim.projectId, hours: entry.hours });
  return ok({ token, account: scrubAccount(account), hoursEntry: entry });
}

// ══ HOURS ═══════════════════════════════════════════════════════════════
function hoursPath(entry) {
  const d = new Date(entry.date + 'T00:00:00');
  return `${P.hours}/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${entry.id}.json`;
}
async function writeHour(env, entry) {
  await ghPutJson(env, hoursPath(entry), entry, `cmp: hours ${entry.id}`);
}

async function routeListHours(env, request, clubId, qs) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const role = roleOnClub(me, clubId);
  if (!role) return err('Forbidden', 403);
  const status = qs.get('status');
  const memberId = qs.get('memberId');
  const files = await ghListAll(env, P.hours);
  const entries = [];
  for (const f of files) {
    const e = await ghGetJson(env, f.path);
    if (!e || e.clubId !== clubId) continue;
    if (status && e.status !== status) continue;
    if (memberId && e.memberId !== memberId) continue;
    if (role === 'student' && e.memberId !== me.id) continue;
    entries.push(e);
  }
  entries.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return ok({ entries });
}

async function routeLogHours(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const role = roleOnClub(me, clubId);
  if (!role) return err('Forbidden', 403);
  const { memberId, date, hours, description, projectId } = body;
  if (!date || !hours) return err('Date and hours are required.');
  const targetMemberId = memberId || me.id;
  if (role === 'student' && targetMemberId !== me.id) return err('Students can only log their own hours.', 403);
  const targetAcct = await ghGetJson(env, `${P.accounts}/${targetMemberId}.json`);
  if (!targetAcct) return err('Member not found.', 404);
  const selfLog = targetMemberId === me.id;
  const autoVerify = OFFICER_ROLES.includes(role) && !selfLog;
  const entry = {
    id: randomId('hr'),
    memberId: targetMemberId, memberName: targetAcct.name,
    clubId, projectId: projectId || null, date, hours: Number(hours),
    description: (description || '').trim(),
    status: autoVerify ? 'verified' : 'pending',
    source: 'manual',
    submittedAt: new Date().toISOString(), submittedBy: me.id,
    verifiedAt: autoVerify ? new Date().toISOString() : null,
    verifiedBy: autoVerify ? me.id : null,
  };
  await writeHour(env, entry);
  await audit(env, { action: 'HOURS_LOG', clubId, memberId: targetMemberId, by: me.email, hours: entry.hours, status: entry.status });
  return ok({ entry });
}

async function routeVerifyHour(env, request, clubId, hid, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!VERIFIER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const files = await ghListAll(env, P.hours);
  const target = files.find(f => f.path.endsWith('/' + hid + '.json'));
  if (!target) return err('Entry not found.', 404);
  const entry = await ghGetJson(env, target.path);
  if (!entry || entry.clubId !== clubId) return err('Entry not found.', 404);
  const action = body.action;
  if (action === 'verify') {
    entry.status = 'verified';
    entry.verifiedAt = new Date().toISOString();
    entry.verifiedBy = me.id;
    entry.rejectedReason = null;
  } else if (action === 'reject') {
    entry.status = 'rejected';
    entry.rejectedReason = (body.reason || '').trim();
    entry.verifiedBy = me.id;
    entry.verifiedAt = new Date().toISOString();
  } else { return err('Invalid action.'); }
  await ghPutJson(env, target.path, entry, `cmp: hours ${action} ${hid}`);
  await audit(env, { action: 'HOURS_' + action.toUpperCase(), clubId, by: me.email, hid });
  return ok({ entry });
}

// ══ NOMINATIONS ═════════════════════════════════════════════════════════
async function routeListNominations(env, request, clubId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!roleOnClub(me, clubId)) return err('Forbidden', 403);
  const files = await ghListDir(env, P.nominations);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const n = await ghGetJson(env, `${P.nominations}/${f.name}`);
    if (n && n.clubId === clubId) items.push(n);
  }
  items.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
  return ok({ nominations: items });
}

async function routeCreateNomination(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!OFFICER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const { nomineeName, nomineeGrade, month, year, writeup } = body;
  if (!nomineeName || !month || !year || !writeup) return err('Missing fields.');
  const nom = {
    id: randomId('nom'), clubId,
    nomineeName: nomineeName.trim(),
    nomineeGrade: nomineeGrade || null,
    month, year: Number(year),
    writeup: writeup.trim(),
    submittedBy: me.id, submittedByName: me.name,
    submittedAt: new Date().toISOString(),
    status: 'submitted',
  };
  await ghPutJson(env, `${P.nominations}/${nom.id}.json`, nom, `cmp: nomination ${nom.id}`);
  await audit(env, { action: 'NOMINATION_SUBMIT', clubId, by: me.email });
  return ok({ nomination: nom });
}

// ══ COMPETITIONS ════════════════════════════════════════════════════════
async function routeListContests() {
  return ok({ contests: DCON_CONTESTS });
}

async function routeListCompetitions(env, request, clubId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!roleOnClub(me, clubId)) return err('Forbidden', 403);
  const files = await ghListDir(env, P.competitions);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const c = await ghGetJson(env, `${P.competitions}/${f.name}`);
    if (c && c.clubId === clubId) items.push(c);
  }
  return ok({ competitions: items });
}

async function routeSubmitCompetition(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!OFFICER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const { contestId, title, year, notes, fileUrl } = body;
  const contest = DCON_CONTESTS.find(c => c.id === contestId);
  if (!contest || !contest.open) return err('Contest not open.');
  if (!title) return err('Submission title required.');
  const sub = {
    id: randomId('comp'), clubId, contestId, contestName: contest.name,
    title: title.trim(), year: Number(year) || new Date().getFullYear(),
    notes: (notes || '').trim(), fileUrl: (fileUrl || '').trim() || null,
    submittedBy: me.id, submittedByName: me.name,
    submittedAt: new Date().toISOString(), status: 'submitted',
  };
  await ghPutJson(env, `${P.competitions}/${sub.id}.json`, sub, `cmp: competition ${sub.id}`);
  await audit(env, { action: 'COMPETITION_SUBMIT', clubId, by: me.email, contestId });
  return ok({ submission: sub });
}

// ══ FORMS ═══════════════════════════════════════════════════════════════
async function routeListForms(env, request) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const files = await ghListDir(env, P.forms);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const form = await ghGetJson(env, `${P.forms}/${f.name}`);
    if (form && form.open) items.push(form);
  }
  return ok({ forms: items });
}

async function routeSubmitForm(env, request, formId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const form = await ghGetJson(env, `${P.forms}/${formId}.json`);
  if (!form || !form.open) return err('Form not open.', 410);
  const sub = {
    id: randomId('fsub'), formId, formTitle: form.title,
    clubId: body.clubId || null,
    submittedBy: me.id, submittedByName: me.name, submittedEmail: me.email,
    fields: body.fields || {},
    submittedAt: new Date().toISOString(),
  };
  await ghPutJson(env, `${P.formSubs}/${sub.id}.json`, sub, `cmp: form sub ${sub.id}`);
  await audit(env, { action: 'FORM_SUBMIT', by: me.email, formId });
  return ok({ submission: sub });
}

// ══ ANNOUNCEMENTS ═══════════════════════════════════════════════════════
async function routeListAnnouncements(env, request) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const files = await ghListDir(env, P.announcements);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const a = await ghGetJson(env, `${P.announcements}/${f.name}`);
    if (a) items.push(a);
  }
  items.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  return ok({ announcements: items });
}

// ══ CERTIFICATES ════════════════════════════════════════════════════════
function nextCertId(year, seq) {
  return `MOA-${String(year).slice(-2)}-${String(seq).padStart(6, '0')}`;
}

async function routeIssueCertificate(env, request, clubId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!OFFICER_ROLES.includes(roleOnClub(me, clubId))) return err('Officers only.', 403);
  const { memberId, kind, totalHours, period } = body;
  if (!memberId || !kind) return err('Missing fields.');
  const member = await ghGetJson(env, `${P.accounts}/${memberId}.json`);
  if (!member) return err('Member not found.', 404);
  const club = await ghGetJson(env, `${P.clubs}/${clubId}.json`);
  const year = new Date().getFullYear();
  const files = await ghListDir(env, P.certificates);
  const yearCount = files.filter(f => f.name.includes(`MOA-${String(year).slice(-2)}-`)).length;
  const certId = nextCertId(year, yearCount + 1);
  const cert = {
    id: certId,
    memberId, memberName: member.name,
    clubId, clubName: club ? club.name : null,
    school: club ? club.school : null, state: club ? club.state : null,
    kind, totalHours: totalHours != null ? Number(totalHours) : null,
    period: period || null,
    issuedBy: me.id, issuedByName: me.name,
    issuedAt: new Date().toISOString(),
    verifyUrl: `${PORTAL_URL}/verify?id=${certId}`,
  };
  await ghPutJson(env, `${P.certificates}/${certId}.json`, cert, `cmp: cert ${certId}`);
  await audit(env, { action: 'CERT_ISSUE', clubId, by: me.email, certId, memberId });
  return ok({ certificate: cert });
}

async function routeListCertificates(env, request, clubId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!roleOnClub(me, clubId)) return err('Forbidden', 403);
  const files = await ghListDir(env, P.certificates);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const c = await ghGetJson(env, `${P.certificates}/${f.name}`);
    if (c && c.clubId === clubId) items.push(c);
  }
  items.sort((a, b) => (b.issuedAt || '').localeCompare(a.issuedAt || ''));
  return ok({ certificates: items });
}

async function routeVerifyCertificate(env, certId) {
  if (!certId) return err('Missing cert ID.');
  const cert = await ghGetJson(env, `${P.certificates}/${certId}.json`);
  if (!cert) return err('No certificate matches that ID.', 404);
  return ok({
    id: cert.id, memberName: cert.memberName,
    clubName: cert.clubName, school: cert.school, state: cert.state,
    kind: cert.kind, totalHours: cert.totalHours, period: cert.period,
    issuedAt: cert.issuedAt,
    issuer: 'MO-ARK District of Key Club International',
  });
}

// ══ LEADERBOARD ═════════════════════════════════════════════════════════
async function routeLeaderboard(env, request, qs) {
  const since = qs.get('since') || `${new Date().getFullYear()}-01-01`;
  const files = await ghListAll(env, P.hours);
  const byClub = new Map();
  for (const f of files) {
    const e = await ghGetJson(env, f.path);
    if (!e || e.status !== 'verified') continue;
    if (e.date < since) continue;
    const cur = byClub.get(e.clubId) || { clubId: e.clubId, projects: new Set(), hours: 0 };
    cur.hours += Number(e.hours) || 0;
    if (e.projectId) cur.projects.add(e.projectId);
    byClub.set(e.clubId, cur);
  }
  const rows = [];
  for (const [clubId, agg] of byClub) {
    const club = await ghGetJson(env, `${P.clubs}/${clubId}.json`);
    rows.push({
      clubId, clubName: club ? club.name : '(unknown)',
      school: club ? club.school : null, state: club ? club.state : null,
      verifiedHours: agg.hours, verifiedProjects: agg.projects.size,
    });
  }
  rows.sort((a, b) => b.verifiedProjects - a.verifiedProjects || b.verifiedHours - a.verifiedHours);
  return ok({ leaderboard: rows, since });
}

// ══ CRON ════════════════════════════════════════════════════════════════
async function cronRemindAdvisors(env) {
  const files = await ghListAll(env, P.hours);
  const pendingByClub = new Map();
  for (const f of files) {
    const e = await ghGetJson(env, f.path);
    if (!e || e.status !== 'pending') continue;
    pendingByClub.set(e.clubId, (pendingByClub.get(e.clubId) || 0) + 1);
  }
  const accounts = await ghListDir(env, P.accounts);
  for (const af of accounts) {
    if (!af.name.endsWith('.json') || af.name === '_index.json') continue;
    const a = await ghGetJson(env, `${P.accounts}/${af.name}`);
    if (!a || !a.verified) continue;
    const advisorClubs = (a.memberships || []).filter(m => m.role === 'advisor');
    let total = 0;
    const lines = [];
    for (const m of advisorClubs) {
      const n = pendingByClub.get(m.clubId) || 0;
      if (n > 0) {
        const club = await ghGetJson(env, `${P.clubs}/${m.clubId}.json`);
        lines.push(`${club ? club.name : m.clubId}: ${n} pending`);
        total += n;
      }
    }
    if (total === 0) continue;
    await sendEmail(env, a.email,
      `${total} service-hour ${total === 1 ? 'entry needs' : 'entries need'} your review`,
      emailFrame('Pending hours', `
        <p>Hi ${escapeHtml(a.name)},</p>
        <p>You have <strong>${total}</strong> pending service-hour ${total === 1 ? 'entry' : 'entries'} to review:</p>
        <ul>${lines.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
        <p style="margin: 28px 0;"><a href="${PORTAL_URL}/hours" style="display: inline-block; background: #1a2a3a; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600;">Review in CMP</a></p>
      `),
      `You have ${total} pending hours to review. ${PORTAL_URL}/hours`
    );
  }
}

// ══ CMP ADMIN BRIDGE (DCC-authenticated oversight app) ═══════════════════
// The DCC "CMP" app calls these with the signed-in officer's DCC portal token.
// We verify that token here with the shared DCC AUTH_SECRET (set as
// env.DCC_AUTH_SECRET) and only allow these roles.
const CMP_ADMIN_ROLES = ['webmaster', 'governor', 'international-trustee', 'adult-treasurer', 'district-admin', 'adult-member'];
const CONTACT_NOTIFY  = ['clanderson8247@sbcglobal.net', 'moarkkeyclubgovernor@gmail.com', 'moarkkeyclubwebmaster@gmail.com']; // District Administrator, Governor, Webmaster

function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

async function getDccAdmin(env, request) {
  const h = request.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token || token.indexOf('.') < 0) return null;
  const secret = env.DCC_AUTH_SECRET;
  if (!secret) return null;
  const [bodyB64, sig] = token.split('.');
  if (!bodyB64 || !sig) return null;
  if ((await hmacSign(secret, bodyB64)) !== sig) return null;   // HMAC matches DCC vHmac byte-for-byte
  let p; try { p = JSON.parse(td.decode(b64uToBytes(bodyB64))); } catch (_) { return null; }
  if (!p || !p.role) return null;
  if (p.exp && Date.now() > p.exp) return null;                 // DCC exp is ms epoch
  if (!CMP_ADMIN_ROLES.includes(p.role)) return null;
  return p;                                                     // { email, role, division, exp }
}
function dccIsWebmaster(admin) { return !!admin && admin.role === 'webmaster'; }

async function routeAdminStats(env, request) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  const [clubFiles, acctFiles, projFiles] = await Promise.all([
    ghListDir(env, P.clubs), ghListDir(env, P.accounts), ghListDir(env, P.projects),
  ]);
  const schools = clubFiles.filter(f => f.name.endsWith('.json')).length;
  const projectsCompleted = projFiles.filter(f => f.name.endsWith('.json')).length;
  let students = 0;
  for (const f of acctFiles) {
    if (!f.name.endsWith('.json') || f.name === '_index.json') continue;
    const a = await ghGetJson(env, `${P.accounts}/${f.name}`);
    if (a && (a.memberships || []).some(m => m.role === 'student')) students++;
  }
  let hoursAwarded = 0;
  for (const hf of await ghListAll(env, P.hours)) {
    const e = await ghGetJson(env, hf.path);
    if (e && e.status === 'verified') hoursAwarded += Number(e.hours) || 0;
  }
  return ok({ stats: { schools, students, projectsCompleted, hoursAwarded: Math.round(hoursAwarded * 10) / 10 } });
}

async function routeAdminAdvisors(env, request) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  const clubCache = {};
  const advisors = [];
  for (const f of await ghListDir(env, P.accounts)) {
    if (!f.name.endsWith('.json') || f.name === '_index.json') continue;
    const a = await ghGetJson(env, `${P.accounts}/${f.name}`);
    if (!a || !a.verified) continue;
    const adv = (a.memberships || []).filter(m => m.role === 'advisor');
    if (!adv.length) continue;
    const clubs = [];
    for (const m of adv) {
      if (!(m.clubId in clubCache)) clubCache[m.clubId] = await ghGetJson(env, `${P.clubs}/${m.clubId}.json`);
      const c = clubCache[m.clubId];
      if (c) clubs.push({ id: c.id, name: c.name, school: c.school });
    }
    advisors.push({ accountId: a.id, name: a.name, email: a.email, clubs });
  }
  advisors.sort((x, y) => (x.name || '').localeCompare(y.name || ''));
  return ok({ advisors });
}

async function routeAdminImpersonate(env, request, body) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  const accountId = body && body.accountId;
  if (!accountId) return err('accountId required');
  const acct = await ghGetJson(env, `${P.accounts}/${accountId}.json`);
  if (!acct || !acct.verified) return err('Advisor account not found', 404);
  if (!(acct.memberships || []).some(m => m.role === 'advisor')) return err('Not an advisor account', 400);
  // Mint a normal advisor session token (full access), valid 12h. 'imp' records the actor.
  const token = await signJWT({ aid: acct.id, email: acct.email, imp: admin.email }, env.JWT_SECRET, 60 * 60 * 12);
  await audit(env, { action: 'IMPERSONATE', target: acct.email, targetId: acct.id, by: admin.email, role: admin.role });
  return ok({ token, account: { id: acct.id, name: acct.name, email: acct.email } });
}

async function routeCreateAnnouncement(env, request, body) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  if (!dccIsWebmaster(admin)) return err('Only the webmaster can post announcements', 403);
  const title = (body.title || '').trim();
  const text  = (body.body || '').trim();
  if (!title && !text) return err('Title or body required');
  const ann = {
    id: randomId('ann'), title, body: text,
    link: body.link ? String(body.link).trim() : null,
    publishedBy: admin.email, publishedAt: new Date().toISOString(),
  };
  await ghPutJson(env, `${P.announcements}/${ann.id}.json`, ann, `cmp: announcement ${ann.id}`);
  await audit(env, { action: 'ANNOUNCE_CREATE', id: ann.id, by: admin.email });
  return ok({ announcement: ann });
}

async function routeDeleteAnnouncement(env, request, id) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  if (!dccIsWebmaster(admin)) return err('Only the webmaster can remove announcements', 403);
  await ghDelete(env, `${P.announcements}/${id}.json`, `cmp: delete announcement ${id}`);
  await audit(env, { action: 'ANNOUNCE_DELETE', id, by: admin.email });
  return ok({ deleted: true });
}

async function routeAdminListAnnouncements(env, request) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  const items = [];
  for (const f of await ghListDir(env, P.announcements)) {
    if (!f.name.endsWith('.json')) continue;
    const a = await ghGetJson(env, `${P.announcements}/${f.name}`);
    if (a) items.push(a);
  }
  items.sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
  return ok({ announcements: items });
}

async function routeListContacts(env, request) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  const items = [];
  for (const f of await ghListDir(env, P.contacts)) {
    if (!f.name.endsWith('.json')) continue;
    const c = await ghGetJson(env, `${P.contacts}/${f.name}`);
    if (c) items.push(c);
  }
  items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  return ok({ contacts: items });
}

async function routeSubmitContact(env, request, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  const subject = (body.subject || '').trim() || '(no subject)';
  const message = (body.message || '').trim();
  if (!message) return err('Message required');
  const contact = {
    id: randomId('contact'), subject, message,
    fromName: me.name, fromEmail: me.email, fromId: me.id,
    clubId: (me.memberships && me.memberships[0] && me.memberships[0].clubId) || null,
    createdAt: new Date().toISOString(), status: 'open',
  };
  await ghPutJson(env, `${P.contacts}/${contact.id}.json`, contact, `cmp: contact ${contact.id}`);
  const html = `<p><strong>New CMP question from ${escHtml(me.name)} (${escHtml(me.email)})</strong></p>`
    + `<p><strong>Subject:</strong> ${escHtml(subject)}</p><p>${escHtml(message).replace(/\n/g, '<br>')}</p>`;
  await sendEmail(env, CONTACT_NOTIFY, `CMP question: ${subject}`, html, `${me.name} (${me.email})\n\n${subject}\n\n${message}`).catch(() => {});
  await audit(env, { action: 'CONTACT_SUBMIT', id: contact.id, by: me.email });
  return ok({ contact: { id: contact.id } });
}

// A DLC form submission from a club officer. The form schema lives in the
// frontend (dlc-forms.json); the worker just records what was submitted,
// with the certification acknowledgments, and notifies the district.
async function routeSubmitDlcForm(env, request, formId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!(me.memberships || []).some(m => OFFICER_ROLES.includes(m.role))) return err('Only club officers can submit forms', 403);
  const clubId = body.clubId || (me.memberships && me.memberships[0] && me.memberships[0].clubId);
  if (!clubId) return err('No club on your account');
  const club = await ghGetJson(env, `${P.clubs}/${clubId}.json`);
  const cert = body.certification || {};
  if (!cert.accurate || !cert.authority) return err('Both certification acknowledgments are required');
  const sub = {
    id: randomId('dlcsub'),
    formId, formTitle: body.formTitle || formId, group: body.group || null,
    clubId, clubName: club ? club.name : null, school: club ? club.school : null,
    fields: body.fields || {},
    certification: { accurate: true, authority: true, at: new Date().toISOString(), by: me.email, byName: me.name },
    submittedBy: me.email, submittedByName: me.name, submittedAt: new Date().toISOString(),
    status: 'submitted', hasPdf: false, files: [],
  };
  // Accept the multi-file shape (body.files[]) and the legacy single (body.pdfBase64).
  let incoming = Array.isArray(body.files) ? body.files : (body.pdfBase64 ? [{ name: body.fileName, pdfBase64: body.pdfBase64 }] : []);
  incoming = incoming.filter(f => f && f.pdfBase64).slice(0, 40);
  let fi = 0;
  for (const f of incoming) {
    const key = `${sub.id}-${fi}`;
    try {
      await ghPutB64(env, `${P.dlcSubPdfs}/${key}.pdf`, f.pdfBase64, `cmp: dlc pdf ${key}`);
      sub.files.push({ name: String(f.name || `file-${fi + 1}.pdf`).slice(0, 160), key });
      fi++;
    } catch (_) {}
  }
  sub.hasPdf = sub.files.length > 0;
  sub.fileCount = sub.files.length;
  await ghPutJson(env, `${P.dlcSubs}/${sub.id}.json`, sub, `cmp: dlc ${sub.formId} ${club ? club.name : ''}`);
  const html = `<p><strong>${escHtml(sub.formTitle)}</strong> submitted by ${escHtml(me.name)} (${escHtml(me.email)})`
    + `${club ? ' for ' + escHtml(club.name) : ''} — ${sub.fileCount} file${sub.fileCount === 1 ? '' : 's'} attached.</p><p>Open it in the DCC Club Management Portal.</p>`;
  await sendEmail(env, CONTACT_NOTIFY, `DLC form submitted: ${sub.formTitle}`, html, `${sub.formTitle} submitted by ${me.name} (${me.email})`).catch(() => {});
  await audit(env, { action: 'DLC_SUBMIT', id: sub.id, formId, clubId, by: me.email });
  return ok({ submission: { id: sub.id } });
}

async function routeAdminDlcSubmissions(env, request) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return err('Not authorized', 403);
  const items = [];
  for (const f of await ghListDir(env, P.dlcSubs)) {
    if (!f.name.endsWith('.json')) continue;
    const s = await ghGetJson(env, `${P.dlcSubs}/${f.name}`);
    if (s) items.push(s);
  }
  items.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
  return ok({ submissions: items });
}

// ── Cross-device DLC form drafts (Cloudflare KV). Falls back to a no-op if the
// DRAFTS KV namespace isn't bound, so the frontend's localStorage still works.
function draftKey(me, formId) {
  const clubId = (me.memberships && me.memberships[0] && me.memberships[0].clubId) || 'none';
  return `draft:${me.id}:${clubId}:${formId}`;
}
async function routeGetDraft(env, request, formId) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!env.DRAFTS) return ok({ draft: null });
  const raw = await env.DRAFTS.get(draftKey(me, formId));
  return ok({ draft: raw ? JSON.parse(raw) : null });
}
async function routePutDraft(env, request, formId, body) {
  const me = await getAuth(env, request);
  if (!me) return err('Not authenticated', 401);
  if (!env.DRAFTS) return ok({ saved: false, kv: false });
  const key = draftKey(me, formId);
  if (body.data == null) { await env.DRAFTS.delete(key); return ok({ cleared: true }); }
  await env.DRAFTS.put(key, JSON.stringify({ data: body.data, at: Date.now() }), { expirationTtl: 60 * 60 * 24 * 60 });
  return ok({ saved: true, kv: true });
}
async function routeServeDlcPdf(env, request, id) {
  const admin = await getDccAdmin(env, request);
  if (!admin) return new Response('Not authorized', { status: 403, headers: CORS });
  const res = await fetch(
    `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${P.dlcSubPdfs}/${id}.pdf?ref=${GITHUB_BRANCH}`,
    { headers: await ghHeaders(env, 'application/vnd.github.raw') }
  );
  if (!res.ok) return new Response('Not found', { status: 404, headers: CORS });
  const buf = await res.arrayBuffer();
  return new Response(buf, { status: 200, headers: { ...CORS, 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${id}.pdf"` } });
}

// ══ ROUTER ══════════════════════════════════════════════════════════════
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let body = {};
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      try { body = await request.json(); } catch (_) { body = {}; }
    }
    try {
      if (path === '/auth/signup' && request.method === 'POST') return await routeSignup(env, body);
      if (path === '/auth/verify-otp' && request.method === 'POST') return await routeVerifyOtp(env, body);
      if (path === '/auth/set-password' && request.method === 'POST') return await routeSetPassword(env, body);
      if (path === '/auth/login' && request.method === 'POST') return await routeLogin(env, body);
      if (path === '/auth/password-reset' && request.method === 'POST') return await routePasswordResetRequest(env, body);
      if (path === '/auth/officer-accept' && request.method === 'POST') return await routeOfficerAccept(env, body);
      if (path === '/join/start' && request.method === 'POST') return await routeJoinStart(env, body);
      if (path === '/join/verify' && request.method === 'POST') return await routeJoinVerify(env, body);
      if (path === '/me' && request.method === 'GET') return await routeMe(env, request);
      if (path === '/clubs' && request.method === 'POST') return await routeCreateClub(env, request, body);
      let m;
      if ((m = path.match(/^\/clubs\/([^\/]+)$/))) {
        if (request.method === 'GET') return await routeGetClub(env, request, m[1]);
        if (request.method === 'PATCH') return await routeUpdateClub(env, request, m[1], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/members$/))) {
        if (request.method === 'GET') return await routeListMembers(env, request, m[1]);
        if (request.method === 'POST') return await routeAddOfficer(env, request, m[1], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/members\/([^\/]+)$/))) {
        if (request.method === 'PATCH') return await routeUpdateMember(env, request, m[1], m[2], body);
        if (request.method === 'DELETE') return await routeRemoveMember(env, request, m[1], m[2]);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/projects$/))) {
        if (request.method === 'GET') return await routeListProjects(env, request, m[1]);
        if (request.method === 'POST') return await routeCreateProject(env, request, m[1], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/projects\/([^\/]+)$/))) {
        if (request.method === 'PATCH') return await routeUpdateProject(env, request, m[1], m[2], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/projects\/([^\/]+)\/regen-link$/))) {
        if (request.method === 'POST') return await routeRegenerateMagicLink(env, request, m[1], m[2]);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/hours$/))) {
        if (request.method === 'GET') return await routeListHours(env, request, m[1], url.searchParams);
        if (request.method === 'POST') return await routeLogHours(env, request, m[1], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/hours\/([^\/]+)$/))) {
        if (request.method === 'PATCH') return await routeVerifyHour(env, request, m[1], m[2], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/nominations$/))) {
        if (request.method === 'GET') return await routeListNominations(env, request, m[1]);
        if (request.method === 'POST') return await routeCreateNomination(env, request, m[1], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/competitions$/))) {
        if (request.method === 'GET') return await routeListCompetitions(env, request, m[1]);
        if (request.method === 'POST') return await routeSubmitCompetition(env, request, m[1], body);
      }
      if ((m = path.match(/^\/clubs\/([^\/]+)\/certificates$/))) {
        if (request.method === 'GET') return await routeListCertificates(env, request, m[1]);
        if (request.method === 'POST') return await routeIssueCertificate(env, request, m[1], body);
      }
      if (path === '/contests' && request.method === 'GET') return await routeListContests();
      if (path === '/forms' && request.method === 'GET') return await routeListForms(env, request);
      if ((m = path.match(/^\/forms\/([^\/]+)\/submit$/)) && request.method === 'POST') return await routeSubmitForm(env, request, m[1], body);
      if (path === '/announcements' && request.method === 'GET') return await routeListAnnouncements(env, request);
      if (path === '/announcements' && request.method === 'POST') return await routeCreateAnnouncement(env, request, body);
      if ((m = path.match(/^\/announcements\/([^\/]+)$/)) && request.method === 'DELETE') return await routeDeleteAnnouncement(env, request, m[1]);
      if (path === '/contact' && request.method === 'POST') return await routeSubmitContact(env, request, body);
      if ((m = path.match(/^\/dlc-forms\/([^\/]+)\/submit$/)) && request.method === 'POST') return await routeSubmitDlcForm(env, request, decodeURIComponent(m[1]), body);
      if (path === '/admin/dlc-submissions' && request.method === 'GET') return await routeAdminDlcSubmissions(env, request);
      if ((m = path.match(/^\/dlc-drafts\/([^\/]+)$/))) {
        if (request.method === 'GET') return await routeGetDraft(env, request, decodeURIComponent(m[1]));
        if (request.method === 'PUT') return await routePutDraft(env, request, decodeURIComponent(m[1]), body);
      }
      if ((m = path.match(/^\/dlc-sub-pdf\/([^\/]+)$/)) && request.method === 'GET') return await routeServeDlcPdf(env, request, m[1]);
      if (path === '/admin/stats' && request.method === 'GET') return await routeAdminStats(env, request);
      if (path === '/admin/advisors' && request.method === 'GET') return await routeAdminAdvisors(env, request);
      if (path === '/admin/impersonate' && request.method === 'POST') return await routeAdminImpersonate(env, request, body);
      if (path === '/admin/contacts' && request.method === 'GET') return await routeListContacts(env, request);
      if (path === '/admin/announcements' && request.method === 'GET') return await routeAdminListAnnouncements(env, request);
      if (path === '/leaderboard' && request.method === 'GET') return await routeLeaderboard(env, request, url.searchParams);
      if ((m = path.match(/^\/verify\/([A-Z0-9-]+)$/)) && request.method === 'GET') {
        return await routeVerifyCertificate(env, m[1]);
      }
      if (path === '/' || path === '/health') return ok({ status: 'ok', service: 'moark-cmp-api' });
      return err('Not found', 404);
    } catch (e) {
      console.error('route fail', e);
      return err('Server error: ' + (e && e.message || 'unknown'), 500);
    }
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(cronRemindAdvisors(env));
  }
};
