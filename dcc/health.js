/* =============================================================================
 * health.js  —  LTG Health scoring + series builder (shared module)
 *
 * Exposes `window.HEALTH_CORE` with:
 *   ensureLoaded()            → Promise<void>          — fetches data once
 *   scoreOn(div, date)        → {total, components}|null
 *   headlineScores(div)       → {recent, allTime}
 *   overallHeadline()         → {recent, allTime}
 *   buildSeries(windowMode)   → {labels, perDiv, overall}
 *   isVacantOn(div, date)     → bool
 *   colorClass(score)         → 'c-green' | 'c-yellow' | 'c-red' | 'c-gray'
 *   colorForDiv(d)            → hex string
 *   DIV_STYLE, LTG_EMAILS, WEIGHTS, TERM_START, TERM_END
 *
 * Scoring model is a direct lift of the Console's HEALTH module so numbers
 * match everywhere they're shown. Do not edit scoring here in isolation.
 * ========================================================================== */
window.HEALTH_CORE = (() => {
  const TERM_START  = new Date('2026-05-01T00:00:00Z');
  const TERM_END    = new Date('2027-03-10T00:00:00Z');
  const TODAY       = new Date();

  const NEWSLETTER_MONTHS = ['May','September','October','November','December','January','February','March'];
  const MRF_MONTHS        = ['May','June','July','August','September','October','November','December','January','February'];
  const DEADLINE_DAY_NEWS = 10;
  const RETURN_EXTENSION_DAYS = 2;
  const LATE_PENALTY_PER_DAY  = 0.02;
  const LATE_FLOOR            = 0.40;
  const RECENT_WINDOW_DAYS    = 14;

  const DCM_SCHEDULE = [
    { label: 'Summer', dueOn: new Date('2026-09-01T00:00:00Z'), summer: true },
    { label: 'Fall',   dueOn: new Date('2026-11-01T00:00:00Z') },
    { label: 'Winter', dueOn: new Date('2026-12-15T00:00:00Z') },
    { label: 'Final',  dueOn: new Date('2027-02-01T00:00:00Z') },
  ];
  const DCM_SCHEDULE_DIV4 = [
    { label: 'DCM 1', dueOn: new Date('2026-11-01T00:00:00Z') },
    { label: 'DCM 2', dueOn: new Date('2026-12-15T00:00:00Z') },
    { label: 'DCM 3', dueOn: new Date('2027-01-15T00:00:00Z') },
    { label: 'DCM 4', dueOn: new Date('2027-02-01T00:00:00Z') },
  ];
  function dcmScheduleFor(div) { return div === 4 ? DCM_SCHEDULE_DIV4 : DCM_SCHEDULE; }

  const LTG_EMAILS = {
    1:'moarkkcltg1@gmail.com',       2:'moarkkcltg002@gmail.com',
    3:'moarkkeyclubltg3@gmail.com',  4:'moarkeyclubltg04@gmail.com',
    5:'moarkkcltg05@gmail.com',      6:'moarkkcltg6@gmail.com',
    7:'moarkkcltg007@gmail.com',     8:'moarkkcltg08@gmail.com',
    9:'moarkkcltg9@gmail.com',       10:'moarkkcltg010@gmail.com',
  };

  const VACANCIES = {
    4: [{ start: '2026-03-10', end: '2026-09-19' }],
    7: [{ start: '2026-10-01', end: null }],
  };

  const DIV_STYLE = {
    1:  { color: '#D64545', shape: 'circle'      },
    2:  { color: '#E08043', shape: 'triangle'    },
    3:  { color: '#C8962A', shape: 'rect'        },
    4:  { color: '#5B9D3D', shape: 'rectRot'     },
    5:  { color: '#2BA19C', shape: 'cross'       },
    6:  { color: '#1E50A0', shape: 'crossRot'    },
    7:  { color: '#8057B8', shape: 'star'        },
    8:  { color: '#D9679A', shape: 'rectRounded' },
    9:  { color: '#7E5330', shape: 'dash'        },
    10: { color: '#6E7781', shape: 'line'        },
  };

  const WEIGHTS = { newsletter: 4.0, mrf: 4.0, dcm: 2.0 };

  let loaded = false;
  let loadingPromise = null;
  let data = { newsletters: [], mrfs: [], dcms: [], committee: [] };
  let headlineCache = {};

  /* ── helpers ── */
  const _MS_DAY = 86400000;
  function dateOnly(iso) { const d=new Date(iso); return new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())); }
  function addDays(d, n)   { const r=new Date(d); r.setUTCDate(r.getUTCDate()+n); return r; }
  function sameOrBefore(a, b) { return a.getTime() <= b.getTime(); }
  function avg(a) { return a.length ? a.reduce((x,y)=>x+y,0)/a.length : null; }
  function lateScore(daysLate) { return Math.max(LATE_FLOOR, 1 - LATE_PENALTY_PER_DAY*Math.max(0,daysLate)); }

  function isVacantOn(div, date) {
    const ranges = VACANCIES[div] || [];
    for (const r of ranges) {
      const start = new Date(r.start);
      const end = r.end ? new Date(r.end) : new Date('2100-01-01');
      if (date >= start && date < end) return true;
    }
    return false;
  }

  function deadlinesPassed(kind, byDate) {
    const out = [];
    const months = kind === 'newsletter' ? NEWSLETTER_MONTHS : MRF_MONTHS;
    for (const m of months) {
      const mNum = new Date(m + ' 1, 2026').getMonth();
      const year = (mNum >= 2) ? 2026 : 2027;
      const d = kind === 'newsletter'
        ? new Date(Date.UTC(year, mNum, DEADLINE_DAY_NEWS))
        : new Date(Date.UTC(year, mNum + 1, 0));
      if (d < TERM_START) continue;
      if (sameOrBefore(d, byDate)) out.push({ month: m, dueOn: d });
    }
    return out;
  }

  function scoreDeadline(kind, div, dl, byDate) {
    const pool = (kind === 'newsletter' ? data.newsletters : data.mrfs)
      .filter(s => s.division === div && s.month === dl.month && !s.deleted
               && dateOnly(s.submittedAt || s.createdAt) <= byDate)
      .sort((a,b) => new Date(a.submittedAt) - new Date(b.submittedAt));
    const first = pool[0];

    if (kind === 'mrf') {
      if (!first) return { score: 0, state: 'missing' };
      const sub = dateOnly(first.submittedAt);
      if (sameOrBefore(sub, dl.dueOn)) return { score: 1, state: 'ontime' };
      return { score: lateScore(Math.round((sub - dl.dueOn)/_MS_DAY)), state: 'late' };
    }

    let returns = 0;
    for (const sObj of pool) for (const t of (sObj.thread || [])) if (t.to === 'ltg') returns++;
    const effDue = addDays(dl.dueOn, RETURN_EXTENSION_DAYS * returns);
    const approved = pool.filter(sObj => sObj.status === 'approved')
      .sort((a,b) => new Date(a.updatedAt) - new Date(b.updatedAt))[0];

    if (approved) {
      if (first && sameOrBefore(dateOnly(first.submittedAt), dl.dueOn)) return { score: 1, state: 'ontime' };
      const appAt = dateOnly(approved.updatedAt);
      if (sameOrBefore(appAt, effDue)) return { score: 1, state: 'ontime-ext' };
      return { score: lateScore(Math.round((appAt - effDue)/_MS_DAY)), state: 'late' };
    }
    if (first && sameOrBefore(dateOnly(first.submittedAt), dl.dueOn)) return { score: 1, state: 'ontime-pending' };
    if (byDate < effDue) return { score: null, state: 'pending' };
    if (first) return { score: LATE_FLOOR, state: 'overdue' };
    return { score: 0, state: 'missing' };
  }

  function scoreOn(div, date) {
    if (isVacantOn(div, date)) return null;
    const ranges = VACANCIES[div] || [];
    let effectiveStart = TERM_START;
    for (const r of ranges) {
      const end = r.end ? new Date(r.end) : null;
      if (end && end > effectiveStart && end <= date) effectiveStart = end;
    }

    const nlDeadlines  = deadlinesPassed('newsletter', date).filter(x => x.dueOn >= effectiveStart);
    const mrfDeadlines = deadlinesPassed('mrf', date).filter(x => x.dueOn >= effectiveStart);
    const nlGraded  = nlDeadlines.map(dl => ({ dl, ...scoreDeadline('newsletter', div, dl, date) }));
    const mrfGraded = mrfDeadlines.map(dl => ({ dl, ...scoreDeadline('mrf', div, dl, date) }));
    const nlCounted  = nlGraded.filter(g => g.score !== null);
    const mrfCounted = mrfGraded.filter(g => g.score !== null);

    const dcmSlots = dcmScheduleFor(div).filter(x => x.dueOn >= effectiveStart);
    const dcmExpected = dcmSlots.filter(x => sameOrBefore(x.dueOn, date)).length;
    const dcmDone = data.dcms.filter(d => d.division === div && dateOnly(d.date || d.createdAt) <= date && new Date(d.date || d.createdAt) >= effectiveStart).length;

    const nlScore  = nlCounted.length  ? avg(nlCounted.map(g => g.score))  : 1;
    const mrfScore = mrfCounted.length ? avg(mrfCounted.map(g => g.score)) : 1;
    const dcmScore = dcmExpected > 0 ? Math.min(1, dcmDone / dcmExpected) : 1;

    const total = nlScore*WEIGHTS.newsletter + mrfScore*WEIGHTS.mrf + dcmScore*WEIGHTS.dcm;
    return { total: +total.toFixed(2), components: { newsletter: nlScore, mrf: mrfScore, dcm: dcmScore } };
  }

  function headlineScores(div) {
    if (headlineCache[div]) return headlineCache[div];
    const end = dateOnly(TODAY);
    let rSum=0, rN=0;
    for (let i = 0; i < RECENT_WINDOW_DAYS; i++) {
      const day = addDays(end, -i);
      if (day < TERM_START) break;
      const sc = scoreOn(div, day);
      if (sc) { rSum += sc.total; rN++; }
    }
    let aSum=0, aN=0;
    for (let day=new Date(TERM_START); day<=end; day=addDays(day,3)) {
      const sc = scoreOn(div, day);
      if (sc) { aSum += sc.total; aN++; }
    }
    const h = { recent: rN ? +(rSum/rN).toFixed(1) : null, allTime: aN ? +(aSum/aN).toFixed(1) : null };
    headlineCache[div] = h;
    return h;
  }

  function overallHeadline() {
    const rs=[], as=[];
    for (let d = 1; d <= 10; d++) {
      if (isVacantOn(d, TODAY)) continue;
      const h = headlineScores(d);
      if (h.recent  != null) rs.push(h.recent);
      if (h.allTime != null) as.push(h.allTime);
    }
    return { recent: rs.length ? +avg(rs).toFixed(1) : null, allTime: as.length ? +avg(as).toFixed(1) : null };
  }

  function buildSeries(windowMode) {
    windowMode = windowMode || 'term';
    let start;
    if (windowMode === 'term') start = TERM_START;
    else {
      const days = Number(windowMode);
      const d = new Date(TODAY); d.setUTCDate(d.getUTCDate() - days);
      start = d < TERM_START ? TERM_START : d;
    }
    const end = dateOnly(TODAY);
    const labels = [];
    const perDiv = {};
    const overall = [];
    for (let d = 1; d <= 10; d++) perDiv[d] = [];
    const spanDays = Math.max(1, (end - start) / _MS_DAY);
    const step = Math.max(1, Math.ceil(spanDays / 180));
    let cur = new Date(start);
    while (cur <= end) {
      labels.push(cur.toISOString().slice(0, 10));
      const scores = [];
      for (let d = 1; d <= 10; d++) {
        const sc = scoreOn(d, cur);
        perDiv[d].push(sc ? sc.total : null);
        if (sc) scores.push(sc.total);
      }
      overall.push(scores.length ? +(scores.reduce((a,b)=>a+b,0)/scores.length).toFixed(2) : null);
      cur = addDays(cur, step);
    }
    return { labels, perDiv, overall };
  }

  function colorForDiv(d) { return DIV_STYLE[d].color; }
  function colorClass(score) {
    if (score == null) return 'c-gray';
    if (score >= 8) return 'c-green';
    if (score >= 5) return 'c-yellow';
    return 'c-red';
  }

  async function ensureLoaded() {
    if (loaded) return;
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      try {
        const [subs, dcms, mrfs, committees] = await Promise.all([
          API.getAll(), API.getDCMs(), API.getMRFs(), API.getCommitteeReports(),
        ]);
        data = {
          newsletters: (subs || []).filter(s => !s.deleted && s.type !== 'dc-report'),
          mrfs: mrfs || [],
          dcms: dcms || [],
          committee: committees || [],
        };
      } catch (e) {
        data = { newsletters: [], mrfs: [], dcms: [], committee: [] };
      }
      loaded = true;
      headlineCache = {};
    })();
    return loadingPromise;
  }

  return {
    ensureLoaded, scoreOn, headlineScores, overallHeadline, buildSeries,
    isVacantOn, colorForDiv, colorClass,
    DIV_STYLE, LTG_EMAILS, WEIGHTS, TERM_START, TERM_END,
  };
})();
