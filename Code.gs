/**
 * ACCOUNTS & FINANCE FMS (Google Sheets + Apps Script)
 *
 * Two flows in one system
 *   AR  Payment Collection   invoice > customer confirms > follow-up > money received
 *   AP  Vendor Payment       bill > verify > approve > plan > release > vendor confirms
 *
 * Sections: 1 Configuration, 2 Calculations, 3 Data layer, 4 Security, 5 Collection,
 * 6 Vendor payment, 7 Documents, users, settings, 8 Numbers, 9 Web app, 10 Sheet setup,
 * 11 Demo data, 12 Scheduled work
 *
 * SECURITY NOTE: in Apps Script every function whose name does not end in "_"
 * can be called by anyone who opens the web app. Such functions must check the
 * caller themselves (requireOwner_, requireTrigger_ or the api login check).
 */

/* ===================== 1. CONFIGURATION ===================== */

// Column types: s = text, n = number, d = date, t = date and time
var SCHEMA = {
  Customers: 'Customer_ID:s,Name:s,Contact:s,Phone:s,Email:s,Credit_Days:n,Credit_Limit:n,Owner:s,Active:s',
  Invoices: 'Invoice_ID:s,Invoice_No:s,Customer_ID:s,Customer:s,Invoice_Date:d,Due_Date:d,Amount:n,Received:n,Balance:n,Status:s,Stage:s,Stage_Planned:d,Owner:s,Next_Follow_Up:d,Promise_Date:d,Promise_Amount:n,Last_Note:s,Closed_On:d,Created_By:s,Created_On:d',
  Follow_Ups: 'Time:t,Invoice_ID:s,User_ID:s,Channel:s,Result:s,Note:s,Next_Date:d,Promise_Amount:n',
  Receipts: 'Receipt_ID:s,Invoice_ID:s,Date:d,Amount:n,TDS:n,Mode:s,Reference:s,Entered_By:s,Status:s,Note:s',
  Vendors: 'Vendor_ID:s,Name:s,Contact:s,Phone:s,Email:s,Payment_Days:n,Bank_Last4:s,Bank_Checked:s,Bank_By:s,Active:s',
  Bills: 'Bill_ID:s,Bill_No:s,Vendor_ID:s,Vendor:s,Bill_Date:d,Due_Date:d,PO_No:s,Details:s,Amount:n,TDS:n,Paid:n,Balance:n,Status:s,Stage:s,Stage_Planned:d,Pay_Date:d,Created_By:s,Created_On:d,Verified_By:s,Approved_By:s,Final_By:s,Last_Note:s,Closed_On:d',
  Payments: 'Payment_ID:s,Bill_ID:s,Date:d,Amount:n,Mode:s,Reference:s,Entered_By:s,Status:s,Note:s',
  Stage_Log: 'Log_ID:s,Flow:s,Ref_ID:s,Stage:s,Started:d,Planned:d,Actual:d,Delay_Days:n,Status:s,Done_By:s,Remarks:s',
  Documents: 'Doc_ID:s,Ref_ID:s,Type:s,Title:s,Version:n,File_ID:s,File_Name:s,Added_By:s,Added_On:d',
  Users: 'User_ID:s,Name:s,Role:s,Email:s,Active:s,Access:s',
  Stages: 'Stage:s,Flow:s,Days:n',
  Holidays: 'Date:d,Name:s',
  Settings: 'Key:s,Value:s,Note:s',
  Activity_Log: 'Time:t,User_ID:s,Action:s,Record:s,Detail:s'
};

var COLS = (function () {
  var out = {};
  Object.keys(SCHEMA).forEach(function (tab) {
    out[tab] = SCHEMA[tab].split(',').map(function (c) { var p = c.split(':'); return { key: p[0], type: p[1] }; });
  });
  return out;
})();

// Names and order are fixed. Days can be changed in Settings.
// Collection is due on the invoice due date and Payment Release on the planned payment date.
var STAGES = [
  ['Send Invoice', 'AR', 1], ['Customer Confirmation', 'AR', 3], ['Collection', 'AR', 0],
  ['Verification', 'AP', 2], ['Approval', 'AP', 2], ['Final Approval', 'AP', 1], ['Payment Planning', 'AP', 1], ['Payment Release', 'AP', 0], ['Vendor Confirmation', 'AP', 2]
];
var ROLES = ['ADMIN', 'MANAGER', 'COLLECTION', 'ACCOUNTS', 'CASHIER', 'STAFF'];
var MODES = ['Bank transfer', 'UPI', 'Cheque', 'Cash', 'Card'];
var CHANNELS = ['Call', 'WhatsApp', 'Email', 'Visit'];
var RESULTS = ['Promised to pay', 'Call later', 'No answer', 'Dispute'];
var DOC_TYPES = ['Invoice', 'Bill', 'PO', 'Delivery proof', 'Payment proof', 'Other'];
var CHECKS = ['The bill matches the purchase order or work order', 'The goods or services have been received', 'The rate, quantity and tax are correct', 'The original bill is available'];
var AR_OPEN = ['Open', 'Disputed'];
var AP_OPEN = ['Open', 'On Hold'];
var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// Days past the due date: name, from, to
var AGE = [['Not yet due', -99999, 0], ['1 to 30 days', 1, 30], ['31 to 60 days', 31, 60], ['61 to 90 days', 61, 90], ['Over 90 days', 91, 99999]];

var DEFAULT_SETTINGS = [
  ['Company_Name', 'My Company', 'Displayed in the web app and in emails'],
  ['Weekly_Off', 'Sunday', 'Day names, separated by commas'],
  ['Final_Approval_Above', '100000', 'Bills above this amount require final approval'],
  ['Separate_People', 'Yes', 'Yes: one person cannot enter, verify, approve and pay the same bill. An ADMIN can override this, and the override is logged'],
  ['Auto_Reminder', 'No', 'Yes: payment reminders are emailed to customers automatically each morning'],
  ['Reminder_Before_Days', '3', 'Number of days before the due date to send the first email'],
  ['Reminder_Every_Days', '7', 'Number of days between emails for an overdue invoice'],
  ['Session_Hours', '6', 'Session duration in hours (1 to 6)']
];

/* ===================== 2. CALCULATIONS (no Google services) ===================== */

function addDays_(ymd, n) {
  var p = ymd.split('-');
  return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n)).toISOString().slice(0, 10);
}
function daysBetween_(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}
function weekday_(ymd) { return new Date(ymd + 'T00:00:00Z').getUTCDay(); }

function isWorkingDay_(ymd, cal) {
  return cal.off.indexOf(weekday_(ymd)) < 0 && !cal.holidays[ymd];
}
/** Date that is n working days after ymd. n = 0 gives the same or next working day. */
function addWorkingDays_(ymd, n, cal) {
  var d = ymd;
  for (var i = 0; i < 3700; i++) {
    if (n <= 0 && isWorkingDay_(d, cal)) return d;
    d = addDays_(d, 1);
    if (n > 0 && isWorkingDay_(d, cal)) n--;
  }
  throw new Error('The weekly days off and holidays leave no working days');
}
/** Calendar days late. Early or on time is 0. */
function delay_(planned, actual) { return planned && actual ? Math.max(0, daysBetween_(planned, actual)) : 0; }
function percent_(part, total) { return total ? Math.round(part * 100 / total) : null; }

/* --- SHA-256 and PBKDF2. Written here because Apps Script has no slow password hash. --- */
var SHA_K_ = [], SHA_H_ = [];
(function () {
  var n = 2, found = 0;
  function frac(x) { return ((x - Math.floor(x)) * 4294967296) | 0; }
  while (found < 64) {
    var prime = true;
    for (var f = 2; f * f <= n; f++) if (n % f === 0) { prime = false; break; }
    if (prime) {
      if (found < 8) SHA_H_.push(frac(Math.pow(n, 1 / 2)));
      SHA_K_.push(frac(Math.pow(n, 1 / 3)));
      found++;
    }
    n++;
  }
})();
var SHA_W_ = new Int32Array(64);
function shaBlock_(state, m) { // state: 8 words, m: 16 words. Returns the new state
  var w = SHA_W_, i, a = state[0], b = state[1], c = state[2], d = state[3],
    e = state[4], f = state[5], g = state[6], h = state[7];
  for (i = 0; i < 64; i++) {
    if (i < 16) w[i] = m[i];
    else {
      var x = w[i - 15], y = w[i - 2];
      w[i] = (w[i - 16] + w[i - 7] +
        ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ (x >>> 3)) +
        ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ (y >>> 10))) | 0;
    }
    var t1 = (h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) +
      ((e & f) ^ (~e & g)) + SHA_K_[i] + w[i]) | 0;
    var t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) +
      ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return [(state[0] + a) | 0, (state[1] + b) | 0, (state[2] + c) | 0, (state[3] + d) | 0,
    (state[4] + e) | 0, (state[5] + f) | 0, (state[6] + g) | 0, (state[7] + h) | 0];
}
function utf8_(s) {
  return unescape(encodeURIComponent(s)).split('').map(function (c) { return c.charCodeAt(0); });
}
function shaBytes_(bytes, state, before) { // before: bytes already inside state
  var len = bytes.length, b = bytes.concat([128]);
  while (b.length % 64 !== 56) b.push(0);
  var bits = (len + (before || 0)) * 8;
  b.push(0, 0, 0, 0, bits >>> 24 & 255, bits >>> 16 & 255, bits >>> 8 & 255, bits & 255);
  var st = state || SHA_H_;
  for (var i = 0; i < b.length; i += 64) {
    var m = [];
    for (var j = 0; j < 64; j += 4) m.push(b[i + j] << 24 | b[i + j + 1] << 16 | b[i + j + 2] << 8 | b[i + j + 3]);
    st = shaBlock_(st, m);
  }
  return st;
}
function hex_(words) {
  return words.map(function (w) { return ('00000000' + (w >>> 0).toString(16)).slice(-8); }).join('');
}
function sha256_(text) { return hex_(shaBytes_(utf8_(text))); }
function pbkdf2_(password, salt, rounds) {
  var key = utf8_(password);
  if (key.length > 64) {
    key = shaBytes_(key).reduce(function (a, w) { return a.concat([w >>> 24, w >>> 16 & 255, w >>> 8 & 255, w & 255]); }, []);
  }
  while (key.length < 64) key.push(0);
  function pad(x) {
    var m = [];
    for (var j = 0; j < 64; j += 4) m.push((key[j] ^ x) << 24 | (key[j + 1] ^ x) << 16 | (key[j + 2] ^ x) << 8 | (key[j + 3] ^ x));
    return shaBlock_(SHA_H_, m);
  }
  var inner = pad(0x36), outer = pad(0x5c);
  function finish(st) { return shaBlock_(outer, st.concat([-2147483648, 0, 0, 0, 0, 0, 0, 768])); }
  var u = finish(shaBytes_(utf8_(salt).concat([0, 0, 0, 1]), inner, 64)), out = u.slice();
  for (var r = 1; r < rounds; r++) {
    u = finish(shaBlock_(inner, u.concat([-2147483648, 0, 0, 0, 0, 0, 0, 768])));
    for (var k = 0; k < 8; k++) out[k] ^= u[k];
  }
  return hex_(out);
}
function sameText_(a, b) { // takes the same time wherever the difference is
  var diff = a.length ^ b.length;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

/* ===================== 3. DATA LAYER ===================== */

/** An error whose message is safe to show to the user. */
function fail_(message, code) {
  var e = new Error(message);
  e.isUserError = true;
  e.code = code || 'INVALID';
  throw e;
}

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function props_() { return PropertiesService.getScriptProperties(); }
function toYmd_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function today_() { return toYmd_(new Date()); }

function toCell_(v, type) {
  if (v === '' || v === null || v === undefined) return '';
  if (type === 'n') return Number(v);
  if (type === 'd') { var p = String(v).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  if (type === 't') return v;
  return "'" + String(v); // the apostrophe stops text such as =IMPORTXML(...) from running
}
function fromCell_(v, type) {
  if (v === '' || v === null || v === undefined) return '';
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), type === 't' ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  }
  if (type === 'n') return Number(v) || 0;
  return String(v);
}
function sheet_(tab) {
  var sh = ss_().getSheetByName(tab);
  if (!sh) throw new Error('Tab missing: ' + tab + '. Run FMS > Setup.');
  return sh;
}
/** All rows as objects. _row is the sheet row number. */
var MEMO_ = {}; // tabs already read in this request. Emptied after every write and when a lock is taken
function read_(tab) { return MEMO_[tab] || (MEMO_[tab] = readSheet_(tab)); }
function readSheet_(tab) {
  var sh = sheet_(tab), cols = COLS[tab], last = sh.getLastRow();
  var values = sh.getRange(1, 1, Math.max(last, 1), cols.length).getValues();
  cols.forEach(function (c, i) {
    if (values[0][i] !== c.key) throw new Error('Column changed in ' + tab + ': expected ' + c.key + '. Run FMS > 1. Setup.');
  });
  var out = [];
  for (var r = 1; r < values.length; r++) {
    if (values[r][0] === '') continue;
    var o = { _row: r + 1 };
    for (var c = 0; c < cols.length; c++) o[cols[c].key] = fromCell_(values[r][c], cols[c].type);
    out.push(o);
  }
  return out;
}
function rowOf_(tab, o) {
  return COLS[tab].map(function (c) { return toCell_(o[c.key], c.type); });
}
function append_(tab, list) {
  list = Array.isArray(list) ? list : [list];
  if (!list.length) return;
  delete MEMO_[tab];
  var sh = sheet_(tab), start = sh.getLastRow() + 1, missing = start + list.length - 1 - sh.getMaxRows();
  if (missing > 0) sh.insertRowsAfter(sh.getMaxRows(), missing + 200);
  sh.getRange(start, 1, list.length, COLS[tab].length)
    .setValues(list.map(function (o) { return rowOf_(tab, o); }));
}
function save_(tab, o) {
  delete MEMO_[tab];
  sheet_(tab).getRange(o._row, 1, 1, COLS[tab].length).setValues([rowOf_(tab, o)]);
}
function find_(list, key, value, label) {
  var hit = list.filter(function (o) { return o[key] === value; })[0];
  if (!hit) fail_((label || 'Record') + ' not found', 'NOT_FOUND');
  return hit;
}
/** Next number for a prefix. Call only while holding the lock. */
function nextId_(prefix) {
  var key = 'seq:' + prefix, n = Number(props_().getProperty(key) || 0) + 1;
  props_().setProperty(key, String(n));
  return prefix + '-' + ('0000' + n).slice(-Math.max(4, String(n).length));
}
function settings_() {
  var out = {};
  DEFAULT_SETTINGS.forEach(function (s) { out[s[0]] = s[1]; });
  read_('Settings').forEach(function (s) { if (s.Value !== '') out[s.Key] = s.Value; });
  return out;
}
function calendar_(settings) {
  var off = (settings || settings_()).Weekly_Off.split(',').map(function (d) {
    return WEEKDAYS.map(function (w) { return w.toLowerCase(); }).indexOf(d.trim().toLowerCase());
  }).filter(function (i) { return i >= 0; });
  var holidays = {};
  read_('Holidays').forEach(function (h) { holidays[h.Date] = true; });
  return { off: off, holidays: holidays };
}
function stageInfo_() {
  var saved = {};
  read_('Stages').forEach(function (s) { saved[s.Stage] = s.Days; });
  return STAGES.map(function (s) { return { name: s[0], flow: s[1], days: s[2] && saved[s[0]] > 0 ? saved[s[0]] : s[2] }; });
}
function stageDays_(name) { return stageInfo_().filter(function (s) { return s.name === name; })[0].days; }
function log_(user, action, record, detail) {
  append_('Activity_Log', { Time: new Date(), User_ID: user, Action: action, Record: record || '', Detail: String(detail || '').slice(0, 500) });
}
function withLock_(work) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail_('The system is busy. Please try again.', 'BUSY');
  MEMO_ = {};
  try {
    var result = work();
    SpreadsheetApp.flush();
    return result;
  } finally { lock.releaseLock(); }
}

