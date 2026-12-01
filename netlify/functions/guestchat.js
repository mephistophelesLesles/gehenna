// Guest chat: people who cannot log in can read and write in the OOC room, and only the OOC room.
// Their messages live in the same room the players see (m/ooc/...), marked as guests. No pictures, short messages, rate limited.
// The headmaster can close it (chat.js "guestset") and delete any message (chat.js "delmsg").
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, S, ID, parseBody } = require('./lib/auth');
const { ymOf, pad, jget, monthlyCleanup } = require('./lib/chatlib');

const first = (n) => String(n || '').trim().split(/\s+/)[0].slice(0, 30) || '?';
const display = (n) => String(n || '').trim().slice(0, 30) || 'Headmaster';

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') return reply(405, { error: 'POST or GET only' });
  let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
  try {
    connectLambda(event);
    const store = getStore('gehenna-chat'), cstore = getStore('gehenna-characters');
    const sw = await jget(store, 'guest');
    if (sw && sw.on === false) return b.action === 'send' ? reply(403, { error: 'The guest chat is closed right now.' }) : reply(200, { on: false, msgs: [], deleted: [] });
    const gid = /^[a-f0-9]{12}$/.test(String(b.gid || '')) ? String(b.gid) : '';

    if (b.action === 'send') {
      if (!gid) return reply(400, { error: 'Reload the page and try again.' });
      const text = S(b.text, 300).replace(/\n{3,}/g, '\n\n').trim();
      const nick = S(b.nick, 24).replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'Guest';
      if (!text) return reply(400, { error: 'Write something first.' });
      // At most one message per 1.5 seconds and 8 per minute from one connection.
      const h = event.headers || {}, ip = h['x-nf-client-connection-ip'] || h['client-ip'] || h['x-forwarded-for'] || 'unknown';
      const who = crypto.createHash('sha1').update(String(ip)).digest('hex').slice(0, 16), now = Date.now();
      const rl = (await jget(store, 'rl')) || {};
      Object.keys(rl).forEach((k) => { rl[k] = rl[k].filter((t) => now - t < 60000); if (!rl[k].length) delete rl[k]; });
      const t = rl[who] || [];
      if (t.length >= 8 || (t.length && now - t[t.length - 1] < 1500)) return reply(429, { error: 'Slow down a little.' });
      rl[who] = t.concat(now);
      const ym = ymOf(), id = crypto.randomBytes(8).toString('hex'), k = 'm/ooc/' + ym + '/' + pad(now) + '-' + id;
      await Promise.all([monthlyCleanup(store), store.setJSON('rl', rl), store.setJSON(k, { from: 'g:' + gid, nick, text, img: '', ts: now })]);
      return reply(200, { ok: true, k });
    }

    // Reading: the last 60 messages, or only the new ones after a key.
    // A refresh only lists this month's messages (and the month of the last one the page has), not the whole room.
    let keys;
    if (b.after && String(b.after).startsWith('m/ooc/')) {
      const months = [...new Set([String(b.after).split('/')[2], ymOf()])];
      keys = (await Promise.all(months.map((m) => store.list({ prefix: 'm/ooc/' + m + '/' })))).flatMap((r) => r.blobs.map((x) => x.key)).sort().filter((k) => k > String(b.after));
    } else keys = (await store.list({ prefix: 'm/ooc/' })).blobs.map((x) => x.key).sort().slice(-60);
    const raw = (await Promise.all(keys.map((k) => store.get(k, { type: 'json' }).then((m) => m && Object.assign(m, { k })).catch(() => null)))).filter(Boolean);
    const prof = raw.some((m) => m.from === 'hm') ? await jget(store, 'hm-profile') : null, names = {};
    for (const id of [...new Set(raw.map((m) => m.from).filter((f) => ID.test(String(f))))]) { const c = await jget(cstore, id); names[id] = c && c.name ? first(c.name) : '?'; }
    const msgs = raw.map((m) => {
      const from = String(m.from || '');
      const isG = from.indexOf('g:') === 0;
      return { k: m.k, ts: m.ts, from, img: m.img || '', text: m.text || '', name: from === 'hm' ? display(prof && prof.name) : isG ? S(m.nick, 24) || 'Guest' : names[from] || '?', tag: from === 'hm' ? 'Headmaster' : isG ? 'Guest' : '', mine: isG && gid !== '' && from === 'g:' + gid };
    }).filter((m) => m.text || m.img);
    const deleted = b.after ? ((await jget(store, 'del/ooc')) || []) : [];
    return reply(200, { on: true, msgs, deleted });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
