/* CMP auth client. Session + token live in sessionStorage. */
const AUTH = (() => {
  const SESSION_KEY = 'cmp_user';
  const TOKEN_KEY   = 'cmp_token';

  function getUser()  { try { const r = sessionStorage.getItem(SESSION_KEY); return r ? JSON.parse(r) : null; } catch { return null; } }
  function getToken() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } }
  function setSession(token, account) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(account));
  }
  function clearSession() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem('cmp_club');
  }
  function authHeader() { const t = getToken(); return t ? { 'Authorization': 'Bearer ' + t } : {}; }

  async function signupStart(email, name) {
    return API.post('/auth/signup', { email, name });
  }
  async function verifyOtp(otpId, code) {
    return API.post('/auth/verify-otp', { otpId, code });
  }
  async function setPassword(setupToken, password) {
    const r = await API.post('/auth/set-password', { setupToken, password });
    if (r.token) setSession(r.token, r.account);
    return r;
  }
  async function login(email, password) {
    const r = await API.post('/auth/login', { email, password });
    if (r.token) setSession(r.token, r.account);
    return r;
  }
  async function passwordResetRequest(email) {
    return API.post('/auth/password-reset', { email });
  }
  async function officerAccept(inviteToken, password) {
    const r = await API.post('/auth/officer-accept', { inviteToken, password });
    if (r.token) setSession(r.token, r.account);
    return r;
  }
  function logout() {
    clearSession();
    window.location.href = '/';
  }
  async function refreshMe() {
    try {
      const r = await API.get('/me');
      if (r.account) sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...r.account, clubs: r.clubs }));
      return r;
    } catch (_) { return null; }
  }
  function requireAuth() {
    if (!getUser()) { window.location.href = '/login'; return null; }
    return getUser();
  }
  return { getUser, getToken, setSession, clearSession, authHeader, signupStart, verifyOtp, setPassword, login, passwordResetRequest, officerAccept, logout, refreshMe, requireAuth };
})();
