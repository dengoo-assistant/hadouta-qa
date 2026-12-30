/* ==========================================================
   حدوتة QA — v2
   نفس بيانات النسخة الأصلية + غرفة حيّة (MQTT) + بريزنس
   ========================================================== */
'use strict';
(function () {

  /* ---------------- constants ---------------- */
  var LS_WHO = 'hadoutaQA.who';           // مشترك مع النسخة الأصلية
  var LS_STATE = 'hadoutaQA.sel.v1';      // مشترك مع النسخة الأصلية
  var LS_THEME = 'hdqa2.theme';
  var STATUSES = ['جديد', 'اتسلّم', 'إعادة اختبار', 'اتحلت', 'لسه فيها مشكلة'];
  var ST_CLASS = { 'جديد': 'new', 'اتسلّم': 'delivered', 'إعادة اختبار': 'retest', 'اتحلت': 'fixed', 'لسه فيها مشكلة': 'broken' };
  var AREA_LABEL = { site: 'الموقع', dash: 'الداشبورد' };
  var SEV_CLASS = { 'عالي': '', 'متوسط': 'mid', 'منخفض': 'low' };
  var PALETTE = ['#8C2F45', '#0E7490', '#7C3AED', '#15803D', '#B45309', '#BE123C', '#1D4ED8', '#0F766E'];
  var PRESENCE_BROKER = 'wss://broker.emqx.io:8084/mqtt';
  var BROKERS = [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://public:public@public.cloud.shiftr.io'
  ];
  var ROOM_DEFAULT = 'qauy7g';

  /* ---------------- helpers ---------------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ar(n) { try { return Number(n).toLocaleString('ar-EG'); } catch (e) { return String(n); } }
  function initials(name) {
    var p = String(name || '؟').trim().split(/\s+/).filter(Boolean);
    if (!p.length) return '؟';
    if (p.length === 1) return p[0].slice(0, 2);
    return (p[0][0] || '') + (p[1][0] || '');
  }
  function colorFor(name) {
    var h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  function nowTxt(ts) {
    if (!ts) return '';
    var d = new Date(ts), diff = (Date.now() - ts) / 1000;
    if (diff < 60) return 'دلوقتي';
    if (diff < 3600) return 'من ' + ar(Math.round(diff / 60)) + ' دقيقة';
    if (diff < 86400) return 'من ' + ar(Math.round(diff / 3600)) + ' ساعة';
    return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' });
  }
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._tm);
    t._tm = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
  }

  /* ---------------- state ---------------- */
  var S = {
    items: [],
    byKey: {},
    state: {},          // key -> {note,status,retest,by,ts,h}
    filters: { q: '', area: 'all', kind: 'all', sev: 'all', status: 'all', deliver: 'all' },
    sort: 'num',
    open: null,
    spot: null,
    peers: new Map(),
    room: { on: false, code: null, topic: null, remoteCount: 0, lastTs: 0, broker: '' },
    dirty: false
  };
  function stableId() {
    try {
      var k = localStorage.getItem('hdqa2.uid');
      if (!k) { k = 'u' + Math.random().toString(36).slice(2, 10); localStorage.setItem('hdqa2.uid', k); }
      return k;
    } catch (e) { return 'u' + Math.random().toString(36).slice(2, 10); }
  }
  var ME = { name: '', key: stableId(), color: PALETTE[0], cur: { i: null, rx: .5, ry: .5, nx: .5, ny: .2 }, act: { t: 'idle' } };

  /* ---------------- data ---------------- */
  function parseItemsFromHtml(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var out = [];
    Array.prototype.forEach.call(doc.querySelectorAll('article.card'), function (el) {
      var q = function (s) { var x = el.querySelector(s); return x ? x.textContent.trim() : ''; };
      var did = '', expect = '', actual = '';
      Array.prototype.forEach.call(el.querySelectorAll('dl > div'), function (d) {
        var dt = (d.querySelector('dt') || {}).textContent || '';
        var dd = (d.querySelector('dd') || {}).textContent || '';
        dt = dt.trim();
        if (dt === 'ما فعلته') did = dd.trim();
        else if (dt === 'المتوقع') expect = dd.trim();
        else if (dt === 'ما حدث فعلاً') actual = dd.trim();
      });
      var img = el.querySelector('figure.shot img');
      var ev = [];
      Array.prototype.forEach.call(el.querySelectorAll('.ev a'), function (a) {
        ev.push({ t: a.textContent.trim(), h: a.getAttribute('href') || '' });
      });
      var cb = el.querySelector('input.pick-cb');
      out.push({
        id: el.id, key: cb ? (cb.getAttribute('data-id') || '') : '',
        num: q('.card-top .num'), title: q('h3'), screen: q('p.screen'),
        area: el.getAttribute('data-area'), kind: el.getAttribute('data-kind'),
        sev: el.getAttribute('data-sev'), deliver: el.getAttribute('data-deliver') === '1' ? 1 : 0,
        did: did, expect: expect, actual: actual,
        img: img ? img.getAttribute('src') : '', cap: q('figure.shot figcaption'),
        ev: ev
      });
    });
    return out;
  }

  function loadItems() {
    return fetch('../index.html', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.text(); })
      .then(function (t) {
        var items = parseItemsFromHtml(t);
        if (items.length < 100) throw new Error('few items');
        return items;
      })
      .catch(function () {
        return fetch('data.json', { cache: 'no-store' }).then(function (r) { return r.json(); });
      });
  }

  function indexItems() {
    S.byKey = {};
    S.items.forEach(function (it) { if (it.key) S.byKey[it.key] = it; });
  }

  function loadState() {
    try { S.state = JSON.parse(localStorage.getItem(LS_STATE) || '{}') || {}; }
    catch (e) { S.state = {}; }
  }
  var saveTm = 0;
  function saveState() {
    try { localStorage.setItem(LS_STATE, JSON.stringify(S.state)); } catch (e) { }
  }
  function stOf(key) {
    return S.state[key] || (S.state[key] = {});
  }
  function statusOf(it) {
    var s = S.state[it.key];
    return (s && s.status) || it.status || 'جديد';
  }
  function noteOf(it) {
    var s = S.state[it.key];
    return (s && s.note) || '';
  }

  /* ---------------- computed ---------------- */
  function matches(it, ignore) {
    var f = S.filters;
    if (ignore !== 'q' && f.q) {
      var q = f.q.toLowerCase();
      var hay = (it.title + ' ' + it.screen + ' ' + it.did + ' ' + it.expect + ' ' + it.actual + ' ' + it.key + ' ' + noteOf(it)).toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    if (ignore !== 'area' && f.area !== 'all' && it.area !== f.area) return false;
    if (ignore !== 'kind' && f.kind !== 'all' && it.kind !== f.kind) return false;
    if (ignore !== 'sev' && f.sev !== 'all' && it.sev !== f.sev) return false;
    if (ignore !== 'status' && f.status !== 'all' && statusOf(it) !== f.status) return false;
    if (ignore !== 'deliver' && f.deliver !== 'all' && String(it.deliver) !== f.deliver) return false;
    return true;
  }
  function visible() {
    var arr = S.items.filter(function (it) { return matches(it); });
    if (S.sort === 'sev') {
      var w = { 'عالي': 0, 'متوسط': 1, 'منخفض': 2 };
      arr.sort(function (a, b) { return (w[a.sev] - w[b.sev]) || (a.id > b.id ? 1 : -1); });
    } else if (S.sort === 'status') {
      var o = {}; STATUSES.forEach(function (s, i) { o[s] = i; });
      arr.sort(function (a, b) { return (o[statusOf(a)] - o[statusOf(b)]) || (a.id > b.id ? 1 : -1); });
    }
    return arr;
  }

  /* ---------------- render: stats + filters ---------------- */
  function counts() {
    var c = { total: S.items.length, status: {}, area: {}, kind: {}, sev: {}, deliver: { '0': 0, '1': 0 } };
    STATUSES.forEach(function (s) { c.status[s] = 0; });
    S.items.forEach(function (it) {
      c.status[statusOf(it)] = (c.status[statusOf(it)] || 0) + 1;
      c.area[it.area] = (c.area[it.area] || 0) + 1;
      c.kind[it.kind] = (c.kind[it.kind] || 0) + 1;
      c.sev[it.sev] = (c.sev[it.sev] || 0) + 1;
      c.deliver[it.deliver] = (c.deliver[it.deliver] || 0) + 1;
    });
    return c;
  }

  function paintStats() {
    var c = counts();
    var fixed = c.status['اتحلت'] || 0;
    var retest = c.status['إعادة اختبار'] || 0;
    var broken = c.status['لسه فيها مشكلة'] || 0;
    var open = c.total - fixed;
    var highOpen = 0;
    S.items.forEach(function (it) { if (it.sev === 'عالي' && statusOf(it) !== 'اتحلت') highOpen++; });
    $('#sTotal').textContent = ar(c.total);
    $('#sFixed').textContent = ar(fixed);
    $('#sOpen').textContent = ar(open);
    $('#sBroken').textContent = ar(highOpen);
    $('#lgFixed').textContent = ar(fixed);
    $('#lgRetest').textContent = ar(retest);
    $('#lgBroken').textContent = ar(broken);
    $('#lgNew').textContent = ar(c.status['جديد'] || 0);
    var p = $('#prog').children;
    p[0].style.width = (fixed / c.total * 100) + '%';
    p[1].style.width = (retest / c.total * 100) + '%';
    p[2].style.width = (broken / c.total * 100) + '%';
    var upd = 0;
    Object.keys(S.state).forEach(function (k) { if (S.state[k] && S.state[k].ts) upd = Math.max(upd, S.state[k].ts); });
    $('#statsUpd').textContent = upd ? 'آخر تعديل ' + nowTxt(upd) : 'لسه مفيش تعديل';
  }

  function paintFilterCounts() {
    var c = counts();
    $$('.chips .chip').forEach(function (b) {
      var f = b.getAttribute('data-f'), v = b.getAttribute('data-v'), n = 0;
      if (f === 'deliver') n = v === 'all' ? c.total : c.deliver[v] || 0;
      else if (f === 'area') n = v === 'all' ? c.total : c.area[v] || 0;
      else if (f === 'kind') n = v === 'all' ? c.total : c.kind[v] || 0;
      else if (f === 'sev') n = v === 'all' ? c.total : c.sev[v] || 0;
      else if (f === 'status') n = v === 'all' ? c.total : c.status[v] || 0;
      var el = b.querySelector('b');
      if (el) el.textContent = (v === 'all') ? '' : ar(n);
      if (el && v === 'all') el.style.display = 'none';
      b.classList.toggle('on', S.filters[f] === v);
    });
  }

  function paintActiveFilters() {
    var box = $('#activeFilters'), out = [];
    var labels = { area: 'المكان', kind: 'النوع', sev: 'الخطورة', status: 'الحالة', deliver: 'التسليم' };
    ['deliver', 'area', 'kind', 'sev', 'status'].forEach(function (f) {
      if (S.filters[f] !== 'all') {
        var v = S.filters[f];
        var txt = f === 'area' ? AREA_LABEL[v] : f === 'deliver' ? 'للتسليم' : v;
        out.push('<span class="af">' + labels[f] + ': ' + esc(txt) + '<button data-clear="' + f + '" aria-label="شيل">×</button></span>');
      }
    });
    if (S.filters.q) out.push('<span class="af">بحث: ' + esc(S.filters.q) + '<button data-clear="q" aria-label="شيل">×</button></span>');
    box.innerHTML = out.join('');
  }

  /* ---------------- render: list ---------------- */
  function viewerFaces(key) {
    var out = [];
    S.peers.forEach(function (p) {
      if (p.cur && p.cur.i === key) out.push(p);
    });
    if (!out.length) return '';
    return '<div class="viewers">' + out.slice(0, 4).map(function (p) {
      return '<span class="face" style="background:' + p.color + '" title="' + esc(p.name) + '">' + esc(initials(p.name)) + '</span>';
    }).join('') + '</div>';
  }

  function itemHtml(it) {
    var st = statusOf(it);
    var note = noteOf(it);
    var sevCls = SEV_CLASS[it.sev] || '';
    var kindCls = it.kind === 'سيكيورتي' ? ' sec' : '';
    var tag = '<span class="tag sev ' + (it.sev === 'عالي' ? '' : sevCls) + '">' + esc(it.sev) + '</span>';
    return '<article class="item sev-' + esc(it.sev) + '" data-item="' + esc(it.key) + '" id="it-' + esc(it.key) + '" style="animation-delay:' + Math.min(120, (parseInt(it.id.replace(/\D/g, ''), 10) || 0) % 12 * 8) + 'ms">' +
      '<div class="it-top">' +
      '<span class="it-num">' + esc(it.num) + '</span>' + tag +
      '<span class="tag kind' + kindCls + '">' + esc(it.kind) + '</span>' +
      '<span class="tag area">' + esc(AREA_LABEL[it.area] || it.area) + '</span>' +
      (it.deliver ? '<span class="tag dlv">للتسليم</span>' : '') +
      '<span class="it-sp"></span>' + viewerFaces(it.key) +
      '<span class="st-pill st-' + ST_CLASS[st] + '"><i></i>' + esc(st) + '</span>' +
      '</div>' +
      '<h3>' + esc(it.title) + '</h3>' +
      (it.screen ? '<p class="scr"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M3 9h18"/></svg>' + esc(it.screen) + '</p>' : '') +
      '<p class="act">' + esc(it.actual) + '</p>' +
      (note ? '<p class="note-prev">' + esc(note) + '</p>' : '') +
      '<div class="it-foot">' +
      '<select class="mini-select" data-status-for="' + esc(it.key) + '" aria-label="حالة البند">' +
      STATUSES.map(function (s) { return '<option' + (s === st ? ' selected' : '') + '>' + s + '</option>'; }).join('') +
      '</select>' +
      '<button class="ghost-btn' + (note ? ' has' : '') + '" data-open="' + esc(it.key) + '">' +
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h16M4 12h16M4 19h10"/></svg>' +
      (note ? 'ملاحظة' : 'تفاصيل وملاحظة') + '</button>' +
      '</div></article>';
  }

  var renderTimer = 0;
  function renderList(immediate) {
    clearTimeout(renderTimer);
    var run = function () {
      var arr = visible();
      var list = $('#list');
      if (!arr.length) {
        list.innerHTML = '<div class="empty"><b>مفيش بنود مطابقة</b>جرّب تشيل فلتر أو تدوّر بكلمة تانية.</div>';
      } else {
        list.innerHTML = arr.map(itemHtml).join('');
      }
      $('#listCount').textContent = ar(arr.length) + ' من ' + ar(S.items.length) + ' بند';
      paintActiveFilters();
      applyWatchMarks();
    };
    if (immediate) run(); else renderTimer = setTimeout(run, 90);
  }

  function paintListTitle() {
    var f = S.filters, parts = [];
    if (f.status !== 'all') parts.push(f.status);
    if (f.area !== 'all') parts.push(AREA_LABEL[f.area]);
    if (f.kind !== 'all') parts.push(f.kind);
    if (f.sev !== 'all') parts.push('خطورة ' + f.sev);
    if (f.deliver !== 'all') parts.push('للتسليم');
    $('#listTitle').textContent = parts.length ? parts.join(' · ') : 'كل البنود';
  }

  /* ---------------- drawer ---------------- */
  function openItem(key) {
    var it = S.byKey[key];
    if (!it) return;
    S.open = key;
    var st = statusOf(it);
    $('#drNum').textContent = it.num;
    $('#drSev').textContent = it.sev;
    $('#drSev').className = 'tag sev ' + (it.sev === 'عالي' ? '' : SEV_CLASS[it.sev] || '');
    $('#drKind').textContent = it.kind;
    $('#drKind').className = 'tag kind' + (it.kind === 'سيكيورتي' ? ' sec' : '');
    $('#drArea').textContent = AREA_LABEL[it.area] || it.area;
    $('#drTitle').textContent = it.title;
    $('#drScreen').innerHTML = it.screen ? esc(it.screen) : '';
    $('#drDid').textContent = it.did;
    $('#drExpect').textContent = it.expect;
    $('#drActual').textContent = it.actual;
    var img = $('#drImg');
    if (it.img) { img.src = it.img; img.alt = it.title; img.hidden = false; } else { img.hidden = true; img.removeAttribute('src'); }
    $('#drEv').innerHTML = it.ev.length
      ? it.ev.map(function (e) { return '<a href="' + esc(e.h) + '" target="_blank" rel="noopener">🔗 ' + esc(e.t) + '</a>'; }).join('')
      : '';
    var sel = $('#drStatus');
    sel.innerHTML = STATUSES.map(function (s) { return '<option' + (s === st ? ' selected' : '') + '>' + s + '</option>'; }).join('');
    var rec = S.state[key] || {};
    $('#drNote').value = rec.note || '';
    $('#drRetest').value = rec.retest || '';
    $('#drMeta').textContent = rec.ts ? ('آخر تعديل: ' + (rec.by || 'حد') + ' · ' + nowTxt(rec.ts)) : 'مفيش تعديل لسه';
    var scrim = $('#scrim');
    scrim.hidden = false;
    requestAnimationFrame(function () { scrim.classList.add('show'); });
    $('#drawer').hidden = false;
    requestAnimationFrame(function () { $('#drawer').classList.add('show'); });
    setAct({ t: 'item', v: key });
    setHashItem(key);
    applyWatchMarks();
    paintDrawerViewers();
  }
  function closeItem() {
    S.open = null;
    setHashItem(null);
    $('#drawer').classList.remove('show');
    $('#scrim').classList.remove('show');
    setTimeout(function () {
      if (!S.open) { $('#drawer').hidden = true; $('#scrim').hidden = true; }
    }, 300);
    setAct({ t: 'idle' });
  }

  /* ---------------- editing ---------------- */
  var saveHintTm;
  function touch(key, patch) {
    var rec = stOf(key);
    Object.keys(patch).forEach(function (k) { rec[k] = patch[k]; });
    rec.by = ME.name || rec.by || '';
    rec.ts = Date.now();
    saveState();
    paintStats();
    paintFilterCounts();
    renderList();
    if (S.open === key) $('#drMeta').textContent = 'آخر تعديل: ' + (rec.by || 'حد') + ' · دلوقتي';
    var hint = $('#savedHint');
    hint.classList.add('on');
    clearTimeout(saveHintTm);
    saveHintTm = setTimeout(function () { hint.classList.remove('on'); }, 1400);
    publishPatch(key);
    scheduleFullPublish();
    if (S.open === key) { applyWatchMarks(); paintDrawerViewers(); }
  }

  /* ---------------- theme ---------------- */
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem(LS_THEME, t); } catch (e) { }
  }

  /* ==========================================================
     ROOM (MQTT) — نفس بروكر وتوبيك النسخة الأصلية
     ========================================================== */
  var R = { mq: null, status: 'off', lastErr: '', published: '', guard: '' };
  var P = { mq: null, on: false, sent: 0, recv: 0, lastRecv: 0, subOk: false, granted: null, err: '' };

  function hashParam(name) {
    var m = (location.hash || '').match(new RegExp('[#&]' + name + '=([A-Za-z0-9_-]{1,64})'));
    return m ? m[1] : null;
  }
  function setHashItem(key) {
    var base = (location.hash || '').replace(/[#&]i=[A-Za-z0-9_-]+/, '');
    if (!base || base === '#') base = '#r=' + roomCode();
    if (key) base += '&i=' + key;
    try { history.replaceState(null, '', location.pathname + location.search + base); } catch (e) { }
  }
  function roomCode() {
    var m = (location.hash || '').match(/[#&]r=([A-Za-z0-9_-]{4,64})/);
    return m ? m[1] : ROOM_DEFAULT;
  }
  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function topicFor(code) {
    if (code && code.length > 8) return Promise.resolve('hdqa/' + code);
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode('hadouta-qa-room:' + code))
        .then(function (b) { return 'hdqa2/' + hex(b).slice(0, 24); });
    }
    return Promise.resolve('hdqa2/' + code);
  }
  function setLive(on, txt) {
    var p = $('#livePill');
    p.classList.toggle('on', !!on);
    p.classList.toggle('off', !on);
    $('#liveTxt').textContent = txt;
  }
  function tryBroker(i) {
    return new Promise(function (resolve) {
      if (!window.mqtt || i >= BROKERS.length) { resolve(null); return; }
      var url = BROKERS[i], done = false, client = null;
      R.tried = (R.tried || []).concat(url);
      var tm = setTimeout(function () { fin(false, 'مهلة الاتصال'); }, 5200);
      function fin(ok, why) {
        if (done) return; done = true; clearTimeout(tm);
        if (ok) { resolve({ client: client, url: url }); return; }
        R.lastErr = why || '';
        try { if (client) client.end(true); } catch (e) { }
        tryBroker(i + 1).then(resolve);
      }
      try {
        client = window.mqtt.connect(url, { connectTimeout: 5000, reconnectPeriod: 0, clientId: 'hdqa2_' + Math.random().toString(36).slice(2, 10) });
      } catch (e) { fin(false, 'خطأ اتصال'); return; }
      client.on('connect', function () { fin(true); });
      client.on('error', function (e) { fin(false, String((e && e.message) || e || '').slice(0, 60)); });
    });
  }

  var reconnectTm = 0;
  function forceReconnect(why) {
    if (reconnectTm) return;
    reconnectTm = setTimeout(function () { reconnectTm = 0; }, 6000);
    try { if (R.mq) R.mq.end(true); } catch (e) { }
    R.mq = null; R.status = 'off'; S.room.on = false;
    setLive(false, 'بيعيد الاتصال…');
    setTimeout(function () { connectRoom(); }, 1200);
  }

  function connectRoom(tries) {
    tries = tries || 0;
    if (!window.mqtt) {
      if (tries < 20) { setTimeout(function () { connectRoom(tries + 1); }, 400); return; }
      setLive(false, 'المزامنة مش محمّلة'); return;
    }
    var code = roomCode();
    S.room.code = code;
    topicFor(code).then(function (topic) {
      S.room.topic = topic;
      return tryBroker(0).then(function (res) {
        if (!res) {
          setLive(false, 'الغرفة مش متاحة');
          return;
        }
        R.mq = res.client;
        R.status = 'on';
        S.room.on = true;
        R.broker = res.url || '';
        res.client.on('message', onRoomMessage);
        res.client.on('close', function () {
          R.status = 'off'; S.room.on = false;
          setLive(false, 'الاتصال قفل');
          setTimeout(connectRoom, 2500);
        });
        res.client.on('error', function () { });
        RTC.sigTopic = sigTopic();
        res.client.subscribe([topic, pTopic(), sigTopic()], { qos: 0 }, function (err, granted) {
          R.subErr = err ? String(err.message || err) : '';
          R.subOk = !err;
          R.granted = granted || [];
          var nsub = noteSub();
          if (nsub) {
            res.client.subscribe(nsub, { qos: 1 }, function (e2) {
              N.subOk = !e2;
              N.subErr = e2 ? String(e2.message || e2) : '';
              if (!e2) setTimeout(noteReseed, 2500);
            });
          }
          setLive(true, err ? 'الغرفة مش متاحة' : 'متصّل بالغرفة');
          connectPresence();
          rtcAnnounce();
          setInterval(rtcAnnounce, 5000);
          publishPresence(true);

        });
      });
    });
  }

  function onRoomMessage(topic, payload) {
    R.recv = (R.recv || 0) + 1;
    R.raw = R.recv;
    R.lastMsgAt = Date.now();
    R.lastRaw = String(payload).slice(0, 120);
    if (isNoteTopic(topic)) { onNoteMessage(topic, payload); return; }
    var d;
    try { d = JSON.parse(String(payload)); } catch (e) { return; }
    if (!d) return;
    if (d.s) { rtcOnSignal(d); return; }
    if (d.p || d.presence) { onPeerPacket(d); return; }
    if (d.patch) { ingestPatch(d.patch, d.by, d.ts); return; }
    if (d.items) { ingestRoom(d.items, d.by, d.ts); }
  }

  function ingestRoom(items, by, ts) {
    S.room.remoteCount = (items || []).length;
    S.room.lastTs = Math.max(S.room.lastTs, ts || 0);
    var changed = false;
    (items || []).forEach(function (rec) {
      if (!rec || !rec.i) return;
      var cur = S.state[rec.i] || {};
      if ((rec.ts || 0) >= (cur.ts || 0)) {
        S.state[rec.i] = { note: rec.n || '', status: rec.s || '', retest: rec.r || '', by: rec.by || '', ts: rec.ts || 0, h: rec.h || [] };
        changed = true;
      }
    });
    if (changed) {
      saveState();
      paintStats(); paintFilterCounts(); renderList();
      if (S.open) refreshDrawerValues();
    }
  }
  function ingestPatch(list, by, ts) {
    var changed = false;
    (list || []).forEach(function (rec) {
      if (!rec || !rec.i) return;
      var cur = S.state[rec.i] || {};
      if ((rec.ts || 0) >= (cur.ts || 0)) {
        S.state[rec.i] = { note: rec.n || '', status: rec.s || '', retest: rec.r || '', by: rec.by || by || '', ts: rec.ts || ts || 0, h: rec.h || [] };
        changed = true;
      }
    });
    if (changed) {
      saveState(); paintStats(); paintFilterCounts(); renderList();
      if (S.open) refreshDrawerValues();
    }
  }
  function refreshDrawerValues() {
    var rec = S.state[S.open] || {};
    var n = $('#drNote'), r = $('#drRetest');
    if (document.activeElement !== n) n.value = rec.note || '';
    if (document.activeElement !== r) r.value = rec.retest || '';
    var st = (rec.status) || (S.byKey[S.open] || {}).status || 'جديد';
    if (document.activeElement !== $('#drStatus')) $('#drStatus').value = st;
    $('#drMeta').textContent = rec.ts ? ('آخر تعديل: ' + (rec.by || 'حد') + ' · ' + nowTxt(rec.ts)) : 'مفيش تعديل لسه';
  }

  function publishPatch(key) {
    if (!R.mq || !S.room.topic) return false;
    var v = S.state[key] || {};
    var item = { i: key, n: v.note || '', s: v.status || '', r: v.retest || '', by: v.by || ME.name || '', ts: v.ts || Date.now(), h: v.h || [] };
    try {
      R.mq.publish(S.room.topic, JSON.stringify({ v: 3, patch: [item], by: ME.name || '', ts: Date.now() }), { qos: 0 });
      return true;
    } catch (e) { return false; }
  }
  var fullTm = 0, fullQueued = false;
  function scheduleFullPublish() {
    if (fullTm) { fullQueued = true; return; }
    fullTm = setTimeout(function () {
      fullTm = 0;
      publishState();
      if (fullQueued) { fullQueued = false; scheduleFullPublish(); }
    }, 2400);
  }
  function publishState() {
    if (!R.mq || !S.room.topic) return false;
    var items = Object.keys(S.state).map(function (k) {
      var v = S.state[k] || {};
      return { i: k, n: v.note || '', s: v.status || '', r: v.retest || '', by: v.by || ME.name || '', ts: v.ts || Date.now(), h: v.h || [] };
    }).filter(function (x) { return x.n || x.s || x.r; });
    if (!items.length) return false;
    if (S.room.remoteCount && items.length < S.room.remoteCount) {
      toast('الغرفة فيها ' + ar(S.room.remoteCount) + ' بند معدّل — حدّث الصفحة الأول');
      return false;
    }
    var sig = JSON.stringify(items);
    if (sig === R.published) return false;
    try {
      R.mq.publish(S.room.topic, JSON.stringify({ v: 2, items: items, by: ME.name || '', ts: Date.now() }), { retain: true, qos: 0 });
      R.published = sig;
      return true;
    } catch (e) { return false; }
  }

  /* ==========================================================
     PRESENCE
     ========================================================== */
  function realPeers() {
    var out = [];
    S.peers.forEach(function (p) { out.push(p); });
    return out;
  }
  function setAct(a) {
    if (JSON.stringify(ME.act) === JSON.stringify(a)) return;
    ME.act = a;
    paintRoster();
    publishPresence(true);
  }
  var PRESENCE_MS = 80;

  function pTopic() {
    if (!S.room.topic) return null;
    return S.room.topic.replace(/^hdqa2\//, 'hdqa2p/').replace(/^hdqa\//, 'hdqap/') + '/p';
  }


  /* ---------- WebRTC presence (signaling over the room MQTT link) ---------- */
  var RTC = { peers: {}, ready: false, sigTopic: null };

  function sigTopic() {
    if (!S.room.topic) return null;
    return S.room.topic.replace(/^hdqa2\//, 'hdqa2s/').replace(/^hdqa\//, 'hdqas/') + '/sig';
  }

  function sigSend(obj) {
    if (!R.mq || !RTC.sigTopic) return;
    try { R.mq.publish(RTC.sigTopic, JSON.stringify(obj), { qos: 0 }); } catch (e) { }
  }

  function rtcOpenChannels() {
    var n = 0;
    Object.keys(RTC.peers).forEach(function (k) { if (RTC.peers[k].dc && RTC.peers[k].dc.readyState === 'open') n++; });
    return n;
  }

  function rtcInitPeer(peerKey, initiator) {
    if (RTC.peers[peerKey]) return RTC.peers[peerKey];
    var rec = { pc: null, dc: null, initiator: initiator };
    try {
      var pc = new RTCPeerConnection({
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
          { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
          { urls: 'turns:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' }
        ],
        iceCandidatePoolSize: 4
      });
      rec.pc = pc;
      pc.onicecandidate = function (e) {
        if (e.candidate) sigSend({ s: 'ice', f: ME.key, t: peerKey, d: e.candidate });
      };
      pc.onconnectionstatechange = function () {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          rtcDrop(peerKey);
        }
      };
      if (initiator) {
        var dc = pc.createDataChannel('pres', { ordered: false, maxRetransmits: 0 });
        rtcBindChannel(peerKey, dc);
        pc.createOffer().then(function (off) {
          return pc.setLocalDescription(off).then(function () {
            sigSend({ s: 'offer', f: ME.key, t: peerKey, d: off });
          });
        }).catch(function () { });
      } else {
        pc.ondatachannel = function (e) { rtcBindChannel(peerKey, e.channel); };
      }
      rec.timer = setTimeout(function () {
        if (!rec.dc || rec.dc.readyState !== 'open') rtcDrop(peerKey);
      }, 15000);
      RTC.peers[peerKey] = rec;
    } catch (e) { return null; }
    return rec;
  }

  function rtcBindChannel(peerKey, dc) {
    var rec = RTC.peers[peerKey];
    if (!rec) return;
    rec.dc = dc;
    dc.onopen = function () {
      if (rec.timer) { clearTimeout(rec.timer); rec.timer = 0; }
      RTC.ready = true;
      publishPresence(true);
      paintRoster();
    };
    dc.onmessage = function (ev) {
      try {
        var d = JSON.parse(ev.data);
        if (d && d.p) { P.recv++; P.lastRecv = Date.now(); onPeerPacket(d, 'mqtt'); }
      } catch (e) { }
    };
    dc.onclose = function () { rec.dc = null; };
  }

  function rtcDrop(peerKey) {
    var rec = RTC.peers[peerKey];
    if (!rec) return;
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = 0; }
    try { if (rec.dc) rec.dc.close(); } catch (e) { }
    try { if (rec.pc) rec.pc.close(); } catch (e) { }
    delete RTC.peers[peerKey];
  }

  function rtcOnSignal(d) {
    if (!d || !d.s || !d.f || d.f === ME.key) return;
    if (d.t && d.t !== ME.key) return;
    var from = d.f;
    if (d.s === 'hi') {
      if (String(ME.key) < String(from)) {
        var rec = rtcInitPeer(from, true);
        if (rec && rec.pc && rec.pc.signalingState === 'stable' && !rec.offered) {
          rec.offered = true;
        }
      }
      return;
    }
    if (d.s === 'offer') {
      var r = rtcInitPeer(from, false);
      if (!r || !r.pc) return;
      r.pc.setRemoteDescription(new RTCSessionDescription(d.d)).then(function () {
        return r.pc.createAnswer();
      }).then(function (ans) {
        return r.pc.setLocalDescription(ans).then(function () {
          sigSend({ s: 'answer', f: ME.key, t: from, d: ans });
        });
      }).catch(function () { });
      return;
    }
    if (d.s === 'answer') {
      var r2 = RTC.peers[from];
      if (r2 && r2.pc) r2.pc.setRemoteDescription(new RTCSessionDescription(d.d)).catch(function () { });
      return;
    }
    if (d.s === 'ice') {
      var r3 = RTC.peers[from];
      if (r3 && r3.pc) r3.pc.addIceCandidate(new RTCIceCandidate(d.d)).catch(function () { });
    }
  }

  function rtcAnnounce() {
    sigSend({ s: 'hi', f: ME.key, w: ME.name, c: ME.color });
  }

  function connectPresence() {
    if (!window.mqtt || !S.room.topic) return;
    var pt = pTopic();
    if (!pt) return;
    try {
      var c = window.mqtt.connect(PRESENCE_BROKER, {
        connectTimeout: 6000, reconnectPeriod: 2000, keepalive: 30,
        clean: false, clientId: 'hdqap_' + stableId()
      });
      P.mq = c;
      c.on('connect', function () {
        P.on = true;
        P.err = '';
        c.subscribe(pt, { qos: 1 }, function (err, granted) {
          P.subOk = !err;
          P.granted = granted || [];
          if (err) P.err = String(err.message || err);
          publishPresence(true);
        });
      });
      c.on('message', function (t, pl) {
        var d;
        try { d = JSON.parse(String(pl)); } catch (e) { return; }
        if (d && d.p) { P.recv++; P.lastRecv = Date.now(); onPeerPacket(d, 'mqtt'); }
      });
      c.on('close', function () { P.on = false; });
      c.on('error', function (e) { P.err = String((e && e.message) || e || '').slice(0, 60); });
    } catch (e) { P.on = false; P.err = String(e).slice(0, 60); }
  }

  function publishPresence(force) {
    if (!R.mq || !S.room.topic) return;
    var now = Date.now();
    if (!force && now - (publishPresence._last || 0) < PRESENCE_MS) {
      if (!publishPresence._t) {
        publishPresence._t = setTimeout(function () {
          publishPresence._t = 0;
          publishPresence(false);
        }, PRESENCE_MS);
      }
      return;
    }
    publishPresence._last = now;
    var c = ME.cur || {};
    var pkt = {
      p: 1, w: ME.name || 'زائر', k: ME.key, c: ME.color,
      i: c.i || '', x: c.rx != null ? Math.round(c.rx * 1000) / 1000 : 0,
      y: c.ry != null ? Math.round(c.ry * 1000) / 1000 : 0,
      nx: c.nx != null ? Math.round(c.nx * 10000) / 10000 : 0,
      ny: c.ny != null ? Math.round(c.ny * 10000) / 10000 : 0,
      a: ME.act, t: now
    };
    P.sent++;
    var body = JSON.stringify(pkt);
    var sentRtc = 0;
    Object.keys(RTC.peers).forEach(function (k) {
      var r = RTC.peers[k];
      if (r.dc && r.dc.readyState === 'open') {
        try { r.dc.send(body); sentRtc++; } catch (e) { }
      }
    });
    if (sentRtc > 0) return;
    if (P.mq && P.on) {
      try { P.mq.publish(pTopic(), body, { qos: 1 }); return; } catch (e) { }
    }
    try { R.mq.publish(pTopic(), body, { qos: 0 }); } catch (e) { }
  }

  function onPeerPacket(d, via) {
    if (!d) return;
    var who = d.w || d.who;
    if (!who) return;
    var key = d.k || who;
    if (key === ME.key) return;
    var p = S.peers.get(key) || { k: key, pos: null };
    p.name = who;
    p.color = d.c || d.col || colorFor(who);
    if (d.i !== undefined || d.x !== undefined) {
      p.cur = { i: d.i || null, rx: d.x, ry: d.y, nx: d.nx, ny: d.ny };
      p.hasCur = true;
    } else if (d.cur) {
      p.cur = d.cur; p.hasCur = true;
    }
    p.act = d.a || d.act || { t: 'idle' };
    p.ts = Date.now();
    p.via = via || p.via || 'mqtt';
    if (!p.since) p.since = p.ts;
    var isNew = !S.peers.has(key);
    S.peers.set(key, p);
    if (isNew) {
      paintRoster(); paintFacepile();
      noteReseed();
      toast(who + ' دخل الغرفة', 1800);
    } else {
      paintRosterThrottled();
    }
    startCursorLoop();
    applyWatchMarks();
    paintDrawerViewers();
  }

  /* ---------- cursors: smooth interpolated rendering ---------- */
  function peerPos(p) {
    if (p.cur && p.cur.i) {
      var el = document.getElementById('it-' + p.cur.i);
      if (el) {
        var r = el.getBoundingClientRect();
        return { x: r.left + (p.cur.rx || 0) * r.width, y: r.top + (p.cur.ry || 0) * r.height };
      }
    }
    if (p.cur && typeof p.cur.nx === 'number' && p.cur.nx) {
      var W = document.documentElement.clientWidth;
      var H = Math.max(document.documentElement.scrollHeight, 1);
      return { x: p.cur.nx * W, y: p.cur.ny * H - window.scrollY };
    }
    return null;
  }

  var curNodes = {}, RAF = null;
  function startCursorLoop() {
    if (RAF) return;
    RAF = setInterval(tickCursors, 30);
  }
  function stopCursorLoop() {
    if (RAF) { clearInterval(RAF); RAF = null; }
  }
  function tickCursors() {
    var box = $('#cursors');
    var W = document.documentElement.clientWidth, H = window.innerHeight;
    var seen = {}, any = false;
    S.peers.forEach(function (p, k) {
      seen[k] = 1;
      var tgt = peerPos(p);
      if (!tgt) return;
      any = true;
      if (!p.pos) p.pos = { x: tgt.x, y: tgt.y };
      var dx = tgt.x - p.pos.x, dy = tgt.y - p.pos.y;
      var d2 = dx * dx + dy * dy;
      if (d2 < 1.2) { p.pos.x = tgt.x; p.pos.y = tgt.y; }
      else { p.pos.x += dx * 0.3; p.pos.y += dy * 0.3; }
      var node = curNodes[k];
      if (!node) {
        node = document.createElement('div');
        node.className = 'cur';
        node.innerHTML = '<svg class="arrow" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">' +
          '<path d="M4 2.5l16.5 7.4-7.2 2.2-2.2 7.2z" fill="' + p.color + '" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
          '<span class="lbl" style="--cc:' + p.color + '">' + esc(p.name) + '</span>';
        box.appendChild(node);
        curNodes[k] = node;
      }
      var x = Math.max(4, Math.min(W - 10, p.pos.x));
      var y = p.pos.y, edge = '';
      if (y < 0) { y = 6; edge = 'top'; }
      else if (y > H - 12) { y = H - 30; edge = 'bottom'; }
      node.classList.toggle('edge', !!edge);
      node.setAttribute('data-edge', edge);
      node.classList.toggle('spot', S.spot === k);
      node.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
    });
    Object.keys(curNodes).forEach(function (k) {
      if (!seen[k]) { curNodes[k].remove(); delete curNodes[k]; }
    });
    if (!any || !S.peers.size) stopCursorLoop();
  }

  function paintDrawerViewers() {
    var box = $('#drViewers');
    if (!box) return;
    if (!S.open) { box.innerHTML = ''; return; }
    var out = [];
    S.peers.forEach(function (p) {
      if (p.cur && p.cur.i === S.open) {
        out.push('<span class="face" style="background:' + p.color + '" title="' + esc(p.name) + '">' + esc(initials(p.name)) + '</span>');
      }
    });
    box.innerHTML = out.join('');
  }

  function applyWatchMarks() {
    $$('.item.watched').forEach(function (el) { el.classList.remove('watched'); el.style.removeProperty('--wcol'); });
    S.peers.forEach(function (p) {
      if (!p.cur || !p.cur.i) return;
      var el = document.getElementById('it-' + p.cur.i);
      if (!el) return;
      el.classList.add('watched');
      el.style.setProperty('--wcol', p.color);
    });
    $$('.viewers').forEach(function (v) { v.remove(); });
    S.peers.forEach(function (p) {
      if (!p.cur || !p.cur.i) return;
      var el = document.getElementById('it-' + p.cur.i);
      if (!el) return;
      var host = el.querySelector('.it-top');
      if (!host) return;
      var sp = host.querySelector('.st-pill');
      var div = document.createElement('div');
      div.className = 'viewers';
      div.innerHTML = '<span class="face" style="background:' + p.color + '" title="' + esc(p.name) + '">' + esc(initials(p.name)) + '</span>';
      host.insertBefore(div, sp);
    });
  }

  function prunePeers() {
    var now = Date.now(), changed = false;
    S.peers.forEach(function (p, k) {
      if (now - p.ts > 12000) { S.peers.delete(k); changed = true; }
    });
    if (changed) { paintRoster(); paintFacepile(); applyWatchMarks(); paintDrawerViewers(); }
  }

  /* ---------- roster ---------- */
  function actText(p) {
    var a = p.act || {};
    var it = a.v ? S.byKey[a.v] : null;
    if (a.t === 'typing') return 'بيكتب في ' + (a.f === 'retest' ? 'إعادة اختبار' : 'ملاحظة') + ' ' + (it ? 'البند ' + it.num : '');
    if (a.t === 'item') return 'فاتح ' + (it ? 'البند ' + it.num : a.v);
    if (a.t === 'note') return 'بيحط نوت على الشاشة';
    if (a.t === 'noting') return 'بيكتب نوت';
    if (a.t === 'search') return 'بيدوّر: ' + a.v;
    if (a.t === 'filter') return 'بيفلتر: ' + a.v;
    return 'بيتصفح';
  }
  var rosterTm = 0;
  function paintRosterThrottled() {
    clearTimeout(rosterTm);
    rosterTm = setTimeout(paintRoster, 120);
  }
  function paintRoster() {
    var box = $('#rosterList');
    var peers = [];
    S.peers.forEach(function (p) { peers.push(p); });
    peers.sort(function (a, b) { return b.ts - a.ts; });
    $('#rosterN').textContent = ar(peers.length);
    if (!peers.length) {
      box.innerHTML = '<div class="roster-empty">مفيش حد تاني متصل دلوقتي.<br>أول ما حد يفتح اللينك، هتشوف مؤشره هنا.</div>';
      return;
    }
    box.innerHTML = peers.map(function (p) {
      return '<div class="peer' + (S.spot === p.k ? ' spot' : '') + '" data-peer="' + esc(p.k) + '" style="--pc:' + p.color + '">' +
        '<span class="face" style="background:' + p.color + '">' + esc(initials(p.name)) + '</span>' +
        '<span class="pmeta"><span class="pname">' + esc(p.name) + (p.via === 'rtc' ? '<em class="rtc">مباشر</em>' : '') + '</span>' +
        '<span class="pact">' + esc(actText(p)) + ' · متصل من ' + esc(sinceTxt(p.since)) + '</span></span>' +
        '<button class="go" data-go="' + esc(p.k) + '">روح</button>' +
        '</div>';
    }).join('');
  }
  function sinceTxt(ts) {
    if (!ts) return 'الآن';
    var m = Math.floor((Date.now() - ts) / 60000);
    if (m < 1) return 'دلوقتي';
    if (m === 1) return 'دقيقة';
    if (m < 60) return ar(m) + ' دقيقة';
    return ar(Math.floor(m / 60)) + ' ساعة';
  }
  function paintFacepile() {
    var box = $('#facepile');
    var peers = [];
    S.peers.forEach(function (p) { peers.push(p); });
    var html = peers.slice(0, 4).map(function (p) {
      return '<span class="face" style="background:' + p.color + '" title="' + esc(p.name) + '">' + esc(initials(p.name)) + '</span>';
    }).join('');
    if (ME.name) html = '<span class="face" style="background:' + ME.color + '" title="' + esc(ME.name) + ' (انت)">' + esc(initials(ME.name)) + '</span>' + html;
    box.innerHTML = html;
  }

  /* ---------- spotlight ---------- */
  var spotTm = 0;
  function spotlight(key) {
    S.spot = (S.spot === key) ? null : key;
    var p = S.peers.get(S.spot);
    clearTimeout(spotTm);
    $$('.item.spot').forEach(function (el) { el.classList.remove('spot'); });
    if (p && p.cur && p.cur.i) {
      var el = document.getElementById('it-' + p.cur.i);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('spot');
        el.style.setProperty('--wcol', p.color);
        spotTm = setTimeout(function () {
          var e2 = document.getElementById('it-' + p.cur.i);
          if (e2) e2.classList.remove('spot');
        }, 2000);
      }
    }
    paintRoster();
    startCursorLoop();
    toast(S.spot ? ('سبوت لايت على ' + (p ? p.name : '')) : 'قفل السبوت لايت', 1500);
  }

  /* ==========================================================
     NOTES — نوتس زي فيجما، مثبتة على إحداثيات الصفحة
     ========================================================== */
  var LS_NOTES = 'hdqa2.notes.v1';
  var N = { map: new Map(), mode: false, open: null, pending: null, subOk: false, subErr: '' };

  function noteTopic() {
    if (!S.room.topic) return null;
    return S.room.topic.replace(/^hdqa2\//, 'hdqa2n/').replace(/^hdqa\//, 'hdqan/') + '/n';
  }
  function noteSub() {
    var t = noteTopic();
    return t ? t + '/+' : null;
  }
  function isNoteTopic(t) {
    t = String(t || '');
    return t.indexOf('hdqa2n/') === 0 || t.indexOf('hdqan/') === 0;
  }
  function loadNotes() {
    try {
      var arr = JSON.parse(localStorage.getItem(LS_NOTES) || '[]');
      (arr || []).forEach(function (r) { if (r && r.id) N.map.set(r.id, r); });
    } catch (e) { }
  }
  var notesSaveTm = 0;
  function saveNotes() {
    clearTimeout(notesSaveTm);
    notesSaveTm = setTimeout(function () {
      try {
        var arr = [];
        N.map.forEach(function (r) { arr.push(r); });
        arr.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
        if (arr.length > 400) arr = arr.slice(arr.length - 400);
        localStorage.setItem(LS_NOTES, JSON.stringify(arr));
      } catch (e) { }
    }, 200);
  }
  function liveNotes() {
    var out = [];
    N.map.forEach(function (r) { if (!r.del && r.t) out.push(r); });
    out.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    return out;
  }
  function notePub(rec) {
    var base = noteTopic();
    if (!base || !R.mq) return false;
    try {
      R.mq.publish(base + '/' + rec.id, JSON.stringify(rec), { qos: 1, retain: true });
      return true;
    } catch (e) { return false; }
  }
  function noteClear(id) {
    var base = noteTopic();
    if (!base || !R.mq) return false;
    try { R.mq.publish(base + '/' + id, '', { qos: 1, retain: true }); return true; }
    catch (e) { return false; }
  }
  var reseedTm = 0;
  function noteReseed() {
    if (reseedTm) return;
    reseedTm = setTimeout(function () { reseedTm = 0; }, 15000);
    liveNotes().forEach(function (r) { notePub(r); });
  }
  function addNote(x, y, text) {
    var rec = {
      id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      x: Math.round(x), y: Math.round(y), t: text,
      by: ME.name || 'حد', c: ME.color, ts: Date.now()
    };
    N.map.set(rec.id, rec);
    saveNotes(); renderNotes();
    var ok = notePub(rec);
    toast(ok ? 'النوت اتثبتت في الغرفة' : 'النوت اتثبتت عندك — المزامنة مش متاحة دلوقتي', 1800);
    return rec;
  }
  function delNote(id) {
    var rec = N.map.get(id) || { id: id };
    rec.del = true; rec.ts = Date.now();
    N.map.set(id, rec);
    N.open = null;
    saveNotes(); renderNotes();
    noteClear(id);
    toast('النوت اتمسحت', 1400);
  }
  function onNoteMessage(topic, payload) {
    var id = String(topic || '').split('/').pop();
    if (!id) return;
    var raw = payload == null ? '' : String(payload);
    if (!raw.length) {                       // رسالة فاضية = مسح
      var cur = N.map.get(id);
      if (cur && !cur.del) { cur.del = true; cur.ts = Date.now(); N.map.set(id, cur); saveNotes(); renderNotes(); }
      return;
    }
    var rec;
    try { rec = JSON.parse(raw); } catch (e) { return; }
    if (!rec || typeof rec !== 'object') return;
    rec.id = id;
    var old = N.map.get(id);
    if (old && old.del && (old.ts || 0) >= (rec.ts || 0)) {   // نوت متمسح رجع تاني — امسحه تاني
      if (Date.now() - (N.rekill || 0) > 6000) { N.rekill = Date.now(); noteClear(id); }
      return;
    }
    if (old && !old.del && (old.ts || 0) > (rec.ts || 0)) return;
    N.map.set(id, rec);
    saveNotes(); renderNotes();
  }

  function headH() {
    var h = $('.top');
    return h ? Math.round(h.getBoundingClientRect().height) : 60;
  }

  function renderNotes() {
    var layer = $('#notesLayer');
    if (!layer) return;
    var arr = liveNotes();
    var W = document.documentElement.clientWidth;
    var H = window.innerHeight;
    var sx = window.scrollX || 0, sy = window.scrollY || 0;
    var top = headH() + 4;
    var out = [];
    arr.forEach(function (r) {
      var x = (r.x || 0) - sx;
      var y = (r.y || 0) - sy;
      if (y < top || y > H - 2) return;               // برة الشاشة أو تحت الهيدر
      if (x < -20 || x > W + 20) return;
      x = Math.max(16, Math.min(W - 16, x));
      var open = N.open === r.id;
      var col = r.c || '#8C2F45';
      var bw = Math.min(238, W - 24);
      var lx = 16;
      if (x + 16 + bw > W - 8) lx = -(bw + 16);
      if (x + lx < 8) lx = 8 - x;
      if (x + lx + bw > W - 8) lx = W - 8 - bw - x;
      var up = y > H - 220 ? ' up' : '';
      var bstyle = 'left:' + lx.toFixed(0) + 'px;width:' + bw.toFixed(0) + 'px';
      out.push('<div class="note-pin' + (open ? ' open' : '') + '" data-note="' + esc(r.id) + '" style="left:' + x.toFixed(1) + 'px;top:' + y.toFixed(1) + 'px;--nc:' + esc(col) + '">' +
        '<button type="button" class="np-dot" data-note="' + esc(r.id) + '" title="نوت ' + esc(r.by || '') + '">' + esc(initials(r.by || '?')) + '</button>' +
        '<div class="np-bubble' + up + '" style="' + bstyle + '">' +
        '<div class="np-head"><i style="background:' + esc(col) + '"></i><b>' + esc(r.by || 'حد') + '</b><span>' + esc(nowTxt(r.ts)) + '</span></div>' +
        '<p class="np-txt">' + esc(r.t) + '</p>' +
        '<div class="np-acts"><button type="button" data-del="' + esc(r.id) + '">مسح النوت</button></div>' +
        '</div></div>');
    });
    layer.innerHTML = out.join('');
    layer.onclick = function (e) {
      var del = e.target.closest ? e.target.closest('[data-del]') : null;
      if (del) { delNote(del.getAttribute('data-del')); return; }
      var pin = e.target.closest ? e.target.closest('[data-note]') : null;
      if (pin) {
        var id = pin.getAttribute('data-note');
        N.open = (N.open === id) ? null : id;
        renderNotes();
      }
    };
  }

  function setNoteMode(on) {
    N.mode = !!on;
    document.body.classList.toggle('note-mode', N.mode);
    var cat = $('#noteCatcher');
    if (cat) cat.hidden = !N.mode;
    var hint = $('#noteHint');
    if (hint) hint.hidden = !N.mode;
    var b = $('#noteBtn');
    if (b) b.classList.toggle('on', N.mode);
    var f = $('#noteFab');
    if (f) f.classList.toggle('on', N.mode);
    if (N.mode) { N.open = null; renderNotes(); setAct({ t: 'note' }); }
    else setAct({ t: 'idle' });
  }

  function openComposer(dx, dy, cx, cy) {
    var box = $('#noteComposer');
    if (!box) return;
    N.pending = { x: dx, y: dy };
    $('#ncWho').textContent = ME.name || 'انت';
    var av = $('#ncAv');
    av.textContent = initials(ME.name || '?');
    av.style.background = ME.color;
    $('#ncWhere').textContent = 'في المكان ده';
    $('#ncText').value = '';
    box.hidden = false;
    var W = window.innerWidth, H = window.innerHeight;
    var bw = 250, bh = 150;
    var left = Math.max(10, Math.min(W - bw - 10, cx - 24));
    var top = cy + 14;
    if (top + bh > H - 10) top = Math.max(headH() + 8, cy - bh - 14);
    box.style.left = left + 'px';
    box.style.top = top + 'px';
    setTimeout(function () { $('#ncText').focus(); }, 30);
    setAct({ t: 'noting' });
  }
  function saveComposer() {
    var box = $('#noteComposer');
    if (!box || box.hidden) return;
    var txt = $('#ncText').value.trim();
    var p = N.pending;
    box.hidden = true;
    N.pending = null;
    setAct({ t: 'idle' });
    if (p && txt) addNote(p.x, p.y, txt);
  }
  function cancelComposer() {
    var box = $('#noteComposer');
    if (box) box.hidden = true;
    N.pending = null;
    setAct({ t: 'idle' });
  }

  function bindNotes() {
    var cat = $('#noteCatcher');
    if (cat) cat.addEventListener('click', function (e) {
      e.preventDefault();
      var x = (e.clientX || 0) + (window.scrollX || 0);
      var y = (e.clientY || 0) + (window.scrollY || 0);
      var cx = e.clientX || 0, cy = e.clientY || 0;
      setNoteMode(false);
      openComposer(x, y, cx, cy);
    });
    var nb = $('#noteBtn');
    if (nb) nb.addEventListener('click', function () { setNoteMode(!N.mode); });
    var fab = $('#noteFab');
    if (fab) fab.addEventListener('click', function () { setNoteMode(!N.mode); });
    var save = $('#ncSave');
    if (save) save.addEventListener('click', saveComposer);
    var cancel = $('#ncCancel');
    if (cancel) cancel.addEventListener('click', cancelComposer);
    var ta = $('#ncText');
    if (ta) ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveComposer(); return; }
      if (e.key === 'Escape') { e.preventDefault(); cancelComposer(); return; }
      e.stopPropagation();
    });
    document.addEventListener('pointerdown', function (e) {
      var box = $('#noteComposer');
      if (!box || box.hidden) return;
      if (e.target && e.target.closest && e.target.closest('#noteComposer')) return;
      saveComposer();
    }, true);
  }

  /* ==========================================================
     SELF POINTER / ACTIVITY
     ========================================================== */
  var moveTm = 0;
  document.addEventListener('pointermove', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-item]') : null;
    if (el) {
      var r = el.getBoundingClientRect();
      ME.cur = { i: el.getAttribute('data-item'), rx: (e.clientX - r.left) / Math.max(r.width, 1), ry: (e.clientY - r.top) / Math.max(r.height, 1) };
    } else {
      var W = Math.max(document.documentElement.clientWidth, 1);
      var H = Math.max(document.documentElement.scrollHeight, 1);
      ME.cur = { i: null, nx: e.clientX / W, ny: (e.clientY + window.scrollY) / H };
    }
    clearTimeout(moveTm);
    moveTm = setTimeout(function () { publishPresence(); }, 30);
  }, { passive: true });

  /* ==========================================================
     EVENTS
     ========================================================== */
  function bind() {
    // search
    var q = $('#q');
    q.addEventListener('input', function () {
      S.filters.q = q.value.trim();
      renderList();
      if (S.filters.q) setAct({ t: 'search', v: S.filters.q });
      else setAct({ t: 'idle' });
    });

    // filters
    $$('.chips').forEach(function (group) {
      group.addEventListener('click', function (e) {
        var b = e.target.closest('.chip');
        if (!b) return;
        var f = b.getAttribute('data-f'), v = b.getAttribute('data-v');
        S.filters[f] = v;
        paintFilterCounts(); paintListTitle(); renderList();
        var txt = f === 'area' ? (AREA_LABEL[v] || 'الكل') : (f === 'deliver' ? (v === 'all' ? 'الكل' : 'للتسليم') : v);
        setAct(v === 'all' ? { t: 'idle' } : { t: 'filter', v: txt });
      });
    });
    $('#clearF').addEventListener('click', function () {
      S.filters = { q: '', area: 'all', kind: 'all', sev: 'all', status: 'all', deliver: 'all' };
      $('#q').value = '';
      paintFilterCounts(); paintListTitle(); renderList(); setAct({ t: 'idle' });
    });
    $('#activeFilters').addEventListener('click', function (e) {
      var b = e.target.closest('[data-clear]');
      if (!b) return;
      var f = b.getAttribute('data-clear');
      S.filters[f] = 'all';
      if (f === 'q') { S.filters.q = ''; $('#q').value = ''; }
      paintFilterCounts(); paintListTitle(); renderList();
    });

    // sort
    $('#sortSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-sort]');
      if (!b) return;
      S.sort = b.getAttribute('data-sort');
      $$('#sortSeg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderList();
    });

    // list interactions
    var list = $('#list');
    list.addEventListener('click', function (e) {
      var open = e.target.closest('[data-open]');
      if (open) { openItem(open.getAttribute('data-open')); return; }
      var card = e.target.closest('.item');
      if (card && !e.target.closest('select,button,a')) openItem(card.getAttribute('data-item'));
    });
    list.addEventListener('change', function (e) {
      var sel = e.target.closest('[data-status-for]');
      if (!sel) return;
      var key = sel.getAttribute('data-status-for');
      touch(key, { status: sel.value });
      toast('اتحدّثت حالة ' + (S.byKey[key] ? 'البند ' + S.byKey[key].num : '') + ': ' + sel.value, 1600);
    });

    // drawer
    $('#drClose').addEventListener('click', closeItem);
    $('#scrim').addEventListener('click', closeItem);
    $('#drStatus').addEventListener('change', function () {
      if (S.open) touch(S.open, { status: this.value });
    });
    var noteTm = 0;
    $('#drNote').addEventListener('input', function () {
      var v = this.value;
      setAct({ t: 'typing', v: S.open, f: 'note' });
      clearTimeout(noteTm);
      noteTm = setTimeout(function () { if (S.open) touch(S.open, { note: v }); }, 400);
    });
    var retTm = 0;
    $('#drRetest').addEventListener('input', function () {
      var v = this.value;
      setAct({ t: 'typing', v: S.open, f: 'retest' });
      clearTimeout(retTm);
      retTm = setTimeout(function () { if (S.open) touch(S.open, { retest: v }); }, 400);
    });
    $('#drNote').addEventListener('focus', function () { if (S.open) setAct({ t: 'typing', v: S.open, f: 'note' }); });
    $('#drRetest').addEventListener('focus', function () { if (S.open) setAct({ t: 'typing', v: S.open, f: 'retest' }); });

    // roster
    $('#rosterList').addEventListener('click', function (e) {
      var go = e.target.closest('[data-go]');
      if (go) { spotlight(go.getAttribute('data-go')); return; }
      var row = e.target.closest('[data-peer]');
      if (row) spotlight(row.getAttribute('data-peer'));
    });
    $('#rosterMin').addEventListener('click', function () {
      $('#roster').classList.toggle('collapsed');
      this.textContent = $('#roster').classList.contains('collapsed') ? '+' : '−';
    });
    $('#rosterBtn').addEventListener('click', function () {
      $('#roster').classList.remove('collapsed');
      $('#rosterMin').textContent = '−';
      $('#roster').style.display = '';
    });

    // mobile filters
    var railBtn = $('#railBtn'), railScrim = $('#railScrim');
    function closeRail() { $('#rail').classList.remove('show'); railScrim.hidden = true; }
    railBtn.addEventListener('click', function () {
      $('#rail').classList.add('show'); railScrim.hidden = false;
    });
    railScrim.addEventListener('click', closeRail);
    $('#rail').addEventListener('click', function (e) {
      if (e.target.closest('.chip') && window.innerWidth <= 880) setTimeout(closeRail, 180);
    });

    // theme
    $('#themeBtn').addEventListener('click', function () {
      var t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(t);
    });

    // keyboard
    document.addEventListener('keydown', function (e) {
      var el = document.activeElement;
      var tag = (el && el.tagName) || '';
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(el && el.isContentEditable);
      // نوت: «ظ» على الكيبورد العربي و«/» على الإنجليزي = نفس المفتاح الفيزيائي (Slash)
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Slash' || e.key === 'ظ' || e.key === '/')) {
        e.preventDefault(); setNoteMode(!N.mode); return;
      }
      // بحث: Ctrl/⌘ + K
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyK' || e.key === 'k' || e.key === 'K')) {
        e.preventDefault(); setNoteMode(false); $('#q').focus(); $('#q').select(); return;
      }
      if (e.key === 'Escape') {
        var box = $('#noteComposer');
        if (box && !box.hidden) { cancelComposer(); return; }
        if (N.open) { N.open = null; renderNotes(); return; }
        if (N.mode) { setNoteMode(false); return; }
        if (S.open) closeItem();
        else if (S.spot) spotlight(S.spot);
      }
    });
    bindNotes();

    // scroll repaint for cursors
    var scrTm = 0;
    window.addEventListener('scroll', function () {
      if (scrTm) return;
      scrTm = requestAnimationFrame(function () {
        scrTm = 0;
        if (S.peers.size) tickCursors();
        if (N.map.size) renderNotes();
      });
    }, { passive: true });
    window.addEventListener('resize', function () {
      if (S.peers.size) tickCursors();
      if (N.map.size) renderNotes();
    });
  }

  /* ---------------- who modal ---------------- */
  function askWho() {
    var m = $('#whoModal');
    m.hidden = false;
    var inp = $('#whoInput');
    inp.value = '';
    $('#whoSugg').innerHTML = ['دنجو', 'شهوده', 'انستنكت دنجو (التيستر)', 'انستنكت شهد (الديفلوبر)'].map(function (n) {
      return '<button type="button">' + esc(n) + '</button>';
    }).join('');
    $('#whoSugg').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      inp.value = b.textContent; inp.focus();
    };
    $('#whoSave').onclick = function () {
      var v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      ME.name = v;
      ME.color = colorFor(v);
      try { localStorage.setItem(LS_WHO, v); } catch (e) { }
      m.hidden = true;
      paintFacepile(); paintRoster();
      publishPresence(true);
      toast('أهلاً ' + v, 1800);
    };
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') $('#whoSave').click(); });
    setTimeout(function () { inp.focus(); }, 60);
  }

  /* ---------------- boot ---------------- */
  function boot() {
    applyTheme((function () { try { return localStorage.getItem(LS_THEME) || 'light'; } catch (e) { return 'light'; } })());
    loadState();
    loadNotes();
    try { ME.name = localStorage.getItem(LS_WHO) || ''; } catch (e) { }
    ME.color = ME.name ? colorFor(ME.name) : PALETTE[0];

    loadItems().then(function (items) {
      S.items = items;
      indexItems();
      paintStats(); paintFilterCounts(); paintListTitle(); renderList(true);
      bind();
      renderNotes();
      setTimeout(function () { document.body.classList.add('ready'); }, 700);
      paintFacepile(); paintRoster();
      if (window.innerWidth < 620) { $('#roster').classList.add('collapsed'); $('#rosterMin').textContent = '+'; }
      if (!ME.name) askWho();
      var deep = hashParam('i');
      if (deep && S.byKey[deep]) setTimeout(function () { openItem(deep); }, 150);
      connectRoom();
      setInterval(prunePeers, 4000);
      setInterval(function () {
        if (document.hidden) return;
        var now = Date.now();
        if (!P.mq || !P.on) { connectPresence(); return; }
        var silent = P.lastRecv ? now - P.lastRecv : 0;
        if (S.peers.size > 0 && silent > 9000) {
          try { P.mq.end(true); } catch (e) { }
          P.mq = null; P.on = false;
          setTimeout(connectPresence, 300);
        }
      }, 5000);
      setInterval(function () {
        if (!R.mq || document.hidden) return;
        var last = R.lastMsgAt || R.connectedAt || 0;
        if (!last) return;
        var silent = Date.now() - last;
        if (S.peers.size > 0 && silent > 10000) forceReconnect('silent-with-peers');
      }, 5000);
      setInterval(function () { if (ME.name) publishPresence(true); }, 1200);
      // auto refresh content (طلب دِنجو: تحديث تلقائي لما يبقى فيه جديد)
      setInterval(function () {
        if (document.hidden) return;
        fetch('../index.html', { cache: 'no-store' }).then(function (r) {
          if (!r.ok) return;
          return r.text();
        }).then(function (t) {
          if (!t) return;
          var next = parseItemsFromHtml(t);
          if (next.length < 100) return;
          var sig = next.length + '|' + next[0].title + '|' + next[next.length - 1].title + '|' + (next[0].actual || '').length;
          var cur = S.items.length + '|' + S.items[0].title + '|' + S.items[S.items.length - 1].title + '|' + (S.items[0].actual || '').length;
          if (sig !== cur) {
            S.items = next; indexItems();
            paintStats(); paintFilterCounts(); paintListTitle(); renderList(true);
            toast('اتحدّث من الغرفة', 1800);
          }
        }).catch(function () { });
      }, 60000);
    }).catch(function (e) {
      $('#list').innerHTML = '<div class="empty"><b>مش قادر أحمّل البنود</b>جرّب تعمل تحديث للصفحة.</div>';
      console.error(e);
    });
  }

  window.HDQA2 = {
    room: R, pres: P, state: S, me: ME,
    topic: function () { return S.room.topic; },
    notes: function () { return liveNotes(); },
    addNote: function (x, y, t) { return addNote(x, y, t); },
    setNoteMode: setNoteMode,
    pTopic: function () { return pTopic(); },
    diag: function () {
      return {
        sent: P.sent, recv: P.recv, lastRecvAgo: P.lastRecv ? Date.now() - P.lastRecv : null,
        peers: S.peers.size, cursors: Object.keys(curNodes).length,
        intervalMs: RAF ? 30 : null, uid: ME.key, name: ME.name, presOn: P.on,
        subOk: !!R.subOk, granted: R.granted, subErr: R.subErr || '', pTopic: pTopic(),
        raw: R.raw || 0, presOn: P.on, presSubOk: P.subOk, presGranted: P.granted,
        presSent: P.sent, presRecv: P.recv, presErr: P.err,
        rtcPeers: Object.keys(RTC.peers).length, rtcOpen: rtcOpenChannels(), sigTopic: RTC.sigTopic,
        notes: liveNotes().length, noteMode: N.mode, noteTopic: noteTopic(), noteSubOk: N.subOk, noteSubErr: N.subErr
      };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
