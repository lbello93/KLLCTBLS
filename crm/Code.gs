/**
 * kllctbls CRM: Google Apps Script backend.
 *
 * Bound to a Google Sheet that holds the data (Users, Leads, Tasks, Activity, Settings).
 * Serves the CRM front end (Index.html) as a web app and accepts website contact-form
 * leads via doPost. See README.md for setup.
 *
 * Functions ending in "_" are private (not callable from the browser).
 */

/* ───────────────────────── Config ───────────────────────── */

const SCHEMA = {
  Users: ['id', 'name', 'email', 'role', 'active', 'salt', 'hash', 'mustChange', 'pwChangedAt', 'createdAt', 'lastLogin'],
  Leads: ['id', 'createdAt', 'source', 'business', 'service', 'pocName', 'pocPhone', 'pocEmail', 'message', 'budget', 'heardVia',
    'stage', 'ownerId', 'partnerIds', 'callDueAt', 'tatAlertedAt', 'brochureSentAt', 'presentationAt', 'value', 'lostReason', 'updatedAt', 'closedAt'],
  Tasks: ['id', 'leadId', 'type', 'title', 'assigneeId', 'dueAt', 'status', 'createdAt', 'doneAt', 'doneBy'],
  Activity: ['id', 'leadId', 'at', 'userId', 'type', 'text'],
  Settings: ['key', 'value'],
};

const STAGE_LABEL = {
  call: 'Call (TAT)', brochure: 'Email brochure', awaiting: 'Awaiting reply',
  presentation: 'Presentation', final: 'Final call', won: 'Contract signed', lost: 'Dead lead',
};
const OPEN_STAGES = ['call', 'brochure', 'awaiting', 'presentation', 'final'];
const ROLES = ['founder', 'team', 'partner'];
const STAFF = ['founder', 'team'];
const FOUNDER = ['founder'];
const LEAD_EDITABLE = ['business', 'service', 'pocName', 'pocPhone', 'pocEmail', 'message', 'budget', 'heardVia', 'source', 'ownerId', 'value', 'presentationAt'];
const PARTNER_FIELDS = ['id', 'createdAt', 'source', 'business', 'service', 'pocName', 'stage', 'ownerId', 'partnerIds', 'presentationAt', 'updatedAt', 'closedAt'];
const SESSION_TTL = 6 * 60 * 60; // seconds (CacheService maximum)
const HOUR = 3600 * 1000;
const SERVICES_ = ['Sponsorship', 'Design', 'Tech']; // the website form's "What do you need?" options

const DEFAULTS = {
  companyName: 'kllctbls',
  senderName: 'kllctbls',
  tatMinutes: '60',
  followupDays: '3',
  defaultOwnerId: '',
  notifyEmails: '',
  brochureUrl: '',
  // The live web app link used in emails. Google's own lookup can return an old deployment.
  crmUrl: 'https://script.google.com/macros/s/AKfycbyIIdnYC04Y_ZZBau1a1jPSZtmh3IX9RTWzE1IPxC5wAhmtM7H5VZFl0h6oEPO5U163/exec',
  partnersSeeContacts: 'yes',
  notifyPartners: 'yes',
  notifyAssignees: 'yes',
};

/* ───────────────────────── Web entry points ───────────────────────── */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('kllctbls CRM')
    .setFaviconUrl('https://www.kllctbls.com/assets/img/icon-192.png')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/** Website contact form → new lead at the "Call" stage. */
function doPost(e) {
  try {
    const p = (e && e.parameter) || {};
    const ps = (e && e.parameters) || {};
    let body = {};
    if (e && e.postData && /json/.test(e.postData.type || '')) { try { body = JSON.parse(e.postData.contents); } catch (_) {} }
    const get = (k) => String(p[k] != null ? p[k] : (body[k] != null ? body[k] : '')).trim();
    if (get('_gotcha')) return json_({ ok: true });
    const name = get('name'), email = get('email').toLowerCase();
    if (!name || !/^\S+@\S+\.\S+$/.test(email)) return json_({ ok: false, error: 'Name and a valid email are required.' });

    // Spam bots post straight to this URL and skip the website's script. The site adds "_k" (when the page
    // was opened); require it, at least 3 seconds old and no more than 2 days old. Drop silently otherwise.
    const opened = Number((/^kl\.(\d{13})$/.exec(get('_k')) || [])[1]);
    const age = Date.now() - opened;
    if (!opened || age < 3000 || age > 2 * 864e5) return json_({ ok: true });

    // The website always sends at least one known service; anything else is a bot.
    let need = ps.need && ps.need.length ? ps.need : (body.need || get('need'));
    need = (Array.isArray(need) ? need : String(need).split(/,\s*/)).filter((x) => SERVICES_.indexOf(x) >= 0);
    if (!need.length) return json_({ ok: true });

    const cache = CacheService.getScriptCache();
    const k = 'post_' + email;
    const n = Number(cache.get(k) || 0);
    if (n >= 5) return json_({ ok: true }); // quietly drop floods
    cache.put(k, String(n + 1), 600);
    // Overall cap too, so a bot rotating fake emails can't fill the Sheet: 40 website leads per 10 minutes.
    const all = Number(cache.get('post_all') || 0);
    if (all >= 40) return json_({ ok: true });
    cache.put('post_all', String(all + 1), 600);

    const id = withLock_(() => createLead_({
      source: 'Website', business: get('company') || name, service: need.join(', '), pocName: name, pocPhone: get('phone'),
      pocEmail: email, message: get('message'), budget: get('budget'), heardVia: get('hear'),
    }, null, 'call'));
    try { notifyNewLead_(id); } catch (err) { console.error(err); }
    return json_({ ok: true, id: id });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Server error' });
  }
}

