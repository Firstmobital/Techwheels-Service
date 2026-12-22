// Sealed provider logins: a credential typed in the CRM is encrypted in the
// browser to the public key of the one machine that will use it, so the
// database only ever holds ciphertext that machine alone can open.
//
//   ECDH P-256 (ephemeral sender key) → HKDF-SHA256 → AES-256-GCM
//   info  = "techwheels ai-os provider login v1"
//   salt  = sender public key (raw) || host public key (raw)
//   aad   = "techwheels-ai-os-login-v1\n<host id>\n<account id>"
//
// WebCrypto only, so the same code runs in the browser, Node 20+ and Deno.

export const SEAL_ALG = "ECDH-P256-HKDF-SHA256-A256GCM";
const INFO = "techwheels ai-os provider login v1";
const MAX_PLAINTEXT = 16 * 1024;

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("This browser cannot encrypt credentials (WebCrypto is unavailable)");
  return s;
};
const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(s) {
  const bin = atob(String(s));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function sealAad(hostId, accountId) {
  return enc.encode(`techwheels-ai-os-login-v1\n${hostId}\n${accountId}`);
}

const ECDH = { name: "ECDH", namedCurve: "P-256" };

function publicJwk(jwk) {
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
    throw new Error("The machine's public key is not a P-256 key");
  }
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true };
}

/** A new host key pair, as JWKs. The private one never leaves the machine (or Vault, for the serverless runner). */
export async function generateHostKey() {
  const pair = await subtle().generateKey(ECDH, true, ["deriveBits"]);
  const [pub, priv] = await Promise.all([subtle().exportKey("jwk", pair.publicKey), subtle().exportKey("jwk", pair.privateKey)]);
  return { publicKey: publicJwk(pub), privateKey: { kty: "EC", crv: "P-256", x: priv.x, y: priv.y, d: priv.d } };
}

/** Short id of a public key (first 16 hex of SHA-256 of the raw point), shown so people can compare. */
export async function keyId(jwk) {
  const key = await subtle().importKey("jwk", publicJwk(jwk), ECDH, true, []);
  const raw = new Uint8Array(await subtle().exportKey("raw", key));
  const hash = new Uint8Array(await subtle().digest("SHA-256", raw));
  return Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function aesKey(shared, salt) {
  const ikm = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(INFO) }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

/** Encrypt `payload` (a JSON-able object) to the host's public key. Returns the envelope to store. */
export async function seal(hostPublicJwk, payload, { hostId, accountId }) {
  const text = JSON.stringify(payload);
  if (enc.encode(text).length > MAX_PLAINTEXT) throw new Error("That credential is too long");
  const hostKey = await subtle().importKey("jwk", publicJwk(hostPublicJwk), ECDH, true, []);
  const eph = await subtle().generateKey(ECDH, true, ["deriveBits"]);
  const shared = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: hostKey }, eph.privateKey, 256));
  const ephRaw = new Uint8Array(await subtle().exportKey("raw", eph.publicKey));
  const hostRaw = new Uint8Array(await subtle().exportKey("raw", hostKey));
  const key = await aesKey(shared, concat(ephRaw, hostRaw));
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: sealAad(hostId, accountId) }, key, enc.encode(text)));
  return { v: 1, alg: SEAL_ALG, key_id: await keyId(hostPublicJwk), ephemeral_key: toB64(ephRaw), nonce: toB64(nonce), ciphertext: toB64(ct) };
}

/** Shape check only (what the database also enforces). */
export function isEnvelope(e) {
  return Boolean(e && e.v === 1 && e.alg === SEAL_ALG && /^[0-9a-f]{16}$/.test(e.key_id || "")
    && typeof e.ephemeral_key === "string" && typeof e.nonce === "string" && typeof e.ciphertext === "string"
    && e.ciphertext.length <= 24000);
}

/** Decrypt an envelope with the host's private key. Throws if it was sealed for another machine or account. */
export async function open(hostPrivateJwk, envelope, { hostId, accountId }) {
  if (!isEnvelope(envelope)) throw new Error("Not a sealed login");
  const pub = publicJwk(hostPrivateJwk);
  if (envelope.key_id !== await keyId(pub)) throw new Error("This login was sealed for a different machine key");
  const priv = await subtle().importKey("jwk", { kty: "EC", crv: "P-256", x: hostPrivateJwk.x, y: hostPrivateJwk.y, d: hostPrivateJwk.d, ext: true }, ECDH, false, ["deriveBits"]);
  const ephRaw = fromB64(envelope.ephemeral_key);
  const eph = await subtle().importKey("raw", ephRaw, ECDH, true, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: eph }, priv, 256));
  const hostKey = await subtle().importKey("jwk", pub, ECDH, true, []);
  const hostRaw = new Uint8Array(await subtle().exportKey("raw", hostKey));
  const key = await aesKey(shared, concat(ephRaw, hostRaw));
  const pt = await subtle().decrypt({ name: "AES-GCM", iv: fromB64(envelope.nonce), additionalData: sealAad(hostId, accountId) }, key, fromB64(envelope.ciphertext));
  return JSON.parse(dec.decode(pt));
}
