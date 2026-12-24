/* CMP shared frontend module - DCC-matching nav + helpers.
   The nav is injected into an existing <nav class="topnav"></nav> element
   on every inner page (same pattern as DCC's portal.js). */

const CMP = (() => {
  function mountNav(active) {
    const user = AUTH.getUser();
    const nav = document.querySelector('.topnav');
    if (!nav) return;
    if (!user) {
      nav.innerHTML = `
        <a href="/" class="topnav-logo">
          <img src="Key%20Club%20Logo.png" alt="Key Club" class="topnav-mark">
          <div><div class="topnav-name">MO-ARK District</div><div class="topnav-sub">Club Management Portal</div></div>
        </a>
        <div class="topnav-links"></div>
        <div class="topnav-user">
          <a href="/login" style="color:rgba(255,255,255,.75);font-size:.82rem;font-weight:600;">Sign in</a>
        </div>`;
      return;
    }
    const links = [
      ['dashboard',     'Dashboard',            '/dashboard'],
      ['club',          'Club',                 '/club'],
      ['projects',      'Projects',             '/projects'],
      ['hours',         'Hours & Certificates', '/hours'],
      ['nominations',   'KCM Nominations',      '/nominations'],
      ['competitions',  'DLC',                  '/competitions'],
    ];
    const linkHTML = links.map(([key, label, href]) =>
      `<a href="${href}" class="topnav-link ${key === active ? 'active' : ''}">${label}</a>`
    ).join('');
    const initials = user.name.split(' ').map(s => s[0]).slice(0,2).join('').toUpperCase();
    const roleLabel = (() => {
      const m = (user.memberships || [])[0];
      return m ? m.role.toUpperCase() : '';
    })();

    nav.innerHTML = `
      <a href="/dashboard" class="topnav-logo">
        <img src="Key%20Club%20Logo.png" alt="Key Club" class="topnav-mark">
        <div><div class="topnav-name">MO-ARK District</div><div class="topnav-sub">Club Management Portal</div></div>
      </a>
      <div class="topnav-divider"></div>
      <div class="topnav-links">${linkHTML}</div>
      <div class="topnav-user">
        <button class="nav-menu-btn" id="navMenuBtn">
          <span class="topnav-username">${escapeHtml(user.name)}</span>
          ${roleLabel ? `<span class="role-chip" style="background:rgba(232,184,75,.18);color:var(--gold-lt);padding:.15rem .5rem;border-radius:999px;font-size:.62rem;font-weight:700;letter-spacing:.08em;margin-right:.1rem;">${roleLabel}</span>` : ''}
          <span class="topnav-avatar">${escapeHtml(initials)}</span>
        </button>
        <div class="nav-menu" id="navMenu">
          <div class="nav-menu-head">
            <span class="topnav-avatar" style="width:42px;height:42px;">${escapeHtml(initials)}</span>
            <div><div class="nav-menu-name">${escapeHtml(user.name)}</div><div class="nav-menu-sub">${escapeHtml(user.email || '')}</div></div>
          </div>
          <a class="nav-menu-item" href="/dashboard">🏠 &nbsp;Dashboard</a>
          <a class="nav-menu-item" href="/club">🏫 &nbsp;Club settings</a>
          <button class="nav-menu-item" id="navContact">✉️ &nbsp;Contact the district</button>
          <button class="nav-menu-item danger" id="navSignOut">⏻ &nbsp;Sign out</button>
        </div>
      </div>`;
    const menu = nav.querySelector('#navMenu');
    const menuBtn = nav.querySelector('#navMenuBtn');
    menuBtn.addEventListener('click', e => { e.stopPropagation(); menu.classList.toggle('open'); });
    nav.querySelector('#navSignOut').addEventListener('click', () => AUTH.logout());
    nav.querySelector('#navContact').addEventListener('click', () => { menu.classList.remove('open'); openContactModal(); });
    document.addEventListener('click', e => {
      if (!menu.contains(e.target) && !menuBtn.contains(e.target)) menu.classList.remove('open');
    });
    mountStrip();
  }

  async function mountStrip() {
    const nav = document.querySelector('.topnav');
    if (!nav || !AUTH.getUser()) return;
    let list = [];
    try { list = (await API.listAnnouncements()).announcements || []; } catch (_) { return; }
    if (!list.length) return;
    const a = list[0];
    const key = 'cmp_ann_' + (a.id || a.publishedAt || a.title || '');
    if (sessionStorage.getItem(key) === 'dismissed') return;
    const body = a.body ? String(a.body).replace(/\s+/g, ' ').trim() : '';
    const strip = document.createElement('div');
    strip.className = 'cmp-strip';
    strip.innerHTML = `
      <span class="cmp-strip-badge">Announcement</span>
      <span class="cmp-strip-text"><strong>${escapeHtml(a.title || '')}</strong>${body ? '<span class="cmp-strip-sep"></span>' + escapeHtml(body.slice(0, 150)) + (body.length > 150 ? '…' : '') : ''}</span>
      ${a.link ? `<a class="cmp-strip-link" href="${escapeHtml(a.link)}" target="_blank" rel="noopener">Details</a>` : ''}
      <button class="cmp-strip-x" aria-label="Dismiss">×</button>`;
    nav.insertAdjacentElement('afterend', strip);
    strip.querySelector('.cmp-strip-x').addEventListener('click', () => { sessionStorage.setItem(key, 'dismissed'); strip.remove(); });
  }

  function openContactModal() {
    const { el, close } = modal(`
      <h3 style="font-family:var(--ff-display);font-size:1.3rem;color:var(--navy);margin-bottom:.3rem;">Contact the district</h3>
      <p style="color:var(--muted);font-size:.88rem;margin-bottom:1rem;">Questions about DLC, forms, hours, or your club. The district board will get back to you.</p>
      <div class="field"><label class="form-label">Subject</label><input id="ct-subj" placeholder="What is this about?"></div>
      <div class="field"><label class="form-label">Message</label><textarea id="ct-msg" rows="5" placeholder="Type your question"></textarea></div>
      <div style="display:flex;justify-content:flex-end;gap:.5rem;">
        <button class="btn btn-ghost" id="ct-cancel">Cancel</button>
        <button class="btn btn-primary" id="ct-send">Send</button>
      </div>`);
    el.querySelector('#ct-cancel').addEventListener('click', close);
    el.querySelector('#ct-send').addEventListener('click', async (e) => {
      const subject = el.querySelector('#ct-subj').value.trim();
      const message = el.querySelector('#ct-msg').value.trim();
      if (!message) return toast('Add a message', 'err');
      loading(e.target, true);
      try { await API.sendContact({ subject, message }); toast('Sent to the district', 'ok'); close(); }
      catch (err) { toast(err.message, 'err'); loading(e.target, false); }
    });
  }

  function toast(msg, kind = 'ok', ms = 3600) {
    let stack = document.querySelector('.toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      stack.style.cssText = 'position:fixed;bottom:1.5rem;right:1.5rem;z-index:300;display:flex;flex-direction:column;gap:.5rem;max-width:360px;';
      document.body.appendChild(stack);
    }
    const t = document.createElement('div');
    const bg = kind === 'err' ? 'linear-gradient(135deg,#b43d3d,#9B1C1C)' :
               kind === 'ok'  ? 'linear-gradient(135deg,#12643A,#0e4e2c)' : 'var(--navy)';
    t.style.cssText = `background:${bg};color:#fff;padding:.85rem 1.1rem;border-radius:10px;box-shadow:0 12px 40px rgba(11,27,51,.18);font-size:.9rem;font-weight:500;animation:slideIn .25s cubic-bezier(.4,0,.2,1);`;
    t.textContent = msg;
    stack.appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .2s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 200); }, ms);
  }

  function loader(container, label) {
    const el = typeof container === 'string' ? document.querySelector(container) : container;
    if (el) el.innerHTML = `<div class="loader"><div class="spinner-lg"></div><div class="loader-label">${label || 'Loading...'}</div></div>`;
  }

  function loading(button, on) {
    if (!button) return;
    if (on) {
      button.dataset.originalHtml = button.innerHTML;
      button.innerHTML = '<span class="spin-dot"></span> Working...';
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
    return `<div class="empty-state"><div class="empty-title">${escapeHtml(title)}</div><div class="empty-desc">${escapeHtml(msg)}</div>${actionHtml}</div>`;
  }

  function modal(html, { onClose } = {}) {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.style.cssText = 'position:fixed;inset:0;background:rgba(11,27,51,.6);display:flex;align-items:center;justify-content:center;z-index:400;padding:1.5rem;backdrop-filter:blur(4px);';
    back.innerHTML = `<div class="modal" style="background:#fff;border-radius:16px;padding:2rem;max-width:500px;width:100%;box-shadow:0 22px 54px rgba(0,0,0,.3);max-height:90vh;overflow-y:auto;">${html}</div>`;
    document.body.appendChild(back);
    const close = () => { back.remove(); onClose && onClose(); };
    back.addEventListener('click', e => { if (e.target === back) close(); });
    return { el: back.querySelector('.modal'), close };
  }

  function isOfficer(role) { return ['advisor', 'president', 'co-president', 'vp'].includes(role); }
  function isAdvisor(role) { return role === 'advisor'; }

  function activeClubId() {
    const stored = sessionStorage.getItem('cmp_club');
    if (stored) return stored;
    const user = AUTH.getUser();
    const m = user && user.memberships && user.memberships[0];
    return m ? m.clubId : null;
  }
  function setActiveClubId(id) { sessionStorage.setItem('cmp_club', id); }

  return { mountNav, toast, loader, loading, escapeHtml, fmtDate, fmtDateTime, fmtHours, qs, emptyState, modal, isOfficer, isAdvisor, activeClubId, setActiveClubId, openContactModal };
})();

// Simple slide-in keyframe for the inline toast style
const _s = document.createElement('style');
_s.textContent = '@keyframes slideIn { from { transform: translateX(20px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }';
document.head.appendChild(_s);