/* ───────────────────────── Sheet menu & setup ───────────────────────── */

function onOpen() {
  // A copied Sheet brings the old Sheet's SHEET_ID with it: always point at the Sheet this script lives in.
  try {
    const p = PropertiesService.getScriptProperties();
    const id = SpreadsheetApp.getActive().getId();
    if (p.getProperty('SHEET_ID') !== id) p.setProperty('SHEET_ID', id);
  } catch (e) { /* not allowed in this context; Set up / repair does the same */ }
  SpreadsheetApp.getUi().createMenu('kllctbls CRM')
    .addItem('Set up / repair', 'setup')
    .addItem('Show CRM link', 'menuShowLink')
    .addSeparator()
    .addItem('Reset founder password', 'menuResetFounder')
    .addToUi();
}

/**
 * setup and the menu actions are public names (the Sheet menu needs that), so the web app could call them.
 * Only allow them for someone signed in to Google with access to the Sheet: web visitors have no Google identity.
 */
function sheetOnly_() {
  if (!Session.getActiveUser().getEmail()) throw new Error('Run this from the Google Sheet menu.');
}

function setup() {
  sheetOnly_();
  const ss = SpreadsheetApp.getActive();
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  Object.keys(SCHEMA).forEach((n) => plainText_(sheet_(n)));
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  const have = read_('Settings').map((r) => r.key);
  Object.keys(DEFAULTS).filter((k) => have.indexOf(k) < 0).forEach((k) => append_('Settings', { key: k, value: DEFAULTS[k] }));

  let msg = 'Sheets and settings are ready.';
  if (!read_('Users').some((u) => u.role === 'founder')) {
    let email = Session.getEffectiveUser().getEmail();
    const pw = tempPassword_();
    let name = 'Founder';
    try {
      const ui = SpreadsheetApp.getUi();
      const r = ui.prompt('kllctbls CRM setup', 'Your name (shown in the CRM):', ui.ButtonSet.OK);
      if (r.getResponseText().trim()) name = r.getResponseText().trim().slice(0, 80);
      const e = ui.prompt('kllctbls CRM setup', 'Founder login email (leave blank to use ' + email + '):', ui.ButtonSet.OK);
      const typed = e.getResponseText().trim();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) email = typed;
    } catch (e) { /* run from the editor: keep the defaults */ }
    const id = createUser_({ name: name, email: email, role: 'founder' }, pw);
    setSetting_('defaultOwnerId', id);
    if (!settings_().notifyEmails) setSetting_('notifyEmails', email);
    msg += '\n\nFounder login created\nEmail: ' + email + '\nTemporary password: ' + pw + '\n\nYou will be asked to change it after signing in.';
  }

  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'checkTat').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('checkTat').timeBased().everyMinutes(15).create();
  msg += '\n\nNext: Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).';
  alert_(msg);
}

function menuShowLink() {
  sheetOnly_();
  const url = appUrl_();
  const book = book_();
  const where = '\n\nReading data from: ' + book.getName() + (book.getId() === SpreadsheetApp.getActive().getId() ? ' (this Sheet)' : ' (a DIFFERENT Sheet: run Set up / repair here to fix)');
  alert_((url ? 'CRM link:\n' + url : 'Not deployed yet. In Apps Script: Deploy → New deployment → Web app.') + where);
}

