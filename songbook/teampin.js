// Team code and personal PINs on the phones (web songbooks and the Android Song Book app).
//  - team code (12 digits): opens Lead live, Add, Correct. team.json in the library = the song team's inbox key, the Lead live
//    signing key and the list of people, locked with the team code
//  - personal PIN (4 digits): says who adds a song; the desk checks it on every song that arrives
// Same formats as electron/library.js (normalizeCode, makeTeamFile).
const b64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/** "4827 1930 5561" / "4827-1930-5561" → "482719305561"; anything that is not exactly 12 digits stays as typed. */
export function normalizeCode(password) { const s = String(password).normalize("NFC").trim(); const d = s.replace(/[\s\-.]/g, ""); return /^\d{12}$/.test(d) ? d : s; }
/** Show digits in groups of four while typing. */
export const groups4 = (v) => String(v).replace(/\D/g, "").slice(0, 12).replace(/(\d{4})(?=\d)/g, "$1 ");

/** team.json (text) + PIN → { key, inbox }. Throws "Wrong PIN". */
export async function openTeamFile(json, pin) {
  const t = typeof json === "string" ? JSON.parse(json) : json;
  const [, N, r, p] = (t.kdf || "scrypt-32768-8-1").split("-").map(Number);
  const pw = new TextEncoder().encode(String(pin).replace(/\s/g, ""));
  const raw = new Uint8Array(await window.scrypt.scrypt(pw, b64(t.salt), N, r, p, 32));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  let plain; try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(t.iv) }, key, b64(t.ct)); } catch { throw new Error("Wrong PIN"); }
  return JSON.parse(new TextDecoder().decode(plain));
}

const hexOf = async (t) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, "0")).join("");
// keep what the team file holds: inbox key, Lead live signing key, the list of people (name + PIN check)
async function keep(kv, o, code) {
  await kv.set("team-key", o.key); await kv.set("team-pin", code); await kv.set("team-sign", o.sign || null); await kv.set("team-people", o.people || []);
  if (o.inbox) { try { localStorage.setItem("sbt-inbox", o.inbox); } catch { } }
  const me = await kv.get("team-person");                     // a person taken off the list must type a PIN again (and will not find one)
  if (me && !(o.people || []).some(p => p.id === me.id && p.h === me.h)) await kv.set("team-person", null);
}

/**
 * Unlock the team features with the 12-digit team code. kv = the songbook's key/value store.
 * Returns { ok } or { ok:false, error }. Works offline: the code is checked against the library already on the phone.
 */
export async function unlockTeam(kv, code) {
  const pack = await kv.get("team-pack");
  if (!pack) return { ok: false, error: "The team code is not set up yet. Open the songbook once with internet so it gets the newest library, or ask the media desk." };
  const d = String(code).replace(/[\s\-.]/g, ""); if (!/^\d{12}$/.test(d)) return { ok: false, error: "The team code is 12 digits." };
  try { await keep(kv, await openTeamFile(pack, d), d); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message === "Wrong PIN" ? "That code is not right." : "The code could not be checked: " + e.message }; }
}

/** Personal 4-digit PIN → { ok, person } (checked against the team list from the desk; works offline). */
export async function whoIs(kv, pin) {
  const d = String(pin).replace(/\s/g, ""); if (!/^\d{4}$/.test(d)) return { ok: false, error: "Your PIN is 4 digits." };
  for (const p of (await kv.get("team-people")) || []) if (await hexOf(`${p.id}:${d}`) === p.h) { const me = { id: p.id, name: p.name, h: p.h, pin: d }; await kv.set("team-person", me); return { ok: true, person: me }; }
  return { ok: false, error: "That PIN is not on the team list. Ask the media desk for yours." };
}
/** What the desk checks on every song that arrives: made from my PIN and this song's inbox id. */
export const senderAuth = (me, itemId) => hexOf(`${me.id}:${me.pin}:${itemId}`);

// ---- Lead live: sign what this phone sends; check what arrives ----
export async function signText(privJwk, text) {
  const key = await crypto.subtle.importKey("jwk", privJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(text)));
  let bin = ""; for (const b of sig) bin += String.fromCharCode(b); return btoa(bin);
}
export async function verifyText(pubJwk, text, sigB64) {
  try { const key = await crypto.subtle.importKey("jwk", pubJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(atob(sigB64), c => c.charCodeAt(0)), new TextEncoder().encode(text)); } catch { return false; }
}

/**
 * A new library arrived: keep the team key in step. Same code → new key and list taken silently.
 * Code changed or switched off at the desk → this phone's team features are removed. Returns "kept" | "changed" | "none".
 */
export async function teamPackArrived(kv, text) {
  const code = await kv.get("team-pin");
  if (text) await kv.set("team-pack", text); else await kv.set("team-pack", "");
  if (!code) return "none";                                  // this phone never used the team code (or pasted a key by hand)
  if (text) { try { await keep(kv, await openTeamFile(text, code), code); return "kept"; } catch { } }
  for (const k of ["team-key", "team-pin", "team-sign", "team-people", "team-person"]) await kv.set(k, k === "team-people" ? [] : "");
  return "changed";
}
