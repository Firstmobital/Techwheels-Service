// The life of one Siebel (Tata DMS) server session. Siebel allows one session per login, so a session that is left
// behind (window closed, server restarted, page reloaded) blocks that login for 15 to 20 minutes and shows a
// "Session Warning". These rules hold for every caller, whichever AI provider or script drives the browser:
//   - going to the Logoff address is a sign-out that is CHECKED, not only a page load;
//   - the start page is not loaded again while signed in (that would open a second session);
//   - a window is signed out before it is closed, and a session cut off by a crash is ended with its saved cookies.
const APP = /^\/siebel\/app\/[^/]+\/[^/]+/i;
export const WARNING = /session warning|initiated a siebel session|another (siebel )?session is (currently )?(active|open)/i;

function siebelUrl(url) {
  try { const u = new URL(String(url || "")); const m = APP.exec(u.pathname); return /^https?:$/.test(u.protocol) && m ? { u, app: `${u.origin}${m[0]}` } : null; } catch { return null; }
}
export const siebelApp = (url) => siebelUrl(url)?.app || "";
export const isLogoff = (url) => { const s = siebelUrl(url); return !!s && /[?&]SWECmd=Logoff\b/i.test(s.u.search); };
export const isStart = (url) => { const s = siebelUrl(url); return !!s && (!/[?&]SWECmd=/i.test(s.u.search) || /[?&]SWECmd=Start\b/i.test(s.u.search)); };
// A page only a signed-in user can have. Also used for profiles saved before the signed-in mark existed.
export const looksSignedIn = (url) => { const s = siebelUrl(url); return !!s && /[?&]SWECmd=(GotoView|InvokeMethod)/i.test(s.u.search); };

// What the page shows: "login" (sign-in form), "warning" (Session Warning), "app" (anything else of Siebel) or "other".
export async function pageState(page) {
  if (!page || page.isClosed()) return "other";
  const seen = await Promise.race([
    page.evaluate(() => ({
      text: String(document.body?.innerText || "").slice(0, 20_000),
      password: [...document.querySelectorAll("input[type=password]")].some((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }),
    })).catch(() => null),
    new Promise((r) => { setTimeout(() => r(null), 5000); }),
  ]);
  if (!seen) return "other";
  if (WARNING.test(seen.text)) return "warning";
  if (seen.password) return "login";
  return siebelApp(page.url()) ? "app" : "other";
}

async function waitState(page, want, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const st = await pageState(page);
    if (st === want || Date.now() >= end) return st;
    await new Promise((r) => { setTimeout(r, 400); });
  }
}

// Ends the session and proves it: after Logoff the start page is asked for with the same cookies. A live session would
// answer with the application or a Session Warning; only the sign-in form shows that the server ended it. The second
// try uses a new window, because a frozen page or a "leave this page?" question can hold the first one back.
// Both tries together stay under the 90 seconds the agent server waits for an answer.
export async function signOut(ctx, page, app, { timeoutMs = 15_000, waitMs = 6000 } = {}) {
  let last = "no answer";
  for (let i = 0; i < 2; i++) {
    const p = i === 0 && page && !page.isClosed() ? page : await ctx.newPage();
    try {
      await p.goto(`${app}?SWECmd=Logoff`, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      await waitState(p, "login", waitMs);
      await p.goto(`${app}?SWECmd=Start`, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      last = await waitState(p, "login", waitMs);
      if (last === "login") {
        for (const other of ctx.pages()) if (other !== p && !other.isClosed()) await other.close().catch(() => {});
        return { ok: true, page: p };
      }
    } catch (err) { last = String(err.message || err).split("\n")[0].slice(0, 160); }
  }
  return { ok: false, page: ctx.pages().filter((p) => !p.isClosed()).pop() || null, reason: last === "app" ? "the DMS still shows the application" : last === "warning" ? "the DMS shows a Session Warning" : last };
}
