// World registry: Locations and Items. Everyone can read them; the headmaster edits them.
// The Marketplace can only sell items that exist here.
const crypto = require('crypto');
const { S, N, IMG, imgOk, ID } = require('./auth');
const { cleanFx, cleanDice, diceName, cleanStatUp, cleanCleanse } = require('./fx');

const KINDS = ['location', 'item'];

async function loadAll(store) {
  const { blobs } = await store.list();
  const all = await Promise.all(blobs.map((b) => store.get(b.key, { type: 'json' })));
  return all.filter(Boolean);
}
function clean(e, old) {
  const kind = KINDS.includes(e.kind) ? e.kind : (old ? old.kind : 'item');
  let image = old ? old.image || '' : '';
  if (e.image === '') image = '';
  else if (imgOk(e.image, 250000)) image = e.image;
  return {
    id: old ? old.id : crypto.randomUUID(), kind,
    name: S(e.name, 100).trim() || 'Unnamed', image,
    desc: S(e.desc, 2000), category: S(e.category, 60).trim(),
    price: N(e.price, 0, 1000000),
    sellable: e.sellable == null ? !!(old && old.sellable) : !!e.sellable, usable: e.usable == null ? !!(old && old.usable) : !!e.usable,
    hidden: e.hidden == null ? !!(old && old.hidden) : !!e.hidden,
    ticket: kind !== 'item' ? '' : (['gacha', 'discount'].includes(e.ticket) ? e.ticket : (e.ticket == null ? (old && old.ticket) || '' : '')),
    pct: e.pct == null ? (old && old.pct) || 30 : N(e.pct, 1, 90),
    use: e.use == null ? (old && old.use) || [] : cleanFx(e.use),
    effects: e.effects == null ? (old && old.effects) || [] : cleanDice(e.effects),
    statUp: e.statUp == null ? (old && old.statUp) || cleanStatUp() : cleanStatUp(e.statUp),
    cleanse: e.cleanse == null ? (old && old.cleanse) || cleanCleanse() : cleanCleanse(e.cleanse),
    createdAt: old ? old.createdAt : new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
}
const imgUrl = (e) => (e.image ? '/.netlify/functions/world?img=' + e.id + '&v=' + Date.parse(e.updatedAt || 0) : '');
const pub = (e) => ({ id: e.id, kind: e.kind, name: e.name, image: imgUrl(e), desc: e.desc, category: e.category, price: e.price, sellable: !!e.sellable, usable: !!e.usable, hidden: !!e.hidden, ticket: e.ticket || '', pct: e.pct || 30, use: Array.isArray(e.use) ? e.use : [], effects: Array.isArray(e.effects) ? e.effects : [], statUp: e.statUp || cleanStatUp(), cleanse: e.cleanse || cleanCleanse() });

async function worldAdmin(b, store) {
  if (b.action === 'wlist') {
    const all = await loadAll(store);
    return [200, { entries: all.map((e) => Object.assign(pub(e), { hasImage: !!e.image })).sort((x, y) => x.name.localeCompare(y.name)) }];
  }
  if (b.action === 'wsave') {
    const inc = b.entry || {};
    const old = ID.test(String(inc.id || '')) ? await store.get(inc.id, { type: 'json' }) : null;
    const next = clean(inc, old);
    await store.setJSON(next.id, next);
    return [200, { entry: Object.assign(pub(next), { hasImage: !!next.image }) }];
  }
  if (b.action === 'wimage') { // change only the picture of one entry (Mammon's account may do this)
    if (!ID.test(String(b.id || ''))) return [400, { error: 'Bad id' }];
    const old = await store.get(b.id, { type: 'json' });
    if (!old) return [404, { error: 'That item no longer exists.' }];
    if (b.image === '') old.image = '';
    else if (imgOk(b.image, 250000)) old.image = b.image;
    else return [400, { error: 'That picture is not allowed or is too big.' }];
    old.updatedAt = new Date().toISOString();
    await store.setJSON(old.id, old);
    return [200, { entry: Object.assign(pub(old), { hasImage: !!old.image }) }];
  }
  if (b.action === 'wdelete') {
    if (!ID.test(String(b.id || ''))) return [400, { error: 'Bad id' }];
    await store.delete(b.id); return [200, { ok: true }];
  }
  return null;
}
module.exports = { loadAll, pub, worldAdmin };
