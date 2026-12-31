/* ニュース動画メーカー — 画面側（依存なし） */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function api(url, opts) { return fetch(url, opts).then(function (r) { return r.json(); }); }
  function postJSON(url, body) { return api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); }
  function ic(name, cls) { return '<svg class="ic' + (cls ? ' ' + cls : '') + '"><use href="#' + name + '"/></svg>'; }
  function z(n) { return String(n).padStart(2, '0'); }
  function fmtDate(t) { var d = new Date(t); return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + z(d.getHours()) + ':' + z(d.getMinutes()); }
  function mdDate(iso) { var d = new Date(iso || ''); return isNaN(d.getTime()) ? '' : (d.getMonth() + 1) + '月' + d.getDate() + '日'; }
  function elapsed(from) { var s = Math.max(0, Math.round((Date.now() - from) / 1000)); return Math.floor(s / 60) + '分' + z(s % 60) + '秒'; }

  // ---------- 確かめの窓・お知らせ（alert / confirm は使わない） ----------
  function ask(msg, yesLabel) {
    return new Promise(function (resolve) {
      $('dlg-msg').textContent = msg;
      $('dlg-yes').textContent = yesLabel || 'はい';
      $('dlg').classList.remove('hidden');
      function done(v) { $('dlg').classList.add('hidden'); $('dlg-yes').onclick = null; $('dlg-no').onclick = null; resolve(v); }
      $('dlg-yes').onclick = function () { done(true); };
      $('dlg-no').onclick = function () { done(false); };
    });
  }
  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 4500);
  }

  // ---------- ライセンス ----------
  var license = { mode: 'free' };
  function isFree() { return license.mode !== 'member' && license.mode !== 'full'; }
  function loadLicense() {
    return api('/api/license').then(function (d) {
      license = d;
      var b = $('license-banner');
      // 会員でないときは、いつも上に「会員専用」の案内を出す（作ったものを見る・保存する・消すはできる）
      // 会員のときは何も出さない（画面の文字を増やさない）
      b.textContent = '';
      b.classList.add('hidden');
      $('activate-panel').classList.toggle('hidden', !isFree());
      if (d.joinUrl) $('activate-join').href = d.joinUrl;
    }).catch(function () {});
  }
  $('activate-btn').addEventListener('click', function () {
    var email = ($('activate-email').value || '').trim();
    if (!email) return;
    var msg = $('activate-msg');
    msg.textContent = '確かめています'; msg.classList.remove('hidden');
    postJSON('/api/activate', { email: email }).then(function (d) {
      msg.textContent = d.message || (d.activated ? '認証しました' : '認証できませんでした');
      if (d.activated) loadLicense();
    });
  });
  loadLicense();

  // ---------- タブ ----------
  var views = ['make', 'list', 'detail', 'settings'];
  function showView(name) {
    views.forEach(function (v) { $('view-' + v).classList.toggle('hidden', v !== name); });
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.view === name || (name === 'detail' && t.dataset.view === 'list')); });
    if (name === 'list') loadProjects();
    if (name === 'settings') loadConfig();
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('.tab').forEach(function (t) { t.addEventListener('click', function () { showView(t.dataset.view); }); });
  $('btn-back').addEventListener('click', function () { showView('list'); });

  // ---------- 押して選ぶ札（1 つだけ選ぶ） ----------
  function segValue(id) { var b = document.querySelector('#' + id + ' .pick.on'); return b ? b.dataset.v : ''; }
  function segSet(id, v) {
    var hit = false;
    document.querySelectorAll('#' + id + ' .pick').forEach(function (b) { var on = b.dataset.v === String(v); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); if (on) hit = true; });
    return hit;
  }
  ['seg-edition', 'seg-duration'].forEach(function (id) {
    $(id).addEventListener('click', function (e) {
      var b = e.target.closest('.pick'); if (!b) return;
      segSet(id, b.dataset.v);
      if (id === 'seg-duration') syncLong();
    });
  });
  // 4 分より長い動画は横長にする（縦は 3 分までの決まりがあるため）
  function syncLong() {
    var long = Number(segValue('seg-duration')) > 180;
    if (long) $('f-aspect').value = '16:9';
    $('long-hint').classList.toggle('hidden', !long);
  }
  $('f-aspect').addEventListener('change', function () {
    if ($('f-aspect').value === '9:16' && Number(segValue('seg-duration')) > 180) { segSet('seg-duration', '165'); syncLong(); }
  });

  // ---------- 設定・環境 ----------
  var meta = { genres: [], sources: [], stages: [], stageLabels: {} };
  var config = {};
  function genreLabel(key) { var g = meta.genres.find(function (x) { return x.key === key; }); return g ? (g.short || g.label) : key; }
  function renderGenres() {
    var box = $('genre-grid');
    if (box.children.length) return;
    var on = String(config.genres || '').split(',');
    box.innerHTML = meta.genres.map(function (g) {
      var c = on.indexOf(g.key) >= 0;
      return '<button type="button" class="pick tile' + (c ? ' on' : '') + '" data-v="' + esc(g.key) + '" aria-pressed="' + (c ? 'true' : 'false') + '">' + ic('g-' + g.key, 'tile-ic') + '<span>' + esc(g.short || g.label) + '</span></button>';
    }).join('');
    box.addEventListener('click', function (e) {
      var b = e.target.closest('.pick'); if (!b) return;
      b.classList.toggle('on');
      b.setAttribute('aria-pressed', b.classList.contains('on') ? 'true' : 'false');
      $('form-error').classList.add('hidden');
    });
  }
  var formApplied = false;
  function applyDefaultsToForm() {
    if (formApplied) return; // 入力の途中で上書きしない
    formApplied = true;
    if (config.edition) segSet('seg-edition', config.edition);
    if (!segSet('seg-duration', config.durationSec)) segSet('seg-duration', '165');
    if (config.aspect) $('f-aspect').value = config.aspect;
    if (config.narrator) $('f-narrator').value = config.narrator;
    if (config.focus) $('f-focus').value = config.focus;
    if (config.topic) $('f-topic').value = config.topic;
    if (config.upload) $('f-upload').value = config.upload;
    if (config.useCharacter) $('f-character').value = config.useCharacter;
    if (config.useCommentator) $('f-commentator').value = config.useCommentator;
    if (config.privacy) $('f-privacy').value = config.privacy;
    syncLong();
  }
  function loadConfig() {
    return api('/api/config').then(function (d) {
      config = d.config || {};
      meta = { genres: d.genres || [], sources: d.sources || [], stages: d.stages || [], stageLabels: d.stageLabels || {} };
      renderGenres();
      applyDefaultsToForm();
      $('s-program').value = config.programName || '';
      $('s-promo').value = config.promoNarration || '';
      $('s-promohook').value = (config.promoHook || '').replace(/\n/g, '\\n');
      $('s-promospeech').value = config.promoSpeech || '';
      $('s-promosub').value = config.promoSubtitle || '';
      $('s-ashura').value = config.ashuraUrl || '';
      $('s-site').value = config.siteUrl || '';
      $('s-book').value = config.bookUrl || '';
      $('s-booklp').value = config.bookLpUrl || '';
      $('s-booktitle').value = config.bookTitle || '';
      $('s-datadir').value = config.dataDir || '';
      $('s-smdir').value = config.shortMovieDir || '';
      $('s-smport').value = config.shortMoviePort || '';
      $('s-model').value = config.codexModel || '';
      $('s-items').value = config.itemCount || '';
      $('s-duration').value = config.durationSec || '';
      $('s-aspect').value = config.aspect || '9:16';
      $('s-narrator').value = config.narrator || 'Japanese Female 1';
      $('s-speed').value = config.speakerSpeed || '';
      $('s-character').value = config.useCharacter || 'true';
      $('s-commentator').value = config.useCommentator || 'true';
      $('s-comvoice').value = config.commentatorNarrator || 'Japanese Male 2';
      $('s-stamp').value = config.stampSources || 'true';
      $('s-chardir').value = config.charactersDir || '';
      $('s-upload').value = config.upload || 'false';
      $('s-privacy').value = config.privacy || 'PUBLIC';
      $('s-titleprefix').value = config.titlePrefix || '';
      $('s-focus').value = config.focus || '';
      $('s-channeltag').value = config.channelTag || '';
      $('source-list').innerHTML = meta.sources.map(function (s) { return '<li><b>' + esc(s.region) + '</b>' + esc(s.items.join('・')) + '</li>'; }).join('');
      renderEnv(d.env || {});
    });
  }
  function renderEnv(env) {
    var rows = [
      ['Codex（調べる・書く・描く）', env.codex, '玉手箱で Codex を入れて、ログインしてください'],
      ['ショートムービー（声と動画を作る係）', env.shortMovieDir && env.shortMovieBuilt && env.shortMovieRenderApi, !env.shortMovieDir ? '玉手箱で「ショートムービー」を入れてください' : !env.shortMovieBuilt ? '「ショートムービー」を、玉手箱から一度起動してください' : '「ショートムービー」を、玉手箱で更新してください'],
      ['読み上げの声（VOICEPEAK）', env.voicepeak, 'VOICEPEAK を入れてください'],
      ['キャスターの絵', env.characters && env.commentator, '絵のフォルダを確かめてください'],
      ['出典を動画に入れる部品（ffmpeg）', env.ffmpeg, '無くても動画は作れます（出典は記録ページに出ます）'],
      ['YouTube のログイン（投稿するときだけ）', env.youtubeLogin && env.playwright, '投稿しないなら、このままで大丈夫です'],
    ];
    $('env-check').innerHTML = rows.map(function (r, i) {
      var soft = i >= 4; // 無くても作れるもの
      return '<div class="env-row ' + (r[1] ? 'ok' : soft ? 'soft' : 'ng') + '">' + ic(r[1] ? 'i-check' : soft ? 'i-info' : 'i-x', 'env-ic') + '<div><div>' + esc(r[0]) + '</div>' + (r[1] ? '' : '<div class="hint">' + esc(r[2]) + '</div>') + '</div></div>';
    }).join('');
    var warn = $('env-warning');
    var problems = [];
    if (!env.codex) problems.push('Codex が見つかりません');
    if (!env.shortMovieDir) problems.push('「ショートムービー」が入っていません');
    else if (!env.shortMovieBuilt) problems.push('「ショートムービー」を一度起動してください');
    if (!env.voicepeak) problems.push('読み上げの声（VOICEPEAK）が見つかりません');
    if (problems.length) { warn.textContent = problems.join('。') + '。くわしくは「設定」の、準備のチェックへ。'; warn.classList.remove('hidden'); }
    else warn.classList.add('hidden');
  }
  $('btn-save-settings').addEventListener('click', function () {
    postJSON('/api/config', {
      dataDir: $('s-datadir').value, shortMovieDir: $('s-smdir').value, shortMoviePort: $('s-smport').value, codexModel: $('s-model').value,
      itemCount: $('s-items').value, durationSec: $('s-duration').value, aspect: $('s-aspect').value, narrator: $('s-narrator').value, speakerSpeed: $('s-speed').value,
      upload: $('s-upload').value, privacy: $('s-privacy').value, titlePrefix: $('s-titleprefix').value, focus: $('s-focus').value, channelTag: $('s-channeltag').value,
      useCharacter: $('s-character').value, charactersDir: $('s-chardir').value,
      useCommentator: $('s-commentator').value, commentatorNarrator: $('s-comvoice').value, stampSources: $('s-stamp').value,
      programName: $('s-program').value, promoNarration: $('s-promo').value, promoHook: $('s-promohook').value.replace(/\\n/g, '\n'),
      promoSpeech: $('s-promospeech').value, promoSubtitle: $('s-promosub').value,
      ashuraUrl: $('s-ashura').value, siteUrl: $('s-site').value, bookUrl: $('s-book').value, bookLpUrl: $('s-booklp').value, bookTitle: $('s-booktitle').value,
    }).then(function (d) {
      $('settings-msg').textContent = d.ok ? '保存しました' : (d.error || '保存できませんでした');
      if (d.ok) { config = d.config; renderEnv(d.env || {}); }
    }).catch(function () { $('settings-msg').textContent = '保存できませんでした'; });
  });
  $('btn-env-refresh').addEventListener('click', function () { loadConfig(); });
  $('btn-yt-login').addEventListener('click', function () {
    postJSON('/api/youtube-login').then(function (d) { $('yt-login-msg').textContent = d.error || d.message || ''; });
  });
  $('btn-open-data-list').addEventListener('click', function () { postJSON('/api/open-data-dir'); });
  loadConfig();

  // ---------- 動画を作る ----------
  var ITEMS_BY_LEN = { '60': 3, '120': 4, '165': 5, '240': 7, '360': 9 };
  function collectBrief() {
    var v = function (id) { return ($(id).value || '').trim(); };
    var genres = Array.prototype.map.call(document.querySelectorAll('#genre-grid .pick.on'), function (c) { return c.dataset.v; });
    var dur = segValue('seg-duration') || '165';
    return {
      topic: v('f-topic'), edition: segValue('seg-edition') || 'world', genres: genres.join(','),
      itemCount: v('f-items') || ITEMS_BY_LEN[dur] || 5, durationSec: dur, aspect: v('f-aspect'),
      narrator: v('f-narrator'), focus: v('f-focus'), upload: v('f-upload'), privacy: v('f-privacy'),
      useCharacter: v('f-character'), useCommentator: v('f-commentator'),
    };
  }
  function formError(msg) { var e = $('form-error'); e.textContent = msg; e.classList.toggle('hidden', !msg); if (msg) e.scrollIntoView({ block: 'center' }); }
  $('btn-submit').addEventListener('click', function () {
    var brief = collectBrief();
    if (!brief.genres) { formError('ジャンルの札を、1 つ以上えらんでください'); return; }
    formError('');
    var go = brief.upload === 'true'
      ? ask('できた動画を、YouTube に「' + ({ PUBLIC: '公開', UNLISTED: '限定公開', PRIVATE: '非公開' })[brief.privacy] + '」で投稿します。よろしいですか？', '投稿する')
      : Promise.resolve(true);
    go.then(function (ok) {
      if (!ok) return;
      var btn = $('btn-submit');
      btn.disabled = true;
      postJSON('/api/create', { brief: brief }).then(function (d) {
        if (d.error) { formError(d.error); btn.disabled = false; return; }
        pollJobs();
        $('jobs-card').classList.remove('hidden');
        window.scrollTo(0, 0);
      }).catch(function () { formError('送れませんでした。もう一度お試しください'); btn.disabled = false; });
    });
  });

  // ---------- 進み具合 ----------
  var STEPS = [
    { key: 'research', label: '集める', icon: 'i-search' },
    { key: 'script', label: '台本', icon: 'i-pen' },
    { key: 'images', label: '絵', icon: 'i-image' },
    { key: 'render', label: '声と動画', icon: 'i-mic' },
  ];
  var ORDER = ['queued', 'research', 'script', 'images', 'render', 'upload', 'report', 'done'];
  var jobTimer = null, tickTimer = null;
  var lastJobs = [];
  var openLogs = {};
  function setStages(n) {
    document.querySelectorAll('#stages li').forEach(function (li) {
      var s = Number(li.dataset.s);
      li.classList.toggle('now', s === n);
      li.classList.toggle('done', s < n);
    });
  }
  function jobHtml(j) {
    var active = j.stage !== 'done' && j.stage !== 'error';
    var at = ORDER.indexOf(j.stage);
    var h = '<div class="job ' + esc(j.stage) + '">';
    h += '<div class="jt">' + esc(j.label) + '</div>';
    if (active) {
      h += '<ol class="steps">' + STEPS.map(function (s) {
        var i = ORDER.indexOf(s.key);
        var cls = i < at ? 'done' : i === at ? 'now' : '';
        return '<li class="' + cls + '">' + ic(i < at ? 'i-check' : s.icon) + '<span>' + s.label + '</span></li>';
      }).join('') + '</ol>';
      h += '<div class="jnow"><span class="spin" aria-hidden="true"></span><div><div class="jl">' + esc(j.stageLabel) + '</div><div class="jd">' + esc(j.detail || '') + '</div></div></div>';
      h += '<div class="bar"><i style="width:' + (j.progress || 0) + '%"></i></div>';
      h += '<div class="jtime" data-from="' + j.createdAt + '">' + elapsed(j.createdAt) + ' たちました</div>';
    } else if (j.stage === 'done') {
      h += '<div class="jdone">' + ic('i-check') + 'できました</div>';
      h += '<button type="button" class="btn" data-open="' + esc(j.projectId) + '">' + ic('i-film') + '動画を見る</button>';
    } else {
      h += '<div class="je">' + esc(j.error || 'うまくいきませんでした') + '</div>';
      h += '<button type="button" class="btn" data-open="' + esc(j.projectId) + '">' + ic('i-refresh') + 'やり直す画面へ</button>';
    }
    if (j.log && j.log.length) {
      h += '<details class="log" data-log="' + j.id + '"' + (openLogs[j.id] ? ' open' : '') + '><summary>くわしい記録</summary><pre>' + esc(j.log.slice(-14).join('\n')) + '</pre></details>';
    }
    return h + '</div>';
  }
  function renderJobs(jobs) {
    var box = $('jobs');
    $('jobs-card').classList.toggle('hidden', !jobs.length);
    var busy = jobs.some(function (j) { return j.stage !== 'done' && j.stage !== 'error'; });
    $('btn-submit').disabled = busy;
    $('submit-note').textContent = busy ? 'いま 1 本 作っています。終わるまでお待ちください' : '30〜50 分ほど。画面を閉じても進みます';
    if (!jobs.length) { box.innerHTML = ''; setStages(1); return; }
    box.querySelectorAll('details.log').forEach(function (d) { openLogs[d.dataset.log] = d.open; });
    // 動いているもの → いちばん新しい 1 件。終わったものは 3 件まで
    var active = jobs.filter(function (j) { return j.stage !== 'done' && j.stage !== 'error'; });
    var rest = jobs.filter(function (j) { return j.stage === 'done' || j.stage === 'error'; }).slice(0, active.length ? 1 : 3);
    box.innerHTML = active.concat(rest).map(jobHtml).join('');
    box.querySelectorAll('[data-open]').forEach(function (b) { b.addEventListener('click', function () { openDetail(b.dataset.open); }); });
    var top = active[active.length - 1] || jobs[0];
    var at = ORDER.indexOf(top.stage);
    setStages(top.stage === 'error' ? 2 : at >= ORDER.indexOf('images') ? 3 : 2);
  }
  function tick() { document.querySelectorAll('.jtime[data-from]').forEach(function (e) { e.textContent = elapsed(Number(e.dataset.from)) + ' たちました'; }); }
  function pollJobs() {
    api('/api/jobs').then(function (d) {
      var jobs = d.jobs || [];
      renderJobs(jobs);
      var active = jobs.some(function (j) { return j.stage !== 'done' && j.stage !== 'error'; });
      jobs.forEach(function (j) {
        var prev = lastJobs.find(function (p) { return p.id === j.id; });
        if (prev && prev.stage !== j.stage && (j.stage === 'done' || j.stage === 'error') && currentDetailId === j.projectId) openDetail(j.projectId);
      });
      lastJobs = jobs;
      clearTimeout(jobTimer);
      jobTimer = setTimeout(pollJobs, active ? 3000 : 10000);
      clearInterval(tickTimer);
      if (active) tickTimer = setInterval(tick, 1000);
    }).catch(function () { clearTimeout(jobTimer); jobTimer = setTimeout(pollJobs, 10000); });
  }
  pollJobs();

  // ---------- できたもの ----------
  var projects = [];
  function loadProjects() { return api('/api/projects').then(function (d) { projects = d.projects || []; renderProjects(); }); }
  function renderProjects() {
    var box = $('project-list');
    if (!projects.length) { box.innerHTML = '<div class="empty">' + ic('i-film', 'big') + '<p>まだありません</p></div>'; return; }
    box.innerHTML = projects.map(function (p) {
      return '<button type="button" class="pcard" data-id="' + esc(p.id) + '">' +
        '<span class="pbody"><span class="pk">' + esc(fmtDate(p.createdAt)) + '<span class="status ' + esc(p.status) + '">' + esc(statusWord(p.status)) + '</span></span>' +
        '<span class="pt">' + esc(p.headline || p.topic || p.title) + '</span>' +
        '<span class="pm">' + (p.itemCount ? p.itemCount + ' 本' : '') + (p.hasVideo ? '・動画あり' : '') + (p.youtubeUrl ? '・投稿ずみ' : '') + '</span></span>' +
        '<span class="go">ひらく' + ic('i-next') + '</span></button>';
    }).join('');
    box.querySelectorAll('.pcard').forEach(function (c) { c.addEventListener('click', function () { openDetail(c.dataset.id); }); });
  }
  function statusWord(s) { return ({ queued: '順番待ち', running: '作っています', done: 'できた', error: '止まった' })[s] || s; }

  // ---------- 1 本ぶん ----------
  var currentDetailId = null;
  var RESUME_LABEL = { research: '集め直す', script: '台本から', images: '絵から', render: '声と動画から', upload: '投稿だけ' };
  function fileUrl(p, rel) { return '/files/' + encodeURIComponent(p.id) + '/' + rel + '?t=' + Date.now(); }
  function openDetail(id) {
    currentDetailId = id;
    api('/api/projects/' + encodeURIComponent(id)).then(function (p) {
      if (!p.id) { toast('見つかりませんでした'); return; } // 止まった番組にも error の項目があるので、id で見分ける
      renderDetail(p);
      showView('detail');
    });
  }
  function sourceHtml(it) {
    var list = (it.sources || []).filter(function (s) { return s && s.url; });
    if (!list.length) return '';
    return '<div class="src"><div class="src-h">' + ic('i-doc') + '出典</div><ul>' + list.map(function (s) {
      var day = mdDate(s.publishedAt || it.publishedAt);
      return '<li><span class="src-who">' + (s.country ? '<span class="tag">' + esc(s.country) + '</span>' : '') + esc(s.publisher || '') + (day ? '<span class="src-day">' + esc(day) + '</span>' : '') + '</span>' +
        '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.title || '記事を開く') + '</a></li>';
    }).join('') + '</ul></div>';
  }
  function renderDetail(p) {
    var o = p.outputs || {};
    var n = p.news || {};
    var running = p.status === 'running' || p.status === 'queued';
    var h = '<section class="card"><div class="pk">' + esc(fmtDate(p.createdAt)) + '<span class="status ' + esc(p.status) + '">' + esc(statusWord(p.status)) + '</span></div><h2 class="plain">' + esc(n.headline || p.title) + '</h2>';
    if (p.error) {
      h += '<div class="warning-box">' + esc(p.error) + '</div>';
      if (p.stage && RESUME_LABEL[p.stage]) h += '<button type="button" class="btn" data-resume="' + esc(p.stage) + '">' + ic('i-refresh') + 'つづきから やり直す</button>';
    }
    if (o.mp4) {
      h += '<div class="video-box"><video controls playsinline preload="metadata" src="' + esc(fileUrl(p, o.mp4)) + '"></video></div>';
      h += '<a class="btn" href="' + esc(fileUrl(p, o.mp4)) + '" download="news-movie.mp4">' + ic('i-download') + '保存する</a>';
    }
    h += '<p class="notice">' + ic('i-info') + '<span><span class="nb">AI がまとめた内容です。</span><span class="nb">出典を確かめてから使ってください。</span></span></p>';
    if (p.youtube && p.youtube.url) h += '<a class="yt-link" href="' + esc(p.youtube.url) + '" target="_blank" rel="noopener">YouTube で見る</a>';
    if (n.items && n.items.length) {
      if (n.lead) h += '<p class="lead">' + esc(n.lead) + '</p>';
      h += n.items.map(function (it) {
        return '<article class="news-item"><div class="meta"><span class="tag">' + esc(genreLabel(it.genre)) + '</span><span>' + esc(it.region || '') + '</span><span>' + esc(mdDate(it.publishedAt)) + '</span></div>' +
          '<h3>' + esc(it.no) + '. ' + esc(it.title) + '</h3>' +
          '<p class="k">起きたこと</p><p>' + esc(it.summary) + '</p>' +
          (it.perspectives ? '<p class="k">見方のちがい</p><p>' + esc(it.perspectives) + '</p>' : '') +
          '<div class="japan"><p class="k">日本で暮らす視点（見方）</p><p>' + esc(it.japanAngle) + '</p></div>' +
          sourceHtml(it) + '</article>';
      }).join('');
      if (n.japanOutlook) h += '<div class="outlook"><p class="k">日本で過ごす上での構え（見方）</p><p>' + esc(n.japanOutlook.summary) + '</p><ul>' + (n.japanOutlook.actions || []).map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul></div>';
      if ((n.unverified || []).length) h += '<div class="outlook"><p class="k">確かめきれなかった点</p><ul>' + n.unverified.map(function (u) { return '<li>' + esc(u) + '</li>'; }).join('') + '</ul></div>';
    }
    h += '<details class="more"><summary>やり直す・そのほか</summary>';
    if (!running) {
      h += '<p class="lbl">ここから作り直す</p><div class="stage-row">' + meta.stages.filter(function (s) { return RESUME_LABEL[s] && s !== 'upload'; }).map(function (s) {
        return '<button type="button" class="btn ghost small" data-resume="' + esc(s) + '">' + esc(RESUME_LABEL[s]) + '</button>';
      }).join('') + '</div>';
    }
    h += '<div class="actions">' +
      (o.html ? '<a class="btn ghost small" href="' + esc(fileUrl(p, o.html)) + '" target="_blank">' + ic('i-doc') + '記録ページ</a>' : '') +
      (o.description ? '<a class="btn ghost small" href="' + esc(fileUrl(p, o.description)) + '" target="_blank">' + ic('i-doc') + '題と説明文</a>' : '') +
      '<button type="button" class="btn ghost small" id="d-open">' + ic('i-folder') + 'フォルダを開く</button>' +
      (o.mp4 && !(p.youtube && p.youtube.url) && !running ? '<button type="button" class="btn ghost small" id="d-upload">' + ic('i-upload') + 'YouTube に投稿する</button>' : '') +
      '<button type="button" class="btn ghost small danger" id="d-delete">' + ic('i-trash') + '消す</button></div></details>';
    h += '</section>';
    $('detail').innerHTML = h;

    $('d-open').addEventListener('click', function () { postJSON('/api/projects/' + encodeURIComponent(p.id) + '/open'); });
    if ($('d-upload')) $('d-upload').addEventListener('click', function () {
      var word = ({ PUBLIC: '公開', UNLISTED: '限定公開', PRIVATE: '非公開' })[(p.brief && p.brief.privacy) || 'PUBLIC'];
      ask('この動画を、YouTube に「' + word + '」で投稿します。よろしいですか？', '投稿する').then(function (ok) { if (ok) resume(p.id, 'upload'); });
    });
    $('d-delete').addEventListener('click', function () {
      ask('この動画と記録を消します。元にもどせません。', '消す').then(function (ok) {
        if (ok) api('/api/projects/' + encodeURIComponent(p.id), { method: 'DELETE' }).then(function () { showView('list'); });
      });
    });
    document.querySelectorAll('#detail [data-resume]').forEach(function (b) { b.addEventListener('click', function () { resume(p.id, b.dataset.resume); }); });
  }
  function resume(id, stage) {
    postJSON('/api/projects/' + encodeURIComponent(id) + '/resume', { stage: stage }).then(function (d) {
      if (d.error) { toast(d.error); return; }
      showView('make');
      pollJobs();
      $('jobs-card').classList.remove('hidden');
      window.scrollTo(0, 0);
    }).catch(function () { toast('送れませんでした。もう一度お試しください'); });
  }
})();
