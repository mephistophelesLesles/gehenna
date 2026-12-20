/* Freedom Wall: the shared board. One script, used twice:
   - on the public start page (read-only, so guests can see it), and
   - as the "Freedom Wall" tab for players and the headmaster (they can write on it).
   window.GWall.mount(element, { auth: function () { return bodyOrNull; }, write: true|false }) */
(function () {
  'use strict';
  var G = window.GEH;
  if (!G) return;
  var h = G.h;
  var FN = '/.netlify/functions/wall';
  var BW = 1000, BH = 620; // the board is always drawn 1000 x 620 "units"; everything scales from that

  var FONTS = [
    ['body', 'Default', '"Hanken Grotesk", system-ui, sans-serif'],
    ['bodoni', 'Elegant serif', '"Bodoni Moda", Georgia, serif'],
    ['pixel', 'Pixel (retro game)', '"Press Start 2P", monospace'],
    ['vt', 'Pixel (terminal)', '"VT323", monospace'],
    ['comic', 'Comic Sans', '"Comic Sans MS", "Comic Neue", "Comic Sans", cursive'],
    ['hand', 'Handwriting', '"Caveat", cursive'],
    ['marker', 'Marker', '"Permanent Marker", cursive'],
    ['type', 'Typewriter', '"Special Elite", "Courier New", monospace'],
  ];
  function stack(k) { for (var i = 0; i < FONTS.length; i++) if (FONTS[i][0] === k) return FONTS[i][2]; return FONTS[0][2]; }

  function post(body, auth) {
    return fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, auth || {}, body)) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .catch(function () { return { ok: false, j: { error: 'Could not reach the server.' } }; });
  }

  // Any picture file -> a small still picture (WebP where the browser can, else JPEG), under the server's size limit.
  function prep(file, cb) {
    var fr = new FileReader();
    fr.onerror = function () { cb(null); };
    fr.onload = function () {
      var im = new Image();
      im.onerror = function () { cb(null); };
      im.onload = function () {
        var side = 640, tries = 0;
        (function go() {
          var s = Math.min(1, side / Math.max(im.width, im.height)), w = Math.max(1, Math.round(im.width * s)), hh = Math.max(1, Math.round(im.height * s));
          var cv = document.createElement('canvas'); cv.width = w; cv.height = hh;
          cv.getContext('2d').drawImage(im, 0, 0, w, hh); // an animated GIF keeps only its first frame: the wall is still pictures only
          var out = cv.toDataURL('image/webp', 0.8);
          if (out.indexOf('data:image/webp') !== 0) out = cv.toDataURL('image/jpeg', 0.82);
          if (out.length > 250000 && tries < 7) { tries++; side = Math.round(side * 0.8); go(); return; }
          cb(out.length > 250000 ? null : { image: out, ar: Math.round((hh / w) * 1000) / 1000 });
        })();
      };
      im.src = fr.result;
    };
    fr.readAsDataURL(file);
  }

  // ---- draw a whole board as ONE picture (used when the headmaster closes it) ----
  function loadImg(src) { return new Promise(function (res) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = function () { res(null); }; i.src = src; }); }
  function wrapLines(ctx, text, maxW) {
    var out = [];
    String(text).split('\n').forEach(function (para) {
      var line = '';
      para.split(' ').forEach(function (word) {
        var t = line ? line + ' ' + word : word;
        if (ctx.measureText(t).width <= maxW) { line = t; return; }
        if (line) { out.push(line); line = ''; }
        // a single very long word: break it by letters
        while (ctx.measureText(word).width > maxW && word.length > 1) {
          var n = word.length; while (n > 1 && ctx.measureText(word.slice(0, n)).width > maxW) n--;
          out.push(word.slice(0, n)); word = word.slice(n);
        }
        line = word;
      });
      out.push(line);
    });
    return out;
  }
  function snapshot(items) {
    var W = 1600, H = Math.round(W * BH / BW), k = W / BW;
    var fontJobs = items.filter(function (i) { return i.t === 'text'; }).map(function (i) {
      return (document.fonts && document.fonts.load) ? document.fonts.load((i.size * k) + 'px ' + stack(i.font), i.text).catch(function () {}) : Promise.resolve();
    });
    return Promise.all(fontJobs.concat(items.filter(function (i) { return i.t === 'img'; }).map(function (i) { return loadImg(i.img).then(function (im) { i._im = im; }); }))).then(function () {
      var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      var ctx = cv.getContext('2d'); ctx.fillStyle = '#141011'; ctx.fillRect(0, 0, W, H); ctx.imageSmoothingQuality = 'high';
      items.slice().sort(function (a, b) { return (a.at || 0) - (b.at || 0); }).forEach(function (it) {
        var x = it.x / 100 * W, y = it.y / 100 * H, w = it.w / 100 * W;
        if (it.t === 'img') { if (it._im) ctx.drawImage(it._im, x, y, w, w * (it.ar || 1)); return; }
        var px = it.size * k; ctx.font = px + 'px ' + stack(it.font); ctx.fillStyle = it.color || '#f3efec'; ctx.textBaseline = 'top';
        wrapLines(ctx, it.text, w).forEach(function (ln, i) { ctx.fillText(ln, x, y + i * px * 1.25); });
      });
      var q = 0.86, out = '';
      for (var n = 0; n < 6; n++) { out = cv.toDataURL('image/jpeg', q); if (out.length < 3000000) break; q -= 0.12; }
      return out.length < 3400000 ? out : null;
    });
  }

  function mount(root, opts) {
    opts = opts || {};
    var getAuth = opts.auth || function () { return null; };
    var st = null, viewId = null, els = {}, byId = {}, selId = '', dragId = '', timer = null, busy = false, edMode = '', edItem = null;
    var dead = false;

    root.textContent = '';
    root.classList.add('fw');
    var msg = h('p', { className: 'fw-msg', role: 'status' });
    var tools = h('div', { className: 'fw-tools' });
    var board = h('div', { className: 'fw-board' });
    var nav = h('div', { className: 'fw-nav' });
    var ed = h('div', { className: 'fw-ed', hidden: true });
    var hang = h('div', { className: 'fw-hang', 'aria-hidden': 'true' });
    hang.innerHTML = '<svg viewBox="0 0 100 10" preserveAspectRatio="none"><line x1="50" y1="1" x2="12" y2="10" vector-effect="non-scaling-stroke"/><line x1="50" y1="1" x2="88" y2="10" vector-effect="non-scaling-stroke"/></svg><i></i>';
    root.appendChild(h('h2', { className: 'fw-title', text: 'Freedom Wall' }));
    root.appendChild(h('p', { className: 'fw-sub', text: '(only accepted players are allowed to write here)' }));
    root.appendChild(tools); root.appendChild(hang);
    root.appendChild(h('div', { className: 'fw-frame' }, [board]));
    root.appendChild(nav); root.appendChild(ed); root.appendChild(msg);

    function say(t, bad) { msg.textContent = t || ''; msg.className = 'fw-msg' + (bad ? ' bad' : ''); }
    function atLatest() { return !!st && st.board.id === st.latest; }
    function canWrite() { return !!(opts.write && getAuth() && st && st.board.open && atLatest()); }

    /* ---------- loading ---------- */
    function load(quiet) {
      if (busy) return Promise.resolve();
      busy = true;
      return post({ action: 'state', board: viewId || undefined }, opts.write ? getAuth() : null).then(function (r) {
        busy = false; if (dead) return;
        if (!r.ok) { if (!quiet) say(r.j.error || 'Could not open the wall.', true); return; }
        st = r.j; if (viewId && viewId === st.latest) viewId = null;
        st.items = (st.items || []).map(function (i) { var keep = (i.id === selId || i.id === dragId) && byId[i.id]; if (keep) return keep; byId[i.id] = i; return i; });
        drawAll();
      });
    }

    /* ---------- drawing ---------- */
    function place(el, it) {
      el.style.left = it.x + '%'; el.style.top = it.y + '%'; el.style.width = it.w + '%';
      if (it.t === 'text') {
        el.textContent = it.text; el.style.fontFamily = stack(it.font); el.style.color = it.color;
        el.style.fontSize = 'calc(' + it.size + ' * 0.1cqw)'; // 1000 units across = 100cqw, so text scales with the board
      }
      el.title = it.name ? 'by ' + it.name : '';
    }
    function mk(it) {
      var el = h('div', { className: 'fw-it t-' + it.t });
      if (it.t === 'img') { var im = h('img', { src: it.img, alt: 'Picture by ' + (it.name || 'a soul'), draggable: false }); el.appendChild(im); }
      el.setAttribute('data-id', it.id);
      return el;
    }
    function drawItems() {
      var seen = {};
      (st.items || []).forEach(function (it, i) {
        seen[it.id] = 1; byId[it.id] = it;
        var el = els[it.id];
        if (!el) { el = mk(it); els[it.id] = el; board.appendChild(el); wire(el, it.id); }
        if (dragId !== it.id && selId !== it.id) place(el, it);
        else if (it.t === 'img' && el.querySelector('img') && el.querySelector('img').getAttribute('src') !== it.img) el.querySelector('img').src = it.img;
        el.classList.toggle('own', !!it.own && canWrite());
        el.classList.toggle('sel', selId === it.id);
        el.style.zIndex = String(1 + i);
      });
      Object.keys(els).forEach(function (id) { if (!seen[id] && id !== dragId) { els[id].remove(); delete els[id]; delete byId[id]; if (selId === id) closeEd(); } });
    }
    function drawBoard() {
      var snap = board.querySelector('.fw-snap');
      if (!st.board.open) {
        Object.keys(els).forEach(function (id) { els[id].remove(); delete els[id]; });
        if (!snap) { snap = h('img', { className: 'fw-snap', alt: 'Freedom Wall, board ' + st.board.n }); board.appendChild(snap); }
        if (snap.getAttribute('src') !== st.snap) snap.src = st.snap;
        board.classList.add('closed');
      } else {
        if (snap) snap.remove();
        board.classList.remove('closed');
        drawItems();
      }
      var em = board.querySelector('.fw-empty');
      if (st.board.open && !(st.items || []).length) { if (!em) { em = h('p', { className: 'fw-empty' }); board.appendChild(em); } em.textContent = 'Nothing written yet.'; }
      else if (em) em.remove();
    }
    function drawTools() {
      tools.textContent = '';
      if (!opts.write) return;
      if (!getAuth()) { tools.appendChild(h('p', { className: 'fw-note', text: 'Log in with your soul key to write here.' })); return; }
      if (!atLatest()) { tools.appendChild(h('p', { className: 'fw-note', text: 'You are looking at an older board. Go to the newest board to write.' })); return; }
      if (st.board.open) {
        var at = h('button', { type: 'button', className: 'fw-link', text: '(add text)' }); at.onclick = function () { openEd('new-text', null); };
        var file = h('input', { type: 'file', accept: 'image/*', hidden: true });
        var ai = h('button', { type: 'button', className: 'fw-link', text: '(add image)' }); ai.onclick = function () { file.click(); };
        file.onchange = function () {
          var f = file.files && file.files[0]; file.value = ''; if (!f) return;
          say('Getting your picture ready…');
          prep(f, function (p) {
            if (!p) { say('That picture could not be used. Try a smaller still picture.', true); return; }
            post({ action: 'add', t: 'img', image: p.image, ar: p.ar, w: p.ar > 1.6 ? 20 : 30 }, getAuth()).then(function (r) {
              if (!r.ok) { say(r.j.error || 'Could not add it.', true); return; }
              say('Added. Drag it where you want it; tap it to resize or remove it.');
              st.items.push(r.j.item); byId[r.j.item.id] = r.j.item; drawItems();
            });
          });
        };
        tools.appendChild(at); tools.appendChild(ai); tools.appendChild(file);
      } else if (!st.head) tools.appendChild(h('p', { className: 'fw-note', text: 'This board is closed. The headmaster will open a new one.' }));
      if (st.head) {
        if (st.board.open) {
          var cl = h('button', { type: 'button', className: 'btn', text: 'Close this board' });
          G.two(cl, 'Close this board', function () { closeBoard(cl); });
          tools.appendChild(cl);
        } else {
          var nb = h('button', { type: 'button', className: 'btn primary', text: 'Add a new board' });
          nb.onclick = function () { nb.disabled = true; post({ action: 'newboard' }, getAuth()).then(function (r) { nb.disabled = false; if (!r.ok) { say(r.j.error || 'Could not add a board.', true); return; } viewId = null; say('A new board is open.'); load(); }); };
          tools.appendChild(nb);
        }
      }
    }
    function drawNav() {
      nav.textContent = '';
      var bs = st.boards, idx = 0; bs.forEach(function (b, i) { if (b.id === st.board.id) idx = i; });
      if (bs.length < 2) { nav.appendChild(h('span', { className: 'fw-count', text: 'Board ' + st.board.n + (st.board.open ? '' : ' (closed)') })); return; }
      var pv = h('button', { type: 'button', className: 'btn', text: '‹ Previous board' }); pv.disabled = idx === 0;
      pv.onclick = function () { viewId = bs[idx - 1].id; closeEd(); load(); };
      var nx = h('button', { type: 'button', className: 'btn', text: 'Next board ›' }); nx.disabled = idx === bs.length - 1;
      nx.onclick = function () { viewId = bs[idx + 1].id === st.latest ? null : bs[idx + 1].id; closeEd(); load(); };
      nav.appendChild(pv); nav.appendChild(h('span', { className: 'fw-count', text: 'Board ' + st.board.n + ' of ' + bs[bs.length - 1].n + (st.board.open ? ' (open)' : ' (closed)') })); nav.appendChild(nx);
    }
    function drawAll() { drawBoard(); drawTools(); drawNav(); }

    /* ---------- moving and resizing your own things ---------- */
    function wire(el, id) {
      el.addEventListener('pointerdown', function (ev) {
        var it = byId[id]; if (!it || !it.own || !canWrite()) return;
        if (ev.target.classList && ev.target.classList.contains('fw-grip')) return;
        ev.preventDefault();
        var r = board.getBoundingClientRect(), sx = ev.clientX, sy = ev.clientY, ox = it.x, oy = it.y, moved = false;
        dragId = id; try { el.setPointerCapture(ev.pointerId); } catch (e) { }
        function mv(e) {
          var dx = e.clientX - sx, dy = e.clientY - sy;
          if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return; moved = true;
          it.x = Math.max(0, Math.min(95, Math.round((ox + dx / r.width * 100) * 100) / 100));
          it.y = Math.max(0, Math.min(95, Math.round((oy + dy / r.height * 100) * 100) / 100));
          el.style.left = it.x + '%'; el.style.top = it.y + '%';
        }
        function up() {
          el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
          dragId = '';
          if (moved) post({ action: 'update', id: id, x: it.x, y: it.y }, getAuth()).then(function (r2) { if (!r2.ok) say(r2.j.error || 'Could not save the move.', true); });
          else select(id);
        }
        el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      });
    }
    function grip(el, it) {
      var g = el.querySelector('.fw-grip'); if (g) g.remove();
      if (selId !== it.id) return;
      g = h('span', { className: 'fw-grip', title: 'Drag to resize' });
      g.addEventListener('pointerdown', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        var r = board.getBoundingClientRect(); dragId = it.id; try { g.setPointerCapture(ev.pointerId); } catch (e) { }
        function mv(e) {
          var left = el.getBoundingClientRect().left;
          it.w = Math.max(it.t === 'img' ? 8 : 10, Math.min(it.t === 'img' ? 90 : 95, Math.round(((e.clientX - left) / r.width * 100) * 100) / 100));
          el.style.width = it.w + '%'; var s = ed.querySelector('input.fw-w'); if (s) s.value = it.w;
        }
        function up() {
          g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
          dragId = ''; post({ action: 'update', id: it.id, w: it.w }, getAuth()).then(function (r2) { if (!r2.ok) say(r2.j.error || 'Could not save the size.', true); });
        }
        g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
      });
      el.appendChild(g);
    }
    function select(id) {
      var it = byId[id]; if (!it) return;
      var prev = selId; selId = id;
      if (prev && els[prev]) { els[prev].classList.remove('sel'); var pg = els[prev].querySelector('.fw-grip'); if (pg) pg.remove(); }
      els[id].classList.add('sel'); grip(els[id], it);
      openEd(it.t === 'text' ? 'edit-text' : 'edit-image', it);
    }

    /* ---------- the little editor under the board ---------- */
    function closeEd() {
      ed.hidden = true; ed.textContent = ''; edMode = ''; edItem = null;
      if (selId) { var el = els[selId]; if (el) { el.classList.remove('sel'); var g = el.querySelector('.fw-grip'); if (g) g.remove(); } selId = ''; }
    }
    function openEd(mode, it) {
      edMode = mode; edItem = it; ed.hidden = false; ed.textContent = '';
      var isText = mode !== 'edit-image', isNew = mode === 'new-text';
      var d = isNew ? { text: '', font: 'body', size: 36, color: '#f3efec', w: 40 } : it;
      function live() { if (!isNew && it && els[it.id]) place(els[it.id], it); }
      ed.appendChild(h('p', { className: 'mono red', text: isNew ? 'Add text' : (isText ? 'Edit your text' : 'Your picture') }));
      var ta, fs, sz, szl, co;
      if (isText) {
        ta = h('textarea', { rows: 3, maxLength: 300, placeholder: 'Write on the wall…', 'aria-label': 'Text', value: d.text });
        ta.oninput = function () { d.text = ta.value; if (!isNew) { it.text = ta.value; live(); } };
        fs = h('select', { 'aria-label': 'Font' }, FONTS.map(function (f) { var o = h('option', { value: f[0], text: f[1], selected: d.font === f[0] }); o.style.fontFamily = f[2]; return o; }));
        fs.style.fontFamily = stack(d.font);
        fs.onchange = function () { d.font = fs.value; fs.style.fontFamily = stack(d.font); if (!isNew) { it.font = d.font; live(); } else { ta.style.fontFamily = stack(d.font); } };
        if (isNew) ta.style.fontFamily = stack(d.font);
        szl = h('span', { className: 'mono', text: 'Size ' + d.size });
        sz = h('input', { type: 'range', min: 14, max: 120, value: d.size, 'aria-label': 'Text size' });
        sz.oninput = function () { d.size = +sz.value; szl.textContent = 'Size ' + d.size; if (!isNew) { it.size = d.size; live(); } };
        co = h('input', { type: 'color', value: d.color, 'aria-label': 'Text colour' });
        co.oninput = function () { d.color = co.value; if (!isNew) { it.color = d.color; live(); } };
        ed.appendChild(ta);
        ed.appendChild(h('div', { className: 'fw-row' }, [fs, co]));
        ed.appendChild(h('div', { className: 'fw-row' }, [szl, sz]));
      }
      var wl = h('span', { className: 'mono', text: 'Width' });
      var ws = h('input', { type: 'range', className: 'fw-w', min: isText ? 10 : 8, max: isText ? 95 : 90, value: d.w, 'aria-label': 'Width' });
      ws.oninput = function () { d.w = +ws.value; if (!isNew) { it.w = d.w; live(); } };
      ws.onchange = function () { if (!isNew && !isText) post({ action: 'update', id: it.id, w: it.w }, getAuth()); };
      ed.appendChild(h('div', { className: 'fw-row' }, [wl, ws]));
      var row = h('div', { className: 'fw-row' });
      if (isNew) {
        var go = h('button', { type: 'button', className: 'btn primary', text: 'Post to the wall' });
        go.onclick = function () {
          if (!d.text.trim()) { say('Write something first.', true); return; }
          go.disabled = true;
          post({ action: 'add', t: 'text', text: d.text, font: d.font, size: d.size, color: d.color, w: d.w }, getAuth()).then(function (r) {
            go.disabled = false; if (!r.ok) { say(r.j.error || 'Could not post.', true); return; }
            st.items.push(r.j.item); byId[r.j.item.id] = r.j.item; drawItems(); closeEd(); say('Posted. Drag it where you want it; tap it to change it.');
          });
        };
        row.appendChild(go);
      } else {
        if (isText) {
          var sv = h('button', { type: 'button', className: 'btn primary', text: 'Save changes' });
          sv.onclick = function () {
            if (!it.text.trim()) { say('The text cannot be empty. Remove it instead.', true); return; }
            post({ action: 'update', id: it.id, text: it.text, font: it.font, size: it.size, color: it.color, w: it.w }, getAuth()).then(function (r) { if (!r.ok) { say(r.j.error || 'Could not save.', true); return; } say('Saved.'); closeEd(); });
          };
          row.appendChild(sv);
        }
        var rm = h('button', { type: 'button', className: 'btn', text: 'Remove' });
        G.two(rm, 'Remove', function () { post({ action: 'delete', id: it.id }, getAuth()).then(function (r) { if (!r.ok) { say(r.j.error || 'Could not remove it.', true); return; } var id = it.id; closeEd(); if (els[id]) { els[id].remove(); delete els[id]; } st.items = st.items.filter(function (x) { return x.id !== id; }); delete byId[id]; say('Removed.'); drawBoard(); }); });
        row.appendChild(rm);
      }
      var dn = h('button', { type: 'button', className: 'btn', text: (isNew || isText) ? 'Cancel' : 'Done' });
      dn.onclick = function () { if (!isNew && isText) load(true); closeEd(); };
      row.appendChild(dn);
      ed.appendChild(row);
      if (isText && ta) ta.focus({ preventScroll: true });
    }

    /* ---------- the headmaster closes a board: turn it into one picture, then clear it ---------- */
    function closeBoard(btn) {
      closeEd(); say('Turning the board into one picture…'); btn.disabled = true;
      load(true).then(function () {
        return snapshot((st.items || []).slice());
      }).then(function (snap) {
        if (!snap) { btn.disabled = false; say('The board picture came out too big, so nothing was closed.', true); return; }
        return post({ action: 'close', snap: snap }, getAuth()).then(function (r) {
          btn.disabled = false;
          if (!r.ok) { say(r.j.error || 'Could not close the board.', true); return; }
          say('Board closed and saved as one picture. Everything on it was deleted.'); viewId = null; load();
        });
      }).catch(function () { btn.disabled = false; say('Could not draw the board. Nothing was closed.', true); });
    }

    /* ---------- go ---------- */
    function tick() { if (document.hidden || dragId || busy) return; load(true); }
    function vis() { if (!document.hidden) load(true); }
    timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', vis);
    board.appendChild(h('p', { className: 'fw-empty', text: 'Opening the wall…' }));
    load();
    return {
      refresh: function () { return load(true); },
      destroy: function () { dead = true; clearInterval(timer); document.removeEventListener('visibilitychange', vis); },
    };
  }

  window.GWall = { mount: mount };
})();
