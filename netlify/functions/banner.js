// A soul's own banner: the top card of their sheet. Picture, font, colour, text size and where the text sits.
// GET ?img=<id>  -> the banner picture.   POST {key, banner, image, removeImage, reset} -> saves it (players only).
// The picture lives in its own store so it never bloats the character list the headmaster loads.
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, ID, imgOk, imageReply, needUser, parseBody } = require('./lib/auth');
const FONTS = ['', 'bodoni', 'cinzel', 'mincho', 'grotesk', 'plex', 'typewriter', 'marker', 'caveat', 'comic', 'vt', 'pixel'];
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

exports.handler = async (event) => {
  try {
    connectLambda(event);
    const bs = getStore('gehenna-banners');
    if (event.httpMethod === 'GET') {
      const id = String((event.queryStringParameters || {}).img || '');
      if (!ID.test(id)) return reply(404, { error: 'No image' });
      const data = await bs.get(id);
      return data ? imageReply(data, 86400) : reply(404, { error: 'No image' });
    }
    if (event.httpMethod !== 'POST') return reply(405, { error: 'GET or POST only' });
    let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
    const u = await needUser(b);
    if (!u || u.admin) return reply(401, { error: 'Sign in with your soul key first.' });
    const cs = getStore('gehenna-characters'), c = await cs.get(u.id, { type: 'json' });
    if (!c) return reply(404, { error: 'Soul not found.' });

    if (b.reset === true) { delete c.banner; await bs.delete(u.id).catch(() => {}); }
    else {
      const inc = b.banner && typeof b.banner === 'object' ? b.banner : {};
      let has = !!(c.banner && c.banner.img);
      if (typeof b.image === 'string' && b.image) {
        if (!imgOk(b.image, 600000)) return reply(400, { error: 'That picture is not allowed or is too big. Try a smaller one.' });
        await bs.set(u.id, b.image); has = true;
      } else if (b.removeImage === true) { await bs.delete(u.id).catch(() => {}); has = false; }
      c.banner = {
        font: FONTS.includes(inc.font) ? inc.font : '',
        color: /^#[0-9a-f]{6}$/i.test(String(inc.color || '')) ? String(inc.color) : '',
        size: num(inc.size, 0.5, 1.6, 1), x: Math.round(num(inc.x, 0, 100, 0)), y: Math.round(num(inc.y, 0, 100, 100)),
        h: num(inc.h, 10, 28, 14), dim: Math.round(num(inc.dim, 0, 85, 35)), sun: inc.sun !== false,
        img: has ? '/.netlify/functions/banner?img=' + u.id + '&v=' + Date.now() : '',
      };
    }
    await cs.setJSON(u.id, c);
    const out = Object.assign({}, c); delete out.key;
    return reply(200, { char: out });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
