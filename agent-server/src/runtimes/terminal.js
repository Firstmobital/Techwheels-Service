// Reading what an agent CLI prints while it signs in: terminal control codes
// removed, then the sign-in page link, a device code, and whether the CLI is
// waiting for a code to be pasted back.

/* eslint-disable no-control-regex -- terminal control codes are what these match */
const OSC_LINK = /\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g; // OSC 8 hyperlink: keep the target
const OSC_OTHER = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CURSOR_RIGHT = /\x1b\[(\d*)C/g;
const CURSOR_COL = /\x1b\[\d*G/g;
const CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const OTHER_ESC = /\x1b[@-Z\\-_]/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
/* eslint-enable no-control-regex */

/** Terminal output as plain text, one line per printed line. */
export function plainText(raw) {
  return String(raw ?? "")
    .replace(OSC_LINK, (_, target) => (target ? ` ${target} ` : ""))
    .replace(OSC_OTHER, "")
    .replace(CURSOR_RIGHT, (_, n) => " ".repeat(Math.min(Number(n) || 1, 4)))
    .replace(CURSOR_COL, " ")
    .replace(CSI, "")
    .replace(OTHER_ESC, "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL, "");
}

export function lines(raw) {
  return plainText(raw).split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
}

const URL_RE = /https:\/\/[^\s"'<>`)\]]+/g;
const LOOPBACK = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i;

function callsBackLocally(url) {
  try {
    const u = new URL(url);
    if (LOOPBACK.test(url)) return true;
    const back = u.searchParams.get("redirect_uri");
    return Boolean(back && LOOPBACK.test(back));
  } catch { return true; }
}

/** Sign-in page links in the text, in order, without ones that call back to this machine. */
export function signInLinks(text) {
  const out = [];
  for (const m of plainText(text).matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:]+$/, "");
    if (!callsBackLocally(url) && !out.includes(url)) out.push(url);
  }
  return out;
}

// A standalone code like ABCD-1234: never part of a longer hyphenated id
// (a UUID in a path) or of a path or link.
const DEVICE_CODE = /(?<![A-Za-z0-9/._-])[A-Z0-9]{4,}-[A-Z0-9]{4,}(?![A-Za-z0-9/._-])/;

/** A device code shown for the person to type on the provider's page (never one inside a link). */
export function deviceCode(text) {
  const ls = lines(text);
  const outside = (l) => l.replace(URL_RE, " ");
  const withoutLink = ls.filter((l) => !/https:\/\//.test(l));
  for (const l of [...withoutLink, ...ls]) {
    const m = outside(l).match(DEVICE_CODE);
    if (m) return m[0];
  }
  return null;
}

const ASKS_FOR_CODE = /paste (the )?(authentication |authorization |auth |verification )?code|enter (the )?(authorization|authentication|auth) code|authorization code:/i;

/** Whether the CLI waits for a code from the provider's page to be pasted back. */
export function asksForCode(text) {
  if (ASKS_FOR_CODE.test(plainText(text))) return true;
  return signInLinks(text).some((u) => { try { return new URL(u).searchParams.get("code") === "true"; } catch { return false; } });
}

/** The last few meaningful lines, for an error message, with codes and secrets masked. */
export function tail(text, n = 6, mask = []) {
  let out = lines(text).slice(-n).join("\n");
  for (const m of mask.filter(Boolean)) out = out.split(m).join("[code]");
  return out
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, "sk-ant-…")
    .replace(/\b(gh[opsu]_|github_pat_)[A-Za-z0-9_]{8,}/g, "$1…")
    .replace(/\b(sk-|key_|crsr_)[A-Za-z0-9_-]{12,}/g, "$1…")
    .replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[token]")
    .slice(0, 600);
}
