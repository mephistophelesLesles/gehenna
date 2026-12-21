// Player login: a key opens that player's saved character (read-only).
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const { settle } = require('./lib/auth');
const hash = k => crypto.createHash('sha256').update(String(k).trim().toUpperCase()).digest('hex');
const reply = (status, obj) => ({ statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'POST only' });
  let b; try { b = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Bad request' }); }
  const key = String(b.key || '').trim();
  try {
    connectLambda(event);
    const id = key.length >= 10 && key.length <= 40 ? await getStore('gehenna-keys').get(hash(key)) : null;
    const c = id && await getStore('gehenna-characters').get(id, { type: 'json' });
    if (!c) { await new Promise(r => setTimeout(r, 900)); return reply(401, { error: 'That key does not open anything.' }); }
    if (settle(c)) await getStore('gehenna-characters').setJSON(c.id, c);
    if (b.action === 'changekey') {
      // The soul picks their own login ID: 10-40 characters, at least one letter and one number (letters, numbers, - and _). The headmaster still sees it in the Undisclosed Files.
      const nk = String(b.newKey || '').trim();
      if (!/^[A-Za-z0-9_-]{10,40}$/.test(nk) || !/[A-Za-z]/.test(nk) || !/\d/.test(nk)) return reply(400, { error: 'Your ID needs 10 to 40 characters, with at least one letter and one number. Only letters, numbers, - and _ are allowed.' });
      const keys = getStore('gehenna-keys'), oh = hash(key), nh = hash(nk);
      if (nh === oh) return reply(400, { error: 'That is already your ID.' });
      const owner = await keys.get(nh);
      if (owner && owner !== c.id) { await new Promise(r => setTimeout(r, 900)); return reply(409, { error: 'That ID is taken. Try another one.' }); }
      c.key = nk; await getStore('gehenna-characters').setJSON(c.id, c);
      await keys.set(nh, c.id); await keys.delete(oh);
      return reply(200, { ok: true, key: nk });
    }
    delete c.key;
    return reply(200, { char: c });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