/** Safety net for the founder: only someone with edit access to the Sheet can run this. */
function menuResetFounder() {
  sheetOnly_();
  const ui = SpreadsheetApp.getUi();
  const founders = read_('Users').filter((u) => u.role === 'founder');
  if (!founders.length) return alert_('No founder account yet. Run "Set up / repair" first.');
  let f = founders[0];
  if (founders.length > 1) {
    const r = ui.prompt('Reset founder password', 'Founder email:', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return;
    f = founders.find((u) => u.email.toLowerCase() === r.getResponseText().trim().toLowerCase());
    if (!f) return alert_('No founder with that email.');
  }
  const pw = tempPassword_();
  withLock_(() => setPassword_(f, pw, true));
  alert_('New temporary password for ' + f.email + ':\n\n' + pw);
}

/** Time trigger (every 15 min): alert when a website lead has not been called within the TAT. */
function checkTat() {
  const s = settings_();
  const now = Date.now();
  const users = read_('Users');
  read_('Leads')
    .filter((l) => l.stage === 'call' && l.callDueAt && !l.tatAlertedAt && Date.parse(l.callDueAt) < now)
    .forEach((l) => {
      const owner = users.find((u) => u.id === l.ownerId);
      const to = recipients_(s, owner);
      if (to) {
        MailApp.sendEmail(to, 'TAT missed: ' + l.business + ' has not been called yet',
          l.pocName + ' (' + (l.pocPhone || l.pocEmail) + ') came in at ' + fmt_(l.createdAt) + ' and is still waiting for a call.\n\nOpen the CRM: ' + appUrl_(),
          { name: s.senderName || 'kllctbls CRM' });
      }
      withLock_(() => {
        const fresh = read_('Leads').find((x) => x.id === l.id);
        if (!fresh) return;
        fresh.tatAlertedAt = iso_(now);
        update_('Leads', fresh._row, fresh);
        log_(l.id, 'system', 'alert', 'Call TAT missed. Team alerted.');
      });
    });
}

/* ───────────────────────── Auth ───────────────────────── */

function api_login(email, password) {
  email = String(email || '').trim().toLowerCase();
  const cache = CacheService.getScriptCache();
  const k = 'fail_' + email;
  const fails = Number(cache.get(k) || 0);
  if (fails >= 8) throw new Error('Too many attempts. Try again in 15 minutes.');
  const u = read_('Users').find((x) => String(x.email).toLowerCase() === email);
  const ok = u && u.active === 'yes' && hash_(String(password || ''), u.salt) === u.hash;
  if (!ok) { cache.put(k, String(fails + 1), 900); throw new Error('Wrong email or password.'); }
  cache.remove(k);
  withLock_(() => { u.lastLogin = iso_(Date.now()); update_('Users', u._row, u); });
  const token = newSession_(u);
  return { token: token, data: api_bootstrap(token) };
}

function api_logout(token) {
  if (token) CacheService.getScriptCache().remove('s_' + token);
  return true;
}

function api_changePassword(token, oldPw, newPw) {
  const u = auth_(token);
  if (hash_(String(oldPw || ''), u.salt) !== u.hash) throw new Error('Current password is wrong.');
  newPw = String(newPw || '');
  if (newPw.length < 8) throw new Error('Use at least 8 characters.');
  if (newPw === oldPw) throw new Error('Pick a new password, not the current one.');
  withLock_(() => setPassword_(u, newPw, false));
  CacheService.getScriptCache().remove('s_' + token);
  return { token: newSession_(u) };
}

/* ───────────────────────── Data for the app ───────────────────────── */

function api_bootstrap(token) {
  const u = auth_(token);
  const s = settings_();
  const partner = u.role === 'partner';
  const leads = read_('Leads').filter((l) => !partner || ids_(l.partnerIds).indexOf(u.id) >= 0)
    .map((l) => partner ? partnerView_(l, s) : clean_(l));
  const visible = {};
  leads.forEach((l) => { visible[l.id] = true; });
  const tasks = read_('Tasks').filter((t) => visible[t.leadId]).map(clean_);
  const activity = read_('Activity').filter((a) => visible[a.leadId]).map(clean_)
    .sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 1500);
  const users = read_('Users').map((x) => partner ? { id: x.id, name: x.name, role: x.role, active: x.active } : publicUser_(x));
  const out = { me: publicUser_(u), leads: leads, tasks: tasks, activity: activity, users: users, stages: STAGE_LABEL };
  if (u.role === 'founder') {
    out.settings = s;
    out.webAppUrl = appUrl_();
  } else {
    out.settings = { companyName: s.companyName, tatMinutes: s.tatMinutes, brochureUrl: partner ? '' : s.brochureUrl };
  }
  return out;
}

/* ───────────────────────── Leads ───────────────────────── */

function api_createLead(token, d) {
  return mutate_(token, STAFF, (u) => {
    d = d || {};
    if (!String(d.business || '').trim()) throw new Error('Business name is required.');
    if (!String(d.pocName || '').trim()) throw new Error('POC name is required.');
    if (!String(d.pocEmail || '').trim() && !String(d.pocPhone || '').trim()) throw new Error('Add a POC phone number or email.');
    // Founders may start a lead at any stage; everyone else at Email brochure (or Call).
    const start = u.role === 'founder' && STAGE_LABEL[d.startStage] && d.startStage !== 'lost' ? d.startStage : (d.startStage === 'call' ? 'call' : 'brochure');
    createLead_(d, u, start);
  });
}