/* --- input checks --- */
function text_(v, label, max, optional) {
  v = v === null || v === undefined ? '' : String(v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim();
  if (!v && !optional) fail_(label + ' is required');
  if (v.length > (max || 200)) fail_(label + ' is too long (maximum ' + (max || 200) + ' characters)');
  return v;
}
function number_(v, label, min, max) {
  if (v === '' || v === null || v === undefined || !isFinite(Number(v))) fail_(label + ' must be a number');
  v = Number(v);
  if (v < min || v > max) fail_(label + ' must be between ' + min + ' and ' + max);
  return v;
}
function date_(v, label) {
  v = String(v || '');
  if (!/^20\d\d-\d\d-\d\d$/.test(v) || isNaN(Date.parse(v)) || addDays_(v, 0) !== v) fail_(label + ' is not a valid date');
  return v;
}
function choice_(v, list, label) {
  if (list.indexOf(v) < 0) fail_(label + ' is not valid');
  return v;
}

/* ===================== 4. SECURITY ===================== */

var HASH_ROUNDS = 10000;
var MAX_FAILS = 5;
var LOCK_MINUTES = 15;
// Only for the first login and for demo users. The app shows a warning until it is changed.
var START_PASSWORD = '1234';

/**
 * Menu actions run only for a person who opened the sheet itself and may edit it.
 * A web app visitor is refused, because there the visitor and the script owner are different accounts.
 */
function requireOwner_() {
  var active = Session.getActiveUser().getEmail(), effective = Session.getEffectiveUser().getEmail();
  if (!active || active !== effective) throw new Error('Only the sheet owner can perform this action.');
}
/** Scheduled functions accept only a call that comes from a real trigger of this project. */
function requireTrigger_(e) {
  var id = e && e.triggerUid ? String(e.triggerUid) : '';
  var ok = id && ScriptApp.getProjectTriggers().some(function (t) { return t.getUniqueId() === id; });
  if (!ok) requireOwner_();
}

/* Passwords live in Script Properties, never in a tab. */
function getCred_(uid) {
  var raw = props_().getProperty('cred:' + uid);
  return raw ? JSON.parse(raw) : null;
}
function putCred_(uid, cred) { props_().setProperty('cred:' + uid, JSON.stringify(cred)); }

function setPassword_(uid, password, mustChange, isStart) {
  var old = getCred_(uid), salt = Utilities.getUuid();
  putCred_(uid, {
    salt: salt, hash: pbkdf2_(password, salt, HASH_ROUNDS), rounds: HASH_ROUNDS,
    must: !!mustChange, start: !!isStart, fails: 0, until: 0,
    version: (old ? old.version : 0) + 1 // a new version ends all old logins
  });
}
function tempPassword_() {
  return 'Fms-' + Utilities.getUuid().replace(/-/g, '').slice(0, 11);
}
function endSessions_(uid) {
  var c = getCred_(uid);
  if (c) { c.version++; putCred_(uid, c); }
}
function checkNewPassword_(uid, p) {
  p = String(p || '');
  if (p.length < 6 || p.length > 100) fail_('The password must contain at least 6 characters');
  if (p.toLowerCase().indexOf(uid.toLowerCase()) >= 0) fail_('The password must not contain the user ID');
  if (/^(.)\1+$/.test(p) || /password|qwerty|12345|54321/i.test(p)) fail_('This password is too easy to guess. Please choose a stronger one');
  return p;
}

function login_(p) {
  var uid = String(p.user || '').trim().toLowerCase().slice(0, 60);
  var password = String(p.password || '').slice(0, 200);
  if (!uid || !password) fail_('Please enter your user ID and password');
  var cache = CacheService.getScriptCache(), wrong = 'Incorrect user ID or password';
  var tooMany = 'Too many unsuccessful attempts. Please try again after ' + LOCK_MINUTES + ' minutes.';
  // The attempt is counted before the password is checked, so parallel guesses cannot pass the limit.
  var cred = withLock_(function () {
    var c = getCred_(uid);
    if (!c) {
      var key = 'fail:' + sha256_(uid), n = Number(cache.get(key) || 0) + 1;
      cache.put(key, String(n), LOCK_MINUTES * 60);
      if (n > MAX_FAILS) fail_(tooMany, 'LOCKED');
      return null;
    }
    if (c.until > Date.now()) fail_(tooMany, 'LOCKED');
    if (c.until) { c.until = 0; c.fails = 0; }
    c.fails++;
    if (c.fails >= MAX_FAILS) c.until = Date.now() + LOCK_MINUTES * 60000;
    putCred_(uid, c);
    return c;
  });
  var hash = pbkdf2_(password, cred ? cred.salt : 'no-such-user', cred ? cred.rounds : HASH_ROUNDS);
  if (!cred || !sameText_(hash, cred.hash)) {
    if (cred && cred.until) withLock_(function () { log_(uid, 'LOGIN_LOCKED', uid, MAX_FAILS + ' wrong passwords'); });
    fail_(wrong);
  }
  var user = read_('Users').filter(function (u) { return u.User_ID === uid; })[0];
  if (!user || user.Active !== 'Yes') fail_(wrong);

  return withLock_(function () {
    var now = getCred_(uid);
    if (!now || now.version !== cred.version) fail_(wrong);
    now.fails = 0; now.until = 0;
    putCred_(uid, now);
    var token = Utilities.getUuid() + Utilities.getUuid();
    var hours = Math.min(6, Math.max(1, Number(settings_().Session_Hours) || 6));
    cache.put('sess:' + sha256_(token), JSON.stringify({ uid: uid, version: now.version, exp: Date.now() + hours * 3600000 }), hours * 3600);
    log_(uid, 'LOGIN', uid);
    return { token: token, me: profile_(user, now) };
  });
}

/** Reads the user again on every request, so a role change or block works at once. */
function sessionUser_(token) {
  var raw = token && CacheService.getScriptCache().get('sess:' + sha256_(String(token)));
  var s = raw ? JSON.parse(raw) : null, cred = s && getCred_(s.uid);
  if (!s || s.exp < Date.now() || !cred || cred.version !== s.version) fail_('Your session has expired. Please sign in again', 'LOGIN');
  var user = read_('Users').filter(function (u) { return u.User_ID === s.uid; })[0];
  if (!user || user.Active !== 'Yes' || ROLES.indexOf(user.Role) < 0) fail_('Your session has expired. Please sign in again', 'LOGIN');
  user.mustChange = cred.must;
  user.start = cred.start;
  return user;
}

/* --- who may do what --- */
// The admin ticks these for each user. The first list is pages, the second is powers.
var PAGE_PERMS = [
  ['dashboard', 'Dashboard'], ['followup', 'Follow-ups'], ['invoices', 'Invoices'], ['receipts', 'Receipts'], ['customers', 'Customers'], ['ageing', 'Ageing Report'],
  ['bills', 'Vendor Bills'], ['verify', 'Bill Verification'], ['approve', 'Bill Approval'], ['payments', 'Payment Release'], ['vendors', 'Vendors'],
  ['cashplan', 'Cash Plan'], ['documents', 'Documents'], ['team', 'Team Report']
];
var POWER_PERMS = [
  ['addinvoice', 'Create invoices'], ['receive', 'Record Receipt'], ['allcust', 'View all customers'], ['addbill', 'Create vendor bills'],
  ['final', 'Give final approval for high-value bills'], ['reverse', 'Reverse entries, cancel and write off']
];
var PERMS = PAGE_PERMS.concat(POWER_PERMS).map(function (p) { return p[0]; });
var ROLE_PERMS = {
  COLLECTION: ['followup', 'invoices', 'receipts', 'customers', 'ageing', 'documents', 'addinvoice'],
  ACCOUNTS: ['dashboard', 'invoices', 'receipts', 'customers', 'ageing', 'allcust', 'addinvoice', 'receive', 'bills', 'verify', 'vendors', 'addbill', 'documents', 'cashplan'],
  CASHIER: ['receipts', 'allcust', 'receive', 'bills', 'payments', 'documents'],
  STAFF: ['bills', 'addbill', 'documents']
};
function defaultPerms_(role) {
  if (role === 'ADMIN' || role === 'MANAGER') return PERMS.slice();
  return PERMS.filter(function (p) { return (ROLE_PERMS[role] || []).indexOf(p) >= 0; });
}
/** Users, Settings and Activity Log are not in the list: they always belong to the ADMIN role only. */
function permsOf_(u) {
  if (u.Role === 'ADMIN' || !u.Access) return defaultPerms_(u.Role);
  var own = u.Access.split(',').map(function (x) { return x.trim(); });
  return PERMS.filter(function (p) { return own.indexOf(p) >= 0; });
}
function may_(u, p) { return permsOf_(u).indexOf(p) >= 0; }
function isAdmin_(u) { return u.Role === 'ADMIN'; }
function any_() { return true; }
function need_() { // one of the given permissions is enough
  var list = [].slice.call(arguments);
  return function (u) { return list.some(function (p) { return may_(u, p); }); };
}
/** Collection people see only their own customers unless the admin allows all. */
function ownsCustomer_(u, row) { return may_(u, 'allcust') || row.Owner === u.User_ID; }

var AR_VIEW = need_('invoices', 'followup'), AP_VIEW = need_('bills', 'verify', 'approve', 'payments', 'final');
/** Allowed users per action. Anything not listed here is refused. */
var ACCESS = {
  me: any_, logout: any_, changePassword: any_, alerts: any_,
  dashboard: need_('dashboard'), cashPlan: need_('cashplan'), team: need_('team'), ageing: need_('ageing'),
  followups: need_('followup'), followSave: need_('followup'), reminder: need_('followup'), reminderSend: need_('followup'),
  invoices: need_('invoices'), invoice: AR_VIEW, invoiceSave: need_('addinvoice'), invoiceMove: AR_VIEW,
  receipts: need_('receipts'), receiptSave: need_('receive'), receiptReverse: need_('reverse'), openInvoices: need_('receive'),
  customers: need_('customers', 'addinvoice'), statement: need_('customers'), customerSave: need_('customers'),
  bills: AP_VIEW, bill: AP_VIEW, billSave: need_('addbill'), billMove: AP_VIEW, paymentSave: need_('payments'), paymentReverse: need_('reverse'),
  vendors: need_('vendors', 'addbill'), vendorSave: need_('vendors'), vendorBank: need_('vendors'),
  documents: need_('documents'), docUpload: need_('documents'), docGet: need_('documents'),
  users: isAdmin_, userSave: isAdmin_, userReset: isAdmin_, activity: isAdmin_, settings: isAdmin_, settingsSave: isAdmin_, stageSave: isAdmin_, holidaySave: isAdmin_
};

function profile_(u, cred) {
  var admin = isAdmin_(u), roles = {};
  if (admin) ROLES.forEach(function (r) { roles[r] = defaultPerms_(r); });
  return {
    id: u.User_ID, name: u.Name, role: u.Role, mustChange: cred ? cred.must : u.mustChange, start: !!(cred ? cred.start : u.start),
    company: settings_().Company_Name, perms: permsOf_(u).concat(admin ? ['users', 'activity', 'settings'] : []),
    can: Object.keys(ACCESS).filter(function (a) { return ACCESS[a](u); }),
    lists: { roles: ROLES, modes: MODES, channels: CHANNELS, results: RESULTS, docTypes: DOC_TYPES, checks: CHECKS },
    pagePerms: admin ? PAGE_PERMS : [], powerPerms: admin ? POWER_PERMS : [], defaults: roles
  };
}

/* ===================== 5. PAYMENT COLLECTION (AR) ===================== */

function round2_(n) { return Math.round((Number(n) + 1e-9) * 100) / 100; }
function sum_(list, key) { return round2_(list.reduce(function (a, o) { return a + (Number(o[key]) || 0); }, 0)); }
function past_(v, label) { v = date_(v, label); if (v > today_()) fail_(label + ' cannot be in the future'); return v; }
function future_(v, label) { v = date_(v, label); if (v < today_()) fail_(label + ' cannot be in the past'); return v; }
function same_(a) { return String(a).toLowerCase().replace(/[^a-z0-9]/g, ''); }

/* --- steps, used by both flows --- */
function openStep_(flow, row, id, stage, planned) {
  var today = today_();
  row.Stage = stage;
  row.Stage_Planned = planned || addWorkingDays_(today, stageDays_(stage), calendar_());
  append_('Stage_Log', { Log_ID: nextId_('S'), Flow: flow, Ref_ID: id, Stage: stage, Started: today, Planned: row.Stage_Planned, Status: 'Open' });
}
function closeStep_(id, status, uid, note) {
  var s = read_('Stage_Log').filter(function (x) { return x.Ref_ID === id && x.Status === 'Open'; }).pop();
  if (!s) return;
  s.Actual = today_(); s.Delay_Days = delay_(s.Planned, s.Actual); s.Status = status; s.Done_By = uid; s.Remarks = note || '';
  save_('Stage_Log', s);
}
function timeline_(id) {
  return read_('Stage_Log').filter(function (s) { return s.Ref_ID === id; }).map(function (s) {
    return { stage: s.Stage, planned: s.Planned, actual: s.Actual, status: s.Status, by: s.Done_By, note: s.Remarks, late: s.Status === 'Open' ? delay_(s.Planned, today_()) : s.Delay_Days };
  });
}

/* --- customers --- */
function customers_(u) {
  var bal = {}, late = {}, t = today_();
  var mine = {};
  read_('Invoices').forEach(function (i) {
    (mine[i.Customer_ID] = mine[i.Customer_ID] || []).push(i);
    if (AR_OPEN.indexOf(i.Status) < 0) return;
    bal[i.Customer_ID] = (bal[i.Customer_ID] || 0) + i.Balance;
    if (i.Due_Date < t) late[i.Customer_ID] = (late[i.Customer_ID] || 0) + i.Balance;
  });
  return {
    rows: read_('Customers').filter(function (c) { return ownsCustomer_(u, c); }).map(function (c) {
      return { id: c.Customer_ID, name: c.Name, contact: c.Contact, phone: c.Phone, email: c.Email, days: c.Credit_Days, limit: c.Credit_Limit, owner: c.Owner, active: c.Active === 'Yes', balance: round2_(bal[c.Customer_ID] || 0), late: round2_(late[c.Customer_ID] || 0), rating: rating_(mine[c.Customer_ID] || []) };
    }),
    people: may_(u, 'allcust') ? read_('Users').filter(function (x) { return x.Active === 'Yes'; }).map(function (x) { return { id: x.User_ID, name: x.Name }; }) : [{ id: u.User_ID, name: u.Name }]
  };
}
function contact_(o, p) {
  o.Contact = text_(p.contact, 'Contact person', 80, true);
  o.Phone = text_(p.phone, 'Phone', 20, true);
  if (o.Phone && !/^\+?[\d -]{7,20}$/.test(o.Phone)) fail_('Phone is not valid');
  o.Email = text_(p.email, 'Email', 120, true);
  if (o.Email && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(o.Email)) fail_('Email is not valid');
}
function sameName_(tab, key, id, name) {
  if (read_(tab).some(function (x) { return x[key] !== id && same_(x.Name) === same_(name); })) fail_('This name already exists');
}
function customerSave_(u, p) {
  var o = p.id ? find_(read_('Customers'), 'Customer_ID', p.id, 'Customer') : { Customer_ID: '' };
  if (p.id && !ownsCustomer_(u, o)) fail_('Customer not found', 'NOT_FOUND');
  o.Name = text_(p.name, 'Customer name', 120);
  sameName_('Customers', 'Customer_ID', o.Customer_ID, o.Name);
  contact_(o, p);
  o.Credit_Days = Math.round(number_(p.days, 'Credit days', 0, 365));
  o.Credit_Limit = p.limit === '' || p.limit === undefined ? '' : number_(p.limit, 'Credit limit', 0, 1e12);
  o.Owner = may_(u, 'allcust') ? find_(read_('Users'), 'User_ID', p.owner, 'Account owner').User_ID : u.User_ID;
  o.Active = p.id && !p.active ? 'No' : 'Yes';
  if (p.id) {
    save_('Customers', o);
    read_('Invoices').forEach(function (i) { // open invoices follow the customer's person
      if (i.Customer_ID === o.Customer_ID && AR_OPEN.indexOf(i.Status) >= 0 && (i.Owner !== o.Owner || i.Customer !== o.Name)) { i.Owner = o.Owner; i.Customer = o.Name; save_('Invoices', i); }
    });
  } else { o.Customer_ID = nextId_('C'); append_('Customers', o); }
  log_(u.User_ID, p.id ? 'CUSTOMER_CHANGED' : 'CUSTOMER_ADDED', o.Customer_ID, o.Name);
  return { id: o.Customer_ID };
}

/** Payment rating: average days late over paid invoices and open overdue invoices. A: up to 3, B: up to 15, C: up to 30, D: more. */
function rating_(list) {
  var t = today_(), days = list.filter(function (i) { return (i.Status === 'Paid' && i.Closed_On) || (AR_OPEN.indexOf(i.Status) >= 0 && i.Due_Date < t); }).map(function (i) { return delay_(i.Due_Date, i.Status === 'Paid' ? i.Closed_On : t); });
  if (!days.length) return { grade: 'New', days: null };
  var avg = Math.round(days.reduce(function (a, d) { return a + d; }, 0) / days.length);
  return { grade: avg <= 3 ? 'A' : avg <= 15 ? 'B' : avg <= 30 ? 'C' : 'D', days: avg };
}
/** Statement of account: every invoice, receipt and write-off of one customer with a running balance. */
function statement_(u, p) {
  var c = find_(read_('Customers'), 'Customer_ID', p.id, 'Customer');
  if (!ownsCustomer_(u, c)) fail_('Customer not found', 'NOT_FOUND');
  var all = read_('Invoices').filter(function (i) { return i.Customer_ID === c.Customer_ID; }), list = all.filter(function (i) { return i.Status !== 'Cancelled'; }), no = {}, rows = [];
  list.forEach(function (i) {
    no[i.Invoice_ID] = i.Invoice_No;
    rows.push({ date: i.Invoice_Date, rank: 0, type: 'Invoice', ref: i.Invoice_No, invoice: i.Invoice_ID, debit: i.Amount, credit: 0 });
    if (i.Status === 'Written Off') rows.push({ date: i.Closed_On, rank: 2, type: 'Write-off', ref: i.Invoice_No, invoice: i.Invoice_ID, debit: 0, credit: round2_(i.Amount - (i.Received || 0)) });
  });
  read_('Receipts').forEach(function (r) {
    if (r.Status !== 'Active' || !has_(no, r.Invoice_ID)) return;
    rows.push({ date: r.Date, rank: 1, type: r.TDS ? 'Receipt (including TDS)' : 'Receipt', ref: no[r.Invoice_ID] + (r.Reference ? ' / ' + r.Reference : ''), invoice: r.Invoice_ID, debit: 0, credit: round2_(r.Amount + (Number(r.TDS) || 0)) });
  });
  rows.sort(function (a, b) { return a.date === b.date ? a.rank - b.rank : a.date < b.date ? -1 : 1; });
  var bal = 0;
  rows.forEach(function (r) { bal = round2_(bal + r.debit - r.credit); r.balance = bal; delete r.rank; });
  var open = list.filter(function (i) { return AR_OPEN.indexOf(i.Status) >= 0; }), t = today_();
  return {
    company: settings_().Company_Name, date: t, name: c.Name, contact: c.Contact, phone: c.Phone, email: c.Email, days: c.Credit_Days, limit: c.Credit_Limit, rating: rating_(all),
    invoiced: sum_(rows, 'debit'), credited: sum_(rows, 'credit'), balance: sum_(open, 'Balance'), late: sum_(open.filter(function (i) { return i.Due_Date < t; }), 'Balance'),
    age: AGE.map(function (a) { return a[0]; }), ages: ageRow_(open, t), rows: rows
  };
}

/* --- invoices --- */
function invoiceView_(i) {
  var t = today_(), open = AR_OPEN.indexOf(i.Status) >= 0;
  return {
    id: i.Invoice_ID, no: i.Invoice_No, customer: i.Customer, date: i.Invoice_Date, due: i.Due_Date, amount: i.Amount, received: i.Received || 0, balance: i.Balance, status: i.Status, stage: i.Stage, planned: i.Stage_Planned,
    owner: i.Owner, next: i.Next_Follow_Up, promise: i.Promise_Date, promiseAmount: i.Promise_Amount, note: i.Last_Note, closed: i.Closed_On,
    late: open ? delay_(i.Due_Date, t) : 0, broken: open && !!i.Promise_Date && i.Promise_Date < t
  };
}
function invoices_(u) {
  return { rows: read_('Invoices').filter(function (i) { return ownsCustomer_(u, i); }).map(invoiceView_).reverse() };
}
function getInvoice_(u, id) {
  var i = find_(read_('Invoices'), 'Invoice_ID', id, 'Invoice');
  if (!ownsCustomer_(u, i)) fail_('Invoice not found', 'NOT_FOUND');
  return i;
}
function invoice_(u, p) {
  var i = getInvoice_(u, p.id), o = invoiceView_(i), open = AR_OPEN.indexOf(i.Status) >= 0;
  o.timeline = timeline_(i.Invoice_ID);
  o.follow = read_('Follow_Ups').filter(function (f) { return f.Invoice_ID === i.Invoice_ID; }).map(function (f) { return { time: f.Time, by: f.User_ID, channel: f.Channel, result: f.Result, note: f.Note, next: f.Next_Date, amount: f.Promise_Amount }; }).reverse();
  o.receipts = read_('Receipts').filter(function (r) { return r.Invoice_ID === i.Invoice_ID; }).map(receiptView_);
  o.docs = docsOf_(u, i.Invoice_ID);
  o.moves = [];
  if (open) {
    if (i.Stage === 'Send Invoice') o.moves.push(['sent', 'Mark as sent']);
    if (i.Stage === 'Customer Confirmation') o.moves.push(['confirmed', 'Confirm with customer']);
    if (i.Status === 'Disputed') o.moves.push(['resolve', 'Resolve dispute']);
    if (may_(u, 'reverse')) { if (i.Received) o.moves.push(['writeoff', 'Write off balance']); else o.moves.push(['cancel', 'Cancel invoice'], ['writeoff', 'Write off balance']); }
  }
  return o;
}
function invoiceSave_(u, p) {
  var c = find_(read_('Customers'), 'Customer_ID', p.customer, 'Customer');
  if (!ownsCustomer_(u, c)) fail_('Customer not found', 'NOT_FOUND');
  if (c.Active !== 'Yes') fail_('This customer is not active');
  var no = text_(p.no, 'Invoice number', 40), date = past_(p.date, 'Invoice date'), amount = round2_(number_(p.amount, 'Amount', 0.01, 1e12));
  if (read_('Invoices').some(function (i) { return i.Status !== 'Cancelled' && same_(i.Invoice_No) === same_(no); })) fail_('Invoice number ' + no + ' is already entered');
  var due = p.due ? date_(p.due, 'Due date') : addDays_(date, c.Credit_Days || 0);
  if (due < date) fail_('Due date cannot be before the invoice date');
  var i = { Invoice_ID: nextId_('INV'), Invoice_No: no, Customer_ID: c.Customer_ID, Customer: c.Name, Invoice_Date: date, Due_Date: due, Amount: amount, Received: 0, Balance: amount, Status: 'Open', Owner: c.Owner, Created_By: u.User_ID, Created_On: today_() };
  openStep_('AR', i, i.Invoice_ID, 'Send Invoice');
  append_('Invoices', i);
  log_(u.User_ID, 'INVOICE_ADDED', i.Invoice_ID, no + ', ' + c.Name + ', ' + amount);
  var total = sum_(read_('Invoices').filter(function (x) { return x.Customer_ID === c.Customer_ID && AR_OPEN.indexOf(x.Status) >= 0; }), 'Balance');
  return { id: i.Invoice_ID, warning: c.Credit_Limit && total > c.Credit_Limit ? 'Changes saved. Note: this customer has now exceeded the credit limit' : '' };
}
function invoiceMove_(u, p) {
  var i = getInvoice_(u, p.id), t = today_(), note = '';
  if (AR_OPEN.indexOf(i.Status) < 0) fail_('This invoice is already ' + i.Status.toLowerCase(), 'CHANGED');
  function at(stage) { if (i.Stage !== stage) fail_('This invoice is now at "' + i.Stage + '". Please refresh the page.', 'CHANGED'); }
  if (p.move === 'sent') {
    at('Send Invoice'); note = text_(p.note, 'Note', 300, true);
    closeStep_(i.Invoice_ID, 'Done', u.User_ID, note); openStep_('AR', i, i.Invoice_ID, 'Customer Confirmation');
    i.Next_Follow_Up = i.Stage_Planned;
  } else if (p.move === 'confirmed') {
    at('Customer Confirmation'); note = text_(p.note, 'Note', 300, true);
    closeStep_(i.Invoice_ID, 'Done', u.User_ID, note); openStep_('AR', i, i.Invoice_ID, 'Collection', i.Due_Date);
    i.Next_Follow_Up = i.Due_Date > t ? i.Due_Date : t;
  } else if (p.move === 'resolve') {
    if (i.Status !== 'Disputed') fail_('This invoice is not under dispute'); note = text_(p.reason, 'Resolution details', 300);
    i.Status = 'Open'; i.Next_Follow_Up = t;
  } else if (p.move === 'cancel' || p.move === 'writeoff') {
    if (!may_(u, 'reverse')) fail_('You do not have permission to perform this action', 'DENIED');
    if (p.move === 'cancel' && i.Received) fail_('A payment has already been received against this invoice. Please reverse it first.');
    note = text_(p.reason, 'Reason', 300);
    var word = p.move === 'cancel' ? 'Cancelled' : 'Written Off';
    if (p.move === 'writeoff') note += ' (amount ' + i.Balance + ')';
    closeStep_(i.Invoice_ID, word, u.User_ID, note);
    i.Status = word; i.Balance = 0; i.Closed_On = t; i.Next_Follow_Up = ''; i.Stage_Planned = ''; i.Promise_Date = ''; i.Promise_Amount = '';
  } else fail_('Unknown step');
  if (note) i.Last_Note = note;
  save_('Invoices', i);
  log_(u.User_ID, 'INVOICE_' + p.move.toUpperCase(), i.Invoice_ID, note);
  return { status: i.Status };
}

/* --- follow-up --- */
function followups_(u) {
  var t = today_(), phone = {};
  read_('Customers').forEach(function (c) { phone[c.Customer_ID] = c; });
  return {
    rows: read_('Invoices').filter(function (i) { return ownsCustomer_(u, i) && AR_OPEN.indexOf(i.Status) >= 0 && i.Stage !== 'Send Invoice'; }).map(function (i) {
      var v = invoiceView_(i), c = phone[i.Customer_ID] || {};
      v.contact = c.Contact; v.phone = c.Phone; v.when = !i.Next_Follow_Up || i.Next_Follow_Up <= t ? 'now' : 'later';
      return v;
    }).sort(function (a, b) { var x = a.next || '', y = b.next || ''; return a.broken !== b.broken ? (a.broken ? -1 : 1) : x < y ? -1 : x > y ? 1 : b.balance - a.balance; })
  };
}
function collectable_(u, id) {
  var i = getInvoice_(u, id);
  if (AR_OPEN.indexOf(i.Status) < 0) fail_('This invoice is already ' + i.Status.toLowerCase(), 'CHANGED');
  if (i.Stage === 'Send Invoice') fail_('The invoice must be marked as sent first');
  return i;
}
function followSave_(u, p) {
  var i = collectable_(u, p.id), result = choice_(p.result, RESULTS, 'Result'), channel = choice_(p.channel, CHANNELS, 'Channel'), note = text_(p.note, 'Note', 300, result === 'No answer' || result === 'Promised to pay'), next, amount = '';
  if (result === 'Promised to pay') {
    next = future_(p.next, 'Promised date');
    amount = p.amount === '' || p.amount === undefined ? i.Balance : round2_(number_(p.amount, 'Promised amount', 0.01, i.Balance));
    i.Promise_Date = next; i.Promise_Amount = amount;
  } else {
    next = future_(p.next, 'Next follow-up date');
    if (result === 'Dispute') i.Status = 'Disputed';
  }
  i.Next_Follow_Up = next; i.Last_Note = note || result;
  append_('Follow_Ups', { Time: new Date(), Invoice_ID: i.Invoice_ID, User_ID: u.User_ID, Channel: channel, Result: result, Note: note, Next_Date: next, Promise_Amount: amount });
  save_('Invoices', i);
  return {};
}
function reminderText_(i, c, from) {
  var company = settings_().Company_Name, days = delay_(i.Due_Date, today_());
  function dmy(d) { return d.split('-').reverse().join('-'); }
  return {
    subject: 'Payment Reminder: Invoice ' + i.Invoice_No + ', ' + company,
    body: 'Dear ' + (c.Contact || c.Name) + ',\n\nThis is a courteous reminder regarding invoice ' + i.Invoice_No + ' dated ' + dmy(i.Invoice_Date) + '.\n\nOutstanding balance: Rs ' + i.Balance.toLocaleString('en-IN') + '\nDue date: ' + dmy(i.Due_Date) + (days ? ' (' + days + ' days ago)' : '') +
      '\n\nKindly confirm the expected payment date. If the payment has already been made, please share the payment reference so that we can update our records.\n\nThank you,\n' + from + '\n' + company
  };
}
/** Text of a polite reminder. The person reads it before sending. */
function reminder_(u, p) {
  var i = collectable_(u, p.id), c = find_(read_('Customers'), 'Customer_ID', i.Customer_ID, 'Customer'), r = reminderText_(i, c, u.Name), digits = String(c.Phone || '').replace(/\D/g, '');
  r.to = c.Email; r.phone = digits.length === 10 ? '91' + digits : digits;
  return r;
}
/**
 * Automatic e-mails: one shortly before the due date, then one per gap while the invoice is late.
 * Skipped: disputes, invoices not sent yet, a promised date that is still ahead, stopped customers, customers without e-mail, days off.
 */
function autoRemind_() {
  var set = settings_(), t = today_(), sent = 0;
  if (set.Auto_Reminder !== 'Yes' || !isWorkingDay_(t, calendar_(set))) return 0;
  var before = Number(set.Reminder_Before_Days), gap = Math.max(1, Number(set.Reminder_Every_Days) || 7), last = {}, people = {};
  read_('Follow_Ups').forEach(function (f) { var d = f.Time.slice(0, 10); if (f.Result === 'Reminder sent' && d > (last[f.Invoice_ID] || '')) last[f.Invoice_ID] = d; });
  read_('Customers').forEach(function (c) { people[c.Customer_ID] = c; });
  read_('Invoices').forEach(function (i) {
    var c = people[i.Customer_ID], left = daysBetween_(t, i.Due_Date), was = last[i.Invoice_ID];
    if (i.Status !== 'Open' || i.Stage === 'Send Invoice' || !(i.Balance > 0) || !c || c.Active !== 'Yes' || !c.Email || (i.Promise_Date && i.Promise_Date >= t)) return;
    if (left >= 0 ? left > before || was : was && daysBetween_(was, t) < gap) return;
    if (MailApp.getRemainingDailyQuota() <= 5) return; // keep a few for the summary and manual e-mails
    var r = reminderText_(i, c, 'Accounts team');
    try {
      MailApp.sendEmail({ to: c.Email, subject: r.subject, body: r.body, name: set.Company_Name });
      append_('Follow_Ups', { Time: new Date(), Invoice_ID: i.Invoice_ID, User_ID: 'AUTO', Channel: 'Email', Result: 'Reminder sent', Note: 'Automatic email', Next_Date: i.Next_Follow_Up });
      sent++;
    } catch (e) { log_('AUTO', 'REMINDER_FAILED', i.Invoice_ID, e.message); }
  });
  if (sent) log_('AUTO', 'REMINDERS_SENT', '', sent + ' e-mails');
  return sent;
}
function reminderSend_(u, p) {
  var r = reminder_(u, p), i = collectable_(u, p.id), t = today_();
  if (!r.to) fail_('No email address is on file for this customer. Please add one under Customers.');
  if (read_('Follow_Ups').some(function (f) { return f.Invoice_ID === i.Invoice_ID && f.Result === 'Reminder sent' && f.Time.slice(0, 10) === t; })) fail_('A reminder was already sent today');
  MailApp.sendEmail({ to: r.to, subject: r.subject, body: r.body, name: settings_().Company_Name });
  i.Next_Follow_Up = addWorkingDays_(t, 2, calendar_()); i.Last_Note = 'Email reminder sent';
  append_('Follow_Ups', { Time: new Date(), Invoice_ID: i.Invoice_ID, User_ID: u.User_ID, Channel: 'Email', Result: 'Reminder sent', Next_Date: i.Next_Follow_Up });
  save_('Invoices', i);
  log_(u.User_ID, 'REMINDER_SENT', i.Invoice_ID, r.to);
  return {};
}

/* --- money received --- */
function receiptView_(r) {
  return { id: r.Receipt_ID, invoice: r.Invoice_ID, date: r.Date, amount: r.Amount, tds: r.TDS || 0, mode: r.Mode, ref: r.Reference, by: r.Entered_By, status: r.Status, note: r.Note };
}
function receipts_(u) {
  var inv = {};
  read_('Invoices').forEach(function (i) { inv[i.Invoice_ID] = i; });
  return {
    rows: read_('Receipts').filter(function (r) { return inv[r.Invoice_ID] && ownsCustomer_(u, inv[r.Invoice_ID]); }).map(function (r) { var v = receiptView_(r); v.no = inv[r.Invoice_ID].Invoice_No; v.customer = inv[r.Invoice_ID].Customer; return v; })
      .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; })
  };
}
function openInvoices_(u) {
  return { rows: read_('Invoices').filter(function (i) { return AR_OPEN.indexOf(i.Status) >= 0 && ownsCustomer_(u, i); }).map(function (i) { return { id: i.Invoice_ID, no: i.Invoice_No, customer: i.Customer, balance: i.Balance }; }) };
}
/** Balance is always counted again from the receipts, never adjusted by hand. */
function recountInvoice_(i, uid) {
  var got = read_('Receipts').filter(function (r) { return r.Invoice_ID === i.Invoice_ID && r.Status === 'Active'; });
  i.Received = round2_(sum_(got, 'Amount') + sum_(got, 'TDS'));
  i.Balance = round2_(i.Amount - i.Received);
  if (i.Balance <= 0) {
    closeStep_(i.Invoice_ID, 'Done', uid, 'Full payment received');
    i.Status = 'Paid'; i.Stage_Planned = ''; i.Next_Follow_Up = ''; i.Promise_Date = ''; i.Promise_Amount = ''; i.Closed_On = today_();
  } else if (i.Status === 'Paid') {
    i.Status = 'Open'; i.Closed_On = ''; i.Next_Follow_Up = today_();
    openStep_('AR', i, i.Invoice_ID, 'Collection', i.Due_Date);
  }
  save_('Invoices', i);
}
function receiptSave_(u, p) {
  var i = getInvoice_(u, p.id);
  if (AR_OPEN.indexOf(i.Status) < 0) fail_('This invoice is already ' + i.Status.toLowerCase(), 'CHANGED');
  var amount = round2_(number_(p.amount, 'Amount', 0, 1e12)), tds = p.tds === '' || p.tds === undefined ? 0 : round2_(number_(p.tds, 'TDS', 0, 1e12)), date = past_(p.date, 'Received date'), mode = choice_(p.mode, MODES, 'Mode');
  var ref = text_(p.ref, 'Reference number', 80, mode === 'Cash');
  if (amount + tds <= 0) fail_('Please enter the amount received');
  if (round2_(amount + tds) > i.Balance) fail_('The amount and TDS together are more than the outstanding balance of ' + i.Balance);
  if (date < i.Invoice_Date) fail_('The receipt date is before the invoice date');
  if (ref && read_('Receipts').some(function (r) { return r.Status === 'Active' && r.Invoice_ID === i.Invoice_ID && same_(r.Reference) === same_(ref); })) fail_('This reference number is already entered for this invoice');
  var r = { Receipt_ID: nextId_('R'), Invoice_ID: i.Invoice_ID, Date: date, Amount: amount, TDS: tds, Mode: mode, Reference: ref, Entered_By: u.User_ID, Status: 'Active', Note: text_(p.note, 'Note', 300, true) };
  append_('Receipts', r);
  if (i.Promise_Date) { i.Promise_Date = ''; i.Promise_Amount = ''; }
  recountInvoice_(i, u.User_ID);
  log_(u.User_ID, 'MONEY_RECEIVED', i.Invoice_ID, amount + (tds ? ' + TDS ' + tds : '') + ', ' + mode + ' ' + ref);
  return { balance: i.Balance, status: i.Status };
}
/** Bounced cheque or wrong entry. The old row stays, marked Reversed. */
function receiptReverse_(u, p) {
  var r = find_(read_('Receipts'), 'Receipt_ID', p.id, 'Receipt'), i = getInvoice_(u, r.Invoice_ID), reason = text_(p.reason, 'Reason', 300);
  if (r.Status !== 'Active') fail_('This entry is already reversed');
  if (['Open', 'Disputed', 'Paid'].indexOf(i.Status) < 0) fail_('This invoice is ' + i.Status.toLowerCase());
  r.Status = 'Reversed'; r.Note = reason;
  save_('Receipts', r);
  recountInvoice_(i, u.User_ID);
  log_(u.User_ID, 'RECEIPT_REVERSED', r.Receipt_ID, i.Invoice_ID + ', ' + r.Amount + ': ' + reason);
  return {};
}

