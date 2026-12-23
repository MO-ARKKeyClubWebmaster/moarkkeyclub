/* MO-ARK Judging frontend helpers */
const J = (() => {
  const API_BASE = 'https://moark-judging-api.moarkkeyclubwebmaster.workers.dev';

  const api = {
    async req(method, path, body, tokenKey) {
      const headers = { 'Content-Type': 'application/json' };
      if (tokenKey) { const t = sessionStorage.getItem(tokenKey); if (t) headers['Authorization'] = 'Bearer ' + t; }
      const opts = { method, headers };
      if (body !== undefined) opts.body = JSON.stringify(body);
      const res = await fetch(API_BASE + path, opts);
      let data = null; try { data = await res.json(); } catch (_) {}
      if (!res.ok) { const e = new Error((data && data.error) || res.statusText); e.status = res.status; e.data = data; throw e; }
      return data;
    },
    get:   (p, tk) => J.api.req('GET',    p, undefined, tk),
    post:  (p, b, tk) => J.api.req('POST',   p, b || {}, tk),
    patch: (p, b, tk) => J.api.req('PATCH',  p, b || {}, tk),
    del:   (p, tk) => J.api.req('DELETE', p, undefined, tk),
    BASE: API_BASE,
  };

  function toast(msg, kind = 'ok', ms = 3600) {
    let stack = document.querySelector('.toast-stack');
    if (!stack) { stack = document.createElement('div'); stack.className = 'toast-stack'; stack.style.cssText = 'position:fixed;bottom:1.5rem;right:1.5rem;z-index:300;display:flex;flex-direction:column;gap:.5rem;max-width:360px;'; document.body.appendChild(stack); }
    const t = document.createElement('div');
    const bg = kind === 'err' ? 'linear-gradient(135deg,#b43d3d,#9B1C1C)' : kind === 'ok' ? 'linear-gradient(135deg,#12643A,#0e4e2c)' : '#0B1B33';
    t.style.cssText = `background:${bg};color:#fff;padding:.85rem 1.1rem;border-radius:10px;box-shadow:0 12px 40px rgba(11,27,51,.2);font-size:.9rem;`;
    t.textContent = msg; stack.appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .2s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 200); }, ms);
  }
  function loading(btn, on) {
    if (!btn) return;
    if (on) { btn.dataset.orig = btn.innerHTML; btn.innerHTML = '<span style="display:inline-block;width:1em;height:1em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .6s linear infinite;"></span> Working...'; btn.disabled = true; }
    else { btn.innerHTML = btn.dataset.orig || btn.innerHTML; btn.disabled = false; }
  }
  function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function fmtDate(iso) { if (!iso) return ''; return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
  function qs(k) { return new URLSearchParams(location.search).get(k); }

  return { api, toast, loading, escapeHtml, fmtDate, qs };
})();

// Spin keyframe
const _jstyle = document.createElement('style');
_jstyle.textContent = '@keyframes spin{to{transform:rotate(360deg);}}';
document.head.appendChild(_jstyle);
