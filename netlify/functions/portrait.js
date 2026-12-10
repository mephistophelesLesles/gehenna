// A soul changes their own picture. It is the picture on their sheet, in chat and on all of their map tokens.
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, imgOk, needUser, parseBody } = require('./lib/auth');
const { refreshPlayerTokens } = require('./lib/tokens');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'POST only' });
  let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
  try {
    connectLambda(event);
    const u = await needUser(b);
    if (!u || u.admin) return reply(401, { error: 'Sign in with your soul key first.' });
    const img = typeof b.image === 'string' ? b.image : '';
    if (img && !imgOk(img, 600000)) return reply(400, { error: 'That picture is not allowed or is too big. Try a smaller one.' });
    const cs = getStore('gehenna-characters'), c = await cs.get(u.id, { type: 'json' });
    if (!c) return reply(404, { error: 'Soul not found.' });
    c.image = img; c.updatedAt = new Date().toISOString();
    await cs.setJSON(u.id, c);
    await refreshPlayerTokens(u.id, img).catch(() => {}); // the picture is saved even if a map could not be updated
    const out = Object.assign({}, c); delete out.key;
    return reply(200, { char: out });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