/* ===================== 6. VENDOR PAYMENT (AP) ===================== */

function vendors_(u) {
  var bal = {};
  read_('Bills').forEach(function (b) { if (AP_OPEN.indexOf(b.Status) >= 0) bal[b.Vendor_ID] = (bal[b.Vendor_ID] || 0) + b.Balance; });
  return {
    rows: read_('Vendors').map(function (v) {
      return { id: v.Vendor_ID, name: v.Name, contact: v.Contact, phone: v.Phone, email: v.Email, days: v.Payment_Days, last4: v.Bank_Last4, checked: v.Bank_Checked === 'Yes', mine: v.Bank_By === u.User_ID && !isAdmin_(u), active: v.Active === 'Yes', balance: round2_(bal[v.Vendor_ID] || 0) };
    })
  };
}
/** Only the last 4 digits are kept. A new or changed bank account must be checked by a second person before money goes out. */
function vendorSave_(u, p) {
  var o = p.id ? find_(read_('Vendors'), 'Vendor_ID', p.id, 'Vendor') : { Vendor_ID: '' }, last4 = String(p.last4 || '').trim();
  o.Name = text_(p.name, 'Vendor name', 120);
  sameName_('Vendors', 'Vendor_ID', o.Vendor_ID, o.Name);
  contact_(o, p);
  o.Payment_Days = Math.round(number_(p.days, 'Payment days', 0, 365));
  if (last4 && !/^[0-9A-Za-z]{4}$/.test(last4)) fail_('Please enter only the last 4 digits of the bank account');
  if (!p.id || last4 !== o.Bank_Last4) { o.Bank_Last4 = last4; o.Bank_Checked = 'No'; o.Bank_By = u.User_ID; }
  o.Active = p.id && !p.active ? 'No' : 'Yes';
  if (p.id) save_('Vendors', o); else { o.Vendor_ID = nextId_('V'); append_('Vendors', o); }
  log_(u.User_ID, p.id ? 'VENDOR_CHANGED' : 'VENDOR_ADDED', o.Vendor_ID, o.Name + ', bank ..' + o.Bank_Last4);
  return { id: o.Vendor_ID };
}
function vendorBank_(u, p) {
  var v = find_(read_('Vendors'), 'Vendor_ID', p.id, 'Vendor');
  if (!v.Bank_Last4) fail_('No bank account has been provided');
  if (v.Bank_Checked === 'Yes') fail_('This account is already verified');
  notSame_(u, [v.Bank_By], 'The person who entered the bank account cannot verify it', v.Vendor_ID);
  v.Bank_Checked = 'Yes';
  save_('Vendors', v);
  log_(u.User_ID, 'BANK_CHECKED', v.Vendor_ID, '..' + v.Bank_Last4);
  return {};
}
/** Two people for one job. ADMIN may pass, and the log shows it. */
function notSame_(u, others, message, ref) {
  if (settings_().Separate_People !== 'Yes' || others.indexOf(u.User_ID) < 0) return;
  if (!isAdmin_(u)) fail_(message, 'DENIED');
  log_(u.User_ID, 'ADMIN_OVERRIDE', ref, message);
}

