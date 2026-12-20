// Freedom Wall: one shared board that accepted players and the headmaster write on.
// Everyone (guests too) can read it. Players (soul key) and the headmaster can add text and still pictures,
// and can only change what they wrote themselves (the headmaster can also remove anything).
// When the headmaster closes a board, the browser draws the whole board as ONE picture, this function keeps that picture
// and deletes every piece that was on the board (so the wall never gets heavy). The headmaster can then open a new board,
// and anyone can flip back through the closed boards.
//
// Storage (store "gehenna-wall"):
//   meta              { boards: [{ id:'b1', n:1, open:true|false, closedAt }] }  (only the last board can be open)
//   i-<board>-<id>    one piece on the board (text or picture, without the picture data)
//   img-<id>          the picture data of a picture piece
//   snap-<board>      the single picture of a closed board
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, ID, who, parseBody, imageReply } = require('./lib/auth');

const FONTS = ['body', 'bodoni', 'pixel', 'vt', 'comic', 'hand', 'marker', 'type'];
const MAX_ITEMS = 150, MAX_OWN = 25, MAX_IMG = 260000, MAX_SNAP = 3500000;
const PIC = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/; // still pictures only (no GIF)
const HEX = /^#[0-9a-fA-F]{6}$/;
const F = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n * 100) / 100)) : d; };
const T = (v, n) => String(v == null ? '' : v).replace(/\r/g, '').slice(0, n);

async function getMeta(store) {
  let m = await store.get('meta', { type: 'json' });
  if (!m || !Array.isArray(m.boards) || !m.boards.length) { m = { boards: [{ id: 'b1', n: 1, open: true }] }; await store.setJSON('meta', m); }
  return m;
}
async function listItems(store, boardId) {
  const { blobs } = await store.list({ prefix: 'i-' + boardId + '-' });
  const all = await Promise.all(blobs.map((b) => store.get(b.key, { type: 'json' })));
  return all.filter(Boolean).sort((a, b) => (a.at || 0) - (b.at || 0));
}
const pubItem = (it, me) => ({
  id: it.id, t: it.t, x: it.x, y: it.y, w: it.w, ar: it.ar || 0, text: it.text || '', font: it.font || 'body', size: it.size || 36, color: it.color || '#f3efec',
  name: it.name || '', at: it.at || 0, own: me != null && it.owner === me,
  img: it.t === 'img' ? '/.netlify/functions/wall?img=' + it.id + '&v=' + (it.upd || it.at || 0) : '',
});
const pubBoard = (b) => ({ id: b.id, n: b.n, open: !!b.open, closedAt: b.closedAt || 0 });

