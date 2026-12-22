/* CMP shared frontend module - nav, toast, spinner, helpers */
const CMP = (() => {
  // Build top nav. Called on every page after DOMContentLoaded.
  function mountNav(active) {
    const user = AUTH.getUser();
    const nav = document.createElement('div');
    nav.className = 'topnav';
    const links = user ? [
      ['Dashboard', '/dashboard', 'dashboard'],
      ['Club', '/club', 'club'],
      ['Projects', '/projects', 'projects'],
      ['Hours', '/hours', 'hours'],
      ['Nominations', '/nominations', 'nominations'],
      ['Competitions', '/competitions', 'competitions'],
      ['Forms', '/forms', 'forms'],
      ['Certificates', '/certificates', 'certificates'],
      ['Announcements', '/announcements', 'announcements'],
    ] : [];
    nav.innerHTML = `
      <div class="topnav-inner">
        <a href="${user ? '/dashboard' : '/'}" class="topnav-brand">
          <span class="mark">◆</span>
          <span><span class="name">Club Management Portal</span><br><span class="sub">MO-ARK Key Club</span></span>
        </a>
        <div class="topnav-links">
          ${links.map(([label, href, key]) =>
            `<a href="${href}" class="${key === active ? 'active' : ''}">${label}</a>`
          ).join('')}
        </div>
        ${user ? `
          <div class="topnav-user">
            <div class="who">${escapeHtml(user.name)}</div>
            <button onclick="AUTH.logout()">Sign out</button>
          </div>` : `
          <div class="topnav-user">
            <a href="/login" style="color:#fff;text-decoration:none;font-size:13px;">Sign in</a>
          </div>`}
      </div>`;
    document.body.insertBefore(nav, document.body.firstChild);
  }

  function toast(msg, kind = 'ok', ms = 3600) {
    let stack = document.querySelector('.toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const t = document.createElement('div');
    t.className = 'toast ' + (kind === 'err' ? 'err' : kind === 'ok' ? 'ok' : '');
    t.textContent = msg;
    stack.appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .2s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 200); }, ms);
  }

  function loader(container, label) {
    const el = typeof container === 'string' ? document.querySelector(container) : container;
    if (el) el.innerHTML = `<div class="loader"><div class="spinner spinner-lg"></div><div>${label || 'Loading...'}</div></div>`;
  }

  function loading(button, on) {
    if (!button) return;
    if (on) {
      button.dataset.originalHtml = button.innerHTML;
      button.innerHTML = '<span class="spinner"></span> Working...';
      button.disabled = true;
    } else {
      button.innerHTML = button.dataset.originalHtml || button.innerHTML;
      button.disabled = false;
    }
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = typeof iso === 'string' ? new Date(iso) : iso;
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function fmtDateTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function fmtHours(n) {
    const v = Number(n) || 0;
    return v === Math.floor(v) ? v.toString() : v.toFixed(1);
  }

  function qs(key) { return new URLSearchParams(location.search).get(key); }

  function emptyState(title, msg, actionHtml = '') {
    return `<div class="empty"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(msg)}</p>${actionHtml}</div>`;
  }

  // Simple modal helper
  function modal(html, { onClose } = {}) {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `<div class="modal">${html}</div>`;
    document.body.appendChild(back);
    const close = () => { back.remove(); onClose && onClose(); };
    back.addEventListener('click', e => { if (e.target === back) close(); });
    return { el: back.querySelector('.modal'), close };
  }

  // Role helpers
  function isOfficer(role) { return ['advisor', 'president', 'co-president', 'vp'].includes(role); }
  function isAdvisor(role) { return role === 'advisor'; }

  // Pick active club (first by default, or stored in sessionStorage)
  function activeClubId() {
    const stored = sessionStorage.getItem('cmp_club');
    if (stored) return stored;
    const user = AUTH.getUser();
    const m = user && user.memberships && user.memberships[0];
    return m ? m.clubId : null;
  }
  function setActiveClubId(id) { sessionStorage.setItem('cmp_club', id); }

  return { mountNav, toast, loader, loading, escapeHtml, fmtDate, fmtDateTime, fmtHours, qs, emptyState, modal, isOfficer, isAdvisor, activeClubId, setActiveClubId };
})();