function billView_(b) {
  var t = today_(), open = AP_OPEN.indexOf(b.Status) >= 0;
  return {
    id: b.Bill_ID, no: b.Bill_No, vendor: b.Vendor, date: b.Bill_Date, due: b.Due_Date, po: b.PO_No, details: b.Details, amount: b.Amount, tds: b.TDS || 0, paid: b.Paid || 0, balance: b.Balance, status: b.Status, stage: b.Stage, planned: b.Stage_Planned,
    pay: b.Pay_Date, note: b.Last_Note, by: b.Created_By, closed: b.Closed_On, late: open ? delay_(b.Due_Date, t) : 0, stepLate: open ? delay_(b.Stage_Planned, t) : 0
  };
}
var AP_PAGES = { bills: null, verify: ['Verification'], approve: ['Approval', 'Final Approval'], payments: ['Payment Planning', 'Payment Release', 'Vendor Confirmation'] };
function bills_(u, p) {
  var page = p.page || 'bills';
  if (!has_(AP_PAGES, page) || !(may_(u, page) || (page === 'approve' && may_(u, 'final')))) fail_('You do not have permission to perform this action', 'DENIED');
  var stages = AP_PAGES[page], rows = read_('Bills').filter(function (b) { return !stages || (AP_OPEN.indexOf(b.Status) >= 0 && stages.indexOf(b.Stage) >= 0); }).map(billView_);
  return { page: page, rows: stages ? rows.sort(function (a, b) { return a.planned < b.planned ? -1 : 1; }) : rows.reverse() };
}
function bill_(u, p) {
  var b = find_(read_('Bills'), 'Bill_ID', p.id, 'Bill'), o = billView_(b), v = read_('Vendors').filter(function (x) { return x.Vendor_ID === b.Vendor_ID; })[0] || {};
  o.bank = v.Bank_Last4 || ''; o.bankChecked = v.Bank_Checked === 'Yes';
  o.verifiedBy = b.Verified_By; o.approvedBy = b.Approved_By; o.finalBy = b.Final_By;
  o.timeline = timeline_(b.Bill_ID);
  o.payments = read_('Payments').filter(function (x) { return x.Bill_ID === b.Bill_ID; }).map(paymentView_);
  o.docs = docsOf_(u, b.Bill_ID);
  o.moves = Object.keys(AP_FLOW).filter(function (k) { return billAllowed_(u, b, AP_FLOW[k]); }).map(function (k) { return [k, AP_FLOW[k].label]; });
  o.canPay = b.Status === 'Open' && b.Stage === 'Payment Release' && may_(u, 'payments');
  return o;
}
function billSave_(u, p) {
  var v = find_(read_('Vendors'), 'Vendor_ID', p.vendor, 'Vendor');
  if (v.Active !== 'Yes') fail_('This vendor is not active');
  var no = text_(p.no, 'Bill number', 40), date = past_(p.date, 'Bill date'), amount = round2_(number_(p.amount, 'Amount', 0.01, 1e12));
  if (read_('Bills').some(function (b) { return b.Status !== 'Rejected' && b.Vendor_ID === v.Vendor_ID && same_(b.Bill_No) === same_(no); })) fail_('Bill ' + no + ' is already entered for this vendor. Duplicate bills are not accepted.');
  var due = p.due ? date_(p.due, 'Due date') : addDays_(date, v.Payment_Days || 0);
  if (due < date) fail_('Due date cannot be before the bill date');
  var b = { Bill_ID: nextId_('B'), Bill_No: no, Vendor_ID: v.Vendor_ID, Vendor: v.Name, Bill_Date: date, Due_Date: due, PO_No: text_(p.po, 'PO number', 40, true), Details: text_(p.details, 'Description', 160), Amount: amount, TDS: 0, Paid: 0, Balance: amount, Status: 'Open', Created_By: u.User_ID, Created_On: today_() };
  openStep_('AP', b, b.Bill_ID, 'Verification');
  append_('Bills', b);
  log_(u.User_ID, 'BILL_ADDED', b.Bill_ID, no + ', ' + v.Name + ', ' + amount);
  return { id: b.Bill_ID };
}

/** Every allowed step. at: stages, perm: who, status: the bill must have this status (Open if empty). */
var AP_FLOW = {
  verified: { label: 'Verify bill', at: ['Verification'], perm: ['verify'] },
  approved: { label: 'Approve', at: ['Approval'], perm: ['approve'] },
  final_approved: { label: 'Give final approval', at: ['Final Approval'], perm: ['final'] },
  plan: { label: 'Schedule payment', at: ['Payment Planning', 'Payment Release'], perm: ['payments'] },
  confirmed: { label: 'Confirm vendor receipt', at: ['Vendor Confirmation'], perm: ['payments'] },
  send_back: { label: 'Return for correction', at: ['Approval', 'Final Approval', 'Payment Planning'], perm: ['approve', 'final', 'payments'] },
  hold: { label: 'Place on hold', at: ['Verification', 'Approval', 'Final Approval', 'Payment Planning', 'Payment Release'], perm: ['verify', 'approve', 'final', 'payments'] },
  resume: { label: 'Release hold', status: 'On Hold', perm: ['verify', 'approve', 'final', 'payments'] },
  reject: { label: 'Reject bill', at: ['Verification', 'Approval', 'Final Approval'], perm: ['approve', 'final'] }
};
function billAllowed_(u, b, f) {
  return b.Status === (f.status || 'Open') && (!f.at || f.at.indexOf(b.Stage) >= 0) && f.perm.some(function (x) { return may_(u, x); });
}
function billMove_(u, p) {
  if (!has_(AP_FLOW, p.move)) fail_('Unknown step');
  var f = AP_FLOW[p.move], b = find_(read_('Bills'), 'Bill_ID', p.id, 'Bill');
  if (b.Status !== (f.status || 'Open') || (f.at && f.at.indexOf(b.Stage) < 0)) fail_('This bill is now "' + b.Status + '" at "' + b.Stage + '". Please refresh the page.', 'CHANGED');
  if (!billAllowed_(u, b, f)) fail_('You do not have permission to perform this action', 'DENIED');
  var note = text_(p.note, 'Note', 300, true), id = b.Bill_ID, today = today_();
  function next(stage, planned) { closeStep_(id, 'Done', u.User_ID, note); openStep_('AP', b, id, stage, planned); }

  if (p.move === 'verified') {
    var ticks = Array.isArray(p.checks) ? p.checks : [];
    if (!CHECKS.every(function (c) { return ticks.indexOf(c) >= 0; })) fail_('Please confirm every item on the checklist. If any item is incorrect, place the bill on hold.');
    var tds = p.tds === '' || p.tds === undefined ? 0 : round2_(number_(p.tds, 'TDS', 0, b.Amount - 0.01));
    notSame_(u, [b.Created_By], 'You entered this bill, so another person must verify it', id);
    b.TDS = tds; b.Balance = round2_(b.Amount - tds); b.Verified_By = u.User_ID;
    next('Approval');
  } else if (p.move === 'approved') {
    notSame_(u, [b.Created_By, b.Verified_By], 'You entered or verified this bill, so another person must approve it', id);
    b.Approved_By = u.User_ID;
    next(b.Amount > (Number(settings_().Final_Approval_Above) || 0) ? 'Final Approval' : 'Payment Planning');
  } else if (p.move === 'final_approved') {
    notSame_(u, [b.Created_By, b.Verified_By, b.Approved_By], 'You have already processed this bill, so another person must give the final approval', id);
    b.Final_By = u.User_ID;
    next('Payment Planning');
  } else if (p.move === 'plan') {
    var day = future_(p.pay, 'Payment date');
    if (b.Stage === 'Payment Planning') { b.Pay_Date = day; next('Payment Release', day); } else {
      note = 'Payment date ' + b.Pay_Date + ' > ' + day + ': ' + text_(p.reason, 'Reason', 300); // the first planned date stays in the log, so the delay is visible
      b.Pay_Date = day;
    }
  } else if (p.move === 'confirmed') {
    closeStep_(id, 'Done', u.User_ID, note);
    b.Status = 'Paid'; b.Closed_On = today; b.Stage_Planned = '';
  } else {
    if (p.move !== 'resume') note = text_(p.reason, 'Reason', 300);
    if (p.move === 'send_back') {
      if (b.Paid) fail_('Part of this bill is already paid');
      closeStep_(id, 'Returned', u.User_ID, note); openStep_('AP', b, id, 'Verification');
      b.Verified_By = b.Approved_By = b.Final_By = b.Pay_Date = '';
    } else if (p.move === 'hold') b.Status = 'On Hold';
    else if (p.move === 'resume') b.Status = 'Open';
    else {
      closeStep_(id, 'Rejected', u.User_ID, note);
      b.Status = 'Rejected'; b.Balance = 0; b.Closed_On = today; b.Stage_Planned = '';
    }
  }
  if (note) b.Last_Note = note;
  save_('Bills', b);
  log_(u.User_ID, 'BILL_' + p.move.toUpperCase(), id, note);
  return { stage: b.Stage, status: b.Status };
}