// Optional sign-in: guests simply have none.
async function whoAmI(b) {
  if (!(b.key || b.email || b.password)) return null;
  try { return await who(b, []); } catch (e) { return null; }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') return reply(405, { error: 'POST or GET only' });
  let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
  try {
    connectLambda(event);
    const store = getStore('gehenna-wall');

    // ---- pictures ----
    if (event.httpMethod === 'GET' && b.img) {
      const r = ID.test(String(b.img)) && await store.get('img-' + b.img, { type: 'json' });
      return r && r.image ? imageReply(r.image, 86400) : reply(404, { error: 'No image' });
    }
    if (event.httpMethod === 'GET' && b.snap) {
      const r = ID.test(String(b.snap)) && await store.get('snap-' + b.snap, { type: 'json' });
      return r && r.image ? imageReply(r.image, 86400) : reply(404, { error: 'No image' });
    }

    const meta = await getMeta(store);
    const last = meta.boards[meta.boards.length - 1];
    const act = String(b.action || 'state');
    const u = await whoAmI(b);
    const me = u ? (u.admin ? 'hm' : u.id) : null;

    // ---- read (everyone) ----
    if (act === 'state') {
      const want = meta.boards.find((x) => x.id === String(b.board || '')) || last;
      const out = { boards: meta.boards.map(pubBoard), board: pubBoard(want), me: me, head: !!(u && u.admin), latest: last.id };
      if (want.open) out.items = (await listItems(store, want.id)).map((it) => pubItem(it, me));
      else out.snap = '/.netlify/functions/wall?snap=' + want.id + '&v=' + (want.closedAt || 0);
      return reply(200, out);
    }

    // ---- everything below needs a sign-in (a soul key or the headmaster) ----
    if (!u) { await new Promise((r) => setTimeout(r, 900)); return reply(401, { error: 'Only accepted players and the headmaster can write on the wall. Sign in first.' }); }

    if (act === 'add') {
      if (!last.open) return reply(400, { error: 'The board is closed. Wait for the headmaster to open a new one.' });
      const items = await listItems(store, last.id);
      if (items.length >= MAX_ITEMS) return reply(400, { error: 'The board is full.' });
      if (items.filter((i) => i.owner === me).length >= MAX_OWN) return reply(400, { error: 'You already have ' + MAX_OWN + ' things on this board. Remove one first.' });
      let name = 'Headmaster';
      if (!u.admin) { const c = await getStore('gehenna-characters').get(u.id, { type: 'json' }); name = (c && c.name) || 'A soul'; }
      const it = {
        id: crypto.randomUUID(), owner: me, name: T(name, 100), t: b.t === 'img' ? 'img' : 'text',
        x: F(b.x, 0, 95, 10 + Math.floor(Math.random() * 30)), y: F(b.y, 0, 95, 10 + Math.floor(Math.random() * 30)),
        at: Date.now(), upd: Date.now(),
      };
      if (it.t === 'text') {
        it.text = T(b.text, 300).trim(); if (!it.text) return reply(400, { error: 'Write something first.' });
        it.font = FONTS.includes(b.font) ? b.font : 'body'; it.size = F(b.size, 14, 120, 36); it.color = HEX.test(String(b.color || '')) ? b.color : '#f3efec'; it.w = F(b.w, 10, 95, 40);
      } else {
        const img = String(b.image || '');
        if (!PIC.test(img) || img.length > MAX_IMG) return reply(400, { error: 'That picture is not allowed or is too big. Use a still picture (JPEG, PNG or WebP).' });
        it.w = F(b.w, 8, 90, 30); it.ar = F(b.ar, 0.1, 5, 1);
        await store.setJSON('img-' + it.id, { image: img });
      }
      await store.setJSON('i-' + last.id + '-' + it.id, it);
      return reply(200, { item: pubItem(it, me) });
    }

    if (act === 'update' || act === 'delete') {
      if (!last.open) return reply(400, { error: 'The board is closed.' });
      const id = String(b.id || ''); if (!ID.test(id)) return reply(400, { error: 'Bad id' });
      const key = 'i-' + last.id + '-' + id, it = await store.get(key, { type: 'json' });
      if (!it) return reply(404, { error: 'That is already gone.' });
      if (act === 'delete') {
        if (it.owner !== me && !u.admin) return reply(403, { error: 'You can only remove your own.' });
        await store.delete(key); if (it.t === 'img') await store.delete('img-' + id);
        return reply(200, { ok: true });
      }
      if (it.owner !== me) return reply(403, { error: 'You can only change your own.' });
      if (b.x != null) it.x = F(b.x, 0, 95, it.x);
      if (b.y != null) it.y = F(b.y, 0, 95, it.y);
      if (b.w != null) it.w = F(b.w, it.t === 'img' ? 8 : 10, it.t === 'img' ? 90 : 95, it.w);
      if (it.t === 'text') {
        if (b.text != null) { const t = T(b.text, 300).trim(); if (!t) return reply(400, { error: 'The text cannot be empty. Remove it instead.' }); it.text = t; }
        if (b.font != null && FONTS.includes(b.font)) it.font = b.font;
        if (b.size != null) it.size = F(b.size, 14, 120, it.size);
        if (b.color != null && HEX.test(String(b.color))) it.color = b.color;
      }
      it.upd = Date.now();
      await store.setJSON(key, it);
      return reply(200, { item: pubItem(it, me) });
    }

    // ---- headmaster only ----
    if (act === 'close' || act === 'newboard') {
      if (!u.admin) return reply(403, { error: 'Only the headmaster can do that.' });
      if (act === 'close') {
        if (!last.open) return reply(400, { error: 'This board is already closed.' });
        const snap = String(b.snap || '');
        if (!PIC.test(snap) || snap.length > MAX_SNAP) return reply(400, { error: 'The board picture was missing or too big. Nothing was closed.' });
        await store.setJSON('snap-' + last.id, { image: snap });
        const { blobs } = await store.list({ prefix: 'i-' + last.id + '-' });
        await Promise.all(blobs.map(async (bl) => { const it = await store.get(bl.key, { type: 'json' }); await store.delete(bl.key); if (it && it.t === 'img') await store.delete('img-' + it.id); }));
        last.open = false; last.closedAt = Date.now();
        await store.setJSON('meta', meta);
        return reply(200, { ok: true });
      }
      if (last.open) return reply(400, { error: 'Close the current board first.' });
      if (meta.boards.length >= 500) return reply(400, { error: 'That is a lot of boards already.' });
      meta.boards.push({ id: 'b' + (last.n + 1), n: last.n + 1, open: true });
      await store.setJSON('meta', meta);
      return reply(200, { ok: true });
    }
    return reply(400, { error: 'Unknown action' });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