function api_updateLead(token, id, patch) {
  return mutate_(token, STAFF, (u) => {
    const l = findLead_(id, u);
    const changed = [];
    LEAD_EDITABLE.forEach((k) => {
      if (patch && Object.prototype.hasOwnProperty.call(patch, k) && String(patch[k] == null ? '' : patch[k]) !== String(l[k] == null ? '' : l[k])) {
        l[k] = clip_(patch[k], 4000);
        changed.push(k);
      }
    });
    if (!changed.length) return;
    l.updatedAt = iso_(Date.now());
    update_('Leads', l._row, l);
    log_(l.id, u.id, 'edit', 'Updated ' + changed.join(', '));
  });
}

/** LEO's call: picked up → Presentation, no answer → Email brochure task. */
function api_logCall(token, id, outcome, note) {
  return mutate_(token, STAFF, (u) => {
    const l = findLead_(id, u);
    const picked = outcome === 'picked';
    log_(l.id, u.id, 'call', (picked ? 'Call connected' : 'No answer') + (note ? ': ' + clip_(note, 1000) : ''));
    transition_(l, picked ? 'presentation' : 'brochure', u, {});
  });
}

/** Brochure was emailed outside the CRM: tick it off → Awaiting reply. */
function api_markBrochureSent(token, id, note) {
  return mutate_(token, STAFF, (u) => {
    const l = findLead_(id, u);
    log_(l.id, u.id, 'email', 'Brochure sent' + (l.pocEmail ? ' to ' + l.pocEmail : '') + (note ? ': ' + clip_(note, 1000) : ''));
    transition_(l, 'awaiting', u, {});
  });
}

/** Generic stage move. o: { note, presentationAt, partnerIds, value, lostReason } */
function api_move(token, id, to, o) {
  return mutate_(token, STAFF, (u) => {
    if (!STAGE_LABEL[to]) throw new Error('Unknown stage.');
    const l = findLead_(id, u);
    o = o || {};
    if (l.stage === to) {
      if (to === 'presentation' && (o.presentationAt || o.partnerIds)) {
        if (o.presentationAt) l.presentationAt = o.presentationAt;
        if (o.partnerIds) setPartnerIds_(l, o.partnerIds, u);
        l.updatedAt = iso_(Date.now());
        update_('Leads', l._row, l);
      }
      return;
    }
    transition_(l, to, u, o);
  });
}

function api_setPartners(token, id, partnerIds) {
  return mutate_(token, STAFF, (u) => {
    const l = findLead_(id, u);
    setPartnerIds_(l, partnerIds || [], u);
    l.updatedAt = iso_(Date.now());
    update_('Leads', l._row, l);
  });
}

function api_addNote(token, id, text) {
  return mutate_(token, null, (u) => {
    const l = findLead_(id, u);
    text = clip_(text, 4000).trim();
    if (!text) throw new Error('Write something first.');
    log_(l.id, u.id, 'note', text);
  });
}

function api_deleteLead(token, id) {
  return mutate_(token, FOUNDER, (u) => {
    const l = findLead_(id, u);
    deleteRows_('Tasks', read_('Tasks').filter((t) => t.leadId === l.id).map((t) => t._row));
    deleteRows_('Activity', read_('Activity').filter((a) => a.leadId === l.id).map((a) => a._row));
    deleteRows_('Leads', [l._row]);
  });
}

/* ───────────────────────── Tasks ───────────────────────── */

function api_addTask(token, t) {
  return mutate_(token, STAFF, (u) => {
    t = t || {};
    const l = findLead_(t.leadId, u);
    const title = clip_(t.title, 300).trim();
    if (!title) throw new Error('Give the task a title.');
    const assignee = checkAssignee_(l, t.assigneeId || u.id);
    addTask_(l.id, 'custom', title, assignee.id, t.dueAt || iso_(Date.now() + 24 * HOUR));
    log_(l.id, u.id, 'task', 'Task for ' + assignee.name + ': ' + title);
    notifyTask_(assignee, u, l, title, t.dueAt);
  });
}

/** Reassign / retitle / reschedule a task. patch: { title, assigneeId, dueAt } */
function api_updateTask(token, taskId, patch) {
  return mutate_(token, STAFF, (u) => {
    const t = read_('Tasks').find((x) => x.id === taskId);
    if (!t) throw new Error('Task not found.');
    const l = findLead_(t.leadId, u);
    patch = patch || {};
    if (patch.title != null) t.title = clip_(patch.title, 300).trim() || t.title;
    if (patch.dueAt) t.dueAt = patch.dueAt;
    if (patch.assigneeId && patch.assigneeId !== t.assigneeId) {
      const a = checkAssignee_(l, patch.assigneeId);
      t.assigneeId = a.id;
      log_(l.id, u.id, 'task', 'Task reassigned to ' + a.name + ': ' + t.title);
      notifyTask_(a, u, l, t.title, t.dueAt);
    }
    update_('Tasks', t._row, t);
  });
}