function paymentView_(x) { return { id: x.Payment_ID, bill: x.Bill_ID, date: x.Date, amount: x.Amount, mode: x.Mode, ref: x.Reference, by: x.Entered_By, status: x.Status, note: x.Note }; }
function recountBill_(b, uid) {
  b.Paid = sum_(read_('Payments').filter(function (x) { return x.Bill_ID === b.Bill_ID && x.Status === 'Active'; }), 'Amount');
  b.Balance = round2_(b.Amount - (b.TDS || 0) - b.Paid);
  if (b.Balance <= 0 && b.Stage === 'Payment Release') {
    closeStep_(b.Bill_ID, 'Done', uid, 'Full payment released');
    openStep_('AP', b, b.Bill_ID, 'Vendor Confirmation');
  } else if (b.Balance > 0 && b.Stage === 'Vendor Confirmation') {
    closeStep_(b.Bill_ID, 'Returned', uid, 'Payment reversed');
    b.Status = 'Open'; b.Closed_On = '';
    openStep_('AP', b, b.Bill_ID, 'Payment Release', today_());
  }
  save_('Bills', b);
}
/** Records a payment already made in the bank. This system never moves money itself. */
function paymentSave_(u, p) {
  var b = find_(read_('Bills'), 'Bill_ID', p.id, 'Bill');
  if (b.Status !== 'Open' || b.Stage !== 'Payment Release') fail_('This bill is not ready for payment. Please refresh the page.', 'CHANGED');
  var amount = round2_(number_(p.amount, 'Amount', 0.01, 1e12)), date = past_(p.date, 'Payment date'), mode = choice_(p.mode, MODES, 'Mode'), ref = text_(p.ref, 'Bank or UTR reference', 80, mode === 'Cash'), v = find_(read_('Vendors'), 'Vendor_ID', b.Vendor_ID, 'Vendor');
  if (amount > b.Balance) fail_('The amount is more than the outstanding balance of ' + b.Balance);
  if (date < b.Bill_Date) fail_('The payment date is before the bill date');
  if (mode === 'Bank transfer' && v.Bank_Checked !== 'Yes') fail_('The bank account of this vendor has not been verified. Please verify it under Vendors first.');
  if (ref && read_('Payments').some(function (x) { return x.Status === 'Active' && x.Bill_ID === b.Bill_ID && same_(x.Reference) === same_(ref); })) fail_('This reference number is already entered for this bill');
  notSame_(u, [b.Approved_By, b.Final_By], 'You approved this bill, so another person must release the payment', b.Bill_ID);
  append_('Payments', { Payment_ID: nextId_('PAY'), Bill_ID: b.Bill_ID, Date: date, Amount: amount, Mode: mode, Reference: ref, Entered_By: u.User_ID, Status: 'Active', Note: text_(p.note, 'Note', 300, true) });
  recountBill_(b, u.User_ID);
  log_(u.User_ID, 'PAYMENT_RELEASED', b.Bill_ID, amount + ', ' + mode + ' ' + ref);
  return { balance: b.Balance };
}
function paymentReverse_(u, p) {
  var x = find_(read_('Payments'), 'Payment_ID', p.id, 'Payment'), b = find_(read_('Bills'), 'Bill_ID', x.Bill_ID, 'Bill'), reason = text_(p.reason, 'Reason', 300);
  if (x.Status !== 'Active') fail_('This entry is already reversed');
  x.Status = 'Reversed'; x.Note = reason;
  save_('Payments', x);
  recountBill_(b, u.User_ID);
  log_(u.User_ID, 'PAYMENT_REVERSED', x.Payment_ID, b.Bill_ID + ', ' + x.Amount + ': ' + reason);
  return {};
}

/* ===================== 7. DOCUMENTS, USERS, SETTINGS ===================== */

/** Files stay private in the owner's Google Drive. A person gets a file only if he may open its invoice or bill. */
function record_(u, id) {
  var i = read_('Invoices').filter(function (x) { return x.Invoice_ID === id; })[0];
  if (i) return AR_VIEW(u) && ownsCustomer_(u, i) ? { id: id, no: i.Invoice_No, who: i.Customer, kind: 'invoice' } : null;
  var b = read_('Bills').filter(function (x) { return x.Bill_ID === id; })[0];
  return b && AP_VIEW(u) ? { id: id, no: b.Bill_No, who: b.Vendor, kind: 'bill' } : null;
}
function docView_(d) { return { id: d.Doc_ID, ref: d.Ref_ID, type: d.Type, title: d.Title, version: d.Version, by: d.Added_By, on: d.Added_On }; }
function docsOf_(u, id) { return may_(u, 'documents') ? read_('Documents').filter(function (d) { return d.Ref_ID === id; }).map(docView_) : null; }
function documents_(u) {
  var rows = read_('Documents').map(function (d) { var r = record_(u, d.Ref_ID), v = docView_(d); if (r) { v.no = r.no; v.who = r.who; v.kind = r.kind; } return r ? v : null; }).filter(Boolean).reverse();
  return { rows: rows };
}
var DOC_LIMIT = 5 * 1024 * 1024;
/** The type is decided from the first bytes of the file, not from its name. */
function fileKind_(b) {
  function starts(list) { return list.every(function (x, i) { return (b[i] & 255) === x; }); }
  if (starts([0x25, 0x50, 0x44, 0x46])) return ['application/pdf', 'pdf'];
  if (starts([0x89, 0x50, 0x4e, 0x47])) return ['image/png', 'png'];
  if (starts([0xff, 0xd8, 0xff])) return ['image/jpeg', 'jpg'];
  return null;
}
function docUpload_(u, p) {
  var r = record_(u, String(p.ref)), type = choice_(p.type, DOC_TYPES, 'Type'), title = text_(p.title, 'Title', 120), data = String(p.data || '');
  if (!r) fail_('Invoice or bill not found', 'NOT_FOUND');
  if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) fail_('Please select a file');
  if (data.length * 0.75 > DOC_LIMIT + 3) fail_('The file exceeds the 5 MB limit');
  var bytes = Utilities.base64Decode(data), kind = fileKind_(bytes);
  if (!kind) fail_('Only PDF, JPG and PNG files are accepted');
  var version = 1 + read_('Documents').filter(function (d) { return d.Ref_ID === r.id && d.Type === type && same_(d.Title) === same_(title); }).reduce(function (a, d) { return Math.max(a, d.Version); }, 0);
  var name = (r.id + ' ' + type + ' ' + title + ' v' + version).replace(/[^\w .-]+/g, ' ').trim() + '.' + kind[1];
  var file = docFolder_().createFile(Utilities.newBlob(bytes, kind[0], name));
  var d = { Doc_ID: nextId_('D'), Ref_ID: r.id, Type: type, Title: title, Version: version, File_ID: file.getId(), File_Name: name, Added_By: u.User_ID, Added_On: today_() };
  append_('Documents', d);
  log_(u.User_ID, 'DOCUMENT_ADDED', d.Doc_ID, name);
  return { id: d.Doc_ID, version: version };
}
function docFolder_() {
  var id = props_().getProperty('docFolder');
  if (id) return DriveApp.getFolderById(id);
  var f = DriveApp.createFolder('Finance FMS documents');
  props_().setProperty('docFolder', f.getId());
  return f;
}
function docGet_(u, p) {
  var d = find_(read_('Documents'), 'Doc_ID', p.id, 'Document');
  if (!record_(u, d.Ref_ID)) fail_('Document not found', 'NOT_FOUND');
  var blob = DriveApp.getFileById(d.File_ID).getBlob();
  return { name: d.File_Name, type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}

function users_() {
  return {
    rows: read_('Users').map(function (u) {
      var c = getCred_(u.User_ID);
      return { perms: permsOf_(u), special: u.Role !== 'ADMIN' && !!u.Access, start: !!(c && c.start), id: u.User_ID, name: u.Name, role: u.Role, email: u.Email, active: u.Active === 'Yes', locked: !!(c && c.until > Date.now()) };
    })
  };
}
/** Password typed by the admin, or a random one that must be changed at first login. */
function givePassword_(uid, typed) {
  if (typed) { setPassword_(uid, checkNewPassword_(uid, typed), false); return ''; }
  var password = tempPassword_();
  setPassword_(uid, password, true);
  return password;
}
function userSave_(u, p) {
  var list = read_('Users'), id = text_(p.id, 'User ID', 40).toLowerCase();
  var o = list.filter(function (x) { return x.User_ID === id; })[0], isNew = !o;
  if (p.isNew && o) fail_('This user ID already exists');
  if (!p.isNew && !o) fail_('User not found', 'NOT_FOUND');
  if (isNew && !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(id)) fail_('The user ID must contain 3 to 40 lowercase letters, numbers, dots or dashes');
  o = o || { User_ID: id };
  var wasAdmin = o.Role === 'ADMIN' && o.Active === 'Yes';
  o.Name = text_(p.name, 'Name', 80);
  o.Role = choice_(p.role, ROLES, 'Role');
  o.Email = text_(p.email, 'Email', 120, true);
  if (o.Email && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(o.Email)) fail_('Email is not valid');
  o.Active = isNew || p.active ? 'Yes' : 'No';
  if (Array.isArray(p.perms)) {
    var perms = PERMS.filter(function (x) { return p.perms.indexOf(x) >= 0; });
    o.Access = o.Role === 'ADMIN' || perms.join() === defaultPerms_(o.Role).join() ? '' : perms.join(',') || 'none';
  }
  if (isNew && p.password) checkNewPassword_(id, p.password);
  if (wasAdmin && (o.Role !== 'ADMIN' || o.Active !== 'Yes') &&
    list.filter(function (x) { return x.Role === 'ADMIN' && x.Active === 'Yes'; }).length < 2) fail_('At least one active administrator is required');
  var out = {};
  if (isNew) {
    append_('Users', o);
    out.password = givePassword_(id, p.password);
  } else {
    save_('Users', o);
    if (o.Active !== 'Yes') endSessions_(id);
  }
  log_(u.User_ID, isNew ? 'USER_CREATED' : 'USER_CHANGED', id, o.Role + ', active ' + o.Active + ', access ' + (o.Access || 'standard'));
  return out;
}
function userReset_(u, p) {
  var o = find_(read_('Users'), 'User_ID', p.id, 'User'), password = givePassword_(o.User_ID, p.password);
  log_(u.User_ID, 'PASSWORD_RESET', o.User_ID);
  return { password: password };
}
function changePassword_(u, p) {
  var c = getCred_(u.User_ID);
  if (!sameText_(pbkdf2_(String(p.old || '').slice(0, 200), c.salt, c.rounds), c.hash)) fail_('The current password is incorrect');
  if (p.old === p.next) fail_('The new password must be different from the current one');
  setPassword_(u.User_ID, checkNewPassword_(u.User_ID, p.next), false);
  log_(u.User_ID, 'PASSWORD_CHANGED', u.User_ID);
  return {}; // every old login has ended; the browser asks for the new password
}


function settingsView_() {
  return {
    values: settings_(), stages: stageInfo_(),
    holidays: read_('Holidays').map(function (h) { return { date: h.Date, name: h.Name }; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; })
  };
}
function settingsSave_(u, p) {
  var off = text_(p.Weekly_Off, 'Weekly off', 60, true).split(',').map(function (d) { return d.trim(); }).filter(String);
  off.forEach(function (d) { choice_(d, WEEKDAYS, 'Weekly off "' + d + '"'); });
  if (off.length > 6) fail_('At least one working day is required');
  var next = {
    Company_Name: text_(p.Company_Name, 'Company name', 60), Weekly_Off: off.join(',') || 'None', Final_Approval_Above: String(number_(p.Final_Approval_Above, 'Final approval above', 0, 1e12)),
    Auto_Reminder: choice_(p.Auto_Reminder, ['Yes', 'No'], 'Automatic reminders'), Reminder_Before_Days: String(Math.round(number_(p.Reminder_Before_Days, 'Days before the due date', 0, 30))), Reminder_Every_Days: String(Math.round(number_(p.Reminder_Every_Days, 'Days between reminders', 3, 60))),
    Separate_People: choice_(p.Separate_People, ['Yes', 'No'], 'Segregation of duties'), Session_Hours: String(number_(p.Session_Hours, 'Session duration', 1, 6))
  };
  var have = read_('Settings').map(function (s) { return s.Key; }); // rows added by a newer version
  append_('Settings', DEFAULT_SETTINGS.filter(function (s) { return have.indexOf(s[0]) < 0; }).map(function (s) { return { Key: s[0], Value: s[1], Note: s[2] }; }));
  read_('Settings').forEach(function (s) { if (has_(next, s.Key) && s.Value !== next[s.Key]) { s.Value = next[s.Key]; save_('Settings', s); } });
  log_(u.User_ID, 'SETTINGS_CHANGED', '', JSON.stringify(next));
  return {};
}
function stageSave_(u, p) {
  var s = find_(read_('Stages'), 'Stage', p.stage, 'Stage');
  if (!STAGES.filter(function (x) { return x[0] === s.Stage; })[0][2]) fail_('The timing of this step is set by the due date or the payment date');
  s.Days = Math.round(number_(p.days, 'Days', 1, 365));
  save_('Stages', s);
  log_(u.User_ID, 'STAGE_CHANGED', s.Stage, s.Days + ' days');
  return {};
}
function holidaySave_(u, p) {
  var day = date_(p.date, 'Date'), have = read_('Holidays').filter(function (h) { return h.Date === day; })[0];
  if (p.remove) {
    if (!have) fail_('Holiday not found', 'NOT_FOUND');
    sheet_('Holidays').getRange(have._row, 1, 1, 2).clearContent();
    delete MEMO_.Holidays;
  } else {
    if (have) fail_('This date is already a holiday');
    append_('Holidays', { Date: day, Name: text_(p.name, 'Name', 80) });
  }
  log_(u.User_ID, p.remove ? 'HOLIDAY_REMOVED' : 'HOLIDAY_ADDED', day);
  return {};
}
function activity_() {
  return { rows: read_('Activity_Log').slice(-200).reverse().map(function (a) { return { time: a.Time, user: a.User_ID, action: a.Action, record: a.Record, detail: a.Detail }; }) };
}

/* ===================== 8. NUMBERS ===================== */

function month_(v) { // 'YYYY-MM' to first and last day. Empty means this month
  v = String(v || today_().slice(0, 7));
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(v)) fail_('Month is not valid');
  var next = addDays_(v + '-28', 4).slice(0, 8) + '01';
  return { key: v, from: v + '-01', to: addDays_(next, -1) };
}
function openInv_(u) { return read_('Invoices').filter(function (i) { return AR_OPEN.indexOf(i.Status) >= 0 && (!u || ownsCustomer_(u, i)); }); }
function openBills_() { return read_('Bills').filter(function (b) { return AP_OPEN.indexOf(b.Status) >= 0; }); }
function ageRow_(list, day) { // amount in every age group
  return AGE.map(function (a) {
    return sum_(list.filter(function (x) { var d = daysBetween_(x.Due_Date, day); return d >= a[1] && d <= a[2]; }), 'Balance');
  });
}

/** Numbers for the menu badges and the bell. */
function alerts_(u) {
  var t = today_(), out = { badges: {}, list: [] }, bills = openBills_().filter(function (b) { return b.Status === 'Open'; });
  function add(ok, page, count, text) {
    if (!count || !ok) return;
    out.badges[page] = (out.badges[page] || 0) + count;
    out.list.push({ page: page, count: count, text: text });
  }
  var mine = openInv_(u);
  add(may_(u, 'followup'), 'followup', mine.filter(function (i) { return i.Stage !== 'Send Invoice' && (!i.Next_Follow_Up || i.Next_Follow_Up <= t); }).length, 'invoices require follow-up today');
  add(may_(u, 'invoices'), 'invoices', mine.filter(function (i) { return i.Stage === 'Send Invoice'; }).length, 'invoices not yet sent');
  add(may_(u, 'verify'), 'verify', bills.filter(function (b) { return b.Stage === 'Verification'; }).length, 'bills awaiting verification');
  add(may_(u, 'approve') || may_(u, 'final'), 'approve', bills.filter(function (b) { return (b.Stage === 'Approval' && may_(u, 'approve')) || (b.Stage === 'Final Approval' && may_(u, 'final')); }).length, 'bills awaiting approval');
  add(may_(u, 'payments'), 'payments', bills.filter(function (b) { return b.Stage === 'Payment Planning' || (b.Stage === 'Payment Release' && b.Pay_Date <= t); }).length, 'payments to schedule or release');
  add(may_(u, 'vendors'), 'vendors', read_('Vendors').filter(function (v) { return v.Active === 'Yes' && v.Bank_Last4 && v.Bank_Checked !== 'Yes'; }).length, 'vendor bank accounts to verify');
  return out;
}

