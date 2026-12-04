// Gehenna 3D dice. Replaces the flat tumbling squares with a real turning die that the player can grab, drag and throw.
//
// THE THROW DECIDES THE ROLL. When a player really throws the die (drags it and lets go with a flick), the number comes from HOW they
// dragged it: the whole path of the finger (every point and its timing), how fast and in which direction it left the hand, where it was
// let go, and which way the die was turned at that moment, are all stirred together into one number between 0 and 1 per die. The site then
// turns that number into a face with the same weights as before (so the d20 stays kind: 10-15 a bit more often, 1 and 20 rare).
//   - A slightly different throw gives a completely different face, and the die also starts turned a different way every time, so nobody can aim for a number
//     or repeat a lucky throw.
//   - A tap, a lazy drop, and the "Roll for me" button have no real throw to read, so they keep the number the site already rolled.
//   - Reduced-motion users get the number the site already rolled.
// The site hands this file a roll object r. If r.redo exists, a real throw calls r.redo(us) with one number per die, and r (vals, txt, cls)
// is updated in place before the die starts to spin, so the caption, the log and the history all show the thrown result.
//
// Handles d4, d6, d8, d10, d12 and d20 (up to 12 dice at once). Anything else (such as d100) returns false from roll()
// and index.html falls back to its old flat tumble.
(function () {
  'use strict';

  /* ---------- Look. Change these to restyle the dice. ---------- */
  var LOOK = {
    dark: [10, 4, 5],        // faces in shadow
    lit: [150, 16, 26],      // faces facing the light
    edge: 'rgba(255, 58, 58, 0.95)',
    number: [255, 77, 77],   // the numerals
    glow: '227, 21, 31',     // aura behind the die (r, g, b)
    font: '700 100px "Hanken Grotesk", system-ui, sans-serif'
  };
  var SIDES = { 4: 1, 6: 1, 8: 1, 10: 1, 12: 1, 20: 1 };
  var MAX_DICE = 12;
  var CAM = 4.2; // camera distance, in die radii

  var TAU = Math.PI * 2;
  var REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ---------- Small vector and quaternion helpers ---------- */
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function norm(a) { var l = Math.sqrt(dot(a, a)) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function rnd(a, b) { return a + Math.random() * (b - a); }

  var QI = [0, 0, 0, 1];
  function qmul(a, b) {
    return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  }
  function qnorm(q) { var l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }
  function qaxis(ax, ang) { var n = norm(ax), s = Math.sin(ang / 2); return [n[0] * s, n[1] * s, n[2] * s, Math.cos(ang / 2)]; }
  function qinv(q) { return [-q[0], -q[1], -q[2], q[3]]; }
  function qslerp(a, b, t) {
    var d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    if (d < 0) { b = [-b[0], -b[1], -b[2], -b[3]]; d = -d; }
    if (d > 0.9995) return qnorm([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]);
    var th = Math.acos(d), s = Math.sin(th), w1 = Math.sin((1 - t) * th) / s, w2 = Math.sin(t * th) / s;
    return [a[0] * w1 + b[0] * w2, a[1] * w1 + b[1] * w2, a[2] * w1 + b[2] * w2, a[3] * w1 + b[3] * w2];
  }
  function qmat(q) {
    var x = q[0], y = q[1], z = q[2], w = q[3];
    return [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
      [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
      [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
  }
  function mvec(m, v) { return [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]]; }
  function matq(m) {
    var t = m[0][0] + m[1][1] + m[2][2], q, s;
    if (t > 0) { s = Math.sqrt(t + 1) * 2; q = [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, 0.25 * s]; }
    else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2; q = [0.25 * s, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s]; }
    else if (m[1][1] > m[2][2]) { s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2; q = [(m[0][1] + m[1][0]) / s, 0.25 * s, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s]; }
    else { s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2; q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, 0.25 * s, (m[1][0] - m[0][1]) / s]; }
    return qnorm(q);
  }
  /* ---------- Turning a throw into numbers ---------- */
  // Mix one whole number into a running 32-bit hash (murmur-style), so any change in any input changes everything after it.
  function mix(hh, x) {
    hh = Math.imul(hh ^ (Math.round(x) | 0), 0x85ebca6b); hh ^= hh >>> 13; hh = Math.imul(hh, 0xc2b2ae35); hh ^= hh >>> 16;
    return hh | 0;
  }
  // Final scramble, then a number in [0, 1).
  function toUnit(hh) {
    hh ^= hh >>> 16; hh = Math.imul(hh, 0x85ebca6b); hh ^= hh >>> 13; hh = Math.imul(hh, 0xc2b2ae35); hh ^= hh >>> 16;
    return (hh >>> 0) / 4294967296;
  }
  // The number for die i: the finger's whole path (already stirred into base), plus where that die was and how it was turned when let go.
  function dieUnit(base, i, pos, q) {
    var hh = mix(base, i + 1);
    hh = mix(hh, pos[0] * 16); hh = mix(hh, pos[1] * 16);
    for (var k = 0; k < 4; k++) hh = mix(hh, q[k] * 100000);
    return toUnit(hh);
  }

  function randomQ() { return qnorm([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]); }

  /* ---------- The solids ---------- */
  var PHI = (1 + Math.sqrt(5)) / 2;
  function signs(f) { var out = []; for (var a = -1; a <= 1; a += 2) for (var b = -1; b <= 1; b += 2) for (var c = -1; c <= 1; c += 2) out.push(f(a, b, c)); return out; }
  function icoDirs() { var o = []; for (var a = -1; a <= 1; a += 2) for (var b = -1; b <= 1; b += 2) { o.push([0, a, b * PHI], [a, b * PHI, 0], [b * PHI, 0, a]); } return o; }
  function dodeDirs() {
    var o = signs(function (a, b, c) { return [a, b, c]; }), i = 1 / PHI;
    for (var a = -1; a <= 1; a += 2) for (var b = -1; b <= 1; b += 2) { o.push([a * i, 0, b * PHI], [0, a * PHI, b * i], [a * PHI, b * i, 0]); }
    return o;
  }
  // Every face of these solids is the set of corners that sit furthest along a face direction.
  function facesFrom(verts, normals) {
    return normals.map(function (n0) {
      var n = norm(n0), mx = -9, idx = [], c = [0, 0, 0];
      verts.forEach(function (v) { mx = Math.max(mx, dot(v, n)); });
      verts.forEach(function (v, i) { if (dot(v, n) > mx - 1e-6) { idx.push(i); c = add(c, v); } });
      c = mul(c, 1 / idx.length);
      var ref = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], e1 = norm(cross(n, ref)), e2 = cross(n, e1);
      idx.sort(function (a, b) { var pa = sub(verts[a], c), pb = sub(verts[b], c); return Math.atan2(dot(pa, e2), dot(pa, e1)) - Math.atan2(dot(pb, e2), dot(pb, e1)); });
      return idx;
    });
  }
  function gcd(a, b) { return b ? gcd(b, a % b) : a; }

  var shapes = {};
  function shape(d) {
    if (shapes[d]) return shapes[d];
    var V, F;
    if (d === 4) { V = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]; F = facesFrom(V, V.map(function (v) { return mul(v, -1); })); }
    else if (d === 6) { V = signs(function (a, b, c) { return [a, b, c]; }); F = facesFrom(V, [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]); }
    else if (d === 8) { V = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]; F = facesFrom(V, signs(function (a, b, c) { return [a, b, c]; })); }
    else if (d === 12) { V = dodeDirs(); F = facesFrom(V, icoDirs()); }
    else if (d === 20) { V = icoDirs(); F = facesFrom(V, dodeDirs()); }
    else { // d10: pentagonal trapezohedron. The apex height is solved so each kite face is flat.
      var h = 0.1, ring = [], k, A, B, C, nn, a;
      for (k = 0; k < 10; k++) ring.push([Math.cos(k * Math.PI / 5), Math.sin(k * Math.PI / 5), k % 2 ? -h : h]);
      A = ring[0]; B = ring[1]; C = ring[2]; nn = cross(sub(B, A), sub(C, A));
      a = A[2] + (nn[0] * A[0] + nn[1] * A[1]) / nn[2];
      V = [[0, 0, a], [0, 0, -a]].concat(ring); F = [];
      for (k = 0; k < 5; k++) {
        F.push([0, 2 + 2 * k, 2 + (2 * k + 1) % 10, 2 + (2 * k + 2) % 10]);
        F.push([1, 2 + (2 * k + 1) % 10, 2 + (2 * k + 2) % 10, 2 + (2 * k + 3) % 10]);
      }
    }
    var big = 0; V.forEach(function (v) { big = Math.max(big, Math.sqrt(dot(v, v))); });
    V = V.map(function (v) { return mul(v, 1 / big); });
    var faces = F.map(function (idx) {
      var pts = idx.map(function (i) { return V[i]; }), c = [0, 0, 0];
      pts.forEach(function (p) { c = add(c, p); }); c = mul(c, 1 / pts.length);
      var n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
      if (dot(n, c) < 0) n = mul(n, -1);
      var top = (d === 6) ? mul(add(pts[0], pts[1]), 0.5) : pts[0], t = sub(top, c);
      var u = norm(sub(t, mul(n, dot(t, n)))), r = cross(u, n), inR = 9;
      for (var i = 0; i < pts.length; i++) {
        var p0 = pts[i], p1 = pts[(i + 1) % pts.length], e = norm(sub(p1, p0)), c2 = cross(sub(c, p0), e);
        inR = Math.min(inR, Math.sqrt(dot(c2, c2)));
      }
      return { idx: idx, c: c, n: n, u: u, r: r, inR: inR, sides: pts.length, label: 0 };
    });
    // Number the faces so opposite faces add up to sides + 1, scattered so neighbours are not in order.
    var N = faces.length;
    if (d === 4) faces.forEach(function (f, i) { f.label = i + 1; });
    else {
      var half = N / 2, step = 3, pair = 0;
      while (gcd(step, half) !== 1) step++;
      faces.forEach(function (f, i) {
        if (f.label) return;
        var j = 0, best = 2;
        faces.forEach(function (g, q) { var s = dot(f.n, g.n); if (q !== i && s < best) { best = s; j = q; } });
        var low = ((pair * step) % half) + 1; pair++;
        f.label = pair % 2 ? low : N + 1 - low; faces[j].label = N + 1 - f.label;
      });
    }
    var byLabel = {}; faces.forEach(function (f) { byLabel[f.label] = f; });
    return (shapes[d] = { d: d, V: V, faces: faces, byLabel: byLabel });
  }

  // The turn that brings a face to the front of the screen, text upright, with a little tilt so you see the shape.
  function faceUp(f) {
    var M = [[f.r[0], f.u[0], f.n[0]], [f.r[1], f.u[1], f.n[1]], [f.r[2], f.u[2], f.n[2]]];
    var R = [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]]; // transpose
    var q = matq(R);
    q = qmul(qaxis([0, 1, 0], rnd(-0.22, 0.22)), q);
    q = qmul(qaxis([1, 0, 0], rnd(0.1, 0.26)), q);
    return qmul(qaxis([0, 0, 1], rnd(-0.2, 0.2)), q);
  }

  /* ---------- Drawing ---------- */
  var LIGHT = norm([-0.3, 0.5, 0.85]), HALF = norm(add(LIGHT, [0, 0, 1]));
  function rgb(c) { return 'rgb(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ')'; }

  function drawDie(ctx, sh, q, cx, cy, R, glow, label) {
    var m = qmat(q), rv = sh.V.map(function (v) { return mvec(m, v); });
    function P(p) { var f = CAM / (CAM - p[2]); return [cx + p[0] * R * f, cy - p[1] * R * f]; }
    var g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 2.3);
    g.addColorStop(0, 'rgba(' + (glow ? glow.rgb : LOOK.glow) + ',' + (0.3 + (glow ? glow.a : 0)) + ')'); g.addColorStop(1, 'rgba(' + LOOK.glow + ',0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 2.3, 0, TAU); ctx.fill();
    sh.faces.forEach(function (f) {
      var n = mvec(m, f.n), c = mvec(m, f.c);
      if (dot(n, sub([0, 0, CAM], c)) <= 0) return;
      var pts = f.idx.map(function (i) { return P(rv[i]); });
      var diff = Math.max(0, dot(n, LIGHT)), spec = Math.pow(Math.max(0, dot(n, HALF)), 26), t = 0.12 + 0.88 * diff;
      ctx.beginPath(); pts.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.closePath();
      ctx.fillStyle = rgb([LOOK.dark[0] + (LOOK.lit[0] - LOOK.dark[0]) * t, LOOK.dark[1] + (LOOK.lit[1] - LOOK.dark[1]) * t, LOOK.dark[2] + (LOOK.lit[2] - LOOK.dark[2]) * t]);
      ctx.fill();
      if (spec > 0.02) { ctx.fillStyle = 'rgba(255,150,150,' + (spec * 0.38).toFixed(3) + ')'; ctx.fill(); }
      ctx.lineWidth = Math.max(1, R * 0.028); ctx.lineJoin = 'round'; ctx.strokeStyle = LOOK.edge; ctx.stroke();
      // The number, laid flat on the face by stretching it between three projected points.
      var k = 0.01, pc = P(c), pr = P(add(c, mul(mvec(m, f.r), k))), pu = P(add(c, mul(mvec(m, f.u), k)));
      var txt = String(f.label), size = f.inR * (f.sides === 3 ? 1.12 : f.sides === 4 ? 0.95 : 0.85) * (txt.length > 1 ? 0.86 : 1) * 100;
      var alpha = clamp(0.35 + 0.65 * n[2], 0, 1);
      ctx.save();
      ctx.translate(pc[0], pc[1]);
      ctx.transform((pr[0] - pc[0]) / k / 100, (pr[1] - pc[1]) / k / 100, -(pu[0] - pc[0]) / k / 100, -(pu[1] - pc[1]) / k / 100, 0, 0);
      ctx.font = LOOK.font.replace('100px', size.toFixed(1) + 'px'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(' + LOOK.number[0] + ',' + LOOK.number[1] + ',' + LOOK.number[2] + ',' + alpha.toFixed(3) + ')';
      if (n[2] > 0.7) { ctx.shadowColor = 'rgba(' + LOOK.glow + ',0.9)'; ctx.shadowBlur = R * 0.12; }
      ctx.fillText(txt, 0, size * 0.04);
      if ((f.label === 6 || f.label === 9) && sh.d > 6) { var w = ctx.measureText(txt).width; ctx.fillRect(-w / 2, size * 0.48, w, size * 0.07); }
      ctx.restore();
    });
  }

  /* ---------- The table (overlay) ---------- */
  var ui = null, S = null;
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function build() {
    if (ui) return;
    ui = {};
    ui.root = h('div', 'd3'); ui.root.setAttribute('role', 'dialog'); ui.root.setAttribute('aria-modal', 'true'); ui.root.setAttribute('aria-label', 'Dice roll');
    ui.canvas = h('canvas'); ui.canvas.setAttribute('aria-hidden', 'true');
    ui.hint = h('p', 'd3-hint'); ui.hint.innerHTML = '<b>Drag</b> the die and let go to throw it. <b>How you throw</b> decides the roll';
    var top = h('div', 'd3-top'); top.appendChild(ui.hint);
    ui.x = h('button', 'd3-x', 'Close'); ui.x.type = 'button';
    ui.cap = h('p', 'mono d3-cap'); ui.cap.setAttribute('role', 'status'); ui.cap.setAttribute('aria-live', 'polite');
    ui.go = h('button', 'd3-go', 'Roll for me'); ui.go.type = 'button';
    var bot = h('div', 'd3-bottom'); bot.appendChild(ui.cap); bot.appendChild(ui.go);
    [ui.canvas, top, ui.x, bot].forEach(function (n) { ui.root.appendChild(n); });
    document.body.appendChild(ui.root);
    ui.ctx = ui.canvas.getContext('2d');

    ui.canvas.addEventListener('pointerdown', down);
    ui.canvas.addEventListener('pointermove', move);
    ui.canvas.addEventListener('pointerup', up);
    ui.canvas.addEventListener('pointercancel', up);
    ui.go.addEventListener('click', function () { if (S && S.state === 'idle') autoThrow(); });
    ui.x.addEventListener('click', function () { close(); });
    ui.root.addEventListener('click', function (e) { if (S && S.state === 'done' && e.target === ui.canvas) close(); });
    document.addEventListener('keydown', function (e) { if (S && e.key === 'Escape') { e.preventDefault(); close(); } });
    window.addEventListener('resize', function () { if (S) layout(); });
    if (document.fonts && document.fonts.load) { try { document.fonts.load('700 20px "Hanken Grotesk"'); } catch (e) { /* ignore */ } }
  }

  function layout() {
    var w = window.innerWidth, hgt = window.innerHeight, dpr = Math.min(2, window.devicePixelRatio || 1), n = S.dice.length;
    S.w = w; S.h = hgt; S.dpr = dpr;
    ui.canvas.width = Math.round(w * dpr); ui.canvas.height = Math.round(hgt * dpr);
    var base = Math.min(w, hgt) * 0.17, R = base * (n === 1 ? 1 : n <= 3 ? 0.82 : n <= 6 ? 0.66 : 0.5);
    var cols = Math.min(n, Math.max(1, Math.floor((w * 0.92) / (R * 2.7)))), rows = Math.ceil(n / cols), gx = R * 2.7, gy = R * 2.7;
    S.R = R;
    S.dice.forEach(function (d, i) {
      var c = i % cols, r = Math.floor(i / cols), inRow = r === rows - 1 ? n - r * cols : cols;
      d.home = [w / 2 + (c - (inRow - 1) / 2) * gx, hgt * 0.45 + (r - (rows - 1) / 2) * gy];
      if (S.state === 'idle' || S.state === 'done') d.pos = d.home.slice();
    });
    S.minX = R * 1.4; S.maxX = w - R * 1.4; S.minY = R * 1.4 + 40; S.maxY = hgt - R * 1.4 - 90;
  }

  function open() {
    build();
    ui.prevFocus = document.activeElement;
    ui.root.className = 'd3 on';
    ui.cap.textContent = ''; ui.cap.className = 'mono d3-cap';
    ui.hint.hidden = false;
    document.documentElement.style.overflow = 'hidden';
  }
  function close() {
    if (!S) return;
    finish(true);
    clearTimeout(S.closeT); cancelAnimationFrame(S.raf);
    S = null;
    ui.root.className = 'd3';
    document.documentElement.style.overflow = '';
    if (ui.prevFocus && ui.prevFocus.focus) { try { ui.prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  function roll(r, label, cb) {
    if (!r || !r.vals || !SIDES[r.d] || r.vals.length > MAX_DICE || !r.vals.length) return false;
    var ctx;
    try { var t = document.createElement('canvas'); ctx = t.getContext('2d'); } catch (e) { ctx = null; }
    if (!ctx) return false;
    if (S) close();
    open();
    var sh = shape(r.d);
    S = { r: r, label: label, cb: cb, sh: sh, state: 'idle', called: false, dice: [], last: 0, t: 0, raf: 0, closeT: 0 };
    r.vals.forEach(function (v) {
      var f = sh.byLabel[v] || sh.faces[0];
      S.dice.push({ val: v, q: randomQ(), qt: faceUp(f), pos: [0, 0], home: [0, 0], vel: [0, 0], lift: 0, idle: [rnd(-1, 1), rnd(-1, 1), rnd(-0.4, 0.4)], idleW: rnd(0.25, 0.5) });
    });
    layout();
    ui.go.focus({ preventScroll: true });
    if (REDUCED) { S.dice.forEach(function (d) { d.q = d.qt; }); finish(false); draw(); return true; }
    S.last = performance.now(); S.raf = requestAnimationFrame(frame);
    return true;
  }

  /* ---------- Input ---------- */
  function down(e) {
    if (!S || S.state !== 'idle') return;
    e.preventDefault();
    try { ui.canvas.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    S.state = 'drag'; ui.root.classList.add('drag');
    var t0 = performance.now(), hh = mix(mix(mix(0x9e3779b9, e.clientX * 16), e.clientY * 16), 1);
    S.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: t0, hh: hh, n: 0, s: [{ t: t0, x: e.clientX, y: e.clientY }] };
  }
  function move(e) {
    if (!S || S.state !== 'drag' || e.pointerId !== S.drag.id) return;
    var dx = e.clientX - S.drag.x, dy = e.clientY - S.drag.y, now = performance.now();
    S.drag.x = e.clientX; S.drag.y = e.clientY;
    S.drag.s.push({ t: now, x: e.clientX, y: e.clientY }); if (S.drag.s.length > 8) S.drag.s.shift();
    // The whole path counts: every point and the moment (in thousandths of a second) the finger was there.
    S.drag.hh = mix(mix(mix(S.drag.hh, e.clientX * 16), e.clientY * 16), (now - S.drag.t0) * 1000); S.drag.n++;
    S.dice.forEach(function (d) {
      d.pos[0] = clamp(d.pos[0] + dx, S.minX, S.maxX); d.pos[1] = clamp(d.pos[1] + dy, S.minY, S.maxY);
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > 0.01) d.q = qnorm(qmul(qaxis([dy, dx, 0], dist / S.R), d.q)); // rolls under your finger
    });
  }
  function up(e) {
    if (!S || S.state !== 'drag' || e.pointerId !== S.drag.id) return;
    ui.root.classList.remove('drag');
    var s = S.drag.s, a = s[0], b = s[s.length - 1], now = performance.now(), vx = 0, vy = 0;
    for (var i = 0; i < s.length; i++) if (now - s[i].t < 120) { a = s[i]; break; }
    var dt = Math.max(16, b.t - a.t);
    vx = (b.x - a.x) / dt * 1000; vy = (b.y - a.y) / dt * 1000;
    var moved = Math.hypot(b.x - S.drag.x0, b.y - S.drag.y0), speed = Math.hypot(vx, vy);
    var real = true;
    if (moved < 8 || speed < 380) { // a tap or a lazy drop still rolls, but there is no real throw to read, so it keeps the site's roll
      var ang = speed > 60 ? Math.atan2(vy, vx) : rnd(0, TAU), sp = rnd(1100, 1700);
      vx = Math.cos(ang) * sp; vy = Math.sin(ang) * sp; real = false;
    }
    // Stir the way it left the hand into the path hash: speed and direction, how long it was held, and where it was let go.
    var base = S.drag.hh;
    base = mix(base, vx); base = mix(base, vy); base = mix(base, (now - S.drag.t0) * 1000); base = mix(base, S.drag.n);
    base = mix(base, b.x * 16); base = mix(base, b.y * 16);
    throwDice(vx, vy, real ? base : null);
  }
  function autoThrow() { var ang = rnd(0, TAU), sp = rnd(1300, 2000); throwDice(Math.cos(ang) * sp, Math.sin(ang) * sp); }

  // A real throw decides the numbers. If anything goes wrong the site's own roll stands, so a roll is never lost.
  function applyThrow(base) {
    var r = S.r;
    if (base == null || typeof r.redo !== 'function') return;
    try {
      var us = S.dice.map(function (d, i) { return dieUnit(base, i, d.pos, d.q); });
      r.redo(us);
      if (!r.vals || r.vals.length !== S.dice.length) return;
      S.dice.forEach(function (d, i) { d.val = r.vals[i]; d.qt = faceUp(S.sh.byLabel[d.val] || S.sh.faces[0]); });
    } catch (e) { /* keep the roll the site already made */ }
  }

  function throwDice(vx, vy, base) {
    applyThrow(base);
    var speed = clamp(Math.hypot(vx, vy), 500, 2600);
    var k = speed / Math.max(1, Math.hypot(vx, vy)); vx *= k; vy *= k;
    S.dice.forEach(function (d) {
      var spread = S.dice.length > 1 ? 0.28 : 0.08;
      d.vel = [vx * rnd(0.8, 1.2) + rnd(-1, 1) * speed * spread, vy * rnd(0.8, 1.2) + rnd(-1, 1) * speed * spread];
      d.axis = norm([vy, vx, rnd(-0.5, 0.5) * speed / 2.5 + 1e-3]);
      d.theta = clamp(speed / S.R * 0.9, 3 * Math.PI, 11 * Math.PI) + rnd(0, 2 * Math.PI);
      d.T = rnd(1.7, 2.15) + speed / 2600 * 0.35;
      d.q0 = d.q;
      var qEnd = qmul(qaxis(d.axis, d.theta), d.q0);
      d.corr = qnorm(qmul(d.qt, qinv(qEnd)));
      d.start = d.pos.slice(); d.hopN = rnd(2.8, 3.6);
    });
    S.t = 0; S.state = 'fly';
    ui.root.classList.add('rolling');
  }

  /* ---------- Loop ---------- */
  function frame(ts) {
    if (!S) return;
    var dt = Math.min(0.05, (ts - S.last) / 1000 || 0.016); S.last = ts;
    update(dt); draw();
    S.raf = requestAnimationFrame(frame);
  }
  function update(dt) {
    var i, d;
    if (S.state === 'idle') {
      for (i = 0; i < S.dice.length; i++) { d = S.dice[i]; d.q = qnorm(qmul(qaxis(d.idle, d.idleW * dt), d.q)); }
    } else if (S.state === 'fly') {
      S.t += dt;
      var all = true;
      for (i = 0; i < S.dice.length; i++) {
        d = S.dice[i];
        var tau = clamp(S.t / d.T, 0, 1);
        if (tau < 1) all = false;
        var ang = d.theta * (1 - Math.pow(1 - tau, 2.2)), free = qmul(qaxis(d.axis, ang), d.q0);
        d.q = qnorm(qmul(qslerp(QI, d.corr, smooth((tau - 0.3) / 0.7)), free));
        d.pos[0] += d.vel[0] * dt; d.pos[1] += d.vel[1] * dt;
        var fr = Math.exp(-2.4 * dt); d.vel[0] *= fr; d.vel[1] *= fr;
        if (d.pos[0] < S.minX) { d.pos[0] = S.minX; d.vel[0] = Math.abs(d.vel[0]) * 0.6; }
        if (d.pos[0] > S.maxX) { d.pos[0] = S.maxX; d.vel[0] = -Math.abs(d.vel[0]) * 0.6; }
        if (d.pos[1] < S.minY) { d.pos[1] = S.minY; d.vel[1] = Math.abs(d.vel[1]) * 0.6; }
        if (d.pos[1] > S.maxY) { d.pos[1] = S.maxY; d.vel[1] = -Math.abs(d.vel[1]) * 0.6; }
        var sm = smooth((tau - 0.5) / 0.5);
        d.pos[0] += (d.home[0] - d.pos[0]) * sm * Math.min(1, dt * 9); d.pos[1] += (d.home[1] - d.pos[1]) * sm * Math.min(1, dt * 9);
        d.lift = 0.4 * Math.abs(Math.sin(tau * Math.PI * d.hopN)) * Math.pow(1 - tau, 1.4);
        if (tau >= 1) { d.q = d.qt; d.pos = d.home.slice(); d.lift = 0; }
      }
      if (all) finish(false);
    } else if (S.state === 'drag') {
      for (i = 0; i < S.dice.length; i++) S.dice[i].lift += (0.12 - S.dice[i].lift) * Math.min(1, dt * 12);
    }
    if (S.state === 'idle') for (i = 0; i < S.dice.length; i++) S.dice[i].lift = 0.02 * Math.sin(S.last / 600 + i);
  }

  function finish(instant) {
    if (!S || S.called) return;
    S.called = true;
    var wasState = S.state;
    S.state = 'done';
    if (instant && wasState !== 'done') S.dice.forEach(function (d) { d.q = d.qt; d.pos = d.home.slice(); d.lift = 0; });
    var r = S.r, cls = r.cls || '';
    ui.cap.textContent = S.label + ': ' + r.txt; ui.cap.className = 'mono d3-cap ' + cls;
    ui.root.classList.remove('drag'); ui.root.classList.remove('rolling'); ui.root.classList.add('done');
    S.glow = cls.indexOf('nat20') >= 0 ? { rgb: '125,255,154', a: 0.35 } : cls.indexOf('nat1') >= 0 ? { rgb: '255,40,40', a: 0.4 } : { rgb: LOOK.glow, a: 0.2 };
    try { if (typeof S.cb === 'function') S.cb(); } catch (e) { /* the roll is already decided and logged by the caller */ }
    if (!instant) S.closeT = setTimeout(close, 3200);
  }

  function draw() {
    if (!S) return;
    var ctx = ui.ctx, dpr = S.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S.w, S.h);
    var order = S.dice.slice().sort(function (a, b) { return a.pos[1] - b.pos[1]; });
    order.forEach(function (d) {
      var R = S.R * (1 + d.lift);
      drawDie(ctx, S.sh, d.q, d.pos[0], d.pos[1], R, S.state === 'done' ? S.glow : null);
    });
  }

  window.GEH_Dice3D = { roll: roll, look: LOOK, _mix: mix, _toUnit: toUnit, _dieUnit: dieUnit, _shape: shape, _state: function () { return S; }, _qmat: qmat, _mvec: mvec };
})();