function api_toggleTask(token, taskId, done) {
  return mutate_(token, null, (u) => {
    const t = read_('Tasks').find((x) => x.id === taskId);
    if (!t) throw new Error('Task not found.');
    findLead_(t.leadId, u);
    if (u.role === 'partner' && t.assigneeId !== u.id) throw new Error('FORBIDDEN');
    t.status = done ? 'done' : 'open';
    t.doneAt = done ? iso_(Date.now()) : '';
    t.doneBy = done ? u.id : '';
    update_('Tasks', t._row, t);
  });
}

/* ───────────────────────── Users (founder) ───────────────────────── */

function api_createUser(token, d) {
  auth_(token, FOUNDER);
  d = d || {};
  const email = String(d.email || '').trim().toLowerCase();
  const name = clip_(d.name, 80).trim();
  if (!name) throw new Error('Name is required.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Enter a valid email.');
  if (ROLES.indexOf(d.role) < 0) throw new Error('Pick a role.');
  const pw = tempPassword_();
  withLock_(() => {
    if (read_('Users').some((x) => String(x.email).toLowerCase() === email)) throw new Error('Someone already uses that email.');
    createUser_({ name: name, email: email, role: d.role }, pw);
  });
  return { tempPassword: pw, data: api_bootstrap(token) };
}

function api_resetPassword(token, userId) {
  auth_(token, FOUNDER);
  const pw = tempPassword_();
  withLock_(() => {
    const t = read_('Users').find((x) => x.id === userId);
    if (!t) throw new Error('User not found.');
    setPassword_(t, pw, true);
  });
  return { tempPassword: pw, data: api_bootstrap(token) };
}

function api_updateUser(token, userId, patch) {
  return mutate_(token, FOUNDER, (me) => {
    const users = read_('Users');
    const t = users.find((x) => x.id === userId);
    if (!t) throw new Error('User not found.');
    patch = patch || {};
    if (patch.name != null) t.name = clip_(patch.name, 80).trim() || t.name;
    if (patch.role != null) { if (ROLES.indexOf(patch.role) < 0) throw new Error('Bad role.'); t.role = patch.role; }
    if (patch.active != null) t.active = patch.active ? 'yes' : 'no';
    const founders = users.filter((x) => (x.id === t.id ? t : x).role === 'founder' && (x.id === t.id ? t : x).active === 'yes');
    if (!founders.length) throw new Error('Keep at least one active founder.');
    if (t.id === me.id && (t.role !== 'founder' || t.active !== 'yes')) throw new Error('You cannot remove your own founder access.');
    if (patch.active === false) t.pwChangedAt = iso_(Date.now()); // signs them out
    update_('Users', t._row, t);
  });
}

function api_saveSettings(token, patch) {
  return mutate_(token, FOUNDER, () => {
    patch = patch || {};
    if (Object.prototype.hasOwnProperty.call(patch, 'notifyEmails')) {
      // Reminder recipients: keep valid addresses only, no duplicates.
      const seen = {};
      patch.notifyEmails = String(patch.notifyEmails || '').split(/[,;\s]+/).map((x) => x.trim().toLowerCase())
        .filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) && !seen[x] && (seen[x] = true)).join(', ');
    }
    Object.keys(DEFAULTS).forEach((k) => { if (Object.prototype.hasOwnProperty.call(patch, k)) setSetting_(k, clip_(patch[k], 8000)); });
  });
}

/* ───────────────────────── Internals: leads ───────────────────────── */

function createLead_(d, u, startStage) {
  const s = settings_();
  const now = iso_(Date.now());
  const lead = {
    id: nextLeadId_(), createdAt: now, source: clip_(d.source || 'Manual', 40),
    business: clip_(d.business || d.pocName, 160), service: clip_(d.service, 160),
    pocName: clip_(d.pocName, 120), pocPhone: clip_(d.pocPhone, 40), pocEmail: clip_(d.pocEmail, 160).toLowerCase(),
    message: clip_(d.message, 4000), budget: clip_(d.budget, 80), heardVia: clip_(d.heardVia, 80),
    stage: '', ownerId: d.ownerId || s.defaultOwnerId || (u ? u.id : ''), partnerIds: '', updatedAt: now,
  };
  append_('Leads', lead);
  log_(lead.id, u ? u.id : 'system', 'created', 'Lead created (' + lead.source + ')');
  const row = read_('Leads').find((l) => l.id === lead.id);
  transition_(row, startStage, u, {});
  return lead.id;
}