/** Same rules as the formulas in dashCells_. */
function kpis_() {
  var t = today_(), first = t.slice(0, 8) + '01', week = addDays_(t, 7), inv = openInv_(), bills = openBills_();
  function active(tab) { return read_(tab).filter(function (r) { return r.Status === 'Active' && r.Date >= first && r.Date <= t; }); }
  function n(l, f) { return l.filter(f).length; }
  return {
    receivable: sum_(inv, 'Balance'), arLate: sum_(inv.filter(function (i) { return i.Due_Date < t; }), 'Balance'), collected: sum_(active('Receipts'), 'Amount'), disputed: sum_(inv.filter(function (i) { return i.Status === 'Disputed'; }), 'Balance'),
    follow: n(inv, function (i) { return i.Stage !== 'Send Invoice' && i.Next_Follow_Up && i.Next_Follow_Up <= t; }), broken: n(inv, function (i) { return i.Promise_Date && i.Promise_Date < t; }),
    payable: sum_(bills, 'Balance'), apLate: sum_(bills.filter(function (b) { return b.Due_Date < t; }), 'Balance'), released: sum_(active('Payments'), 'Amount'), soon: sum_(bills.filter(function (b) { return b.Due_Date >= t && b.Due_Date <= week; }), 'Balance'),
    verify: n(bills, function (b) { return b.Status === 'Open' && b.Stage === 'Verification'; }), approve: n(bills, function (b) { return b.Status === 'Open' && (b.Stage === 'Approval' || b.Stage === 'Final Approval'); })
  };
}
function dashboard_(u, p) {
  var m = month_(p.month), t = today_(), inv = openInv_(), bills = openBills_(), late = {}, count = {};
  function within(d) { return d && d >= m.from && d <= m.to; }
  function n(l, f) { return l.filter(f).length; }
  function live(tab) { return read_(tab).filter(function (r) { return r.Status === 'Active' && within(r.Date); }); }
  var made = read_('Invoices').filter(function (i) { return i.Status !== 'Cancelled' && within(i.Invoice_Date); }), got = live('Receipts'), came = read_('Bills').filter(function (b) { return b.Status !== 'Rejected' && within(b.Bill_Date); }), out = live('Payments');
  var steps = read_('Stage_Log').filter(function (s) { return s.Status === 'Done' && within(s.Actual); });
  inv.forEach(function (i) { if (i.Due_Date < t) { late[i.Customer] = (late[i.Customer] || 0) + i.Balance; count[i.Customer] = (count[i.Customer] || 0) + 1; } });
  var months = [], k = m.from;
  for (var j = 0; j < 6; j++) { months.unshift(month_(k.slice(0, 7))); k = addDays_(k, -1).slice(0, 8) + '01'; }
  var k0 = kpis_();
  return {
    kpis: k0, insights: insights_(k0), month: {
      key: m.key, invoiced: sum_(made, 'Amount'), invoices: made.length, collected: sum_(got, 'Amount'), receipts: got.length, billed: sum_(came, 'Amount'), bills: came.length, paid: sum_(out, 'Amount'), payments: out.length,
      follow: n(read_('Follow_Ups'), function (f) { return within(f.Time.slice(0, 10)); }), steps: steps.length, ontime: percent_(n(steps, function (s) { return !s.Delay_Days; }), steps.length)
    },
    age: AGE.map(function (a) { return a[0]; }), ageAR: ageRow_(inv, t), ageAP: ageRow_(bills, t),
    stages: STAGES.map(function (s) {
      var here = (s[1] === 'AR' ? inv : bills).filter(function (x) { return x.Stage === s[0]; });
      return { name: s[0], flow: s[1], total: here.length, late: n(here, function (x) { return x.Stage_Planned < t; }), amount: sum_(here, 'Balance') };
    }),
    trend: months.map(function (x) {
      function f(tab) { return sum_(read_(tab).filter(function (r) { return r.Status === 'Active' && r.Date >= x.from && r.Date <= x.to; }), 'Amount'); }
      return { key: x.key, received: f('Receipts'), paid: f('Payments') };
    }),
    top: Object.keys(late).map(function (c) { return { name: c, amount: round2_(late[c]), count: count[c] }; }).sort(function (a, b) { return b.amount - a.amount; }).slice(0, 8),
    bills: bills.filter(function (b) { return b.Due_Date < t; }).map(billView_).sort(function (a, b) { return b.late - a.late; }).slice(0, 8)
  };
}
/** Collection health and short findings for the dashboard. Always as of today. */
function insights_(k) {
  var t = today_(), inv = openInv_(), bills = openBills_(), list = [], late = inv.filter(function (i) { return i.Due_Date < t; }), by = {};
  function rs(v) { return 'Rs ' + Math.round(v).toLocaleString('en-IN'); }
  function many(n, one, more) { return n + ' ' + (n === 1 ? one : more); }
  function add(kind, page, title, text) { list.push({ kind: kind, page: page, title: title, text: text }); }
  late.forEach(function (i) { by[i.Customer] = (by[i.Customer] || 0) + i.Balance; });
  var names = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }), three = names.slice(0, 3).reduce(function (a, n) { return a + by[n]; }, 0);
  if (names.length > 3 && k.arLate) add('bad', 'ageing', 'Overdue concentration', percent_(three, k.arLate) + '% of the overdue balance is with three customers: ' + names.slice(0, 3).join(', ') + '.');
  var old = late.filter(function (i) { return delay_(i.Due_Date, t) > 60; });
  if (old.length) add('bad', 'invoices', 'Long-overdue invoices', many(old.length, 'invoice is', 'invoices are') + ' more than 60 days overdue, worth ' + rs(sum_(old, 'Balance')) + '.');
  var missed = inv.filter(function (i) { return i.Promise_Date && i.Promise_Date < t; });
  if (missed.length) add('warn', 'followup', 'Missed commitments', many(missed.length, 'customer promise has', 'customer promises have') + ' passed without full payment, worth ' + rs(sum_(missed, 'Balance')) + '.');
  var last = month_(addDays_(t.slice(0, 8) + '01', -1).slice(0, 7)), same = last.from.slice(0, 8) + t.slice(8), upto = same < last.to ? same : last.to;
  var before = sum_(read_('Receipts').filter(function (r) { return r.Status === 'Active' && r.Date >= last.from && r.Date <= upto; }), 'Amount');
  if (before) { var c = Math.round((k.collected - before) * 100 / before); add(c < 0 ? 'warn' : 'good', 'receipts', 'Collection trend', c ? 'Collections this month are ' + Math.abs(c) + '% ' + (c > 0 ? 'higher' : 'lower') + ' than in the same period last month.' : 'Collections this month match the same period last month.'); }
  var end = addDays_(t, 7), into = sum_(inv.filter(function (i) { var d = i.Promise_Date || i.Due_Date; return i.Status === 'Open' && d >= t && d <= end; }), 'Balance'), away = sum_(bills.filter(function (b) { var d = b.Pay_Date || b.Due_Date; return d >= t && d <= end; }), 'Balance');
  if (into || away) add(into < away ? 'warn' : 'good', 'cashplan', 'Next 7 days', 'Expected receipts are ' + rs(into) + ' against scheduled payments of ' + rs(away) + (into < away ? ', a shortfall of ' + rs(away - into) : '') + '.');
  var from = addDays_(t, -89), sales = sum_(read_('Invoices').filter(function (i) { return i.Status !== 'Cancelled' && i.Invoice_Date >= from && i.Invoice_Date <= t; }), 'Amount');
  return { health: k.receivable ? Math.round((k.receivable - k.arLate) * 100 / k.receivable) : null, dso: sales ? Math.round(k.receivable / sales * 90) : null, over60: sum_(old, 'Balance'), list: list };
}
/** Expected money in and out, week by week. Uses the promised or planned date, otherwise the due date. */
function cashPlan_() {
  var t = today_(), groups = [['Overdue', -99999, -1], ['This week', 0, 6], ['Next week', 7, 13], ['Week 3', 14, 20], ['Week 4', 21, 27], ['Later', 28, 99999]];
  var ins = openInv_().map(function (i) { return { who: i.Customer, no: i.Invoice_No, on: i.Promise_Date || i.Due_Date, amount: i.Balance, sure: !!i.Promise_Date, status: i.Status }; });
  var outs = openBills_().map(function (b) { return { who: b.Vendor, no: b.Bill_No, on: b.Pay_Date || b.Due_Date, amount: b.Balance, sure: !!b.Pay_Date, status: b.Status }; }).filter(function (x) { return x.amount > 0; });
  function pick(list, g) { return round2_(list.filter(function (x) { var d = daysBetween_(t, x.on); return d >= g[1] && d <= g[2]; }).reduce(function (a, x) { return a + x.amount; }, 0)); }
  function near(list) { return list.filter(function (x) { return daysBetween_(t, x.on) < 14; }).sort(function (a, b) { return a.on < b.on ? -1 : 1; }); }
  return { rows: groups.map(function (g) { return { name: g[0], money_in: pick(ins, g), money_out: pick(outs, g) }; }), ins: near(ins), outs: near(outs) };
}
function ageing_(u) {
  var t = today_(), inv = openInv_(u);
  function group(list, key) {
    var by = {};
    list.forEach(function (x) { (by[x[key]] = by[x[key]] || []).push(x); });
    return Object.keys(by).map(function (k) { return { name: k, total: sum_(by[k], 'Balance'), age: ageRow_(by[k], t), oldest: Math.max.apply(null, by[k].map(function (x) { return delay_(x.Due_Date, t); })) }; }).sort(function (a, b) { return b.total - a.total; });
  }
  return { age: AGE.map(function (a) { return a[0]; }), customers: group(inv, 'Customer'), vendors: may_(u, 'bills') ? group(openBills_().filter(function (b) { return b.Balance > 0; }), 'Vendor') : null };
}
function team_(u, p) {
  var from = date_(p.from, 'From date'), to = date_(p.to, 'To date'), owner = {}, t = today_();
  if (from > to) fail_('From date must be before To date');
  function within(d) { return d >= from && d <= to; }
  read_('Invoices').forEach(function (i) { owner[i.Invoice_ID] = i.Owner; });
  return {
    rows: read_('Users').map(function (x) {
      var id = x.User_ID, steps = read_('Stage_Log').filter(function (s) { return s.Done_By === id && s.Actual && within(s.Actual) && s.Status === 'Done'; });
      var follow = read_('Follow_Ups').filter(function (f) { return f.User_ID === id && within(f.Time.slice(0, 10)); });
      return {
        name: x.Name, role: x.Role, follow: follow.length, promises: follow.filter(function (f) { return f.Result === 'Promised to pay'; }).length,
        collected: sum_(read_('Receipts').filter(function (r) { return r.Status === 'Active' && owner[r.Invoice_ID] === id && within(r.Date); }), 'Amount'),
        late: sum_(openInv_().filter(function (i) { return i.Owner === id && i.Due_Date < t; }), 'Balance'),
        steps: steps.length, ontime: percent_(steps.filter(function (s) { return !s.Delay_Days; }).length, steps.length)
      };
    }).filter(function (r) { return r.follow || r.steps || r.collected || r.late; })
  };
}

/* ===================== 9. WEB APP ===================== */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('Finance FMS')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

var READ_ACTIONS = {
  me: function (u) { return profile_(u); }, alerts: alerts_, dashboard: dashboard_, cashPlan: cashPlan_, team: team_, ageing: ageing_, followups: followups_, reminder: reminder_, invoices: invoices_, invoice: invoice_,
  receipts: receipts_, openInvoices: openInvoices_, customers: customers_, statement: statement_, bills: bills_, bill: bill_, vendors: vendors_, documents: documents_, docGet: docGet_, users: users_, activity: activity_, settings: settingsView_
};
var WRITE_ACTIONS = {
  changePassword: changePassword_, followSave: followSave_, reminderSend: reminderSend_, invoiceSave: invoiceSave_, invoiceMove: invoiceMove_, receiptSave: receiptSave_, receiptReverse: receiptReverse_, customerSave: customerSave_,
  billSave: billSave_, billMove: billMove_, paymentSave: paymentSave_, paymentReverse: paymentReverse_, vendorSave: vendorSave_, vendorBank: vendorBank_, docUpload: docUpload_,
  userSave: userSave_, userReset: userReset_, settingsSave: settingsSave_, stageSave: stageSave_, holidaySave: holidaySave_
};
function has_(map, key) { return Object.prototype.hasOwnProperty.call(map, key); }

/** The single door for the browser: login check, permission check, lock, duplicate check. */
function api(action, token, payload, requestId) {
  MEMO_ = {};
  try {
    action = String(action);
    payload = payload && typeof payload === 'object' ? payload : {};
    if (action === 'login') return { ok: true, data: login_(payload) };
    var user = sessionUser_(token);
    if (action === 'logout') {
      CacheService.getScriptCache().remove('sess:' + sha256_(String(token)));
      return { ok: true, data: {} };
    }
    if (!has_(ACCESS, action) || !ACCESS[action](user)) fail_('You do not have permission to perform this action', 'DENIED');
    if (user.mustChange && action !== 'changePassword' && action !== 'me') fail_('Please change your password to continue', 'MUST_CHANGE');
    if (has_(READ_ACTIONS, action)) return { ok: true, data: READ_ACTIONS[action](user, payload) };

    var rid = String(requestId || '');
    if (!/^[\w-]{8,64}$/.test(rid)) fail_('Request ID missing');
    return withLock_(function () {
      var cache = CacheService.getScriptCache(), key = 'req:' + user.User_ID + ':' + rid;
      if (cache.get(key)) return { ok: true, data: { duplicate: true } }; // double click or network retry
      user = sessionUser_(token); // rights may have changed while waiting for the lock
      if (!ACCESS[action](user)) fail_('You do not have permission to perform this action', 'DENIED');
      var data = WRITE_ACTIONS[action](user, payload);
      cache.put(key, '1', 900);
      return { ok: true, data: data };
    });
  } catch (e) {
    if (e && e.isUserError) return { ok: false, error: e.message, code: e.code };
    var ref = Utilities.getUuid().slice(0, 8);
    console.error('FMS error ' + ref + ': ' + (e && e.stack || e));
    return { ok: false, error: 'An unexpected error occurred. Please share this reference with your administrator: ' + ref, code: 'ERROR' };
  }
}

/* ===================== 10. SHEET SETUP ===================== */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('FMS')
    .addItem('1. Setup (safe to run again)', 'setup')
    .addItem('2. Create admin or reset a password', 'menuPassword')
    .addItem('3. Set admin login to admin / 1234', 'menuAdminStart')
    .addSeparator()
    .addItem('Load demo data', 'loadDemoData')
    .addItem('Clear demo data', 'clearDemoData')
    .addSeparator()
    .addItem('Make backup now', 'menuBackup')
    .addToUi();
}

/** Records changes typed directly into the sheet. */
function onEdit(e) {
  if (!e || !e.range || typeof e.range.getSheet !== 'function') return; // not a real edit
  var tab = e.range.getSheet().getName();
  if (!SCHEMA[tab] || tab === 'Activity_Log' || e.range.getRow() === 1) return;
  var single = e.range.getNumRows() * e.range.getNumColumns() === 1;
  append_('Activity_Log', {
    Time: new Date(), User_ID: 'SHEET', Action: 'MANUAL_EDIT', Record: tab + '!' + e.range.getA1Notation(),
    Detail: single ? '"' + (e.oldValue === undefined ? '' : e.oldValue) + '" > "' + (e.value === undefined ? '' : e.value) + '"' : 'Multiple cells changed'
  });
}

var TAB_COLOR = { Customers: '#1f5f8b', Invoices: '#1f5f8b', Follow_Ups: '#1f5f8b', Receipts: '#1f5f8b', Vendors: '#a0431a', Bills: '#a0431a', Payments: '#a0431a', Stage_Log: '#2e7d5b', Documents: '#2e7d5b', Users: '#6a3fb5', Stages: '#6a3fb5', Holidays: '#6a3fb5', Settings: '#6a3fb5', Activity_Log: '#6b7280' };
var INK = '#17324d', LINE = '#d5dde6', RED = '#b3261e', GREEN = '#1e7b4d';

function setup() {
  requireOwner_();
  withLock_(function () {
    var ss = ss_();
    ss.setSpreadsheetTimeZone(Session.getScriptTimeZone());
    ['Dashboard'].concat(Object.keys(SCHEMA)).forEach(function (name) { if (!ss.getSheetByName(name)) ss.insertSheet(name, ss.getSheets().length); });
    Object.keys(SCHEMA).forEach(buildTab_);
    fillDefaults_();
    if (!read_('Users').some(function (u) { return u.Role === 'ADMIN'; })) startAdmin_();
    addDropdowns_();
    buildDashboard_();
    protectAll_();
    var blank = ss.getSheetByName('Sheet1');
    if (blank && blank.getLastRow() === 0) ss.deleteSheet(blank);
    ss.setActiveSheet(ss.getSheetByName('Dashboard'));
    log_('OWNER', 'SETUP', '');
  });
  installTriggers_();
  ss_().toast('Setup is complete. First login: admin / ' + START_PASSWORD + ' (only on a new sheet)', 'FMS', 10);
}

function buildTab_(tab) {
  var sh = ss_().getSheetByName(tab), cols = COLS[tab], n = cols.length, header = sh.getRange(1, 1, 1, n);
  var now = header.getValues()[0];
  if (now.join('') !== '') {
    // Columns added by a newer version are empty at the end and may be filled in
    cols.forEach(function (c, i) { if (now[i] !== c.key && now.slice(i).join('') !== '') throw new Error('Column names were changed in "' + tab + '". Expected ' + c.key + ', found ' + now[i]); });
  }
  header.setValues([cols.map(function (c) { return c.key; })]);
  delete MEMO_[tab];
  header.setFontWeight('bold').setFontColor('#ffffff').setBackground(TAB_COLOR[tab]).setVerticalAlignment('middle');
  sh.setRowHeight(1, 32);
  sh.setFrozenRows(1);
  sh.setTabColor(TAB_COLOR[tab]);
  cols.forEach(function (c, i) {
    var body = sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1);
    if (c.type === 'd') body.setNumberFormat('dd-mmm-yyyy');
    if (c.type === 't') body.setNumberFormat('dd-mmm-yyyy hh:mm');
    if (c.type === 'n') body.setNumberFormat(/Amount|Received|Balance|TDS|Paid|Limit/.test(c.key) ? '#,##0.00' : '0');
    var wide = /^Customer$|^Vendor$|^Name|Title|Remarks|Note|Detail|Email/.test(c.key);
    sh.setColumnWidth(i + 1, wide ? 230 : 118);
  });
  if (sh.getFilter()) sh.getFilter().remove();
  sh.getRange(1, 1, sh.getMaxRows(), n).createFilter();
  addColours_(tab, sh);
}
function colLetter_(tab, key) {
  var i = COLS[tab].map(function (c) { return c.key; }).indexOf(key);
  if (i < 0) throw new Error('No column ' + tab + '.' + key);
  return i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(39 + i);
}
function ref_(tab, key) { var c = colLetter_(tab, key); return tab + '!$' + c + '$2:$' + c; }

