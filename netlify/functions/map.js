// Battle maps in lobbies. The headmaster uploads a picture, drags it around the box, sets the size of the grid squares,
// and places tokens. A player only ever receives the lobbies they were added to; if they are removed, the lobby stops
// being served to them. Players poll cheaply (just a revision number) and fetch the full map only when it changes.
const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');
const { reply, S, N, IMG, ID, needUser, parseBody, imageReply } = require('./lib/auth');
const { view } = require('./lib/registry');
const { maxHp, curHp } = require('./lib/fx');
const RID = /^[a-f0-9-]{8,40}$/i;

const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const meta = (l) => ({ id: l.id, name: l.name, rev: l.rev, tv: l.tv || 0 });

// Where a token's picture comes from: a player's character, a registry entry (NPC / monster), or a world item.
const SRC = /^(player|reg|world|custom):[A-Za-z0-9-]{1,60}$/;
// Older tokens only remember a picture URL. Work out the source from it so they can be repaired.
const legacySrc = (u) => { const m = /^\/\.netlify\/functions\/(registry|chat|world)\?(?:img|avatar)=([A-Za-z0-9-]+)/.exec(String(u || '')); return m ? { registry: 'reg', chat: 'player', world: 'world' }[m[1]] + ':' + m[2] : ''; };
const tokUrl = (lid, tid, rev) => '/.netlify/functions/map?timg=' + lid + '_' + tid + '&v=' + rev;

async function sourceImage(src) {
  const [kind, id] = src.split(':');
  let data = '';
  if (kind === 'player') { const c = await getStore('gehenna-characters').get(id, { type: 'json' }); data = c && c.image; }
  else if (kind === 'reg') { const e = await getStore('gehenna-registry').get(id, { type: 'json' }); if (e && !(e.type === 'npc' && e.undisclosed && e.hideImage)) data = e.image; }
  else if (kind === 'world') { const e = await getStore('gehenna-world').get(id, { type: 'json' }); data = e && e.image; }
  return typeof data === 'string' && IMG.test(data) ? data : '';
}
// Keeps a private copy of each token's picture inside the lobby, so it always shows and survives later registry edits.
async function attachImages(store, next, old) {
  const oldTok = {}; (old ? old.tokens : []).forEach((t) => { oldTok[t.id] = t; });
  const keep = new Set();
  await Promise.all(next.tokens.map(async (t) => {
    const up = t.up; delete t.up;
    if (up) { // a quick token with its own picture
      const k = 'timg/' + next.id + '/' + t.id; await store.set(k, up); t.src = 'custom:' + t.id; t.img = tokUrl(next.id, t.id, next.rev); keep.add(k); return;
    }
    if (!t.src) return;
    const key = 'timg/' + next.id + '/' + t.id, o = oldTok[t.id];
    if (o && o.src === t.src && o.img && o.img.indexOf('map?timg=') > 0) { t.img = o.img; keep.add(key); return; }
    let data = ''; try { data = await sourceImage(t.src); } catch (e) { data = ''; }
    if (data) { await store.set(key, data); t.img = tokUrl(next.id, t.id, next.rev); keep.add(key); }
  }));
  await Promise.all(Object.keys(oldTok).filter((id) => !keep.has('timg/' + next.id + '/' + id)).map((id) => store.delete('timg/' + next.id + '/' + id).catch(() => {})));
}