function transition_(lead, to, u, o) {
  o = o || {};
  const s = settings_();
  const now = Date.now();
  const from = lead.stage;
  const uid = u ? u.id : 'system';
  const poc = lead.pocName || lead.business;
  const owner = lead.ownerId || (u ? u.id : '');

  closeLeadTasks_(lead.id);
  lead.stage = to;
  lead.updatedAt = iso_(now);

  if (to === 'call') {
    const m = Number(s.tatMinutes) || 60;
    lead.callDueAt = iso_(now + m * 60000);
    lead.tatAlertedAt = '';
    addTask_(lead.id, 'call', 'Call ' + poc + ' (' + m + '-min TAT)', owner, lead.callDueAt);
  } else if (to === 'brochure') {
    addTask_(lead.id, 'brochure', 'Email brochure to ' + poc, owner, iso_(now + 4 * HOUR));
  } else if (to === 'awaiting') {
    lead.brochureSentAt = iso_(now);
    addTask_(lead.id, 'followup', 'Follow up with ' + poc + ': any reply?', owner, iso_(now + (Number(s.followupDays) || 3) * 24 * HOUR));
  } else if (to === 'presentation') {
    if (o.presentationAt) lead.presentationAt = o.presentationAt;
    if (o.partnerIds) setPartnerIds_(lead, o.partnerIds, u);
    addTask_(lead.id, 'presentation', 'Presentation with ' + lead.business, owner, lead.presentationAt || iso_(now + 48 * HOUR));
  } else if (to === 'final') {
    addTask_(lead.id, 'final', 'Final call with ' + lead.business, owner, o.dueAt || iso_(now + 48 * HOUR));
  } else if (to === 'won') {
    lead.closedAt = iso_(now);
    if (o.value != null && o.value !== '') lead.value = clip_(o.value, 40);
  } else if (to === 'lost') {
    lead.closedAt = iso_(now);
    lead.lostReason = clip_(o.lostReason, 500);
  }
  if (OPEN_STAGES.indexOf(to) >= 0) lead.closedAt = '';
  if (to !== 'lost') lead.lostReason = ''; // revived

  update_('Leads', lead._row, lead);
  if (from) log_(lead.id, uid, 'stage', STAGE_LABEL[from] + ' → ' + STAGE_LABEL[to] + (o.note ? ' · ' + clip_(o.note, 1000) : ''));
  else log_(lead.id, uid, 'stage', 'Started at ' + STAGE_LABEL[to]);
}

function setPartnerIds_(lead, partnerIds, u) {
  const users = read_('Users');
  const valid = (partnerIds || []).filter((id) => users.some((x) => x.id === id && x.role === 'partner' && x.active === 'yes'));
  const before = ids_(lead.partnerIds);
  const added = valid.filter((id) => before.indexOf(id) < 0);
  const removed = before.filter((id) => valid.indexOf(id) < 0);
  if (!added.length && !removed.length) return;
  lead.partnerIds = valid.join(',');
  const nm = (id) => (users.find((x) => x.id === id) || {}).name || id;
  const parts = [];
  if (added.length) parts.push('Attached ' + added.map(nm).join(', '));
  if (removed.length) parts.push('Removed ' + removed.map(nm).join(', '));
  log_(lead.id, u ? u.id : 'system', 'partners', parts.join(' · '));

  const s = settings_();
  if (s.notifyPartners === 'yes') {
    added.forEach((id) => {
      const p = users.find((x) => x.id === id);
      try {
        MailApp.sendEmail(p.email, 'You have been added to ' + lead.business + ' on kllctbls CRM',
          'Hi ' + p.name + ',\n\n' + (u ? u.name : 'The kllctbls team') + ' attached you to ' + lead.business + ' (' + (lead.service || 'new lead') + ').\n\nOpen the CRM: ' + appUrl_(),
          { name: s.senderName || 'kllctbls CRM' });
      } catch (err) { console.error(err); }
    });
  }
}

/** Tasks can go to the founder, any team member, or a partner attached to this lead. */
function checkAssignee_(lead, userId) {
  const a = read_('Users').find((x) => x.id === userId && x.active === 'yes');
  if (!a) throw new Error('Pick an active person to assign the task to.');
  if (a.role === 'partner' && ids_(lead.partnerIds).indexOf(a.id) < 0) throw new Error(a.name + ' is not attached to this lead. Attach them first.');
  return a;
}

function notifyTask_(assignee, by, lead, title, dueAt) {
  if (!assignee || !by || assignee.id === by.id) return;
  const s = settings_();
  if (s.notifyAssignees !== 'yes') return;
  try {
    MailApp.sendEmail(assignee.email, 'New task: ' + title,
      by.name + ' assigned you a task on ' + lead.business + ':\n\n' + title + (dueAt ? '\nDue: ' + fmt_(dueAt) : '') + '\n\nOpen the CRM: ' + appUrl_(),
      { name: s.senderName || 'kllctbls CRM' });
  } catch (err) { console.error(err); }
}

