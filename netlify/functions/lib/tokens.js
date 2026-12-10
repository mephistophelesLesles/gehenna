// When a soul changes their picture, every map token that stands for them (in every lobby) gets the new picture too.
const { getStore } = require('@netlify/blobs');
const tokUrl = (lid, tid, rev) => '/.netlify/functions/map?timg=' + lid + '_' + tid + '&v=' + rev;

async function refreshPlayerTokens(uid, data) {
  const store = getStore('gehenna-map');
  const all = (await store.get('lobbies', { type: 'json' })) || [];
  let changed = false;
  for (const l of all) {
    const ts = (l.tokens || []).filter((t) => t.src === 'player:' + uid); // includes the headmaster's duplicates of them
    if (!ts.length) continue;
    const rev = Date.now();
    for (const t of ts) {
      const key = 'timg/' + l.id + '/' + t.id;
      if (data) { await store.set(key, data); t.img = tokUrl(l.id, t.id, rev); }
      else { await store.delete(key).catch(() => {}); t.img = ''; }
    }
    l.rev = rev; changed = true;
  }
  if (changed) await store.setJSON('lobbies', all);
}
module.exports = { refreshPlayerTokens };
