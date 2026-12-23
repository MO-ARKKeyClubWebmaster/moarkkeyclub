/**
 * MO-ARK Judging Platform - Cloudflare Worker
 *
 * Judges sign in with a 5-digit numeric password, confirm their identity
 * with a displayed Confirmation ID, then reach a dashboard.
 *
 * Admins sign in with their DCC Vault credentials. Webmaster has write
 * access; governor / international-trustee / adult-* have read-only.
 *
 * DATA SAFETY (critical):
 * - Every judge write goes to BOTH judges/<id>.json AND judges-backup/<id>.json
 * - Every change is appended to logs/audit.json with before + after snapshot
 * - Daily cron saves a full snapshot of all records into snapshots/<yyyy-mm-dd>.json
 * - Admin can download a full JSON backup any time via /admin/backup
 */

const GITHUB_USER   = 'MO-ARKKeyClubWebmaster';
const GITHUB_REPO   = 'moarkkeyclub';
const GITHUB_BRANCH = 'data';
const PORTAL_URL    = 'https://judging.moarkkeyclub.org';

const P = {
  judges:       'judging/data/judges',
  judgesBackup: 'judging/data/judges-backup',
  events:       'judging/data/events',
  snapshots:    'judging/data/snapshots',
  audit:        'judging/logs/audit.json',
};

// Roles that can SIGN IN as admin
const ADMIN_ROLES_ALL = ['webmaster', 'governor', 'international-trustee', 'adult-treasurer', 'district-admin', 'adult-member', 'editor', 'treasurer', 'secretary'];
// Only webmaster can EDIT
const ADMIN_ROLES_WRITE = ['webmaster'];

// ══ UTIL ════════════════════════════════════════════════════════════════
const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age':       '86400',
};
const JSON_H = { 'Content-Type': 'application/json', ...CORS };
const ok  = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: JSON_H });
const err = (m, s = 400) => new Response(JSON.stringify({ error: m }), { status: s, headers: JSON_H });