function closeLeadTasks_(leadId) {
  const now = iso_(Date.now());
  read_('Tasks').filter((t) => t.leadId === leadId && t.status === 'open').forEach((t) => {
    t.status = 'done'; t.doneAt = now; t.doneBy = 'auto';
    update_('Tasks', t._row, t);
  });
}

function addTask_(leadId, type, title, assigneeId, dueAt) {
  append_('Tasks', { id: 'T-' + shortId_(), leadId: leadId, type: type, title: title, assigneeId: assigneeId || '', dueAt: dueAt, status: 'open', createdAt: iso_(Date.now()) });
}

function log_(leadId, userId, type, text) {
  append_('Activity', { id: 'A-' + shortId_(), leadId: leadId, at: iso_(Date.now()), userId: userId, type: type, text: text });
}

function findLead_(id, u) {
  const l = read_('Leads').find((x) => x.id === id);
  if (!l) throw new Error('Lead not found.');
  if (u && u.role === 'partner' && ids_(l.partnerIds).indexOf(u.id) < 0) throw new Error('FORBIDDEN');
  return l;
}

function nextLeadId_() {
  const p = PropertiesService.getScriptProperties();
  // Continue from the highest number already in the Sheet, so copied-in leads never get reused numbers.
  const top = read_('Leads').reduce((m, l) => Math.max(m, Number(String(l.id).replace(/\D/g, '')) || 0), 1000);
  const n = Math.max(Number(p.getProperty('LEAD_SEQ') || 1000), top) + 1;
  p.setProperty('LEAD_SEQ', String(n));
  return 'KL-' + n;
}

function partnerView_(l, s) {
  const o = {};
  PARTNER_FIELDS.forEach((k) => { o[k] = l[k]; });
  if (s.partnersSeeContacts === 'yes') { o.pocPhone = l.pocPhone; o.pocEmail = l.pocEmail; }
  return o;
}

function notifyNewLead_(id) {
  const s = settings_();
  const l = read_('Leads').find((x) => x.id === id);
  const owner = read_('Users').find((u) => u.id === l.ownerId);
  const to = recipients_(s, owner);
  if (!to) return;
  MailApp.sendEmail(to, 'New website lead: ' + l.business + ' (call within ' + (Number(s.tatMinutes) || 60) + ' min)',
    [l.pocName + ' · ' + (l.pocPhone || 'no phone') + ' · ' + l.pocEmail, 'Needs: ' + (l.service || '-'), 'Budget: ' + (l.budget || '-'), '', l.message || '', '', 'Open the CRM: ' + appUrl_()].join('\n'),
    { name: s.senderName || 'kllctbls CRM', replyTo: l.pocEmail });
}

function recipients_(s, owner) {
  const list = String(s.notifyEmails || '').split(/[,;\s]+/).filter(Boolean);
  if (owner && owner.email && list.indexOf(owner.email) < 0) list.push(owner.email);
  return list.join(',');
}

/* ───────────────────────── Internals: users & sessions ───────────────────────── */

function auth_(token, roles) {
  if (!token) throw new Error('AUTH');
  const cache = CacheService.getScriptCache();
  const raw = cache.get('s_' + token);
  if (!raw) throw new Error('AUTH');
  const s = JSON.parse(raw);
  const u = read_('Users').find((x) => x.id === s.uid);
  if (!u || u.active !== 'yes' || (u.pwChangedAt && Date.parse(s.iat) < Date.parse(u.pwChangedAt))) { cache.remove('s_' + token); throw new Error('AUTH'); }
  cache.put('s_' + token, raw, SESSION_TTL);
  if (roles && roles.indexOf(u.role) < 0) throw new Error('You do not have access to do that.');
  return u;
}

function newSession_(u) {
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  CacheService.getScriptCache().put('s_' + token, JSON.stringify({ uid: u.id, iat: iso_(Date.now()) }), SESSION_TTL);
  return token;
}

function createUser_(d, pw) {
  const u = { id: 'U-' + shortId_(), name: d.name, email: d.email.toLowerCase(), role: d.role, active: 'yes', createdAt: iso_(Date.now()) };
  u.salt = Utilities.getUuid();
  u.hash = hash_(pw, u.salt);
  u.mustChange = 'yes';
  append_('Users', u);
  return u.id;
}

function setPassword_(u, pw, mustChange) {
  u.salt = Utilities.getUuid();
  u.hash = hash_(pw, u.salt);
  u.mustChange = mustChange ? 'yes' : '';
  u.pwChangedAt = iso_(Date.now());
  update_('Users', u._row, u);
}

function hash_(pw, salt) {
  let h = salt + '|' + pw;
  for (let i = 0; i < 250; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + '|' + salt, Utilities.Charset.UTF_8));
  }
  return h;
}

function tempPassword_() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const hex = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  let out = '';
  for (let i = 0; i < 12; i++) out += chars[parseInt(hex.substr(i * 2, 2), 16) % chars.length];
  return out;
}

