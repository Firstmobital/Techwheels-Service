// Runs an agent CLI's own sign-in on this machine and relays it: the page
// link and device code it prints go to the person in the CRM, a code they
// paste back goes to the CLI's standard input, and completion is the CLI
// exiting (or, for Claude Code's setup token, the token appearing).
//
// The CLI runs under a pseudo-terminal (util-linux `script`) because several
// of them only print their sign-in prompt to a terminal.
import { spawn } from "node:child_process";
import { asksForCode, deviceCode, signInLinks, tail } from "./terminal.js";

export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const KEEP_BYTES = 64 * 1024;
const CODE_RE = /^[\x21-\x7e]{1,2048}$/;

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** The command line `script` runs: a wide terminal so links are not wrapped. */
export function ptyCommand(file, args) {
  return `stty cols 1000 rows 50 2>/dev/null; exec ${[file, ...args].map(shellQuote).join(" ")}`;
}

/**
 * Start a sign-in. Returns a handle:
 *   page()            → { url, userCode, needsCode } | null, once a link is printed
 *   enterCode(code)   → sends the pasted code (once)
 *   cancel(reason)    → stops the CLI
 *   done              → Promise<{ ok, output, error?, token? }>
 * `onPage` is called whenever the page details change.
 */
export function startSignIn({
  file, args = [], env, cwd, needsDeviceCode = false, tokenPattern = null,
  timeoutMs = SIGN_IN_TIMEOUT_MS, onPage = () => {}, spawnImpl = spawn, usePty = true,
  enterKey = "\n", completeWhen = null,
}) {
  const child = usePty
    ? spawnImpl("script", ["-q", "-e", "-f", "-c", ptyCommand(file, args), "/dev/null"], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true })
    : spawnImpl(file, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  let output = "";
  let current = null;
  let codeSent = null;
  let token = null;
  let finished = false;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  const timers = [];

  const kill = () => {
    try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* gone */ } }
    timers.push(setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } }, 3000));
  };
  const finish = (result) => {
    if (finished) return;
    finished = true;
    timers.forEach(clearTimeout);
    resolveDone({ ...result, output });
  };

  const look = () => {
    const links = signInLinks(output);
    if (tokenPattern) {
      const all = [...output.matchAll(new RegExp(tokenPattern.source, "g"))];
      if (all.length) {
        token = all[all.length - 1][0];
        // The token is printed once the sign-in is complete; give the CLI a moment to exit.
        timers.push(setTimeout(() => { finish({ ok: true, token }); kill(); }, 5000));
      }
    }
    if (!links.length) return;
    const userCode = deviceCode(output);
    if (needsDeviceCode && !userCode) return;
    const next = { url: links[0], userCode, needsCode: asksForCode(output) };
    if (!current || next.url !== current.url || next.userCode !== current.userCode || next.needsCode !== current.needsCode) {
      current = next;
      try { onPage(current); } catch { /* the caller's problem */ }
    }
  };

  const take = (chunk) => {
    output = (output + chunk.toString("utf8")).slice(-KEEP_BYTES);
    look();
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  child.on("error", (err) => finish({ ok: false, error: err.code === "ENOENT" ? `${file} is not installed on this machine` : String(err.message).slice(0, 300) }));
  child.on("close", (code) => {
    if (token) return finish({ ok: true, token });
    if (code === 0) return finish({ ok: true });
    finish({ ok: false, error: tail(output, 6, [codeSent]) || `${file} exited with code ${code}` });
  });
  const limit = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60000)} minutes` : `${Math.round(timeoutMs / 1000)} seconds`;
  timers.push(setTimeout(() => { finish({ ok: false, error: `The sign-in was not finished within ${limit}. Start it again.` }); kill(); }, timeoutMs));
  // CLIs that stay open after signing in (Gemini CLI): done once the sign-in is saved.
  if (completeWhen) {
    const poll = setInterval(() => {
      let ready = false;
      try { ready = completeWhen(); } catch { /* not yet */ }
      if (ready) { clearInterval(poll); timers.push(setTimeout(() => { finish({ ok: true }); kill(); }, 1500)); }
    }, 1000);
    timers.push(poll);
  }

  return {
    pid: child.pid,
    page: () => current,
    enterCode(code) {
      const c = String(code ?? "").trim();
      if (codeSent) throw new Error("A code was already sent for this sign-in");
      if (!CODE_RE.test(c)) throw new Error("That code has characters a sign-in code never has");
      codeSent = c;
      child.stdin.write(c);
      // Typed in one burst then Enter: a terminal UI would read Enter inside a paste as text.
      timers.push(setTimeout(() => { try { child.stdin.write(enterKey); } catch { /* closed */ } }, 300));
    },
    cancel(reason = "cancelled") {
      finish({ ok: false, error: reason, cancelled: true });
      kill();
    },
    done,
  };
}
