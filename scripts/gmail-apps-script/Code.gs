/**
 * Techwheels: copies the mails of this Gmail account to Supabase. No AI. It can only read mail:
 * it cannot send, change or delete anything (see "oauthScopes" in appsscript.json).
 *
 * 1. Run "setup" once and allow access. It shows a key: save it in Supabase > Edge Functions > Secrets
 *    as GMAIL_INGEST_KEY.
 * 2. Run "copyMails" once to test. After that Google runs it every 5 minutes.
 * By day it copies only new mails, at most 2 per run. Older mails are copied at night (11 pm to 7 am).
 * To stop: run "stop".
 */
var MAILBOX = 'bodyshop.techwheels@gmail.com';
var ADDRESS = 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/gmail-mail-sync';
// The database is busy by day. Google gives a free account 90 minutes a day in total: the night uses about 45.
var NIGHT = { from: 23, to: 7, workMs: 25 * 1000, pauseMs: 2000 };
var DAY = { mails: 2, workMs: 60 * 1000, pauseMs: 5000 };
var SLOW_MS = 10 * 1000; // an answer slower than this means the database is struggling: stop until the next run
var HOUR = 3600 * 1000;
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
  var hour = Number(Utilities.formatDate(new Date(Date.now()), 'Asia/Kolkata', 'H'));
  var night = hour >= NIGHT.from || hour < NIGHT.to;
  var speed = night ? NIGHT : DAY;
  var run = { until: Date.now() + speed.workMs, pauseMs: speed.pauseMs, sent: 0, failed: 0, labels: null };

  // 1. New mails, newest first. By day only those of the last 15 hours, so older ones wait for the night.
  var state = ask_(list_((night ? '' : 'after:' + Math.floor((Date.now() - 15 * HOUR) / 1000)) + NOT_THESE), run);
  if (!state.enabled) {
    Logger.log('Switched off in Supabase (gmail_sync_state.enabled).');
    return;
  }
  var from = Date.parse(state.fetch_from + 'T00:00:00+05:30');
  (night ? state.missing : state.missing.slice(0, DAY.mails)).forEach(function (id) { send_(id, run, from); });

  if (night) olderMails_(state.fetch_from, from, run);
  else Logger.log('Copied ' + run.sent + ' new, failed ' + run.failed + '. Older mails are copied at night.');
  if (run.failed && !run.sent) throw new Error('No mail could be saved: ' + run.lastError);
}

/**
 * Goes back through older mails in steps of 100: all of them the first time and when fetch_from changes, then
 * every night from 3 days before the last time (a mail taken out of Spam appears late).
 */
function olderMails_(fetchFrom, from, run) {
  var props = PropertiesService.getScriptProperties();
  var sweep = JSON.parse(props.getProperty('SWEEP') || 'null');
  if (!sweep || sweep.fetch_from !== fetchFrom || (sweep.done && Date.now() - sweep.at > 20 * HOUR)) {
    var again = sweep && sweep.fetch_from === fetchFrom;
    sweep = {
      fetch_from: fetchFrom, from: again ? Math.max(from, sweep.at - 72 * HOUR) : from,
      before: Date.now() + 60000, done: false, at: Date.now()
    };
  }
  while (!sweep.done && Date.now() < run.until) {
    var ids = list_('after:' + Math.floor(sweep.from / 1000) + ' before:' + Math.floor(sweep.before / 1000) + NOT_THESE);
    if (ids.length === 0) {
      sweep.done = true;
      break;
    }
    var missing = ask_(ids, run).missing;
    if (!missing.every(function (id) { return send_(id, run, from); })) break; // the same step again next time
    var oldest = Number(Gmail.Users.Messages.get('me', ids[ids.length - 1], { format: 'minimal' }).internalDate);
    // The oldest mail's own second is looked at again, in case more mails came in that second.
    sweep.before = Math.min((Math.floor(oldest / 1000) + 1) * 1000, sweep.before - 1000);
  }
  props.setProperty('SWEEP', JSON.stringify(sweep));
  Logger.log('Copied ' + run.sent + ', failed ' + run.failed + '. Older mails: ' +
    (sweep.done ? 'all done' : 'done back to ' + Utilities.formatDate(new Date(sweep.before), 'Asia/Kolkata', 'd MMM yyyy H:mm')));
}

/** Up to 100 mail ids, newest first. */
function list_(query) {
  var r = Gmail.Users.Messages.list('me', { q: query.trim(), maxResults: 100 });
  return (r.messages || []).map(function (m) { return m.id; });
}

/** Sends one mail. False when it was not sent (no time left, or an error). */
function send_(id, run, from) {
  if (Date.now() > run.until || run.failed >= 3) return false;
  if (run.sent + run.failed > 0) Utilities.sleep(run.pauseMs);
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
    }, run);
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
function ask_(ids, run) {
  var r = post_('missing', 'application/json', JSON.stringify({ mailbox: MAILBOX, ids: ids }), null, run);
  if (r.code === 503) throw new Error('Save the key in Supabase first: run "setup" to see it. (' + r.text + ')');
  if (r.code === 401) throw new Error('The key in Supabase (GMAIL_INGEST_KEY) is not the one "setup" shows.');
  if (r.code !== 200) throw new Error('Supabase answered ' + r.code + ' ' + r.text.slice(0, 200));
  return JSON.parse(r.text);
}

function post_(action, type, payload, meta, run) {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key) throw new Error('Run "setup" first.');
  var headers = { 'x-gmail-key': key };
  if (meta) headers['x-gmail-meta'] = encodeURIComponent(JSON.stringify(meta));
  var started = Date.now();
  var r = UrlFetchApp.fetch(ADDRESS + '?do=' + action, {
    method: 'post', contentType: type, payload: payload, headers: headers, muteHttpExceptions: true
  });
  if (Date.now() - started > SLOW_MS) {
    Logger.log('Supabase is slow just now: stopping until the next run.');
    run.until = 0;
  }
  return { code: r.getResponseCode(), text: r.getContentText() };
}

function checkAccount_() {
  var me = Gmail.Users.getProfile('me').emailAddress.toLowerCase();
  if (me !== MAILBOX) throw new Error('This script belongs in ' + MAILBOX + ', but you are signed in as ' + me + '.');
}
