// Dice System: categories (tabs) and the pictures (pages) inside each one.
// Everyone can read them; only the headmaster edits.
// Storage: one blob "cats" holds the order of categories and pages, and every picture is its own blob "p-<id>".
const { getStore, connectLambda } = require('@netlify/blobs');
const crypto = require('crypto');
const { reply, ID, S, imgOk, roleOf, sleep, parseBody, imageReply } = require('./lib/auth');

const MAX_CATS = 14, MAX_PAGES = 40, IMG_CAP = 1200000;

const getCats = async (store) => {
  const c = await store.get('cats', { type: 'json' });
  return Array.isArray(c) ? c : [];
};
const pub = (cats) => cats.map((c) => ({
  id: c.id, name: c.name,
  pages: (c.pages || []).map((p) => ({ id: p.id, image: '/.netlify/functions/dice?img=' + p.id + '&v=' + (p.v || 0) })),
}));
const out = (cats, extra) => [200, Object.assign({ cats: pub(cats) }, extra || {})];
const dirOf = (v) => (Number(v) < 0 ? -1 : 1);
function swap(arr, i, dir) {
  const j = i + dir;
  if (i < 0 || j < 0 || j >= arr.length) return;
  const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
}

async function adminAction(b, store) {
  const cats = await getCats(store);
  const find = (id) => cats.find((c) => c.id === String(id || ''));

  if (b.action === 'dlist') return out(cats);

  if (b.action === 'dcatsave') {
    const name = S(b.name, 40).trim() || 'Untitled';
    const c = b.id ? find(b.id) : null;
    if (b.id && !c) return [404, { error: 'That category no longer exists.' }];
    if (c) { c.name = name; await store.setJSON('cats', cats); return out(cats); }
    if (cats.length >= MAX_CATS) return [400, { error: 'That is the most categories there can be (' + MAX_CATS + ').' }];
    const n = { id: crypto.randomUUID(), name, pages: [] };
    cats.push(n); await store.setJSON('cats', cats);
    return out(cats, { id: n.id });
  }

  if (b.action === 'dcatmove') {
    const i = cats.findIndex((c) => c.id === String(b.id || ''));
    if (i < 0) return [404, { error: 'That category no longer exists.' }];
    swap(cats, i, dirOf(b.dir)); await store.setJSON('cats', cats);
    return out(cats);
  }

  if (b.action === 'dcatdelete') {
    const i = cats.findIndex((c) => c.id === String(b.id || ''));
    if (i < 0) return out(cats);
    const [gone] = cats.splice(i, 1);
    await store.setJSON('cats', cats);
    await Promise.all((gone.pages || []).map((p) => store.delete('p-' + p.id)));
    return out(cats);
  }

  if (b.action === 'dpageadd') {
    const c = find(b.catId);
    if (!c) return [404, { error: 'That category no longer exists.' }];
    if ((c.pages || []).length >= MAX_PAGES) return [400, { error: 'A category can hold ' + MAX_PAGES + ' pages at most.' }];
    if (!imgOk(b.image, IMG_CAP)) return [400, { error: 'That picture is not usable or is too big. Try a smaller one.' }];
    const p = { id: crypto.randomUUID(), v: Date.now() };
    await store.setJSON('p-' + p.id, { image: b.image });
    c.pages = c.pages || []; c.pages.push(p);
    await store.setJSON('cats', cats);
    return out(cats);
  }

  if (b.action === 'dpagereplace') {
    const c = find(b.catId), p = c && (c.pages || []).find((x) => x.id === String(b.pageId || ''));
    if (!p) return [404, { error: 'That page no longer exists.' }];
    if (!imgOk(b.image, IMG_CAP)) return [400, { error: 'That picture is not usable or is too big. Try a smaller one.' }];
    await store.setJSON('p-' + p.id, { image: b.image });
    p.v = Date.now(); await store.setJSON('cats', cats);
    return out(cats);
  }

  if (b.action === 'dpagemove') {
    const c = find(b.catId);
    if (!c) return [404, { error: 'That category no longer exists.' }];
    const i = (c.pages || []).findIndex((x) => x.id === String(b.pageId || ''));
    if (i < 0) return [404, { error: 'That page no longer exists.' }];
    swap(c.pages, i, dirOf(b.dir)); await store.setJSON('cats', cats);
    return out(cats);
  }

  if (b.action === 'dpagedelete') {
    const c = find(b.catId);
    if (!c) return out(cats);
    const i = (c.pages || []).findIndex((x) => x.id === String(b.pageId || ''));
    if (i < 0) return out(cats);
    const [gone] = c.pages.splice(i, 1);
    await store.setJSON('cats', cats); await store.delete('p-' + gone.id);
    return out(cats);
  }
  return null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') return reply(405, { error: 'POST or GET only' });
  let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
  try {
    connectLambda(event);
    const store = getStore('gehenna-dice');
    if (event.httpMethod === 'GET' && b.img) {
      const e = ID.test(String(b.img)) && await store.get('p-' + String(b.img), { type: 'json' });
      return e && e.image ? imageReply(e.image, 86400) : reply(404, { error: 'No image' });
    }
    if (b.action && String(b.action).startsWith('d')) {
      const role = roleOf(b); // the headmaster and Gehenna's Chronicles
      if (!role) { await sleep(900); return reply(401, { error: 'Wrong Secret ID or Secret Key.' }); }
      if (role !== 'head' && role !== 'chronicles') return reply(403, { error: 'This account cannot do that.' });
      const r = await adminAction(b, store);
      return r ? reply(r[0], r[1]) : reply(400, { error: 'Unknown action' });
    }
    // Public: players only get categories that have at least one picture.
    const cats = (await getCats(store)).filter((c) => (c.pages || []).length);
    return reply(200, { cats: pub(cats) });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
