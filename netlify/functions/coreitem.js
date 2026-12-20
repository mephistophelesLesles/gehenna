// The picture of a soul's core item (the item written on their character sheet).
// A soul can set or remove their OWN core item picture. The headmaster and Mammon's account can set any soul's.
// Pictures live in their own store so the character record stays small.
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, ID, imgOk, needUser, parseBody, imageReply, roleOf, sleep } = require('./lib/auth');

const url = (id, at) => '/.netlify/functions/coreitem?img=' + id + '&v=' + (at || 0);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') return reply(405, { error: 'POST or GET only' });
  let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
  try {
    connectLambda(event);
    const imgs = getStore('gehenna-coreimg');
    if (event.httpMethod === 'GET') {
      const id = String(b.img || '');
      const r = ID.test(id) && await imgs.get(id, { type: 'json' });
      return r && r.image ? imageReply(r.image, 86400) : reply(404, { error: 'No image' });
    }
    const chars = getStore('gehenna-characters');
    const staff = !!(b.email || b.password);
    if (staff) {
      const role = roleOf(b);
      if (!role) { await sleep(900); return reply(401, { error: 'Wrong Secret ID or Secret Key.' }); }
      if (role !== 'head' && role !== 'mammon') return reply(403, { error: 'This account cannot do that.' });
    }

    if (b.action === 'list') {
      if (!staff) return reply(403, { error: 'This account cannot do that.' });
      const { blobs } = await chars.list();
      const all = await Promise.all(blobs.map((x) => chars.get(x.key, { type: 'json' })));
      const souls = await Promise.all(all.filter(Boolean).map(async (c) => {
        const ci = await imgs.get(c.id, { type: 'json' });
        return { id: c.id, name: c.name || 'Unnamed', item: c.itemName || '', desc: c.itemDesc || '', image: ci && ci.image ? url(c.id, ci.at) : '' };
      }));
      souls.sort((x, y) => x.name.localeCompare(y.name));
      return reply(200, { souls });
    }

    if (b.action === 'set') {
      let id;
      if (staff) id = String(b.id || ''); // staff name the soul
      else { const u = await needUser(b); if (!u || u.admin) return reply(401, { error: 'Sign in with your soul key first.' }); id = u.id; }
      if (!ID.test(id)) return reply(400, { error: 'Bad id' });
      const c = await chars.get(id, { type: 'json' });
      if (!c) return reply(404, { error: 'Soul not found.' });
      const img = typeof b.image === 'string' ? b.image : '';
      if (!img) { await imgs.delete(id); return reply(200, { image: '' }); }
      if (!imgOk(img, 250000)) return reply(400, { error: 'That picture is not allowed or is too big. Try a smaller one.' });
      const at = Date.now();
      await imgs.setJSON(id, { image: img, at });
      return reply(200, { image: url(id, at) });
    }
    return reply(400, { error: 'Unknown action' });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
