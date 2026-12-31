/** Workshop login credential shared by job-card and estimate employees on the same DMS. */
export function dmsLoginCredential(agent) {
  const b = agent?.access?.browser;
  if (!b) return null;
  if (b.login?.credential) return b.login.credential;
  const creds = b.credentials;
  return Array.isArray(creds) && creds.length ? creds[0] : null;
}

/** One Chromium profile per DMS login — Siebel allows one server session per user, not per agent id. */
export function browserSessionId(agent) {
  const cred = dmsLoginCredential(agent);
  if (!cred) return agent.id;
  const slug = cred.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return slug || agent.id;
}