const te = new TextEncoder();
const td = new TextDecoder();
function b64u(bytes) {
  const b = typeof bytes === 'string' ? btoa(bytes) : btoa(String.fromCharCode(...bytes));
  return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64uToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return new Uint8Array([...bin].map(c => c.charCodeAt(0)));
}
function toHex(bytes) { return [...bytes].map(b => b.toString(16).padStart(2, '0')).join(''); }
function randomId(prefix = '') {
  return (prefix ? prefix + '_' : '') + toHex(crypto.getRandomValues(new Uint8Array(12)));
}
async function hmacSign(secret, data) {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(data));
  return b64u(new Uint8Array(sig));
}
async function signJWT(payload, secret, ttlSec = 60 * 60 * 24) {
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
  if (await hmacSign(secret, `${h}.${p}`) !== sig) return null;
  try {
    const payload = JSON.parse(td.decode(b64uToBytes(p)));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (_) { return null; }
}

// ══ GITHUB STORAGE ══════════════════════════════════════════════════════
async function ghHeaders(env, accept = 'application/vnd.github+json') {
  return { 'Authorization': `Bearer ${env.GITHUB_TOKEN}`, 'Accept': accept, 'User-Agent': 'moark-judging-api' };
}
async function ghGetJson(env, path) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: await ghHeaders(env, 'application/vnd.github.raw') });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GH GET ${path} ${res.status}`);
  try { return JSON.parse(await res.text()); } catch (_) { return null; }
}
async function ghGetSha(env, path) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: await ghHeaders(env) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GH SHA ${path} ${res.status}`);
  return (await res.json()).sha || null;
}
async function ghPutJsonOnce(env, path, obj, message, sha) {
  const content = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj, null, 2))));
  const body = { message: message || `judging: ${path}`, content, branch: GITHUB_BRANCH };
  if (sha) body.sha = sha;
  const res = await fetch(`https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}`,
    { method: 'PUT', headers: { ...(await ghHeaders(env)), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res;
}

// Hardened write: sha-conflict retry + read-back verification. A write is not
// "done" until the stored bytes match what we meant to write.
async function ghPutJson(env, path, obj, message) {
  const want = JSON.stringify(obj);
  let sha = await ghGetSha(env, path);
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await ghPutJsonOnce(env, path, obj, message, sha);
    if (res.ok) { lastErr = null; break; }
    const t = await res.text();
    // 409 (sha conflict) or 422 (stale sha) → re-read sha and retry
    if ((res.status === 409 || res.status === 422) && attempt < 3) {
      sha = await ghGetSha(env, path);
      lastErr = new Error(`GH PUT ${path} ${res.status}`);
      continue;
    }
    throw new Error(`GH PUT ${path} ${res.status}: ${t.slice(0, 200)}`);
  }
  if (lastErr) throw lastErr;
  // Read back + verify (one forced rewrite if the first check doesn't match)
  for (let v = 0; v < 2; v++) {
    const check = await ghGetJson(env, path);
    if (check && JSON.stringify(check) === want) return true;
    const freshSha = await ghGetSha(env, path);
    const res = await ghPutJsonOnce(env, path, obj, (message || '') + ' (reverify)', freshSha);
    if (!res.ok && v === 1) { const t = await res.text(); throw new Error(`GH PUT reverify ${path} ${res.status}: ${t.slice(0,200)}`); }
  }
  return true;
}
async function ghDelete(env, path, message) {
  const sha = await ghGetSha(env, path);
  if (!sha) return false;
  const res = await fetch(`https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${path}`,
    { method: 'DELETE', headers: { ...(await ghHeaders(env)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: message || `judging: delete ${path}`, sha, branch: GITHUB_BRANCH }) });
  return res.ok;
}
async function ghListDir(env, dir) {
  const url = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/${dir}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: await ghHeaders(env) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GH LS ${dir} ${res.status}`);
  const arr = await res.json();
  return Array.isArray(arr) ? arr : [];
}

// ══ AUDIT ═══════════════════════════════════════════════════════════════
async function audit(env, entry) {
  try {
    const log = (await ghGetJson(env, P.audit)) || [];
    log.push({ ts: new Date().toISOString(), ...entry });
    const trimmed = log.length > 10000 ? log.slice(log.length - 10000) : log;
    await ghPutJson(env, P.audit, trimmed, `judging: audit ${entry.action}`);
  } catch (e) { console.error('audit fail', e); }
}


// ══ DCC TOKEN VERIFIER ══════════════════════════════════════════════════
// DCC's moark-portal-api signs sessions with AUTH_SECRET using HMAC-SHA256
// over a base64(JSON) payload. Format: "<b64body>.<hmac-b64>".
// Here we mirror its b64 (standard, not url-safe) encoding to validate.
function _dccB64urlFromBytes(buf) {
  const b = new Uint8Array(buf); let bin = '';
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function _dccBytesFromB64url(str) {
  str = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function _dccHmac(msg, secret) {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, te.encode(msg));
  return _dccB64urlFromBytes(sig);
}
async function verifyDccToken(token, secret) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const dot = token.lastIndexOf('.');
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!body || !sig) return null;
  const expected = await _dccHmac(body, secret);
  if (sig !== expected) return null;
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(_dccBytesFromB64url(body))); }
  catch (_) { return null; }
  if (payload && payload.exp && Date.now() > payload.exp) return null;
  return payload;
}

// ══ ADMIN SSO (bridge: DCC session → judging admin JWT) ═════════════════
async function routeAdminSso(env, request) {
  if (!env.DCC_AUTH_SECRET) return err('DCC_AUTH_SECRET not configured on this worker.', 500);
  const h = request.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return err('Missing DCC session token.', 401);
  const dccPayload = await verifyDccToken(token, env.DCC_AUTH_SECRET);
  if (!dccPayload) return err('Invalid or expired DCC session.', 401);
  const role = dccPayload.role;
  if (!ADMIN_ROLES_ALL.includes(role)) return err('Your role does not have access to the judging platform.', 403);
  const canWrite = ADMIN_ROLES_WRITE.includes(role);
  const adminToken = await signJWT({
    kind: 'admin', sub: dccPayload.email || dccPayload.username,
    name: dccPayload.name, role, canWrite,
  }, env.JWT_SECRET, 60 * 60 * 8);
  await audit(env, { action: 'ADMIN_SSO', by: dccPayload.email || dccPayload.username, role });
  return ok({ token: adminToken, admin: { name: dccPayload.name, role, canWrite } });
}

// ══ ADMIN AUTH (bridges to DCC) ═════════════════════════════════════════
async function routeAdminLogin(env, body) {
  const { identifier, password } = body;
  if (!identifier || !password) return err('Username/email and password required.');
  const dccUrl = env.DCC_AUTH_URL || 'https://moark-portal-api.moarkkeyclubwebmaster.workers.dev';
  let res;
  try {
    res = await fetch(dccUrl + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
    });
  } catch (e) { return err('Unable to reach DCC auth service.', 502); }
  if (!res.ok) return err('Incorrect username/email or password.', 401);
  const data = await res.json();
  if (!data || !data.session) return err('Incorrect username/email or password.', 401);
  const role = data.session.role;
  if (!ADMIN_ROLES_ALL.includes(role)) return err('Your role does not have access to the judging platform.', 403);
  const canWrite = ADMIN_ROLES_WRITE.includes(role);
  const adminToken = await signJWT({
    kind: 'admin', sub: data.session.email || data.session.username || identifier,
    name: data.session.name, role, canWrite,
  }, env.JWT_SECRET, 60 * 60 * 8);
  await audit(env, { action: 'ADMIN_LOGIN', by: data.session.email || identifier, role });
  return ok({ token: adminToken, admin: { name: data.session.name, role, canWrite } });
}

async function getAdmin(env, request) {
  const h = request.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || payload.kind !== 'admin') return null;
  return payload;
}
function requireWrite(admin) { return admin && admin.canWrite; }

async function routeAdminMe(env, request) {
  const admin = await getAdmin(env, request);
  if (!admin) return err('Not authenticated', 401);
  return ok({ admin: { name: admin.name, role: admin.role, canWrite: admin.canWrite } });
}

// ══ EVENTS ══════════════════════════════════════════════════════════════
async function routeListEvents(env, request) {
  const admin = await getAdmin(env, request);
  if (!admin) return err('Not authenticated', 401);
  const files = await ghListDir(env, P.events);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const e = await ghGetJson(env, `${P.events}/${f.name}`);
    if (e) items.push(e);
  }
  items.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  return ok({ events: items });
}

async function routeCreateEvent(env, request, body) {
  const admin = await getAdmin(env, request);
  if (!requireWrite(admin)) return err('Webmaster only.', 403);
  if (!body.name) return err('Event name required.');
  const event = {
    id: randomId('evt'),
    name: body.name.trim(),
    date: body.date || null,
    description: (body.description || '').trim(),
    createdBy: admin.sub, createdAt: new Date().toISOString(),
  };
  await ghPutJson(env, `${P.events}/${event.id}.json`, event, `judging: event ${event.name}`);
  await audit(env, { action: 'EVENT_CREATE', by: admin.sub, eventId: event.id, name: event.name });
  return ok({ event });
}

async function routeUpdateEvent(env, request, id, body) {
  const admin = await getAdmin(env, request);
  if (!requireWrite(admin)) return err('Webmaster only.', 403);
  const event = await ghGetJson(env, `${P.events}/${id}.json`);
  if (!event) return err('Not found', 404);
  const before = { ...event };
  ['name', 'date', 'description'].forEach(k => { if (body[k] !== undefined) event[k] = body[k]; });
  event.updatedAt = new Date().toISOString();
  event.updatedBy = admin.sub;
  await ghPutJson(env, `${P.events}/${id}.json`, event, `judging: event update ${id}`);
  await audit(env, { action: 'EVENT_UPDATE', by: admin.sub, eventId: id, before, after: event });
  return ok({ event });
}

async function routeDeleteEvent(env, request, id) {
  const admin = await getAdmin(env, request);
  if (!requireWrite(admin)) return err('Webmaster only.', 403);
  const event = await ghGetJson(env, `${P.events}/${id}.json`);
  if (!event) return err('Not found', 404);
  await ghDelete(env, `${P.events}/${id}.json`, `judging: event delete ${id}`);
  await audit(env, { action: 'EVENT_DELETE', by: admin.sub, eventId: id, before: event });
  return ok({ ok: true });
}

// ══ JUDGES ══════════════════════════════════════════════════════════════
function validateJudgePayload(body) {
  if (!body.username || !body.username.trim()) return 'Username required.';
  if (!body.name || !body.name.trim()) return 'Name required.';
  if (!body.password || !/^\d{5}$/.test(body.password)) return 'Password must be exactly 5 digits.';
  if (!body.confirmationId || !String(body.confirmationId).trim()) return 'Confirmation ID required.';
  return null;
}

async function routeListJudges(env, request) {
  const admin = await getAdmin(env, request);
  if (!admin) return err('Not authenticated', 401);
  const files = await ghListDir(env, P.judges);
  const items = [];
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const j = await ghGetJson(env, `${P.judges}/${f.name}`);
    if (j) items.push(j);
  }
  items.sort((a, b) => (a.eventName || '').localeCompare(b.eventName || '') || (a.timing || '').localeCompare(b.timing || ''));
  return ok({ judges: items });
}

async function writeJudgeWithBackup(env, judge, message) {
  // WRITE-THROUGH: primary + backup, so one corrupted write never loses data
  await ghPutJson(env, `${P.judges}/${judge.id}.json`, judge, message);
  await ghPutJson(env, `${P.judgesBackup}/${judge.id}.json`, judge, message + ' (backup)');
}

async function routeCreateJudge(env, request, body) {
  const admin = await getAdmin(env, request);
  if (!requireWrite(admin)) return err('Webmaster only.', 403);
  const invalid = validateJudgePayload(body);
  if (invalid) return err(invalid);

  // Uniqueness check on username
  const existing = await ghListDir(env, P.judges);
  for (const f of existing) {
    if (!f.name.endsWith('.json')) continue;
    const j = await ghGetJson(env, `${P.judges}/${f.name}`);
    if (j && j.username.toLowerCase() === body.username.trim().toLowerCase()) {
      return err('A judge with that username already exists.');
    }
  }

  let eventName = body.eventName || null;
  if (body.eventId) {
    const ev = await ghGetJson(env, `${P.events}/${body.eventId}.json`);
    if (ev) eventName = ev.name;
  }

  const judge = {
    id: randomId('jg'),
    username: body.username.trim(),
    password: body.password,
    confirmationId: String(body.confirmationId).trim(),
    name: body.name.trim(),
    eventId: body.eventId || null,
    eventName,
    timing: (body.timing || '').trim(),
    createdBy: admin.sub, createdAt: new Date().toISOString(),
  };
  await writeJudgeWithBackup(env, judge, `judging: judge ${judge.username}`);
  await audit(env, { action: 'JUDGE_CREATE', by: admin.sub, judgeId: judge.id, username: judge.username, after: judge });
  return ok({ judge });
}

async function routeUpdateJudge(env, request, id, body) {
  const admin = await getAdmin(env, request);
  if (!requireWrite(admin)) return err('Webmaster only.', 403);
  const judge = await ghGetJson(env, `${P.judges}/${id}.json`);
  if (!judge) {
    // Try recovering from backup
    const bk = await ghGetJson(env, `${P.judgesBackup}/${id}.json`);
    if (!bk) return err('Not found', 404);
    await ghPutJson(env, `${P.judges}/${id}.json`, bk, `judging: recover ${id}`);
  }
  const current = judge || await ghGetJson(env, `${P.judges}/${id}.json`);
  const before = { ...current };

  // Validation on changed fields
  if (body.password != null && !/^\d{5}$/.test(body.password)) return err('Password must be exactly 5 digits.');
  if (body.username != null && !body.username.trim()) return err('Username cannot be empty.');
  if (body.name != null && !body.name.trim()) return err('Name cannot be empty.');

  ['username','password','confirmationId','name','timing'].forEach(k => {
    if (body[k] !== undefined) current[k] = typeof body[k] === 'string' ? body[k].trim() : body[k];
  });
  if (body.eventId !== undefined) {
    current.eventId = body.eventId || null;
    if (body.eventId) {
      const ev = await ghGetJson(env, `${P.events}/${body.eventId}.json`);
      current.eventName = ev ? ev.name : null;
    } else { current.eventName = null; }
  }
  current.updatedAt = new Date().toISOString();
  current.updatedBy = admin.sub;
  await writeJudgeWithBackup(env, current, `judging: judge update ${current.username}`);
  await audit(env, { action: 'JUDGE_UPDATE', by: admin.sub, judgeId: id, before, after: current });
  return ok({ judge: current });
}

async function routeDeleteJudge(env, request, id) {
  const admin = await getAdmin(env, request);
  if (!requireWrite(admin)) return err('Webmaster only.', 403);
  const judge = await ghGetJson(env, `${P.judges}/${id}.json`);
  if (!judge) return err('Not found', 404);
  await ghDelete(env, `${P.judges}/${id}.json`, `judging: judge delete ${judge.username}`);
  // Keep the backup so data is never fully gone; move to deleted bucket by flagging
  const tombstone = { ...judge, deletedAt: new Date().toISOString(), deletedBy: admin.sub };
  await ghPutJson(env, `${P.judgesBackup}/${id}.json`, tombstone, `judging: tombstone ${judge.username}`);
  await audit(env, { action: 'JUDGE_DELETE', by: admin.sub, judgeId: id, before: judge });
  return ok({ ok: true });
}

async function routeFullBackup(env, request) {
  const admin = await getAdmin(env, request);
  if (!admin) return err('Not authenticated', 401);
  const [judgeFiles, eventFiles] = await Promise.all([ghListDir(env, P.judges), ghListDir(env, P.events)]);
  const judges = [];
  for (const f of judgeFiles) { if (f.name.endsWith('.json')) { const j = await ghGetJson(env, `${P.judges}/${f.name}`); if (j) judges.push(j); } }
  const events = [];
  for (const f of eventFiles) { if (f.name.endsWith('.json')) { const e = await ghGetJson(env, `${P.events}/${f.name}`); if (e) events.push(e); } }
  const snapshot = { takenAt: new Date().toISOString(), judges, events };
  return new Response(JSON.stringify(snapshot, null, 2), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="judging-backup-${new Date().toISOString().slice(0,10)}.json"`, ...CORS },
  });
}

