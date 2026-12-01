// Small helpers shared by chat.js (logged-in chat) and guestchat.js (the public OOC room).
const ymOf = (d) => (d || new Date()).toISOString().slice(0, 7);
const pad = (n) => String(n).padStart(13, '0');
const jget = (store, key) => store.get(key, { type: 'json' }).catch(() => null);

// Once a month, drop everything written in earlier months.
async function monthlyCleanup(store) {
  const ym = ymOf();
  const meta = await jget(store, 'meta');
  if (meta && meta.ym === ym) return;
  for (const prefix of ['m/', 'i/']) {
    const { blobs } = await store.list({ prefix });
    await Promise.all(blobs.filter((b) => {
      const seg = b.key.split('/');
      const month = prefix === 'm/' ? seg[2] : seg[1];
      return month && month < ym;
    }).map((b) => store.delete(b.key).catch(() => {})));
  }
  await store.setJSON('meta', { ym });
}
module.exports = { ymOf, pad, jget, monthlyCleanup };