function addColours_(tab, sh) {
  var rules = [], rows = sh.getMaxRows() - 1;
  function rule(key, formula, back, font) {
    var i = COLS[tab].map(function (c) { return c.key; }).indexOf(key) + 1;
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground(back).setFontColor(font).setRanges([sh.getRange(2, i, rows, 1)]).build());
  }
  function late(dateKey, statuses) {
    var d = '$' + colLetter_(tab, dateKey) + '2', s = '$' + colLetter_(tab, 'Status') + '2';
    rule(dateKey, '=AND(' + d + '<>"",' + d + '<TODAY(),OR(' + statuses.map(function (x) { return s + '="' + x + '"'; }).join(',') + '))', '#fde7e5', RED);
  }
  function status(value, back, font) { rule('Status', '=$' + colLetter_(tab, 'Status') + '2="' + value + '"', back, font); }
  if (tab === 'Invoices') { late('Due_Date', AR_OPEN); late('Next_Follow_Up', AR_OPEN); status('Paid', '#e2f3ea', GREEN); status('Disputed', '#fff1d1', '#8a5a00'); }
  if (tab === 'Bills') { late('Due_Date', AP_OPEN); late('Stage_Planned', AP_OPEN); status('Paid', '#e2f3ea', GREEN); status('On Hold', '#fff1d1', '#8a5a00'); }
  if (tab === 'Stage_Log') { late('Planned', ['Open']); status('Done', '#e2f3ea', GREEN); rule('Delay_Days', '=N($' + colLetter_(tab, 'Delay_Days') + '2)>0', '#fde7e5', RED); }
  if (tab === 'Receipts' || tab === 'Payments') status('Reversed', '#fde7e5', RED);
  sh.setConditionalFormatRules(rules);
}
function fillDefaults_() {
  var stages = stageInfo_(), sh = sheet_('Stages');
  sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 3).clearContent();
  delete MEMO_.Stages;
  append_('Stages', stages.map(function (s) { return { Stage: s.name, Flow: s.flow, Days: s.days }; }));
  var have = read_('Settings').map(function (s) { return s.Key; });
  append_('Settings', DEFAULT_SETTINGS.filter(function (s) { return have.indexOf(s[0]) < 0; }).map(function (s) { return { Key: s[0], Value: s[1], Note: s[2] }; }));
}
function addDropdowns_() {
  function list(tab, key, values) {
    var sh = sheet_(tab), i = COLS[tab].map(function (c) { return c.key; }).indexOf(key) + 1;
    sh.getRange(2, i, sh.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build());
  }
  list('Users', 'Role', ROLES); list('Users', 'Active', ['Yes', 'No']); list('Customers', 'Active', ['Yes', 'No']); list('Vendors', 'Active', ['Yes', 'No']); list('Vendors', 'Bank_Checked', ['Yes', 'No']);
}
/** Only the owner can edit. Staff should not have access to this file at all. */
function protectAll_() {
  ss_().getSheets().forEach(function (sh) {
    var p = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET)[0] || sh.protect();
    p.setDescription('FMS: owner only').setWarningOnly(false);
    p.removeEditors(p.getEditors());
    if (p.canDomainEdit()) p.setDomainEdit(false);
  });
}

/* --- Dashboard tab --- */
var KPI_CARDS = [
  ['receivable', 'Total Receivable', 'All open invoices', '#,##0', '#1d5fa8'], ['arLate', 'Overdue Receivables', 'Past the due date', '#,##0', '#c0322b'], ['collected', 'Collected', 'This month', '#,##0', '#1e7b4d'], ['disputed', 'In Dispute', 'Under review with the customer', '#,##0', '#a85b00'],
  ['payable', 'Total Payable', 'All open bills', '#,##0', '#6a3fb5'], ['apLate', 'Overdue Payables', 'Past the due date', '#,##0', '#b83280'], ['released', 'Paid to Vendors', 'This month', '#,##0', '#0f766e'], ['soon', 'Bills Due Soon', 'Next 7 days', '#,##0', '#a0431a'],
  ['follow', 'Follow-ups Due', 'Due today or earlier', '0', '#4150b5'], ['broken', 'Missed Commitments', 'Promised date has passed', '0', '#8a4b2a'], ['verify', 'Bills to Verify', 'Pending', '0', '#0b6b85'], ['approve', 'Bills to Approve', 'Pending', '0', '#4d7414']
];
var DASH = { age: 18, stages: 28, late: 28 + STAGES.length + 5 };
var ROW_COLOR = ['#dceafb', '#d8f1ec', '#e8e1fa', '#fbe6d3', '#fde3ec', '#e3f1d5', '#fdf0c8', '#d9eef6', '#f0e2d8'];
/** Every formula cell of the Dashboard: [cell, formula]. Kept separate so it can be tested. */
function dashCells_() {
  var R = ref_, out = [], ar = '{"' + AR_OPEN.join('","') + '"}', ap = '{"' + AP_OPEN.join('","') + '"}', first = 'DATE(YEAR(TODAY()),MONTH(TODAY()),1)';
  function money(tab, open, more) { return 'SUMPRODUCT(SUMIFS(' + R(tab, 'Balance') + ',' + R(tab, 'Status') + ',' + open + (more ? ',' + more : '') + '))'; }
  function done(tab) { return '=SUMIFS(' + R(tab, 'Amount') + ',' + R(tab, 'Status') + ',"Active",' + R(tab, 'Date') + ',">="&' + first + ',' + R(tab, 'Date') + ',"<="&TODAY())'; }
  var f = {
    receivable: '=' + money('Invoices', ar), arLate: '=' + money('Invoices', ar, R('Invoices', 'Due_Date') + ',"<"&TODAY()'), collected: done('Receipts'), disputed: '=SUMIFS(' + R('Invoices', 'Balance') + ',' + R('Invoices', 'Status') + ',"Disputed")',
    payable: '=' + money('Bills', ap), apLate: '=' + money('Bills', ap, R('Bills', 'Due_Date') + ',"<"&TODAY()'), released: done('Payments'), soon: '=' + money('Bills', ap, R('Bills', 'Due_Date') + ',">="&TODAY(),' + R('Bills', 'Due_Date') + ',"<="&(TODAY()+7)'),
    follow: '=SUMPRODUCT(COUNTIFS(' + R('Invoices', 'Status') + ',' + ar + ',' + R('Invoices', 'Stage') + ',"<>Send Invoice",' + R('Invoices', 'Next_Follow_Up') + ',"<="&TODAY()))',
    broken: '=SUMPRODUCT(COUNTIFS(' + R('Invoices', 'Status') + ',' + ar + ',' + R('Invoices', 'Promise_Date') + ',"<"&TODAY()))',
    verify: '=COUNTIFS(' + R('Bills', 'Status') + ',"Open",' + R('Bills', 'Stage') + ',"Verification")', approve: '=COUNTIFS(' + R('Bills', 'Status') + ',"Open",' + R('Bills', 'Stage') + ',"Approval")+COUNTIFS(' + R('Bills', 'Status') + ',"Open",' + R('Bills', 'Stage') + ',"Final Approval")'
  };
  KPI_CARDS.forEach(function (k, i) { out.push([String.fromCharCode(65 + (i % 4) * 3) + (5 + Math.floor(i / 4) * 4), f[k[0]]]); });
  AGE.forEach(function (a, i) { // due dates between today - to and today - from
    var r = DASH.age + i;
    [['C', 'Invoices', ar], ['D', 'Bills', ap]].forEach(function (x) {
      var d = R(x[1], 'Due_Date'), more = i ? d + ',"<="&(TODAY()-' + a[1] + ')' + (a[2] < 9999 ? ',' + d + ',">="&(TODAY()-' + a[2] + ')' : '') : d + ',">="&TODAY()';
      out.push([x[0] + r, '=' + money(x[1], x[2], more)]);
    });
  });
  STAGES.forEach(function (s, i) {
    var r = DASH.stages + i, tab = s[1] === 'AR' ? 'Invoices' : 'Bills', base = 'COUNTIFS(' + R(tab, 'Status') + ',' + (s[1] === 'AR' ? ar : ap) + ',' + R(tab, 'Stage') + ',$A' + r;
    out.push(['C' + r, '=SUMPRODUCT(' + base + '))-D' + r]);
    out.push(['D' + r, '=SUMPRODUCT(' + base + ',' + R(tab, 'Stage_Planned') + ',"<"&TODAY()))']);
  });
  // Oldest late invoices. Column L holds a hidden sort key: days late + row number as a fraction.
  var due = R('Invoices', 'Due_Date'), late = '((' + R('Invoices', 'Status') + '="Open")+(' + R('Invoices', 'Status') + '="Disputed"))*(' + due + '<TODAY())';
  for (var k = 0; k < 10; k++) {
    var r = DASH.late + k, row = 'ROUND(MOD($L' + r + ',1)*100000,0)', n = 'ROW()-' + (DASH.late - 1);
    out.push(['L' + r, '=IF(' + n + '>SUMPRODUCT(' + late + '),0,SUMPRODUCT(LARGE(' + late + '*(TODAY()-' + due + '+ROW(' + due + ')/100000),' + n + ')))']);
    [['A', 'Invoice_No'], ['C', 'Customer'], ['F', 'Balance'], ['H', 'Owner'], ['J', 'Status']].forEach(function (c) {
      var L = colLetter_('Invoices', c[1]);
      out.push([c[0] + r, '=IF($L' + r + '=0,"",INDEX(Invoices!$' + L + ':$' + L + ',' + row + '))']);
    });
    out.push(['K' + r, '=IF($L' + r + '=0,"",INT($L' + r + '))']);
  }
  return out;
}
function buildDashboard_() {
  var sh = ss_().getSheetByName('Dashboard');
  sh.getCharts().forEach(function (c) { sh.removeChart(c); });
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).breakApart();
  sh.clear();
  sh.setHiddenGridlines(true);
  sh.setTabColor(INK);
  for (var c = 1; c <= 12; c++) sh.setColumnWidth(c, 112);
  sh.getRange('A1:L70').setFontFamily('Roboto').setFontColor('#26343f').setVerticalAlignment('middle');
  sh.getRange('A1:L1').merge().setFormula('=IFERROR(INDEX(' + ref_('Settings', 'Value') + ',MATCH("Company_Name",' + ref_('Settings', 'Key') + ',0)),"FMS")&"  |  Accounts and Finance"').setFontSize(18).setFontWeight('bold').setFontColor('#ffffff').setBackground(INK);
  sh.setRowHeight(1, 46);
  sh.getRange('A2:L2').merge().setFormula('="Figures update automatically. Today: "&TEXT(TODAY(),"dd-mmm-yyyy")').setFontColor('#5b6b79');
  KPI_CARDS.forEach(function (k, i) {
    var col = 1 + (i % 4) * 3, row = 4 + Math.floor(i / 4) * 4;
    sh.getRange(row, col, 1, 3).merge().setValue(k[1]).setFontWeight('bold').setFontColor('#ffffff');
    sh.getRange(row + 1, col, 1, 3).merge().setFontSize(22).setFontWeight('bold').setFontColor('#ffffff').setHorizontalAlignment('left').setNumberFormat(k[3]);
    sh.getRange(row + 2, col, 1, 3).merge().setValue(k[2]).setFontSize(9).setFontColor('#ffffff');
    sh.getRange(row, col, 3, 3).setBackground(k[4]).setBorder(true, true, true, true, false, false, '#ffffff', SpreadsheetApp.BorderStyle.SOLID_THICK);
    sh.setRowHeight(row + 1, 38);
  });
  var A = DASH.age, S = DASH.stages, L = DASH.late;
  function title(row, text) { sh.getRange(row, 1, 1, 12).merge().setValue(text).setFontSize(13).setFontWeight('bold').setFontColor(INK); }
  function head(a1, values) { sh.getRange(a1).setValues([values]).setFontWeight('bold').setFontColor('#ffffff').setBackground('#1f5f8b'); }
  function band(first, names) {
    names.forEach(function (n, i) { sh.getRange(first + i, 1).setValue(n).setFontWeight('bold'); sh.getRange(first + i, 1, 1, 4).setBackground(ROW_COLOR[i]); });
    sh.getRange(first, 3, names.length, 2).setHorizontalAlignment('center').setFontWeight('bold');
  }
  title(A - 2, 'Ageing of Outstanding Balances'); head('A' + (A - 1) + ':D' + (A - 1), ['Age', '', 'Total Receivable', 'Total Payable']); band(A, AGE.map(function (a) { return a[0]; }));
  sh.getRange(A, 3, AGE.length, 2).setNumberFormat('#,##0');
  title(S - 2, 'Invoices and Bills by Stage'); head('A' + (S - 1) + ':D' + (S - 1), ['Stage', '', 'On time', 'Overdue']); band(S, STAGES.map(function (s) { return s[0]; }));
  title(L - 2, 'Ten Longest Overdue Invoices'); head('A' + (L - 1) + ':K' + (L - 1), ['Invoice', '', 'Customer', '', '', 'Balance', '', 'Person', '', 'Status', 'Days Overdue']);
  sh.getRange(L, 1, 10, 11).setBorder(null, null, true, null, null, true, LINE, SpreadsheetApp.BorderStyle.SOLID);
  dashCells_().forEach(function (c) { sh.getRange(c[0]).setFormula(c[1]); });
  sh.getRange(L, 6, 10, 1).setNumberFormat('#,##0');
  sh.getRange(L, 12, 10, 1).setFontColor('#ffffff').setNumberFormat('0.00000');
  sh.getRange(L, 11, 10, 1).setFontColor(RED).setFontWeight('bold').setHorizontalAlignment('center');
  sh.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule().whenNumberGreaterThan(0).setFontColor('#ffffff').setBackground('#c0322b').setRanges([sh.getRange(S, 4, STAGES.length, 1)]).build()]);
  [[A, AGE.length, 200, false, ['#257de0', '#f47230']], [S, STAGES.length, 250, true, ['#257de0', '#c0322b']]].forEach(function (g) {
    var c = sh.newChart().asBarChart().addRange(sh.getRange(g[0] - 1, 1, g[1] + 1, 1)).addRange(sh.getRange(g[0] - 1, 3, g[1] + 1, 2)).setNumHeaders(1);
    if (g[3]) c = c.setStacked();
    sh.insertChart(c.setColors(g[4]).setPosition(g[0] - 1, 6, 0, 0).setOption('width', 760).setOption('height', g[2]).setOption('legend', { position: 'top' }).build());
  });
}

/* --- menu actions --- */
function menuPassword() {
  requireOwner_();
  var ui = SpreadsheetApp.getUi();
  var a = ui.prompt('Create admin or reset a password', 'User ID (for example: admin). If the ID does not exist, a new administrator is created.', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  var id = a.getResponseText().trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(id)) return ui.alert('The user ID must contain 3 to 40 lowercase letters, numbers, dots or dashes.');
  var b = ui.prompt('New password for ' + id, 'Enter a password of at least 6 characters, or leave it blank to generate one.', ui.ButtonSet.OK_CANCEL);
  if (b.getSelectedButton() !== ui.Button.OK) return;
  var typed = b.getResponseText().trim(), random = '';
  try {
    withLock_(function () {
      if (typed) checkNewPassword_(id, typed);
      if (!read_('Users').some(function (u) { return u.User_ID === id; })) {
        append_('Users', { User_ID: id, Name: id, Role: 'ADMIN', Active: 'Yes' });
      }
      random = givePassword_(id, typed);
      log_('OWNER', 'PASSWORD_RESET', id, 'From the sheet menu');
    });
  } catch (e) { if (e.isUserError) return ui.alert(e.message); throw e; }
  ui.alert('User ID: ' + id + (random ? '\nTemporary password: ' + random + '\n\nPlease note it down now. It must be changed at first sign-in.' : '\nThe new password has been set.'));
}
/** admin / 1234, for the first login only. The app keeps warning until it is changed. */
function menuAdminStart() {
  requireOwner_();
  withLock_(startAdmin_);
  SpreadsheetApp.getUi().alert('User ID: admin\nPassword: ' + START_PASSWORD + '\n\nPlease change this password before you enter real data or share the link.');
}
function startAdmin_() {
  var u = read_('Users').filter(function (x) { return x.User_ID === 'admin'; })[0];
  if (!u) append_('Users', { User_ID: 'admin', Name: 'Admin', Role: 'ADMIN', Active: 'Yes' });
  else if (u.Role !== 'ADMIN' || u.Active !== 'Yes') { u.Role = 'ADMIN'; u.Active = 'Yes'; save_('Users', u); }
  setPassword_('admin', START_PASSWORD, false, true);
  log_('OWNER', 'PASSWORD_RESET', 'admin', 'Starting password');
}
function menuBackup() {
  requireOwner_();
  backup_();
  ss_().toast('Backup saved in your Google Drive', 'FMS', 6);
}