// ══ JUDGE AUTH ══════════════════════════════════════════════════════════
async function routeJudgeLogin(env, body) {
  const { username, password } = body;
  if (!username || !password) return err('Username and password required.');
  if (!/^\d{5}$/.test(password)) return err('Password must be 5 digits.');
  const files = await ghListDir(env, P.judges);
  let match = null;
  for (const f of files) {
    if (!f.name.endsWith('.json')) continue;
    const j = await ghGetJson(env, `${P.judges}/${f.name}`);
    if (j && j.username.toLowerCase() === username.trim().toLowerCase() && j.password === password) {
      match = j; break;
    }
  }
  if (!match) { await audit(env, { action: 'JUDGE_LOGIN_FAIL', username }); return err('Incorrect username or password.', 401); }
  // Short-lived pending token - judge must confirm with their Confirmation ID
  const pendingToken = await signJWT({ kind: 'pending', jid: match.id }, env.JWT_SECRET, 10 * 60);
  return ok({
    pendingToken,
    display: { name: match.name, eventName: match.eventName || null, timing: match.timing || null }
  });
}

async function routeJudgeConfirm(env, body) {
  const { pendingToken, confirmationId } = body;
  if (!pendingToken || !confirmationId) return err('Missing fields.');
  const payload = await verifyJWT(pendingToken, env.JWT_SECRET);
  if (!payload || payload.kind !== 'pending') return err('Session expired. Sign in again.', 401);
  const judge = await ghGetJson(env, `${P.judges}/${payload.jid}.json`);
  if (!judge) return err('Judge not found.', 404);
  if (String(judge.confirmationId).trim() !== String(confirmationId).trim()) {
    await audit(env, { action: 'JUDGE_CONFIRM_FAIL', judgeId: judge.id });
    return err('That confirmation ID does not match.', 401);
  }
  const session = await signJWT({ kind: 'judge', jid: judge.id }, env.JWT_SECRET, 60 * 60 * 10);
  await audit(env, { action: 'JUDGE_SIGNIN', judgeId: judge.id, username: judge.username });
  return ok({ token: session, judge: { id: judge.id, name: judge.name, username: judge.username, eventName: judge.eventName, timing: judge.timing } });
}