// Coloured squares: [column, row, '#rrggbb'], at most one per square.
function cleanCells(a) {
  const seen = new Map();
  (Array.isArray(a) ? a : []).slice(0, 5000).forEach((c) => {
    if (!Array.isArray(c) || !Number.isInteger(c[0]) || !Number.isInteger(c[1]) || c[0] < 0 || c[1] < 0 || c[0] > 120 || c[1] > 120 || !/^#[0-9a-fA-F]{6}$/.test(String(c[2]))) return;
    seen.set(c[0] + ',' + c[1], [c[0], c[1], String(c[2]).toLowerCase()]);
  });
  return Array.from(seen.values());
}
// Hidden tiles ("fog"): [column, row] squares the headmaster blacks out. While fog is on, players are never sent a token standing in one,
// so a monster under the black cannot be found by looking at the page. (The map picture itself is still the one picture.)
function cleanFog(a) {
  const seen = new Set(), out = [];
  (Array.isArray(a) ? a : []).slice(0, 5000).forEach((c) => {
    if (!Array.isArray(c) || !Number.isInteger(c[0]) || !Number.isInteger(c[1]) || c[0] < 0 || c[1] < 0 || c[0] > 120 || c[1] > 120) return;
    const k = c[0] + ',' + c[1]; if (!seen.has(k)) { seen.add(k); out.push([c[0], c[1]]); }
  });
  return out;
}
// The map box is landscape 16 : 9 unless the headmaster chose another shape (l.ratio = height / width, e.g. 1.7778 for portrait 9 : 16),
// so a token's row is y * 100 * ratio / squareSize.
const K = (c) => c[0] + ',' + c[1];
const ratioOf = (l) => (Number(l && l.ratio) > 0 ? Number(l.ratio) : 0.5625);
const dims = (l) => ({ cols: Math.ceil(100 / l.cell), rows: Math.ceil(100 * ratioOf(l) / l.cell) });
// Player reveals: tiles a player opened are kept apart from the headmaster's own hidden list ("fog"), so saving the map can never undo a reveal.
const hiddenOf = (l) => { const op = new Set(((l.rv && l.rv.opened) || []).map(K)); return (l.fog || []).filter((c) => !op.has(K(c))); };
function cleanRv(inc, old) {
  const o = old && old.rv ? old.rv : { on: false, locks: [], stops: [], players: {}, opened: [], log: [], noauto: [] };
  if (!inc || typeof inc !== 'object') return o;
  const players = {};
  Object.keys(inc.players && typeof inc.players === 'object' ? inc.players : {}).filter((id) => ID.test(id)).slice(0, 200).forEach((id) => {
    const max = num(inc.players[id] && inc.players[id].max, 0, 50, 1), was = o.players[id];
    players[id] = { max, left: was ? Math.min(was.left, max) : max };
    if (was && was.auto && was.max === max) players[id].auto = true; // still the number their skill gave them
  });
  // Souls whose skill reveals squares are kept even if this copy of the map was out of date. Only an explicit "skip" switches one off.
  const noauto = new Set(o.noauto || []);
  (Array.isArray(inc.skip) ? inc.skip : []).filter((id) => ID.test(String(id))).forEach((id) => noauto.add(String(id)));
  Object.keys(o.players || {}).forEach((id) => { if (!players[id] && o.players[id].auto && !noauto.has(id)) players[id] = o.players[id]; });
  Object.keys(players).forEach((id) => { if (!players[id].auto) noauto.delete(id); });
  let opened = o.opened || [];
  if (Array.isArray(inc.rehide)) { const re = new Set(cleanFog(inc.rehide).map(K)); opened = opened.filter((c) => !re.has(K(c))); }
  return { on: inc.on === true, locks: cleanFog(inc.locks), stops: cleanFog(inc.stops), players, opened, log: o.log || [], noauto: Array.from(noauto).slice(0, 200) };
}
// A soul whose skills reveal map squares gets that many reveals per turn automatically, in every lobby they belong to (including ones they join later).
// The number is the total of "Reveals map squares" on their skills. The headmaster can still switch one off (skip) or type a different number (then it is manual).
const skillPower = (c) => Math.min(50, ((c && c.skills) || []).reduce((n, s) => n + N(s && s.mapReveal, 0, 50), 0));
async function syncSkills(l, only) {
  const rv = l.rv; if (!rv || !rv.players) return false;
  const cs = getStore('gehenna-characters'), skip = new Set(rv.noauto || []); let ch = false;
  for (const id of (only ? [only] : l.members)) {
    if (skip.has(id) || (rv.players[id] && !rv.players[id].auto)) continue;
    const c = await cs.get(id, { type: 'json' }).catch(() => null), p = skillPower(c), cur = rv.players[id];
    if (p > 0 && !cur) { rv.players[id] = { max: p, left: p, auto: true }; ch = true; }
    else if (p > 0 && cur.max !== p) { cur.left = Math.max(0, Math.min(p, cur.left + p - cur.max)); cur.max = p; ch = true; }
    else if (p === 0 && cur) { delete rv.players[id]; ch = true; }
  }
  return ch;
}
// Per-token stat changes the headmaster made (st) are never sent in a lobby: players get them only through the "tok" action, which checks the registry's seals.
const stripSt = (ts) => ts.map((t) => { if (!t.st) return t; const c = Object.assign({}, t); delete c.st; return c; });
// Tells a player which token is theirs (the one standing for their own character), so their page lets them move it.
// A duplicate (dup) of a player's token is the headmaster's alone: it is never marked as the player's own and the player cannot move it.
const own = (ts, uid) => ts.map((t) => (t.src === 'player:' + uid && !t.dup ? Object.assign({}, t, { mine: true }) : t));
function forPlayer(l, uid) {
  const rv = l.rv || { on: false, locks: [], players: {} }, me = rv.on && uid && rv.players[uid] ? { max: rv.players[uid].max, left: rv.players[uid].left } : null;
  const pub = { on: !!rv.on, mine: me, locks: rv.on && me ? rv.locks : [] }; // stop squares are never sent to players
  const hidden = hiddenOf(l);
  if (l.fogOn === false || !hidden.length) return Object.assign({}, l, { fog: [], fogOn: l.fogOn !== false, rv: pub, tokens: own(stripSt(l.tokens), uid) });
  const hid = new Set(hidden.map(K));
  return Object.assign({}, l, { fog: hidden, rv: pub, tokens: own(stripSt(l.tokens.filter((t) => !hid.has(Math.floor(t.x * 100 / l.cell) + ',' + Math.floor(t.y * 100 * ratioOf(l) / l.cell)))), uid) });
}
const SHAPES = [0.5625, 0.75, 1, 1.3333, 1.7778]; // 16:9, 4:3, 1:1, 3:4, 9:16
function clean(inc, old) {
  const oldSt = {}; (old ? old.tokens : []).forEach((t) => { if (t.st) oldSt[t.id] = t.st; }); // stat changes only ever come from the "tokset" action
  const ratio = SHAPES.find((r) => Math.abs(r - Number(inc.ratio)) < 0.01) || (inc.ratio === undefined ? ratioOf(old) : 0.5625);
  return {
    id: old ? old.id : crypto.randomUUID(),
    name: S(inc.name, 40).trim() || 'Lobby',
    rev: Date.now(), ratio,
    hmTurn: inc.hmTurn === undefined ? !!(old && old.hmTurn) : inc.hmTurn === true, // "Headmaster's turn": while on, players cannot move their token
    tv: old ? old.tv || 0 : 0, // counts token moves, so players can pick up positions without downloading the whole map
    cell: num(inc.cell, 2, 25, 6), tokScale: num(inc.tokScale, 0.3, 4, 1), tileAlpha: num(inc.tileAlpha, 0.1, 0.9, 0.4),
    cells: cleanCells(inc.cells),
    fog: inc.fog === undefined && old ? (old.fog || []) : cleanFog(inc.fog),
    fogOn: inc.fogOn === undefined ? (old ? old.fogOn !== false : true) : inc.fogOn !== false,
    rv: cleanRv(inc.rv, old),
    imgScale: num(inc.imgScale, 0.1, 6, 1), imgX: num(inc.imgX, -3, 3, 0), imgY: num(inc.imgY, -3, 3, 0),
    members: (Array.isArray(inc.members) ? inc.members : []).filter((x) => ID.test(String(x))).slice(0, 200).map(String),
    tokens: (Array.isArray(inc.tokens) ? inc.tokens : []).slice(0, 150).map((t) => ({
      id: ID.test(String(t.id || '')) ? String(t.id) : crypto.randomUUID(),
      label: S(t.label, 30), img: '', src: SRC.test(String(t.src || '')) ? String(t.src) : legacySrc(t.img),
      up: typeof t.up === 'string' && t.up.length < 400000 && IMG.test(t.up) ? t.up : '',
      size: num(t.size, 0.25, 4, 1), x: num(t.x, 0, 1, 0.5), y: num(t.y, 0, 1, 0.5), dup: t.dup === true,
    })).map((t) => (oldSt[t.id] ? Object.assign(t, { st: oldSt[t.id] }) : t)),
  };
}
// A player may have moved their token after the headmaster last looked. The headmaster's copy of the map must not put it back,
// unless the headmaster dragged that very token (inc.dragged). Returns the tokens that were kept so the headmaster's page can catch up.
function keepPlayerMoves(next, inc, old) {
  const kept = [], base = Number(inc.base) || 0, dragged = new Set(Array.isArray(inc.dragged) ? inc.dragged.map(String) : []);
  const oldTok = {}; (old ? old.tokens : []).forEach((t) => { oldTok[t.id] = t; });
  next.tokens.forEach((t) => {
    const o = oldTok[t.id]; if (!o || !o.mvAt) return;
    if (o.mvAt > base && !dragged.has(t.id)) { t.x = o.x; t.y = o.y; kept.push({ id: t.id, x: o.x, y: o.y }); }
    t.mvAt = dragged.has(t.id) && o.mvAt > base ? Date.now() : o.mvAt;
  });
  if (dragged.size) next.tv = (next.tv || 0) + 1;
  return kept;
}
// Token positions as this viewer may see them (a player never gets a token standing in a hidden square).
const posOf = (l, u) => ({ at: Date.now(), tv: l.tv || 0, hmTurn: !!l.hmTurn, tokens: (u.admin ? l : forPlayer(l, u.id)).tokens.map((t) => ({ id: t.id, x: t.x, y: t.y })) });

// ---- the stat popup on a token (HP, Armor, Initiative and buffs / debuffs) ----
// A token's numbers come from its registry entry (NPC / monster) or its character sheet (player). The headmaster can change them for ONE token only:
// the change is kept on that token (st), never written back to the registry, so two monsters from the same entry are two separate fighters.
// st = { hp: {n, m}, ar: {n, m}, init, fx: [{id, kind, name, text}] }; anything missing falls back to the registry / sheet.
const TOKSRC = /^(player|reg):([A-Za-z0-9-]{1,60})$/;
const buffSum = (c, k) => (Array.isArray(c.buffs) ? c.buffs : []).reduce((a, x) => a + (x.stat === k ? Number(x.amt) || 0 : 0), 0);
// A character's live buffs and debuffs, one line per effect (an item that gave several changes is one line).
function sheetFx(c) {
  const groups = new Map();
  (Array.isArray(c.buffs) ? c.buffs : []).forEach((b) => {
    const k = b.group || b.id, amt = Number(b.amt) || 0; let g = groups.get(k);
    if (!g) { g = { id: String(b.id), own: false, kind: 'buff', name: S(b.source, 60) || 'Effect', parts: [] }; groups.set(k, g); }
    if (b.kind === 'debuff' || amt < 0) g.kind = 'debuff';
    let part = b.stat && b.stat !== 'Other' ? (amt > 0 ? '+' : '-') + Math.abs(amt) + ' ' + b.stat + (b.perm ? ' (permanent)' : '') : S(b.note, 120);
    if (part.indexOf(g.name + ': ') === 0) part = part.slice(g.name.length + 2); // a status-only effect repeats its own name
    if (part) g.parts.push(part);
  });
  return Array.from(groups.values()).map((g) => ({ id: g.id, own: false, kind: g.kind, name: g.name, text: g.parts.join(', ') }));
}
const pair = (st, base) => { const m = st && st.m != null ? st.m : base.max; let n = st && st.n != null ? st.n : (base.now == null ? m : base.now); return { now: Math.max(0, Math.min(n, m)), max: Math.max(0, m) }; };
// What this viewer may know about one token. Returns { name, hidden } or the numbers; a field the registry keeps sealed is simply left out.
async function tokInfo(l, t, u) {
  const m = TOKSRC.exec(String(t.src || '')); if (!m) return null;
  const st = t.st || {}, out = { name: t.label || '', custom: !!(t.st && (t.st.hp || t.st.ar || t.st.init != null || (t.st.fx || []).length)), canEdit: !!u.admin };
  let base = null, fx = [], fxOk = true;
  if (m[1] === 'player') {
    const c = await getStore('gehenna-characters').get(m[2], { type: 'json' }).catch(() => null); if (!c) return null;
    base = { hp: { now: curHp(c), max: maxHp(c) }, ar: { max: Math.max(0, (Number(c.armor) || 0) + buffSum(c, 'Armor')) }, init: (Number(c.initiative) || 0) + buffSum(c, 'Initiative') };
    fx = sheetFx(c);
  } else {
    const e = await getStore('gehenna-registry').get(m[2], { type: 'json' }).catch(() => null); if (!e || e.type === 'player') return null;
    if (u.admin) base = { hp: { max: Number(e.hp) || 0 }, ar: { max: Number(e.armor) || 0 }, init: Number(e.initiative) || 0 };
    else {
      // Players only get what the registry shows them: a sealed NPC, or an entry whose stats are not opened, gives nothing.
      if (!e.listed) return null;
      const v = view(e, u.id, true), has = (k) => Object.prototype.hasOwnProperty.call(v, k) && v[k] !== '';
      base = { hp: has('hp') ? { max: Number(v.hp) || 0 } : null, ar: has('armor') ? { max: Number(v.armor) || 0 } : null, init: has('initiative') ? Number(v.initiative) || 0 : null };
      fxOk = !v.undisclosed && !v.statsHidden;
    }
  }
  if (base.hp) out.hp = pair(st.hp, base.hp);
  if (base.ar) out.armor = pair(st.ar, base.ar);
  if (base.init != null) out.init = st.init != null ? st.init : base.init;
  if (fxOk) out.fx = fx.concat((Array.isArray(st.fx) ? st.fx : []).map((x) => ({ id: x.id, own: true, kind: x.kind, name: x.name, text: x.text })));
  out.hidden = !out.hp && !out.armor && out.init == null && !out.fx;
  if (out.hidden) { delete out.hp; delete out.armor; delete out.init; delete out.fx; }
  return out;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') return reply(405, { error: 'POST or GET only' });
  let b; try { b = parseBody(event); } catch (e) { return reply(400, { error: 'Bad request' }); }
  try {
    connectLambda(event);
    // Token pictures (ids are unguessable, like the other picture links on the site).
    if (event.httpMethod === 'GET') {
      const m = /^([a-zA-Z0-9-]{1,60})_([a-zA-Z0-9-]{1,60})$/.exec(String(b.timg || ''));
      const img = m && await getStore('gehenna-map').get('timg/' + m[1] + '/' + m[2]);
      return img ? imageReply(img, 86400) : reply(404, { error: 'No image' });
    }
    const u = await needUser(b);
    if (!u) return reply(401, { error: 'Sign in first.' });
    const store = getStore('gehenna-map');
    let all = (await store.get('lobbies', { type: 'json' })) || [];
    const mine = (l) => u.admin || l.members.includes(u.id);

    if (b.action === 'poll') return reply(200, { lobbies: all.filter(mine).map(meta) });
    if (b.action === 'get') {
      const l = all.find((x) => x.id === String(b.id));
      if (!l || !mine(l)) return reply(404, { error: 'You are not in that lobby.' });
      if (u.admin && l.tokens.some((t) => !t.src && t.img)) {
        // Old tokens: find where their picture came from and keep a copy, once.
        const was = {};
        l.tokens.forEach((t) => { if (!t.src) { t.src = legacySrc(t.img); if (t.src) { was[t.id] = t.img; t.img = ''; } } });
        l.rev = Date.now(); await attachImages(store, l, null);
        l.tokens.forEach((t) => { if (!t.img && was[t.id]) t.img = was[t.id]; });
        all = all.map((x) => (x.id === l.id ? l : x)); await store.setJSON('lobbies', all);
      }
      if (await syncSkills(l, u.admin ? null : u.id)) { all = all.map((x) => (x.id === l.id ? l : x)); await store.setJSON('lobbies', all); }
      const image = (await store.get('img/' + l.id)) || '';
      return reply(200, { lobby: Object.assign({}, u.admin ? l : forPlayer(l, u.id), { image, at: Date.now() }) });
    }
    if (b.action === 'npcs') {
      // The NPCs and monsters standing on this map, as a player is allowed to see them (sealed stats and undisclosed NPCs stay sealed).
      const l = all.find((x) => x.id === String(b.id));
      if (!l || !mine(l)) return reply(404, { error: 'You are not in that lobby.' });
      const ids = Array.from(new Set((u.admin ? l : forPlayer(l, u.id)).tokens.map((t) => /^reg:([A-Za-z0-9-]+)$/.exec(String(t.src || ''))).filter(Boolean).map((m) => m[1]))).filter((i) => RID.test(i));
      const reg = getStore('gehenna-registry'), entries = [];
      for (const id of ids) {
        const e = await reg.get(id, { type: 'json' });
        if (e && e.listed && e.type !== 'player') entries.push(view(e, u.admin ? null : u.id, true));
      }
      return reply(200, { entries });
    }
    if (b.action === 'reveal') {
      // A player opens one hidden square. It must touch a square they can already see, must not be blocked, and they need reveals left this turn.
      const l = all.find((x) => x.id === String(b.id));
      if (!l || !l.members.includes(u.id)) return reply(404, { error: 'You are not in that lobby.' });
      const rv = l.rv, col = b.col, row = b.row;
      if (!rv || !rv.on || l.fogOn === false) return reply(400, { error: 'You cannot reveal squares right now.' });
      await syncSkills(l, u.id);
      const me = rv.players[u.id];
      if (!me) return reply(403, { error: 'The headmaster has not given you the power to reveal squares.' });
      if (me.left <= 0) return reply(400, { error: 'You have no reveals left this turn.' });
      const { cols, rows } = dims(l), hidden = new Set(hiddenOf(l).map(K));
      if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= cols || row >= rows) return reply(400, { error: 'That is not a square on the map.' });
      if (!hidden.has(col + ',' + row)) return reply(400, { error: 'That square is already revealed.' });
      if (rv.locks.some((c) => c[0] === col && c[1] === row)) return reply(400, { error: 'This square cannot be revealed.', locked: true });
      const seen = (c, r) => c >= 0 && r >= 0 && c < cols && r < rows && !hidden.has(c + ',' + r);
      if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some((d) => seen(col + d[0], row + d[1]))) return reply(400, { error: 'You can only reveal a square that touches one you can already see.' });
      const stop = rv.stops.some((c) => c[0] === col && c[1] === row);
      rv.opened.push([col, row]); me.left = stop ? 0 : me.left - 1;
      rv.log = (rv.log || []).concat([{ by: u.id, col, row, stop, at: Date.now() }]).slice(-30);
      l.rev = Date.now();
      all = all.map((x) => (x.id === l.id ? l : x)); await store.setJSON('lobbies', all);
      const pl = forPlayer(l, u.id);
      return reply(200, { lobby: { rev: l.rev, fog: pl.fog, tokens: pl.tokens, rv: pl.rv }, stopped: stop, message: stop ? 'You found something! You cannot reveal any more squares this turn.' : (me.left > 0 ? 'Revealed. ' + me.left + ' left this turn.' : 'Revealed. That was your last one this turn.') });
    }
    if (b.action === 'tok') {
      // One token's stat popup. A token a player cannot see (under hidden squares) is never answered.
      const l = all.find((x) => x.id === String(b.id));
      if (!l || !mine(l)) return reply(404, { error: 'You are not in that lobby.' });
      const tid = String(b.tid || ''), seen = (u.admin ? l : forPlayer(l, u.id)).tokens.some((x) => x.id === tid);
      const t = seen && l.tokens.find((x) => x.id === tid);
      const info = t && await tokInfo(l, t, u);
      return info ? reply(200, { tok: info }) : reply(404, { error: 'No details for that token.' });
    }
    if (b.action === 'pos') {
      // Cheap refresh of where the tokens stand (players call this when the move counter changed).
      const l = all.find((x) => x.id === String(b.id));
      if (!l || !mine(l)) return reply(404, { error: 'You are not in that lobby.' });
      return reply(200, posOf(l, u));
    }
    if (b.action === 'move') {
      // A player moves their OWN token (the one standing for their character), only when it is not the headmaster's turn,
      // and never into a square that is still hidden or blocked (locked), and wherever they drop it is where it stays (no snapping).
      const l = all.find((x) => x.id === String(b.id));
      if (!l || !l.members.includes(u.id)) return reply(404, { error: 'You are not in that lobby.' });
      if (l.hmTurn) return reply(403, { error: "It is the headmaster's turn. You cannot move right now.", hmTurn: true });
      const t = l.tokens.find((x) => x.id === String(b.tid || ''));
      if (!t || t.dup || t.src !== 'player:' + u.id) return reply(403, { error: 'You can only move your own token.' });
      const x = num(b.x, 0, 1, t.x), y = num(b.y, 0, 1, t.y);
      if (l.fogOn !== false && hiddenOf(l).some((c) => c[0] === Math.floor(x * 100 / l.cell) && c[1] === Math.floor(y * 100 * ratioOf(l) / l.cell))) return reply(400, { error: 'You cannot move into a hidden square.' });
      const sq = [Math.floor(x * 100 / l.cell), Math.floor(y * 100 * ratioOf(l) / l.cell)];
      if (((l.rv && l.rv.locks) || []).some((c) => c[0] === sq[0] && c[1] === sq[1])) return reply(400, { error: 'That square is blocked. You cannot move there.' });
      t.x = x; t.y = y; t.mvAt = Date.now(); l.tv = (l.tv || 0) + 1;
      all = all.map((m) => (m.id === l.id ? l : m)); await store.setJSON('lobbies', all);
      return reply(200, posOf(l, u));
    }
    if (!u.admin) return reply(403, { error: 'Headmaster only.' });

    if (b.action === 'rvstate' || b.action === 'rvturn') {
      const l = all.find((x) => x.id === String(b.id));
      if (!l) return reply(404, { error: 'No such lobby.' });
      l.rv = l.rv || cleanRv({}, null);
      const synced = await syncSkills(l);
      if (synced && b.action !== 'rvturn') { l.rev = Date.now(); all = all.map((x) => (x.id === l.id ? l : x)); await store.setJSON('lobbies', all); }
      if (b.action === 'rvturn') {
        // New turn: give everyone (or one soul) their reveals back.
        Object.keys(l.rv.players).forEach((id) => { if (!b.user || b.user === id) l.rv.players[id].left = l.rv.players[id].max; });
        l.rev = Date.now(); all = all.map((x) => (x.id === l.id ? l : x)); await store.setJSON('lobbies', all);
      }
      return reply(200, { rev: l.rev, opened: l.rv.opened, players: l.rv.players, log: l.rv.log || [] });
    }
    if (b.action === 'tokset') {
      // The headmaster changes ONE token's numbers or effects. The registry / sheet is never touched, and the lobby revision stays the same so players are not reloaded.
      const l = all.find((x) => x.id === String(b.id));
      const t = l && l.tokens.find((x) => x.id === String(b.tid || ''));
      if (!t || !TOKSRC.test(String(t.src || ''))) return reply(404, { error: 'That token has no stats.' });
      const st = t.st = t.st || {}, set = b.set && typeof b.set === 'object' ? b.set : {};
      const pr = (o) => ({ n: num(o && o.n, 0, 99999, 0), m: num(o && o.m, 0, 99999, 0) });
      if (set.reset) delete t.st;
      if (set.hp) { const p = pr(set.hp); st.hp = { n: Math.min(p.n, p.m), m: p.m }; }
      if (set.ar) { const p = pr(set.ar); st.ar = { n: Math.min(p.n, p.m), m: p.m }; }
      if (set.init !== undefined) st.init = num(set.init, -99, 99, 0);
      if (set.addFx && typeof set.addFx === 'object') {
        const name = S(set.addFx.name, 40).trim(); st.fx = Array.isArray(st.fx) ? st.fx : [];
        if (name && st.fx.length < 20) st.fx.push({ id: crypto.randomUUID(), kind: set.addFx.kind === 'buff' ? 'buff' : 'debuff', name, text: S(set.addFx.text, 100).trim() });
      }
      if (set.rmFx) st.fx = (Array.isArray(st.fx) ? st.fx : []).filter((x) => x.id !== String(set.rmFx));
      if (t.st && !t.st.hp && !t.st.ar && t.st.init == null && !(t.st.fx || []).length) delete t.st;
      await store.setJSON('lobbies', all);
      return reply(200, { tok: await tokInfo(l, t, u) });
    }
    if (b.action === 'save') {
      const inc = b.lobby || {};
      const old = ID.test(String(inc.id || '')) ? all.find((x) => x.id === inc.id) : null;
      if (!old && all.length >= 20) return reply(400, { error: 'That is enough lobbies (20).' });
      const next = clean(inc, old);
      const kept = keepPlayerMoves(next, inc, old);
      await syncSkills(next);
      await attachImages(store, next, old);
      if (typeof inc.image === 'string') {
        if (inc.image === '') await store.delete('img/' + next.id).catch(() => {});
        else if (IMG.test(inc.image) && inc.image.length < 4500000) await store.set('img/' + next.id, inc.image);
        else return reply(400, { error: 'That image is too large or not a picture.' });
      }
      all = all.filter((x) => x.id !== next.id).concat([next]);
      await store.setJSON('lobbies', all);
      return reply(200, { lobby: meta(next), lobbies: all.map(meta), kept, tv: next.tv || 0, tokens: next.tokens.map((t) => ({ id: t.id, img: t.img, src: t.src })) });
    }
    if (b.action === 'delete') {
      all = all.filter((x) => x.id !== String(b.id));
      await store.setJSON('lobbies', all); await store.delete('img/' + String(b.id)).catch(() => {});
      const { blobs } = await store.list({ prefix: 'timg/' + String(b.id) + '/' }).catch(() => ({ blobs: [] }));
      await Promise.all(blobs.map((x) => store.delete(x.key).catch(() => {})));
      return reply(200, { lobbies: all.map(meta) });
    }
    return reply(400, { error: 'Unknown action' });
  } catch (e) { return reply(502, { error: 'Server error: ' + e.message }); }
};