/* ===================== 11. DEMO DATA (all names are fictional) ===================== */

var DEMO_USERS = [
  ['director', 'Anil Demo', 'MANAGER'], ['manager', 'Meera Demo', 'MANAGER'], ['collect1', 'Rohan Demo', 'COLLECTION'], ['collect2', 'Sana Demo', 'COLLECTION'],
  ['accounts', 'Kavya Demo', 'ACCOUNTS'], ['cashier', 'Imran Demo', 'CASHIER'], ['entry', 'Pooja Demo', 'STAFF']
];
function loadDemoData() {
  requireOwner_();
  withLock_(function () {
    if (read_('Users').some(function (u) { return u.User_ID.indexOf('demo.') === 0; })) throw new Error('Demo data is already loaded. Use FMS > Clear demo data first.');
    writeDemo_();
    DEMO_USERS.forEach(function (u) { setPassword_('demo.' + u[0], START_PASSWORD, false, true); });
    log_('OWNER', 'DEMO_LOADED', '');
  });
  SpreadsheetApp.getUi().alert('Demo data is ready: 50 invoices and 50 vendor bills.\n\nUser IDs: ' + DEMO_USERS.map(function (u) { return 'demo.' + u[0]; }).join(', ') + '\nPassword for all: ' + START_PASSWORD + '\n\nPlease clear the demo data before you enter real data.');
}
/** No random numbers, so every load looks the same. */
function writeDemo_() {
  var t = today_(), cal = calendar_();
  function back(n) { return addDays_(t, -n); }
  function id(p, n) { return 'DEMO-' + p + ('0' + n).slice(-2); }
  append_('Users', DEMO_USERS.map(function (u) { return { User_ID: 'demo.' + u[0], Name: u[1], Role: u[2], Active: 'Yes' }; }));
  var cust = ['Bluepeak Foods', 'Orchid Pharma', 'Zenline Textiles', 'Sunfield Agro', 'Kaveri Dairy', 'Silverline Autos', 'Horizon Packaging', 'Pinewood Interiors', 'Riverstone Cement', 'Lotus Beverages'].map(function (n, i) {
    return { Customer_ID: id('C', i + 1), Name: n + ' (Demo)', Contact: 'Demo contact', Credit_Days: [30, 15, 30, 45][i % 4], Credit_Limit: 1500000, Owner: i % 2 ? 'demo.collect2' : 'demo.collect1', Active: 'Yes' };
  });
  var vend = ['Apex Steel', 'Crestview Paints', 'Maple Hardware', 'Northstar Transport', 'Cedar Packaging', 'Skyline Electricals', 'Amber Tools', 'Coral Services', 'Falcon Security', 'Granite Office Supply'].map(function (n, i) {
    return { Vendor_ID: id('V', i + 1), Name: n + ' (Demo)', Contact: 'Demo contact', Payment_Days: [30, 15, 45][i % 3], Bank_Last4: String(1000 + i * 717).slice(-4), Bank_Checked: i === 9 ? 'No' : 'Yes', Bank_By: 'demo.accounts', Active: 'Yes' };
  });
  append_('Customers', cust); append_('Vendors', vend);
  var log = [], invoices = [], receipts = [], follow = [], bills = [], payments = [];
  function step(flow, ref, stage, started, planned, actual, status, by, note) {
    log.push({ Log_ID: ref + '-S' + (log.length + 1), Flow: flow, Ref_ID: ref, Stage: stage, Started: started, Planned: planned, Actual: actual || '', Delay_Days: actual ? delay_(planned, actual) : '', Status: status || (actual ? 'Done' : 'Open'), Done_By: actual ? by : '', Remarks: note || '' });
  }
  function stamp(day, hour) { var d = toCell_(day, 'd'); d.setHours(hour); return d; }

  // Invoices 1-4 to send, 5-9 to confirm, 10-32 in collection, 33-35 dispute, 36-48 paid, 49 written off, 50 cancelled
  for (var n = 1; n <= 50; n++) {
    var c = cust[(n * 7) % 10], ref = id('INV', n), amount = 25000 + (n * 6151 % 83) * 3500, age = n <= 4 ? n - 1 : n <= 9 ? n - 3 : n <= 32 ? 14 + (n * 11) % 115 : n <= 35 ? 50 + n % 7 : n <= 48 ? 24 + (n - 36) * 9 : 140, date = back(age), due = addDays_(date, c.Credit_Days);
    var i = { Invoice_ID: ref, Invoice_No: 'DEMO/26/' + (100 + n), Customer_ID: c.Customer_ID, Customer: c.Name, Invoice_Date: date, Due_Date: due, Amount: amount, Received: 0, Status: 'Open', Owner: c.Owner, Created_By: 'demo.accounts', Created_On: date };
    var sent = n > 4, sure = n > 9, sentOn = addDays_(date, 1), p1 = addWorkingDays_(date, 1, cal), sureOn = addDays_(sentOn, 2 + n % 4), p2 = addWorkingDays_(sentOn, 3, cal);
    step('AR', ref, 'Send Invoice', date, p1, sent ? sentOn : '', '', 'demo.accounts');
    if (!sent) { i.Stage = 'Send Invoice'; i.Stage_Planned = p1; }
    if (sent) step('AR', ref, 'Customer Confirmation', sentOn, p2, sure ? sureOn : '', '', c.Owner);
    if (sent && !sure) { i.Stage = 'Customer Confirmation'; i.Stage_Planned = p2; i.Next_Follow_Up = p2; }
    if (sure) {
      i.Stage = 'Collection'; i.Stage_Planned = due;
      var parts = [], end = '', word = '';
      if (n <= 32 && n % 3 === 0 && age > 40) parts = [[0.4, 8 + n % 9]];
      if (n >= 36 && n <= 48) { end = addDays_(due, [-2, 0, 4, 9, -1][n % 5]); if (end > t) end = back(n % 4); if (end < sureOn) end = sureOn; word = 'Paid'; parts = [[1, 0]]; }
      if (n === 49) { end = back(20); word = 'Written Off'; }
      if (n === 50) { end = back(100); word = 'Cancelled'; }
      parts.forEach(function (x, j) {
        var got = Math.round(amount * x[0]), tds = n % 4 === 0 ? Math.round(got * 0.02) : 0;
        receipts.push({ Receipt_ID: ref + '-R' + (j + 1), Invoice_ID: ref, Date: end || back(x[1]), Amount: got - tds, TDS: tds, Mode: n % 5 ? 'Bank transfer' : 'Cheque', Reference: 'DEMO-UTR-' + (1000 + n), Entered_By: 'demo.cashier', Status: 'Active' });
        i.Received += got;
      });
      step('AR', ref, 'Collection', sureOn, due, end, word && word !== 'Paid' ? word : '', word === 'Paid' ? 'demo.cashier' : 'demo.manager', word === 'Paid' ? 'Full payment received' : word ? 'Demo reason' : '');
      if (word) { i.Status = word; i.Closed_On = end; i.Stage_Planned = ''; } else {
        if (due < t) {
          var r = n % 4, promise = r === 0 ? addDays_(t, 2 + n % 5) : r === 1 ? back(1 + n % 3) : '';
          i.Next_Follow_Up = promise || addDays_(t, [0, 0, 0, 1][r] - (r === 2 ? n % 3 : 0)); i.Promise_Date = promise; i.Promise_Amount = promise ? amount - i.Received : '';
          i.Last_Note = promise ? 'Payment confirmed for the promised date' : r === 2 ? 'The accounts contact was unavailable' : 'Requested a call back';
          follow.push({ Time: stamp(back(3 + n % 4), 10 + n % 7), Invoice_ID: ref, User_ID: c.Owner, Channel: CHANNELS[n % 3], Result: promise ? 'Promised to pay' : r === 2 ? 'No answer' : 'Call later', Note: i.Last_Note, Next_Date: i.Next_Follow_Up, Promise_Amount: i.Promise_Amount });
        } else i.Next_Follow_Up = due;
        if (n >= 33) { i.Status = 'Disputed'; i.Last_Note = 'Customer reported a quantity shortage'; i.Next_Follow_Up = t; i.Promise_Date = ''; i.Promise_Amount = ''; }
      }
    }
    i.Balance = word_(i) ? 0 : amount - i.Received;
    invoices.push(i);
  }
  function word_(x) { return ['Paid', 'Written Off', 'Cancelled'].indexOf(x.Status) >= 0; }

  // Bills: 1-6 verify, 7-12 approve, 13-15 final, 16-19 plan, 20-28 release, 29-32 vendor confirm, 33-34 on hold, 35-36 rejected, 37-50 paid
  var at = ['Verification', 'Approval', 'Final Approval', 'Payment Planning', 'Payment Release', 'Vendor Confirmation'], who = ['demo.accounts', 'demo.manager', 'demo.director', 'demo.cashier', 'demo.cashier', 'demo.cashier'];
  for (var m = 1; m <= 50; m++) {
    var v = vend[(m * 3) % (m >= 20 ? 9 : 10)], bid = id('B', m), stop = m <= 6 ? 0 : m <= 12 ? 1 : m <= 15 ? 2 : m <= 19 ? 3 : m <= 28 ? 4 : m <= 32 ? 5 : m <= 34 ? 1 : m <= 36 ? 1 : 6, big = stop === 2 || m % 4 === 0;
    var total = big ? 120000 + m * 4300 : 18000 + (m * 37 % 41) * 1900, gone = stop < 6 ? [m % 5, 3 + m % 4, 5 + m % 3, 6 + m % 3, 12 + (m * 7) % 34, 20 + m % 9][stop] : 26 + (m - 37) * 8, day = back(gone), dueOn = addDays_(day, v.Payment_Days);
    var b = { Bill_ID: bid, Bill_No: 'DB-' + (500 + m), Vendor_ID: v.Vendor_ID, Vendor: v.Name, Bill_Date: day, Due_Date: dueOn, PO_No: 'PO-' + (200 + m), Details: ['Raw material', 'Paint and consumables', 'Transport', 'Repairs and maintenance', 'Packing materials'][m % 5], Amount: total, TDS: 0, Paid: 0, Status: 'Open', Created_By: 'demo.entry', Created_On: day };
    var from = day, tds2 = m % 3 === 0 && stop > 0 ? Math.round(total * 0.02) : 0;
    b.TDS = tds2;
    for (var s = 0; s <= Math.min(stop, 5); s++) {
      if (s === 2 && total <= 100000) continue;
      var plan = s === 4 ? (stop === 4 ? addDays_(t, m % 7 - 2) : addDays_(from, 2)) : addWorkingDays_(from, [2, 2, 1, 1, 0, 2][s], cal), last = s === stop, did = last ? '' : s === 4 ? addDays_(from, 2 + (m % 5 === 0 ? 2 : 0)) : addDays_(from, 1 + (m + s) % 2);
      if (did > t) did = t;
      if (s === 4) b.Pay_Date = plan;
      step('AP', bid, at[s], from, plan, did, '', who[s]);
      if (!last) { if (s === 0) b.Verified_By = who[0]; if (s === 1) b.Approved_By = who[1]; if (s === 2) b.Final_By = who[2]; if (s === 4) payments.push({ Payment_ID: bid + '-P1', Bill_ID: bid, Date: did, Amount: total - tds2, Mode: 'Bank transfer', Reference: 'DEMO-PAY-' + (2000 + m), Entered_By: 'demo.cashier', Status: 'Active' }); from = did; } else b.Stage_Planned = plan;
      b.Stage = at[s];
      if (stop === 6 && s === 5) b.Closed_On = did;
    }
    if (m >= 33 && m <= 34) { b.Status = 'On Hold'; b.Last_Note = 'The rate does not match the purchase order'; }
    if (m === 35 || m === 36) { var x = log[log.length - 1]; x.Actual = t; x.Status = 'Rejected'; x.Done_By = 'demo.manager'; x.Delay_Days = delay_(x.Planned, t); x.Remarks = 'The material was returned'; b.Status = 'Rejected'; b.Last_Note = x.Remarks; b.Closed_On = t; b.Stage_Planned = ''; }
    if (stop === 6) { b.Status = 'Paid'; b.Stage_Planned = ''; }
    b.Paid = stop >= 5 ? total - tds2 : 0;
    b.Balance = b.Status === 'Rejected' ? 0 : total - tds2 - b.Paid;
    bills.push(b);
  }
  append_('Invoices', invoices); append_('Receipts', receipts); append_('Bills', bills); append_('Payments', payments); append_('Stage_Log', log);
  append_('Follow_Ups', follow.sort(function (a, b) { return a.Time - b.Time; }));
}
/** Removes only demo rows, and rows that belong to demo customers, vendors or users. */
function clearDemoData() {
  requireOwner_();
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Clear demo data', 'All DEMO records and demo users will be deleted. Your own records will not be affected. Do you want to continue?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  withLock_(clearDemo_);
  ui.alert('The demo data has been cleared.');
}
function clearDemo_() {
  var gone = {}, timed = ['Follow_Ups'];
  function demo(x) { return /^DEMO-/.test(x || ''); }
  read_('Users').forEach(function (u) { if (u.User_ID.indexOf('demo.') === 0) props_().deleteProperty('cred:' + u.User_ID); });
  read_('Invoices').forEach(function (i) { if (demo(i.Invoice_ID) || demo(i.Customer_ID)) gone[i.Invoice_ID] = true; });
  read_('Bills').forEach(function (b) { if (demo(b.Bill_ID) || demo(b.Vendor_ID)) gone[b.Bill_ID] = true; });
  Object.keys(SCHEMA).forEach(function (tab) {
    if (['Activity_Log', 'Stages', 'Settings', 'Holidays', 'Documents'].indexOf(tab) >= 0) return;
    var all = read_(tab), keep = all.filter(function (o) {
      return !(tab === 'Users' ? o.User_ID.indexOf('demo.') === 0 : demo(o.Customer_ID) || demo(o.Vendor_ID) || gone[o.Invoice_ID || o.Bill_ID || o.Ref_ID]);
    });
    if (keep.length === all.length) return;
    if (timed.indexOf(tab) >= 0) keep.forEach(function (o) { o.Time = sheet_(tab).getRange(o._row, 1).getValue(); });
    var sh = sheet_(tab);
    sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), COLS[tab].length).clearContent();
    delete MEMO_[tab];
    append_(tab, keep);
  });
  log_('OWNER', 'DEMO_CLEARED', '');
}

/* ===================== 12. SCHEDULED WORK ===================== */

function installTriggers_() {
  var have = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  if (have.indexOf('morningRun') < 0) ScriptApp.newTrigger('morningRun').timeBased().everyDays(1).atHour(8).create();
  if (have.indexOf('weeklyRun') < 0) ScriptApp.newTrigger('weeklyRun').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(2).create();
}
function weeklyRun(e) { requireTrigger_(e); backup_(); }
function backup_() {
  ss_().copy('Finance FMS backup ' + today_());
  log_('SYSTEM', 'BACKUP', '');
}
/** Sends the automatic reminders if they are switched on, then a summary to active admins and managers who have an e-mail in the Users tab. */
function morningRun(e) {
  requireTrigger_(e);
  withLock_(autoRemind_);
  var to = read_('Users').filter(function (u) { return u.Active === 'Yes' && (u.Role === 'ADMIN' || u.Role === 'MANAGER') && u.Email; }).map(function (u) { return u.Email; });
  if (!to.length) return;
  var k = kpis_(), name = settings_().Company_Name;
  function rs(n) { return 'Rs ' + n.toLocaleString('en-IN'); }
  MailApp.sendEmail({
    to: to.join(','), subject: name + ': ' + k.follow + ' follow-ups today, ' + k.approve + ' bills awaiting approval',
    body: 'Collection\nTotal receivable: ' + rs(k.receivable) + '\nOverdue: ' + rs(k.arLate) + '\nFollow-ups due: ' + k.follow + '\nMissed commitments: ' + k.broken + '\n\nVendor payments\nTotal payable: ' + rs(k.payable) + '\nOverdue: ' + rs(k.apLate) + '\nDue within 7 days: ' + rs(k.soon) + '\nAwaiting verification: ' + k.verify + '\nAwaiting approval: ' + k.approve
  });
}
