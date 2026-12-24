/**
 * Techwheels: copies the mails of this Gmail account to Supabase. No AI. It can only read mail:
 * it cannot send, change or delete anything (see "oauthScopes" in appsscript.json).
 *
 * 1. Run "setup" once and allow access. It shows a key: save it in Supabase > Edge Functions > Secrets
 *    as GMAIL_INGEST_KEY.
 * 2. Run "copyMails" once to test. After that Google runs it every 5 minutes.
 * To stop: run "stop".
 */
var MAILBOX = 'bodyshop.techwheels@gmail.com';
var ADDRESS = 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/gmail-mail-sync';
var WORK_MS = 100 * 1000; // per run; Google gives a free account 90 minutes a day in total
var MAX_BYTES = 20 * 1024 * 1024;
var NOT_THESE = ' -in:drafts -in:chats'; // Spam and Bin are left out by Gmail itself

function setup() {
  checkAccount_();
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('KEY');
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('KEY', key);
  }
  stop();
  ScriptApp.newTrigger('copyMails').timeBased().everyMinutes(5).create();
  Logger.log('Save this key in Supabase > Edge Functions > Secrets, name GMAIL_INGEST_KEY (do not share it):\n\n' + key +
    '\n\nThen run "copyMails" to test.');
}

function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'copyMails') ScriptApp.deleteTrigger(t);
  });
}

function copyMails() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return; // the run before is still busy
  try {
    run_();
  } finally {
    lock.releaseLock();
  }
}

function run_() {
  var props = PropertiesService.getScriptProperties();
  var run = { until: Date.now() + WORK_MS, sent: 0, failed: 0, labels: null };

  // 1. The newest mails first, so a long catch-up never delays them.
  var newest = list_(NOT_THESE.trim());
  var state = ask_(newest);
  if (!state.enabled) {
    Logger.log('Switched off in Supabase (gmail_sync_state.enabled).');
    return;
  }
  var from = Date.parse(state.fetch_from + 'T00:00:00+05:30');
  var allNew = newest.length === 100 && state.missing.length === 100;
  state.missing.reverse().forEach(function (id) { send_(id, run, from); });

  // 2. Go back through older mails in steps of 100: at the start, after a long stop, when fetch_from
  //    changes, and once a day over the last 3 days (a mail taken out of Spam appears late).
  var sweep = JSON.parse(props.getProperty('SWEEP') || 'null');
  if (!sweep || sweep.fetch_from !== state.fetch_from || (allNew && sweep.done)) {
    sweep = { fetch_from: state.fetch_from, from: from, before: Date.now() + 60000, done: false, at: Date.now() };
  } else if (sweep.done && Date.now() - sweep.at > 24 * 3600 * 1000) {
    sweep = { fetch_from: state.fetch_from, from: Math.max(from, Date.now() - 3 * 24 * 3600 * 1000), before: Date.now() + 60000, done: false, at: Date.now() };
  }
  while (!sweep.done && Date.now() < run.until) {
    var ids = list_('after:' + Math.floor(sweep.from / 1000) + ' before:' + Math.floor(sweep.before / 1000) + NOT_THESE);
    if (ids.length === 0) {
      sweep.done = true;
      break;
    }
    var failedBefore = run.failed;
    var missing = ask_(ids).missing;
    var all = missing.every(function (id) { return send_(id, run, from); });
    if (!all || run.failed > failedBefore) break; // the same step again next time
    var oldest = Number(Gmail.Users.Messages.get('me', ids[ids.length - 1], { format: 'minimal' }).internalDate);
    // The oldest mail's own second is looked at again, in case more mails came in that second.
    sweep.before = Math.min((Math.floor(oldest / 1000) + 1) * 1000, sweep.before - 1000);
  }
  props.setProperty('SWEEP', JSON.stringify(sweep));

  Logger.log('Copied ' + run.sent + ', failed ' + run.failed + '. Older mails: ' +
    (sweep.done ? 'all done' : 'done back to ' + new Date(sweep.before).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })));
  if (run.failed && !run.sent) throw new Error('No mail could be saved: ' + run.lastError);
}

/** Up to 100 mail ids, newest first. */
function list_(query) {
  var r = Gmail.Users.Messages.list('me', { q: query, maxResults: 100 });
  return (r.messages || []).map(function (m) { return m.id; });
}

/** Sends one mail. False when it was not sent (no time left, or an error). */
function send_(id, run, from) {
  if (Date.now() > run.until || run.failed >= 3) return false;
  try {
    var m = null;
    try {
      m = Gmail.Users.Messages.get('me', id, { format: 'raw' });
    } catch (e) {
      if (/not found/i.test(e.message)) return true; // deleted meanwhile
      // Some very large mails cannot be read by a script: their headers are sent below.
    }
    var raw = m && m.raw ? (typeof m.raw === 'string' ? Utilities.base64DecodeWebSafe(m.raw) : m.raw) : null;
    var tooLarge = !raw || raw.length > MAX_BYTES;
    if (tooLarge) {
      m = Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID'] });
      raw = Utilities.newBlob(m.payload.headers.map(function (h) {
        return h.name + ': ' + String(h.value).replace(/[\r\n]+/g, ' ');
      }).join('\r\n') + '\r\n\r\n').getBytes();
    }
    if (Number(m.internalDate) < from) return true; // older than fetch_from
    if (!run.labels) {
      run.labels = {};
      (Gmail.Users.Labels.list('me').labels || []).forEach(function (l) { run.labels[l.id] = l.name; });
    }
    var labels = m.labelIds || [];
    var r = post_('mail', 'message/rfc822', raw, {
      mailbox: MAILBOX, id: m.id, thread: m.threadId, received_ms: Number(m.internalDate), size: m.sizeEstimate || 0,
      labels: labels.map(function (l) { return run.labels[l] || l; }), sent: labels.indexOf('SENT') >= 0, too_large: tooLarge
    });
    if (r.code !== 200) throw new Error('Supabase answered ' + r.code + ' ' + r.text.slice(0, 200));
    run.sent++;
    return true;
  } catch (e) {
    run.failed++;
    run.lastError = e.message;
    Logger.log('Mail ' + id + ': ' + e.message);
    return false;
  }
}

/** Which of these mails does Supabase not have yet? */
function ask_(ids) {
  var r = post_('missing', 'application/json', JSON.stringify({ mailbox: MAILBOX, ids: ids }));
  if (r.code === 503) throw new Error('Save the key in Supabase first: run "setup" to see it. (' + r.text + ')');
  if (r.code === 401) throw new Error('The key in Supabase (GMAIL_INGEST_KEY) is not the one "setup" shows.');
  if (r.code !== 200) throw new Error('Supabase answered ' + r.code + ' ' + r.text.slice(0, 200));
  return JSON.parse(r.text);
}

function post_(action, type, payload, meta) {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key) throw new Error('Run "setup" first.');
  var headers = { 'x-gmail-key': key };
  if (meta) headers['x-gmail-meta'] = encodeURIComponent(JSON.stringify(meta));
  var r = UrlFetchApp.fetch(ADDRESS + '?do=' + action, {
    method: 'post', contentType: type, payload: payload, headers: headers, muteHttpExceptions: true
  });
  return { code: r.getResponseCode(), text: r.getContentText() };
}

function checkAccount_() {
  var me = Gmail.Users.getProfile('me').emailAddress.toLowerCase();
  if (me !== MAILBOX) throw new Error('This script belongs in ' + MAILBOX + ', but you are signed in as ' + me + '.');
}
