// Shared helpers for the headmaster tools (map, market, world ...) and the staff sign-ins.
// The headmaster signs in with the Secret ID + Secret Key (same as admin.js); a player signs in with their soul key.
const crypto = require('crypto');
const { getStore } = require('@netlify/blobs');

const hash = (k) => crypto.createHash('sha256').update(String(k).trim().toUpperCase()).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'Mephisto').trim().toLowerCase();

const reply = (status, obj) => ({ statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });
const S = (v, n) => String(v == null ? '' : v).slice(0, n == null ? 4000 : n);
const N = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
const IMG = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+\/=]+$/;
// Animated GIFs cannot be re-compressed in the browser, so a GIF may be a bit larger than a normal picture (about 450 KB).
const GIF_MAX = 600000;
const imgOk = (s, cap) => typeof s === 'string' && IMG.test(s) && s.length < (s.slice(0, 14) === 'data:image/gif' ? Math.max(cap, GIF_MAX) : cap);
const ID = /^[a-zA-Z0-9-]{1,60}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Sign-ins ----
// Four staff accounts, each with its own Secret ID + Secret Key:
//   head       the headmaster (ADMIN_EMAIL / ADMIN_PASSWORD). Can do everything on the server.
//   private    "Gehenna's Undisclosed Files": characters, inbox, player registry.
//   chronicles "Gehenna's Chronicles": storyline, world, dice system, registry (players, NPCs, monsters).
//   mammon     "Mammon's Personal Account": marketplace and quest board.
// The three extra accounts can be changed with environment variables (PRIVATE_ID / PRIVATE_PASSWORD, CHRONICLES_ID / CHRONICLES_PASSWORD,
// MAMMON_ID / MAMMON_PASSWORD). Without them, the defaults below are used.
const STAFF = [
  { role: 'private', id: () => process.env.PRIVATE_ID || 'PrivateFiles', pass: () => process.env.PRIVATE_PASSWORD || '0000' },
  { role: 'chronicles', id: () => process.env.CHRONICLES_ID || 'PublicFiles', pass: () => process.env.CHRONICLES_PASSWORD || '0001' },
  { role: 'mammon', id: () => process.env.MAMMON_ID || 'Mammon', pass: () => process.env.MAMMON_PASSWORD || '0002' },
];
// Which sign-in these credentials are: 'head', 'private', 'chronicles', 'mammon', or '' for none.
function roleOf(b) {
  const em = String((b && b.email) || '').trim().toLowerCase(), pw = String((b && b.password) || '');
  if (!em && !pw) return '';
  let found = '';
  if (process.env.ADMIN_PASSWORD && same(em, ADMIN_EMAIL) && same(pw, process.env.ADMIN_PASSWORD)) found = 'head';
  STAFF.forEach((s) => { if (same(em, String(s.id()).trim().toLowerCase()) && same(pw, s.pass()) && !found) found = s.role; });
  return found;
}
// The headmaster only (the account that can do everything).
function isAdmin(b) { return roleOf(b) === 'head'; }

// Returns { admin: true, id: 'hm', role } for the headmaster, or for a staff account that the caller lists in `roles`;
// { admin: false, id: <character id> } for a player; or null. Inside a function, a listed staff account is treated like the headmaster,
// so each function must say exactly which staff accounts it accepts (and limit them further if needed).
async function who(b, roles) {
  if (b.email || b.password) {
    const r = roleOf(b);
    return r === 'head' || (r && Array.isArray(roles) && roles.includes(r)) ? { admin: true, id: 'hm', role: r } : null;
  }
  const key = String(b.key || '').trim();
  if (key.length < 10 || key.length > 40) return null;
  const id = await getStore('gehenna-keys').get(hash(key));
  return id ? { admin: false, id } : null;
}
async function needUser(b, roles) {
  const u = await who(b, roles);
  if (!u) { await sleep(900); return null; }
  return u;
}
// Whole-number karma from the free text field ("1,000", "-5"). Anything else counts as 0.
function karmaOf(c) { const m = /-?\d[\d,]*/.exec(String(c.karma || '')); return m ? parseInt(m[0].replace(/,/g, ''), 10) || 0 : 0; }

// Negative karma is debt. Moves it into the debt balance (karma becomes 0). Returns true if the character changed.
function settle(c) { const k = karmaOf(c); if (k >= 0) return false; c.debt = Math.min(1e9, (Number(c.debt) || 0) - k); c.karma = '0'; return true; }

function parseBody(event) {
  if (event.httpMethod === 'POST') return JSON.parse(event.body || '{}');
  return event.queryStringParameters || {};
}
function imageReply(dataUrl, maxAge) {
  const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) return reply(404, { error: 'No image' });
  return { statusCode: 200, isBase64Encoded: true, headers: { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=' + (maxAge || 86400) }, body: m[2] };
}

module.exports = { roleOf, settle, reply, S, N, IMG, imgOk, GIF_MAX, ID, sleep, isAdmin, who, needUser, karmaOf, parseBody, imageReply, hash };
