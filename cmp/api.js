/* CMP API client. All reads/writes go through the Worker. */
const API = (() => {
  const BASE = 'https://moark-cmp-api.moarkkeyclubwebmaster.workers.dev';

  async function req(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    const tok = (typeof AUTH !== 'undefined' && AUTH.getToken) ? AUTH.getToken() : '';
    if (tok) headers['Authorization'] = 'Bearer ' + tok;
    const opts = { method, headers };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await fetch(BASE + path, opts);
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) {
      const msg = (data && data.error) || res.statusText || ('HTTP ' + res.status);
      const err = new Error(msg);
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  const get    = (p)        => req('GET',    p);
  const post   = (p, body)  => req('POST',   p, body || {});
  const put    = (p, body)  => req('PUT',    p, body || {});
  const patch  = (p, body)  => req('PATCH',  p, body || {});
  const del    = (p)        => req('DELETE', p);

  // Convenience
  const me                         = ()                 => get('/me');
  const createClub                 = (body)             => post('/clubs', body);
  const getClub                    = (id)               => get(`/clubs/${id}`);
  const updateClub                 = (id, body)         => patch(`/clubs/${id}`, body);
  const listMembers                = (clubId)           => get(`/clubs/${clubId}/members`);
  const addOfficer                 = (clubId, body)     => post(`/clubs/${clubId}/members`, body);
  const updateMember               = (clubId, mid, b)   => patch(`/clubs/${clubId}/members/${mid}`, b);
  const removeMember               = (clubId, mid)      => del(`/clubs/${clubId}/members/${mid}`);
  const listProjects               = (clubId)           => get(`/clubs/${clubId}/projects`);
  const createProject              = (clubId, body)     => post(`/clubs/${clubId}/projects`, body);
  const updateProject              = (clubId, pid, b)   => patch(`/clubs/${clubId}/projects/${pid}`, b);
  const regenerateProjectLink      = (clubId, pid)      => post(`/clubs/${clubId}/projects/${pid}/regen-link`);
  const listHours                  = (clubId, q)        => get(`/clubs/${clubId}/hours${q ? '?' + q : ''}`);
  const logHours                   = (clubId, body)     => post(`/clubs/${clubId}/hours`, body);
  const verifyHour                 = (clubId, hid, b)   => patch(`/clubs/${clubId}/hours/${hid}`, b);
  const listNominations            = (clubId)           => get(`/clubs/${clubId}/nominations`);
  const submitNomination           = (clubId, body)     => post(`/clubs/${clubId}/nominations`, body);
  const listContests               = ()                 => get('/contests');
  const listCompetitions           = (clubId)           => get(`/clubs/${clubId}/competitions`);
  const submitCompetition          = (clubId, body)     => post(`/clubs/${clubId}/competitions`, body);
  const listForms                  = ()                 => get('/forms');
  const submitForm                 = (formId, body)     => post(`/forms/${formId}/submit`, body);
  const listAnnouncements          = ()                 => get('/announcements');
  const listCertificates           = (clubId)           => get(`/clubs/${clubId}/certificates`);
  const issueCertificate           = (clubId, body)     => post(`/clubs/${clubId}/certificates`, body);
  const verifyCertificate          = (certId)           => get(`/verify/${encodeURIComponent(certId)}`);
  const leaderboard                = (since)            => get(`/leaderboard${since ? '?since=' + encodeURIComponent(since) : ''}`);
  const joinStart                  = (body)             => post('/join/start', body);
  const joinVerify                 = (body)             => post('/join/verify', body);
  const sendContact                = (body)             => post('/contact', body);
  const submitDlcForm              = (id, body)         => post('/dlc-forms/' + encodeURIComponent(id) + '/submit', body);
  const getDraft                   = (id)               => get('/dlc-drafts/' + encodeURIComponent(id));
  const putDraft                   = (id, body)         => put('/dlc-drafts/' + encodeURIComponent(id), body);

  return {
    get, post, patch, del,
    me, createClub, getClub, updateClub,
    listMembers, addOfficer, updateMember, removeMember,
    listProjects, createProject, updateProject, regenerateProjectLink,
    listHours, logHours, verifyHour,
    listNominations, submitNomination,
    listContests, listCompetitions, submitCompetition,
    listForms, submitForm,
    listAnnouncements,
    listCertificates, issueCertificate, verifyCertificate,
    leaderboard, joinStart, joinVerify, sendContact, submitDlcForm, getDraft, putDraft,
  };
})();