async function routeJudgeMe(env, request) {
  const h = request.headers.get('Authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || payload.kind !== 'judge') return err('Not authenticated', 401);
  const judge = await ghGetJson(env, `${P.judges}/${payload.jid}.json`);
  if (!judge) return err('Not found', 404);
  return ok({ judge: { id: judge.id, name: judge.name, username: judge.username, eventName: judge.eventName, timing: judge.timing } });
}

// ══ CRON: nightly snapshot ══════════════════════════════════════════════
async function cronSnapshot(env) {
  const [judgeFiles, eventFiles] = await Promise.all([ghListDir(env, P.judges), ghListDir(env, P.events)]);
  const judges = []; const events = [];
  for (const f of judgeFiles) { if (f.name.endsWith('.json')) { const j = await ghGetJson(env, `${P.judges}/${f.name}`); if (j) judges.push(j); } }
  for (const f of eventFiles) { if (f.name.endsWith('.json')) { const e = await ghGetJson(env, `${P.events}/${f.name}`); if (e) events.push(e); } }
  const date = new Date().toISOString().slice(0, 10);
  const snap = { takenAt: new Date().toISOString(), judges, events };
  await ghPutJson(env, `${P.snapshots}/${date}.json`, snap, `judging: snapshot ${date}`);
  await audit(env, { action: 'SNAPSHOT', date, judgeCount: judges.length, eventCount: events.length });
}

// ══ ROUTER ══════════════════════════════════════════════════════════════
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let body = {};
    if (['POST', 'PATCH', 'DELETE'].includes(request.method)) {
      try { body = await request.json(); } catch (_) { body = {}; }
    }
    try {
      if (path === '/' || path === '/health') return ok({ status: 'ok', service: 'moark-judging-api' });

      // Admin
      if (path === '/admin/sso' && request.method === 'POST') return await routeAdminSso(env, request);
      if (path === '/admin/login' && request.method === 'POST') return await routeAdminLogin(env, body);
      if (path === '/admin/me'    && request.method === 'GET')  return await routeAdminMe(env, request);
      if (path === '/admin/events' && request.method === 'GET') return await routeListEvents(env, request);
      if (path === '/admin/events' && request.method === 'POST') return await routeCreateEvent(env, request, body);
      if (path === '/admin/judges' && request.method === 'GET') return await routeListJudges(env, request);
      if (path === '/admin/judges' && request.method === 'POST') return await routeCreateJudge(env, request, body);
      if (path === '/admin/backup' && request.method === 'GET') return await routeFullBackup(env, request);
      let m;
      if ((m = path.match(/^\/admin\/events\/([^\/]+)$/))) {
        if (request.method === 'PATCH')  return await routeUpdateEvent(env, request, m[1], body);
        if (request.method === 'DELETE') return await routeDeleteEvent(env, request, m[1]);
      }
      if ((m = path.match(/^\/admin\/judges\/([^\/]+)$/))) {
        if (request.method === 'PATCH')  return await routeUpdateJudge(env, request, m[1], body);
        if (request.method === 'DELETE') return await routeDeleteJudge(env, request, m[1]);
      }

      // Judge
      if (path === '/judge/login'   && request.method === 'POST') return await routeJudgeLogin(env, body);
      if (path === '/judge/confirm' && request.method === 'POST') return await routeJudgeConfirm(env, body);
      if (path === '/judge/me'      && request.method === 'GET')  return await routeJudgeMe(env, request);

      return err('Not found', 404);
    } catch (e) {
      console.error('route fail', e);
      return err('Server error: ' + (e && e.message || 'unknown'), 500);
    }
  },
  async scheduled(controller, env, ctx) { ctx.waitUntil(cronSnapshot(env)); },
};
