// Wake-on-work for the long-running execution server.
//
// Asleep, the server does not poll. The database sends a signal on a private
// Realtime channel when there is something to do (public.ai_os_wake_signal,
// DBL-0289) and the server runs the check for that kind of work once. A task
// keeps it awake until `idleAfterMs` after its end; new work is not polled for
// then either, only looked for now and then (index.js, `every`). Safety nets:
//   * a sweep every `sweepMs` (one pass of every check), so a lost signal only
//     delays work, and a timer for the next thing already known to be due
//     (schedule, task with a not_before time);
//   * the signal path is trusted only after a ping sent through the database
//     came back (and is pinged again every `sweepMs`). Without that, e.g. when
//     the migration is not applied, the server sweeps every `fallbackMs`.

export const WAKE_TOPIC = "ai-os:wake";
const PING_TIMEOUT_MS = 10_000;

// Listens for the database's signals. `ready` = the last ping came back.
export function createWakeChannel({ client, runnerId, onWake, onReady = () => {}, log = console, pingTimeoutMs = PING_TIMEOUT_MS }) {
  let channel = null;
  let ready = false;
  let stopped = false;
  let pending = null; // { nonce, timer }
  let seq = 0;

  function setReady(value, why) {
    if (value === ready) return;
    ready = value;
    log.info?.(`[wake] ${value ? "database signals working" : `database signals not working (${why}); polling slowly instead`}`);
    if (value) onReady();
  }
  function clearPing() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  }
  async function ping() {
    clearPing();
    // supabase-js rejoins after errors by itself, but not once closed.
    if (channel?.state === "closed") { await client.removeChannel(channel); return open(); }
    const nonce = `${runnerId}:${Date.now().toString(36)}:${++seq}`;
    const timer = setTimeout(() => { if (pending?.nonce === nonce) { pending = null; setReady(false, "no answer to ping"); } }, pingTimeoutMs);
    timer.unref?.();
    pending = { nonce, timer };
    const { error } = await client.rpc("ai_os_wake_ping", { p_nonce: nonce });
    if (error && pending?.nonce === nonce) { clearPing(); setReady(false, error.message); }
  }

  const safePing = () => ping().catch((err) => { clearPing(); setReady(false, err.message); });

  async function open() {
    await client.realtime.setAuth(); // private channel: joins with the service role key
    if (stopped) return;
    const ch = client.channel(WAKE_TOPIC, { config: { private: true } });
    channel = ch;
    ch.on("broadcast", { event: "wake" }, (msg) => {
      const p = msg?.payload || {};
      if (p.reason === "ping") {
        if (pending && p.nonce === pending.nonce) { clearPing(); setReady(true); }
        return;
      }
      onWake(String(p.reason || "signal"));
    });
    ch.subscribe((status, err) => {
      if (stopped || ch !== channel) return;
      if (status === "SUBSCRIBED") safePing(); // after every (re)join
      else { clearPing(); setReady(false, err?.message || status); }
    });
  }

  return {
    get ready() { return ready; },
    ping: safePing,
    start: open,
    async stop() {
      stopped = true;
      clearPing();
      if (channel) await client.removeChannel(channel);
      channel = null;
    },
  };
}

// Decides whether the server is awake. Pure bookkeeping: no timers, no I/O
// except through the callbacks, so it can be tested with a fake clock.
//   busy()      work in progress (tasks, sign-ins)
//   sweep()     runs every check once
//   nextDueAt() ms of the next known due time in the future, or null
export function createSleeper({ busy, sweep, nextDueAt, signalsReady, ping = () => {}, idleAfterMs, sweepMs, fallbackMs, now = Date.now }) {
  let awakeUntil = now() + idleAfterMs;
  let asleep = false;
  let dueAt = null;
  let lastSweep = now();
  let lastPing = now();

  const isAwake = () => now() < awakeUntil || busy();
  async function plan() {
    try { dueAt = await nextDueAt(); } catch { dueAt = null; } // the sweeps still cover it
  }
  const check = () => { lastPing = now(); ping(); };
  return {
    isAwake,
    get asleep() { return asleep; },
    // Work planned for later was announced while asleep.
    async replan() { if (asleep && !isAwake()) await plan(); },
    // Work was seen or announced: stay awake for another idle period.
    touch() { awakeUntil = Math.max(awakeUntil, now() + idleAfterMs); },
    async tick() {
      if (busy()) awakeUntil = Math.max(awakeUntil, now() + idleAfterMs);
      if (isAwake()) {
        asleep = false; lastSweep = now();
        if (now() - lastPing >= sweepMs) check(); // hours of work must not hide a dead signal path
        return;
      }
      if (!asleep) { asleep = true; await plan(); return; }
      if (dueAt !== null && now() >= dueAt) {
        dueAt = null;
        awakeUntil = now() + idleAfterMs;
        await sweep();
        return;
      }
      if (now() - lastSweep < (signalsReady() ? sweepMs : fallbackMs)) return;
      lastSweep = now();
      await sweep();
      if (isAwake()) return; // the sweep found work
      await plan();
      check();
    },
  };
}