function publicUser_(u) {
  return { id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, mustChange: u.mustChange, lastLogin: u.lastLogin, createdAt: u.createdAt };
}

/* ───────────────────────── Internals: sheet I/O ───────────────────────── */

/*
 * Speed: Apps Script calls to Sheets are slow, so each request opens the spreadsheet once,
 * checks each tab's headers once, and reads each tab at most once. A write to a tab clears that
 * tab's cached rows, so a later read in the same request sees the change.
 */
const MEMO_ = { book: null, sheets: {}, headers: {}, rows: {} };

function book_() {
  if (!MEMO_.book) {
    const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
    MEMO_.book = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
  }
  return MEMO_.book;
}

function sheet_(name) {
  if (MEMO_.sheets[name]) return MEMO_.sheets[name];
  const ss = book_();
  let sh = ss.getSheetByName(name);
  const want = SCHEMA[name];
  if (!sh) {
    sh = ss.insertSheet(name);
    plainText_(sh);
    sh.getRange(1, 1, 1, want.length).setValues([want]).setFontWeight('bold');
    sh.setFrozenRows(1);
    MEMO_.headers[name] = want.slice();
  } else {
    const have = headers_(sh);
    want.forEach((k) => {
      if (have.indexOf(k) < 0) { have.push(k); sh.getRange(1, have.length).setValue(k).setFontWeight('bold'); }
    });
    MEMO_.headers[name] = have;
  }
  MEMO_.sheets[name] = sh;
  return sh;
}

/** Keep every cell as plain text, so Sheets never turns hashes or timestamps into dates or numbers. */
function plainText_(sh) {
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setNumberFormat('@');
}

function headers_(sh) {
  const n = sh.getLastColumn();
  return n ? sh.getRange(1, 1, 1, n).getValues()[0].map(String) : [];
}

function read_(name) {
  if (!MEMO_.rows[name]) {
    const v = sheet_(name).getDataRange().getValues();
    const h = v.shift().map(String);
    const out = [];
    v.forEach((r, i) => {
      if (r[0] === '' || r[0] == null) return;
      const o = { _row: i + 2 };
      h.forEach((k, j) => { if (k) o[k] = cell_(r[j]); });
      out.push(o);
    });
    MEMO_.rows[name] = out;
  }
  // Copies, so callers can change rows freely without touching the cache.
  return MEMO_.rows[name].map((o) => Object.assign({}, o));
}

function append_(name, obj) {
  const sh = sheet_(name);
  sh.appendRow(MEMO_.headers[name].map((k) => safe_(obj[k])));
  delete MEMO_.rows[name];
}

function update_(name, row, obj) {
  const sh = sheet_(name);
  const h = MEMO_.headers[name];
  sh.getRange(row, 1, 1, h.length).setValues([h.map((k) => safe_(obj[k]))]);
  delete MEMO_.rows[name];
}

function deleteRows_(name, rows) {
  const sh = sheet_(name);
  rows.sort((a, b) => b - a).forEach((r) => sh.deleteRow(r));
  delete MEMO_.rows[name];
}

/** The CRM link to show and email: the Settings value, else Google's lookup. */
function appUrl_() {
  return String(settings_().crmUrl || '').trim() || ScriptApp.getService().getUrl();
}

function settings_() {
  const o = {};
  Object.keys(DEFAULTS).forEach((k) => { o[k] = DEFAULTS[k]; });
  read_('Settings').forEach((r) => { if (r.key) o[r.key] = r.value; });
  return o;
}

function setSetting_(key, value) {
  const row = read_('Settings').find((r) => r.key === key);
  if (row) update_('Settings', row._row, { key: key, value: value });
  else append_('Settings', { key: key, value: value });
}

function mutate_(token, roles, fn) {
  const u = auth_(token, roles);
  withLock_(() => fn(u));
  return api_bootstrap(token);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ───────────────────────── Small helpers ───────────────────────── */

function cell_(x) {
  if (x instanceof Date) return isNaN(x) ? '' : x.toISOString();
  return x == null ? '' : String(x);
}

/** Stop user text from being read as a formula. */
function safe_(x) {
  if (x === undefined || x === null) return '';
  const s = String(x);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function clean_(o) {
  const c = {};
  Object.keys(o).forEach((k) => { if (k !== '_row') c[k] = o[k]; });
  return c;
}

function ids_(s) { return String(s || '').split(',').map((x) => x.trim()).filter(Boolean); }
function iso_(t) { return new Date(t).toISOString(); }
function clip_(s, n) { return String(s == null ? '' : s).slice(0, n); }
function shortId_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 10); }
function fmt_(isoStr) { return Utilities.formatDate(new Date(isoStr), Session.getScriptTimeZone(), 'MMM d, h:mm a'); }

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function alert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
}
