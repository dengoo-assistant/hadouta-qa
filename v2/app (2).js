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
  var ME = { name: '', key: 'c' + Math.random().toString(36).slice(2, 9), color: PALETTE[0], cur: { i: null, rx: .5, ry: .5, nx: .5, ny: .2 }, act: { t: 'idle' } };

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

  function connectRoom(tries) {
    tries = tries || 0;
    if (!window.mqtt) {
      if (tries < 20) { setTimeout(function () { connectRoom(tries + 1); }, 400); return; }
      setLive(false, 'المزامنة مش محمّلة'); startDemo(); return;
    }
    var code = roomCode();
    S.room.code = code;
    topicFor(code).then(function (topic) {
      S.room.topic = topic;
      return tryBroker(0).then(function (res) {
        if (!res) {
          setLive(false, 'الغرفة مش متاحة');
          startDemo();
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
        res.client.subscribe(topic, { qos: 0 }, function (err) {
          R.subErr = err ? String(err.message || err) : '';
          setLive(true, err ? 'الغرفة مش متاحة' : 'متصّل بالغرفة');
          publishPresence(true);
          setTimeout(function () { if (!realPeers().length) startDemo(); }, 4200);
        });
      });
    });
  }

  function onRoomMessage(topic, payload) {
    R.recv = (R.recv || 0) + 1;
    R.lastRaw = String(payload).slice(0, 120);
    var d;
    try { d = JSON.parse(String(payload)); } catch (e) { return; }
    if (!d) return;
    if (d.presence) { onPeerPacket(d); return; }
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
    S.peers.forEach(function (p) { if (!p.demo) out.push(p); });
    return out;
  }
  function setAct(a) {
    if (JSON.stringify(ME.act) === JSON.stringify(a)) return;
    ME.act = a;
    paintRoster();
    publishPresence(true);
  }
  function publishPresence(force) {
    if (!R.mq || !S.room.topic) return;
    var now = Date.now();
    if (!force && now - (publishPresence._last || 0) < 170) { publishPresence._queued = true; return; }
    publishPresence._last = now;
    publishPresence._queued = false;
    var pkt = {
      v: 4, presence: 1, who: ME.name || 'زائر', k: ME.key, col: ME.color,
      cur: ME.cur, act: ME.act, ts: now
    };
    try { R.mq.publish(S.room.topic, JSON.stringify(pkt), { qos: 0 }); } catch (e) { }
  }
  function onPeerPacket(d) {
    if (!d || !d.who) return;
    var key = d.k || d.who;
    if (key === ME.key) return;
    if (d.demo) return;
    var p = S.peers.get(key) || {};
    p.k = key; p.name = d.who; p.color = d.col || colorFor(d.who);
    p.cur = d.cur || p.cur || null;
    p.act = d.act || { t: 'idle' };
    p.ts = Date.now();
    p.demo = false;
    var isNew = !S.peers.has(key);
    S.peers.set(key, p);
    if (isNew) { stopDemo(); paintRoster(); paintFacepile(); toast(d.who + ' دخل الغرفة', 1800); }
    else { paintRosterThrottled(); }
    applyWatchMarks();
    paintDrawerViewers();
  }

  function prunePeers() {
    var now = Date.now(), changed = false;
    S.peers.forEach(function (p, k) {
      if (p.demo) return;
      if (now - p.ts > 12000) { S.peers.delete(k); changed = true; }
    });
    if (changed) { paintRoster(); paintFacepile(); applyWatchMarks(); }
  }

  /* ---------- cursors ---------- */
  function peerPos(p) {
    if (p.cur && p.cur.i) {
      var el = document.getElementById('it-' + p.cur.i);
      if (el) {
        var r = el.getBoundingClientRect();
        return { x: r.left + (p.cur.rx || .5) * r.width, y: r.top + (p.cur.ry || .5) * r.height };
      }
    }
    if (p.cur && typeof p.cur.nx === 'number') {
      var W = document.documentElement.clientWidth;
      var H = Math.max(document.documentElement.scrollHeight, 1);
      return { x: p.cur.nx * W, y: p.cur.ny * H - window.scrollY };
    }
    return null;
  }
  var curNodes = {};
  function paintCursors() {
    var box = $('#cursors');
    var seen = {};
    S.peers.forEach(function (p, k) {
      seen[k] = 1;
      var pos = peerPos(p);
      if (!pos) return;
      var node = curNodes[k];
      if (!node) {
        node = document.createElement('div');
        node.className = 'cur';
        node.innerHTML = '<svg class="arrow" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 2.5l16.5 7.4-7.2 2.2-2.2 7.2z" fill="' + p.color + '" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
          '<span class="lbl" style="--cc:' + p.color + '">' + esc(p.name) + (p.demo ? '<span class="mini">تجريبي</span>' : '') + '</span>';
        box.appendChild(node);
        curNodes[k] = node;
      }
      var H = window.innerHeight, W = document.documentElement.clientWidth;
      var x = Math.max(6, Math.min(W - 14, pos.x));
      var y = pos.y;
      var edge = false;
      if (y < 0) { y = 6; edge = true; }
      else if (y > H - 10) { y = H - 34; edge = true; }
      node.classList.toggle('edge', edge);
      node.classList.toggle('spot', S.spot === k);
      node.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    });
    Object.keys(curNodes).forEach(function (k) {
      if (!seen[k]) { curNodes[k].remove(); delete curNodes[k]; }
    });
  }

  function applyWatchMarks() {
    $$('.item.watched').forEach(function (el) { el.classList.remove('watched'); el.style.removeProperty('--wcol'); });
    $$('.item.spot').forEach(function (el) { el.classList.remove('spot'); });
    S.peers.forEach(function (p) {
      if (!p.cur || !p.cur.i) return;
      var el = document.getElementById('it-' + p.cur.i);
      if (!el) return;
      el.classList.add('watched');
      el.style.setProperty('--wcol', p.color);
      if (S.spot === p.k) el.classList.add('spot');
    });
    $$('.viewers').forEach(function (v) { v.remove(); });
    var arr = visible();
    arr.forEach(function (it) {
      var key = it.key, list = [];
      S.peers.forEach(function (p) { if (p.cur && p.cur.i === key) list.push(p); });
      if (!list.length) return;
      var el = document.getElementById('it-' + key);
      if (!el) return;
      var host = el.querySelector('.it-top');
      var sp = host.querySelector('.st-pill');
      var div = document.createElement('div');
      div.className = 'viewers';
      div.innerHTML = list.slice(0, 4).map(function (p) {
        return '<span class="face" style="background:' + p.color + '" title="' + esc(p.name) + '">' + esc(initials(p.name)) + '</span>';
      }).join('');
      host.insertBefore(div, sp);
    });
  }

  /* ---------- roster ---------- */
  function actText(p) {
    var a = p.act || {};
    var it = a.v ? S.byKey[a.v] : null;
    if (a.t === 'typing') return 'بيكتب في ' + (a.f === 'retest' ? 'إعادة اختبار' : 'ملاحظة') + ' ' + (it ? 'البند ' + it.num : '');
    if (a.t === 'item') return 'فاتح ' + (it ? 'البند ' + it.num : a.v);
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
    peers.sort(function (a, b) { return (b.demo ? 0 : 1) - (a.demo ? 0 : 1) || b.ts - a.ts; });
    $('#rosterN').textContent = ar(peers.length);
    if (!peers.length) {
      box.innerHTML = '<div class="roster-empty">لوحدك دلوقتي.<br>افتح اللينك على جهاز تاني وهتشوف مؤشره هنا.</div>';
      return;
    }
    box.innerHTML = peers.map(function (p) {
      return '<div class="peer' + (S.spot === p.k ? ' spot' : '') + '" data-peer="' + esc(p.k) + '" style="--pc:' + p.color + '">' +
        '<span class="face" style="background:' + p.color + '">' + esc(initials(p.name)) + '</span>' +
        '<span class="pmeta"><span class="pname">' + esc(p.name) + (p.demo ? '<em>تجريبي</em>' : '') + '</span>' +
        '<span class="pact">' + esc(actText(p)) + '</span></span>' +
        '<button class="go" data-go="' + esc(p.k) + '">روح</button>' +
        '</div>';
    }).join('');
  }
  function paintFacepile() {
    var box = $('#facepile');
    var peers = [];
    S.peers.forEach(function (p) { peers.push(p); });
    var html = peers.slice(0, 4).map(function (p) {
      return '<span class="face' + (p.demo ? ' demo' : '') + '" style="background:' + p.color + '" title="' + esc(p.name) + '">' + esc(initials(p.name)) + '</span>';
    }).join('');
    if (ME.name) html = '<span class="face" style="background:' + ME.color + '" title="' + esc(ME.name) + ' (انت)">' + esc(initials(ME.name)) + '</span>' + html;
    box.innerHTML = html;
  }

  /* ---------- spotlight ---------- */
  function spotlight(key) {
    S.spot = (S.spot === key) ? null : key;
    var p = S.peers.get(S.spot);
    if (p && p.cur && p.cur.i) {
      var el = document.getElementById('it-' + p.cur.i);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    paintRoster();
    applyWatchMarks();
    paintCursors();
    toast(S.spot ? ('سبوت لايت على ' + (p ? p.name : '')) : 'قفل السبوت لايت', 1500);
  }

  /* ==========================================================
     DEMO MODE (مؤشرات محاكاة، معلَّمة بوضوح)
     ========================================================== */
  var DEMO = { on: false, tm: 0 };
  function stopDemo() {
    if (!DEMO.on) return;
    DEMO.on = false;
    clearInterval(DEMO.tm);
    S.peers.forEach(function (p, k) { if (p.demo) S.peers.delete(k); });
    $('#demoNote').hidden = true;
    paintRoster(); paintFacepile(); paintCursors();
  }
  function visibleItems() {
    var out = [];
    $$('.item').forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.bottom > 70 && r.top < window.innerHeight - 40) out.push(el);
    });
    return out;
  }
  function startDemo() {
    if (DEMO.on || realPeers().length) return;
    if (!$$('.item').length) { setTimeout(startDemo, 800); return; }
    DEMO.on = true;
    $('#demoNote').hidden = false;
    var specs = [
      { name: 'زائر تجريبي ١', color: '#0E7490' },
      { name: 'زائر تجريبي ٢', color: '#7C3AED' }
    ];
    specs.forEach(function (sp, i) {
      S.peers.set('demo-' + i, {
        k: 'demo-' + i, name: sp.name, color: sp.color, demo: true, ts: Date.now(),
        cur: { i: null, rx: .5, ry: .5, nx: .5, ny: .3 }, act: { t: 'idle' },
        _t: { x: .5, y: .5, key: null }, _wait: 600 + i * 900
      });
    });
    paintRoster(); paintFacepile();
    DEMO.tm = setInterval(stepDemo, 110);
  }
  function stepDemo() {
    if (!DEMO.on) return;
    var els = visibleItems();
    if (!els.length) return;
    S.peers.forEach(function (p) {
      if (!p.demo) return;
      p._wait -= 110;
      if (p._wait <= 0) {
        var el = els[Math.floor(Math.random() * els.length)];
        p._t = { key: el.getAttribute('data-item'), x: .12 + Math.random() * .6, y: .25 + Math.random() * .5 };
        p._wait = 2200 + Math.random() * 3600;
        var roll = Math.random();
        if (roll < .28) { p.act = { t: 'item', v: p._t.key }; p._wait = 1800 + Math.random() * 2200; }
        else if (roll < .46) { p.act = { t: 'typing', v: p._t.key, f: Math.random() < .5 ? 'note' : 'retest' }; p._wait = 2600 + Math.random() * 2600; }
        else if (roll < .6) { p.act = { t: 'filter', v: ['الموقع', 'الداشبورد', 'بج', 'سيكيورتي', 'عالي'][Math.floor(Math.random() * 5)] }; }
        else { p.act = { t: 'idle' }; }
      }
      var cur = p.cur || (p.cur = {});
      var el2 = p._t.key ? document.getElementById('it-' + p._t.key) : null;
      if (el2) {
        cur.i = p._t.key;
        cur.rx = (cur.rx || .5) + ((p._t.x - (cur.rx || .5)) * .12);
        cur.ry = (cur.ry || .5) + ((p._t.y - (cur.ry || .5)) * .12);
      }
      p.ts = Date.now();
    });
    paintCursors();
    applyWatchMarks();
    if (Math.random() < .06) paintRoster();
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
    moveTm = setTimeout(function () { publishPresence(); }, 40);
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
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
        e.preventDefault(); $('#q').focus();
      }
      if (e.key === 'Escape') {
        if (S.open) closeItem();
        else if (S.spot) spotlight(S.spot);
      }
    });

    // scroll repaint for cursors
    var scrTm = 0;
    window.addEventListener('scroll', function () {
      if (scrTm) return;
      scrTm = requestAnimationFrame(function () { scrTm = 0; if (S.peers.size) { paintCursors(); } });
    }, { passive: true });
    window.addEventListener('resize', function () { if (S.peers.size) paintCursors(); });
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
    try { ME.name = localStorage.getItem(LS_WHO) || ''; } catch (e) { }
    ME.color = ME.name ? colorFor(ME.name) : PALETTE[0];

    loadItems().then(function (items) {
      S.items = items;
      indexItems();
      paintStats(); paintFilterCounts(); paintListTitle(); renderList(true);
      bind();
      setTimeout(function () { document.body.classList.add('ready'); }, 700);
      paintFacepile(); paintRoster();
      if (window.innerWidth < 620) { $('#roster').classList.add('collapsed'); $('#rosterMin').textContent = '+'; }
      if (!ME.name) askWho();
      var deep = hashParam('i');
      if (deep && S.byKey[deep]) setTimeout(function () { openItem(deep); }, 150);
      connectRoom();
      setInterval(prunePeers, 4000);
      setInterval(function () { if (ME.name) publishPresence(true); }, 2500);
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

  window.HDQA2 = { room: R, state: S, me: ME, topic: function () { return S.room.topic; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
