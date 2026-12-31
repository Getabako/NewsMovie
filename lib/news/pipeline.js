// 番組制作パイプライン:
//   research（codex --search で世界のニュースを収集）→ script（codex で台本）→ images（codex image_gen で背景）
//   → render（Short Movie の /api/render で音声合成＋動画化）→ upload（YouTube Studio に Playwright で投稿）→ report
// 生成 AI は codex CLI（サブスク）のみ。有料 API は使わない。
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const store = require('./store.js');
const render = require('./render.js');
const prompts = require('./prompts.js');
const sm = require('./shortmovie.js');
const { which, runCodex, cleanCodexOutput, extractJSON } = require('./codex.js');
const { latestCodexModel } = require('../codex-model.cjs');
const { EDITIONS } = require('./config.js');

const ROOT = path.resolve(__dirname, '..', '..');
const YT_PROFILE_DIR = path.join(os.homedir(), '.ytupload-data', 'profile');

const STAGES = ['research', 'script', 'images', 'render', 'upload', 'report'];
const STAGE_LABEL = {
  research: '世界の報道を集めています',
  script: '台本を書いています',
  images: '絵を描いています',
  render: '声と動画を作っています',
  upload: 'YouTube に投稿しています',
  report: '記録をまとめています',
};
// 画面に出す文から、フォルダの場所（ユーザー名）を消す
const HOME_RE = new RegExp(os.homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
function tidy(s) { return String(s == null ? '' : s).replace(HOME_RE, '~'); }
// 英語だけのエラー文は画面に出さず、次にどうすればよいかを日本語で出す（元の文は「くわしい記録」へ）
function friendly(message, job) {
  const m = tidy(message || '');
  if (/[ぁ-んァ-ヶ一-龠]/.test(m) && !/delayRender|ECONN|ENOENT|EACCES|at .+:\d+/.test(m)) return m;
  logLine(job, m);
  if (/delayRender|timeout|timed out/i.test(m)) return 'パソコンが混んでいて、動画の書き出しが間に合いませんでした。ほかのアプリを閉じてから、「つづきから やり直す」を押してください。';
  if (/ECONNREFUSED|ECONNRESET|socket hang up/i.test(m)) return '動画を作る係の「ショートムービー」と、つながりませんでした。「つづきから やり直す」を押してください。';
  if (/ENOSPC/i.test(m)) return 'パソコンの空きが足りません。いらないファイルを消してから、「つづきから やり直す」を押してください。';
  return 'うまくいきませんでした。「つづきから やり直す」を押してください。何度も止まるときは、公式LINEへ。';
}
// 細かい記録（英語まじり）は、画面では「くわしい記録」を開いたときだけ見える
function logLine(job, line) {
  if (!job || !line) return;
  const t = tidy(String(line).replace(/\x1b\[[0-9;]*m/g, '').trim()).slice(0, 200);
  if (!t || /^(hook:|tokens used|\[?\d{4}-\d{2}-\d{2}T)/i.test(t)) return;
  job.log = job.log || [];
  job.log.push(t);
  while (job.log.length > 40) job.log.shift();
}
const STAGE_PROGRESS = { research: 10, script: 35, images: 45, render: 65, upload: 88, report: 97 };

// --- ジョブ管理（メモリ内。画面は /api/jobs でポーリング） ---
const jobs = [];
let seq = 0;
function newJob(label, projectId) {
  const j = { id: ++seq, label, projectId, stage: 'queued', stageLabel: '順番を待っています', progress: 0, detail: '', error: '', log: [], createdAt: Date.now(), stageAt: Date.now(), updatedAt: Date.now() };
  jobs.unshift(j);
  while (jobs.length > 50) jobs.pop();
  return j;
}
function setStage(j, stage, label, progress, detail) {
  if (j.stage !== stage) j.stageAt = Date.now();
  j.stage = stage; j.stageLabel = label;
  if (progress !== undefined && progress !== null) j.progress = progress;
  if (detail !== undefined) j.detail = detail;
  j.updatedAt = Date.now();
}
function listJobs() { return jobs; }

// 直列実行（codex と Short Movie を同時に走らせない）
let chain = Promise.resolve();
function enqueue(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}
function waitIdle() { return chain; }

function nowStr() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  const tzs = `${sign}${z(Math.floor(Math.abs(tz) / 60))}:${z(Math.abs(tz) % 60)}`;
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())} (${tzs})`;
}

function setProjectStatus(cfg, project, status, label, error) {
  project.status = status; project.statusLabel = label; project.error = tidy(error || '');
  store.saveProject(cfg.dataDir, project);
}

// 使うモデル: 設定 → 環境変数 NEWSMOVIE_CODEX_MODEL → codex の一覧でいちばん新しいもの（古い名前に固定しない）
function codexModel(cfg) { return cfg.codexModel || process.env.NEWSMOVIE_CODEX_MODEL || latestCodexModel(); }

async function ensureCodex() {
  if (!(await which('codex'))) throw new Error('Codex が見つかりません。玉手箱で Codex を入れてから、もう一度お試しください。');
}

/** codex に JSON を書かせて読み戻す（通信切れ対策で 1 回だけやり直す） */
async function codexJSON(cfg, prompt, outPath, cwd, job, search) {
  await ensureCodex();
  try { fs.rmSync(outPath, { force: true }); } catch {}
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  let cx, gen;
  for (let attempt = 1; attempt <= 2; attempt++) {
    cx = await runCodex(prompt, {
      cwd, search: !!search, model: codexModel(cfg),
      onLine: (l) => logLine(job, l),
    });
    gen = store.readJSON(outPath, null);
    if (!gen) gen = extractJSON(cleanCodexOutput(cx.out)) || extractJSON(cleanCodexOutput(cx.err));
    if (gen && typeof gen === 'object') return gen;
    if (attempt === 1 && job) setStage(job, job.stage, job.stageLabel, job.progress, 'うまく受け取れなかったので、もう一度やり直しています');
  }
  logLine(job, `code=${cx.code} ${(cleanCodexOutput(cx.err).slice(-300) || cleanCodexOutput(cx.out).slice(-300)).replace(/\s+/g, ' ')}`);
  throw new Error('AI から答えを受け取れませんでした。インターネットにつながっているか、Codex にログインしているかを確かめて、「つづきから やり直す」を押してください。');
}

// ---- 各ステージ ----

async function stageResearch(cfg, project, job) {
  setStage(job, 'research', STAGE_LABEL.research, STAGE_PROGRESS.research, 'いろいろな国の報道を読んでいます（5〜15 分）');
  const outPath = path.join(project.dir, 'work', 'news.json');
  const news = await codexJSON(cfg, prompts.researchPrompt(project.brief, outPath, nowStr()), outPath, project.dir, job, true);
  if (!Array.isArray(news.items) || news.items.length < 3) throw new Error('ニュースが 3 本より少ししか集まりませんでした。話題を広げるか、時間をおいてもう一度お試しください。');
  news.items = news.items.map((it, i) => Object.assign({}, it, { no: i + 1, sources: Array.isArray(it.sources) ? it.sources : [] }));
  if (!Array.isArray(news.sources)) news.sources = [];
  if (!Array.isArray(news.unverified)) news.unverified = [];
  project.news = news;
  if (news.headline) project.title = `${news.date ? news.date.slice(0, 10) + ' ' : ''}${(EDITIONS[project.brief.edition] || EDITIONS.world).sub} ${news.headline}`.trim();
  fs.writeFileSync(path.join(project.dir, 'news.json'), JSON.stringify(news, null, 2));
  project.outputs.news = 'news.json';
  store.saveProject(cfg.dataDir, project);
}

async function stageScript(cfg, project, job) {
  if (!project.news) throw new Error('調査結果（news.json）がありません');
  setStage(job, 'script', STAGE_LABEL.script, STAGE_PROGRESS.script, '集めた報道を、読み上げる文にしています（3〜5 分）');
  const outPath = path.join(project.dir, 'work', 'script.json');
  const script = await codexJSON(cfg, prompts.scriptPrompt(project.brief, project.news, outPath), outPath, project.dir, job, false);
  if (!Array.isArray(script.scenes) || script.scenes.length < 2) throw new Error('台本のシーンが作れませんでした');
  script.scenes = script.scenes.map((s, i) => ({
    no: i + 1,
    kind: s.kind || 'news',
    genre: s.genre || '',
    hookText: String(s.hookText || '').trim(),
    narration: String(s.narration || '').trim(),
    subtitle: String(s.subtitle || '').trim().slice(0, 40),
    imagePrompt: String(s.imagePrompt || 'Editorial illustration, calm news studio background, muted palette, no text').trim(),
    speech: String(s.speech || '').trim(),
    expression: String(s.expression || '').trim().toLowerCase(),
    speaker: s.kind === 'comment' || String(s.speaker || '').toLowerCase() === 'commentator' ? 'commentator' : 'caster',
  })).filter((s) => s.narration);
  if (project.brief.useCommentator === false) script.scenes = script.scenes.filter((s) => s.kind !== 'comment');
  script.scenes.forEach((s, i) => { s.no = i + 1; });
  // 台本を作り直すとシーン番号が変わるので、前の背景画像は退避して作り直す
  if (project.script) {
    const scenesDir = path.join(project.dir, 'scenes');
    const bak = path.join(project.dir, 'work', `scenes-${Date.now()}`);
    try { if (fs.existsSync(scenesDir) && fs.readdirSync(scenesDir).length) { fs.renameSync(scenesDir, bak); } } catch { /* 退避できなければそのまま */ }
    fs.mkdirSync(scenesDir, { recursive: true });
  }
  project.script = script;
  fs.writeFileSync(path.join(project.dir, 'script.json'), JSON.stringify(script, null, 2));
  project.outputs.script = 'script.json';
  store.saveProject(cfg.dataDir, project);
}

function scenePng(project, no) { return path.join(project.dir, 'scenes', `scene_${String(no).padStart(2, '0')}_bg.png`); }
/** シーンの背景パス。comment シーンは直前の（画像を持つ）シーンの背景を使う */
function sceneBg(project, scene) {
  const scenes = project.script.scenes;
  let i = scenes.findIndex((x) => x.no === scene.no);
  while (i >= 0 && scenes[i].kind === 'comment') i--;
  return scenePng(project, i >= 0 ? scenes[i].no : scene.no);
}
function imageScenes(project) { return project.script.scenes.filter((s) => s.kind !== 'comment'); }
function missingScenes(project) { return imageScenes(project).filter((s) => !fs.existsSync(scenePng(project, s.no))); }

/** ffmpeg があれば無地の背景を作る（画像生成が失敗したシーンの保険） */
function fallbackPng(project, s) {
  const portrait = project.brief.aspect === '9:16';
  const size = portrait ? '1080x1920' : '1920x1080';
  try {
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=0x1b2a4a:s=${size}`, '-frames:v', '1', scenePng(project, s.no)], { stdio: 'ignore', timeout: 30000 });
    return fs.existsSync(scenePng(project, s.no));
  } catch { return false; }
}

async function stageImages(cfg, project, job) {
  if (!project.script) throw new Error('台本（script.json）がありません');
  await ensureCodex();
  const scenesDir = path.join(project.dir, 'scenes');
  fs.mkdirSync(scenesDir, { recursive: true });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const miss = missingScenes(project);
    if (!miss.length) break;
    setStage(job, 'images', STAGE_LABEL.images, STAGE_PROGRESS.images, `${miss.length} 枚 描きます（1 枚 1〜2 分）${attempt > 1 ? '・やり直し' : ''}`);
    const timer = setInterval(() => {
      const all = imageScenes(project).length, ok = all - missingScenes(project).length;
      job.detail = `${all} 枚のうち ${ok} 枚 できました`;
      job.progress = STAGE_PROGRESS.images + Math.round((STAGE_PROGRESS.render - STAGE_PROGRESS.images) * (all ? ok / all : 0));
    }, 5000);
    try {
      await runCodex(prompts.imagesPrompt(project.brief, miss, scenesDir), { cwd: project.dir, model: codexModel(cfg), timeout: 40 * 60 * 1000, onLine: (l) => logLine(job, l) });
    } finally { clearInterval(timer); }
  }
  const still = missingScenes(project);
  for (const s of still) {
    if (!fallbackPng(project, s)) throw new Error(`絵を描けなかった場面があります（${s.hookText.replace(/\n/g, ' ')}）。「つづきから やり直す」を押してください`);
  }
  if (still.length) job.detail = `${still.length} 枚は、無地の背景にしました`;
  project.outputs.scenes = 'scenes';
  store.saveProject(cfg.dataDir, project);
}

const CASTER_EXPR = ['normal', 'present', 'think', 'serious'];
const COMMENTATOR_EXPR = ['normal', 'nod', 'think', 'surprised'];

/** フォルダ内の「<名前>_<表情>.png」を名前ごとにまとめる { name: { expr: path } } */
function scanCharacters(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.(png|webp)$/i.test(f)).sort(); } catch { return {}; }
  const out = {};
  for (const f of files) {
    const m = f.match(/^([^_]+)_([^.]+)\./);
    if (!m) continue;
    const name = m[1].toLowerCase();
    (out[name] = out[name] || {})[m[2].toLowerCase()] = path.join(dir, f);
  }
  return out;
}
function fillExpr(map, exprs) {
  if (!map) return null;
  const any = map.normal || Object.values(map)[0];
  if (!any) return null;
  const out = Object.assign({}, map);
  for (const e of exprs) if (!out[e]) out[e] = any;
  return out;
}

/** 解説キャラの画像を探す。{ caster: {expr: path}, commentator: {expr: path} }。無ければ null */
function resolveCharacters(brief) {
  const bundled = scanCharacters(path.join(ROOT, 'public', 'characters'));
  let caster = bundled.caster || null;
  let commentator = bundled.commentator || null;
  if (brief.charactersDir) {
    const custom = scanCharacters(brief.charactersDir);
    const names = Object.keys(custom);
    if (names.length) {
      // 自前フォルダ: caster / commentator という名前があればそれ、無ければ 1 人目をキャスター、2 人目をコメンテーターに
      caster = custom.caster || custom[names[0]] || caster;
      commentator = custom.commentator || (names.length > 1 ? custom[names[1]] : null) || commentator;
    }
  }
  caster = fillExpr(caster, CASTER_EXPR);
  commentator = fillExpr(commentator, COMMENTATOR_EXPR);
  if (!caster && !commentator) return null;
  return { caster: caster || commentator, commentator: commentator || caster };
}

function buildPayload(project, lic) {
  const brief = project.brief;
  const portrait = brief.aspect === '9:16';
  const styleOf = { opening: 'navy', news: 'yellow', japan: 'red', closing: 'white' };
  const chars = brief.useCharacter === false ? null : resolveCharacters(brief);
  let side = 'right';
  const scenes = project.script.scenes.map((s) => {
    const isComment = s.kind === 'comment';
    const scene = {
      no: s.no,
      durationSec: Math.max(3, Math.round(s.narration.length / (5.7 * (brief.speakerSpeed || 1.5))) + 1),
      bgPath: sceneBg(project, s),
      narration: s.narration,
      speaker: isComment ? 'commentator' : 'caster',
      speech: '',
      subtitle: s.subtitle,
      hookText: s.hookText || undefined,
      hookStyle: styleOf[isComment ? 'news' : s.kind] || 'navy',
      characterScale: 'none',
    };
    if (chars) {
      const who = isComment ? chars.commentator : chars.caster;
      const exprs = isComment ? COMMENTATOR_EXPR : CASTER_EXPR;
      const e = String(s.expression || '').toLowerCase();
      const expr = exprs.includes(e) ? e : (s.kind === 'news' ? 'present' : 'normal');
      scene.characterPath = who[expr];
      // キャスターとコメンテーターは反対側に立つ（news の右にコメンテーターが左から口を挟む）。news ごとに左右を入れ替える
      if (!isComment) side = side === 'right' ? 'left' : 'right';
      scene.characterSide = isComment ? (side === 'right' ? 'left' : 'right') : side;
      // 縦長は本文イラストが見えるよう news は小さめ。ちびキャラ（正方形）は常に小さめ
      scene.characterScale = isComment || (portrait && s.kind === 'news') ? 'small' : 'normal';
      scene.speech = String(s.speech || '').trim().slice(0, 28);
    }
    return scene;
  });
  // タイトルコール（固定シーン・冒頭）
  const titleBg = path.join(ROOT, 'public', 'title', 'title_bg.png');
  if (brief.programName && fs.existsSync(titleBg)) {
    const d = new Date(project.createdAt || Date.now());
    const ed = EDITIONS[brief.edition] || EDITIONS.world;
    const name = brief.programName;
    const cut = name.length > 9 ? (name.indexOf('で') > 0 && name.indexOf('で') < name.length - 2 ? name.indexOf('で') + 1 : Math.ceil(name.length / 2)) : name.length;
    scenes.unshift({
      no: 0,
      durationSec: 5,
      bgPath: titleBg,
      isTitle: true,
      titleText: cut < name.length ? `${name.slice(0, cut)}\n${name.slice(cut)}` : name,
      titleSub: `${ed.sub}  ${d.getMonth() + 1}月${d.getDate()}日`,
      narration: `${name}、${ed.sub}。`,
      speaker: 'caster',
      speech: '',
      subtitle: '',
      characterScale: 'none',
    });
  }
  // 宣伝（固定シーン・最後）
  const promoBg = path.join(ROOT, 'public', 'promo', 'promo_bg.png');
  if (brief.usePromo !== false && brief.promoNarration && fs.existsSync(promoBg)) {
    const promo = {
      no: scenes.length + 1,
      durationSec: 12,
      bgPath: promoBg,
      narration: brief.promoNarration,
      speaker: 'caster',
      speech: '',
      subtitle: brief.promoSubtitle || '',
      hookText: brief.promoHook || undefined,
      hookStyle: 'navy',
      characterScale: 'none',
    };
    if (chars) {
      promo.characterPath = chars.caster.present;
      promo.characterSide = 'right';
      promo.characterScale = 'small';
      promo.speech = String(brief.promoSpeech || '').slice(0, 28);
    }
    scenes.push(promo);
  }
  scenes.forEach((s, i) => { s.no = i + 1; });
  const payload = {
    scenes,
    width: portrait ? 1080 : 1920,
    height: portrait ? 1920 : 1080,
    fps: 30,
    subtitlePreset: 'standard',
  };
  return payload;
}

async function stageRender(cfg, lic, project, job) {
  if (!project.script) throw new Error('台本（script.json）がありません');
  const miss = missingScenes(project);
  if (miss.length) throw new Error('絵がまだ無い場面があります。「絵から」やり直してください');
  setStage(job, 'render', STAGE_LABEL.render, STAGE_PROGRESS.render, '動画を作る準備をしています');
  await waitOtherVoice(job);
  const port = await sm.ensureShortMovie(cfg, (m) => { logLine(job, m); });
  const brief = project.brief;
  const smBrief = {
    theme: project.title,
    durationSec: brief.durationSec,
    aspect: brief.aspect,
    vibe: 'ニュース番組',
    characterRefPaths: [],
    useVoice: true,
    voiceEngine: 'voicepeak',
    voicevoxSpeakerId: 3,
    voicepeakNarrator: brief.narrator,
    speakerSpeed: brief.speakerSpeed,
    subtitlePreset: 'standard',
    characterVoices: {
      caster: { engine: 'voicepeak', voicepeakNarrator: brief.narrator, speakerSpeed: brief.speakerSpeed },
      commentator: { engine: 'voicepeak', voicepeakNarrator: brief.commentatorNarrator || 'Japanese Male 2', voicepeakPitch: brief.commentatorPitch ?? 100, speakerSpeed: Math.min(2, brief.speakerSpeed + 0.05) },
    },
  };
  const payload = buildPayload(project, lic);
  fs.writeFileSync(path.join(project.dir, 'work', 'payload.json'), JSON.stringify(payload, null, 2));
  const outPath = path.join(project.dir, 'movie.mp4');
  try { fs.rmSync(outPath, { force: true }); } catch {}
  job.detail = '声を作っています';
  const done = await sm.renderViaShortMovie(port, { brief: smBrief, payload, outPath }, (t) => {
    logLine(job, t);
    const m = String(t).match(/Remotion\s+(\d+)%/);
    if (m) {
      job.detail = `動画を書き出しています ${m[1]}%`;
      job.progress = STAGE_PROGRESS.render + Math.round((STAGE_PROGRESS.upload - STAGE_PROGRESS.render) * (0.4 + 0.6 * Number(m[1]) / 100));
    } else if (/音声|voice|VOICEPEAK/i.test(String(t))) {
      job.detail = '声を作っています';
      job.progress = Math.max(job.progress, STAGE_PROGRESS.render + 3);
    }
  });
  if (!fs.existsSync(outPath)) {
    if (done && done.mp4Path && fs.existsSync(done.mp4Path)) fs.copyFileSync(done.mp4Path, outPath);
    else throw new Error('動画を受け取れませんでした。「声と動画から」やり直してください');
  }
  // 動画の中に、出典（どの国のどの報道機関か・日付）を小さく入れる。入れられなくても動画はそのまま使う
  if (brief.stampSources !== false) {
    try {
      job.detail = '出典を動画に入れています';
      const r = stampSources(project, payload, done && done.mp4Path ? path.join(path.dirname(done.mp4Path), '_assets.json') : '', outPath);
      logLine(job, r ? '出典を動画に入れました' : '出典は動画に入れませんでした（記録ページには出ます）');
      project.sourcesStamped = !!r;
    } catch (e) { logLine(job, '出典を動画に入れられませんでした: ' + e.message); project.sourcesStamped = false; }
  }
  project.outputs.mp4 = 'movie.mp4';
  project.video = { durationSec: done.durationSec, sizeMB: done.sizeMB, shortMovieId: done.id, renderedAt: Date.now() };
  store.saveProject(cfg.dataDir, project);
}

// ---- ほかの読み上げ（VOICEPEAK）が動いていたら、終わるまで待つ。同時に 2 つ動かすと固まるため ----
// ふだんは待たない（VOICEPEAK を開いたままにしている人の番組づくりが遅れないように）。
// 環境変数 NEWSMOVIE_WAIT_VOICE=1 を付けて起動したときだけ待つ
const WAIT_OTHER_VOICE = /^(1|true)$/i.test(String(process.env.NEWSMOVIE_WAIT_VOICE || ''));
function voicepeakBusy() {
  if (process.platform === 'win32') return false;
  try { return !!execFileSync('pgrep', ['-xi', 'voicepeak'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return false; }
}
async function waitOtherVoice(job) {
  if (!WAIT_OTHER_VOICE) return;
  for (let i = 0; i < 360 && voicepeakBusy(); i++) { // 長くて 30 分
    job.detail = 'ほかの読み上げが終わるのを待っています';
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ---- 動画に出典を入れる（ffmpeg の drawtext）。場面ごとに「出典 国 報道機関（日付）」を 1 行 ----
function mdDate(iso) {
  const d = new Date(iso || '');
  return isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}月${d.getDate()}日`;
}
function textUnits(s) { let n = 0; for (const ch of String(s)) n += ch.charCodeAt(0) < 0x2000 ? 0.56 : 1; return n; }
/** ニュース 1 本ぶんの出典の 1 行（長いときは 2 つ目を「ほか」にする） */
function sourceLine(item, maxUnits) {
  const src = (Array.isArray(item.sources) ? item.sources : []).filter((s) => s && s.publisher);
  if (!src.length) return '';
  const one = (s) => `${s.country ? s.country + ' ' : ''}${s.publisher}`.trim();
  const day = mdDate(src[0].publishedAt || item.publishedAt);
  const tail = day ? `（${day}）` : '';
  const cands = [];
  if (src.length >= 2) cands.push(`出典 ${one(src[0])}・${one(src[1])}${src.length > 2 ? ' ほか' : ''}${tail}`);
  cands.push(`出典 ${one(src[0])}${src.length > 1 ? ' ほか' : ''}${tail}`);
  cands.push(`出典 ${one(src[0])}${tail}`);
  cands.push(`出典 ${one(src[0])}`);
  cands.push(`出典 ${src[0].publisher}${tail}`);
  return cands.find((c) => textUnits(c) <= maxUnits) || cands[cands.length - 1].slice(0, Math.floor(maxUnits));
}
function findJaFont() {
  const cands = process.platform === 'win32'
    ? ['C:/Windows/Fonts/YuGothB.ttc', 'C:/Windows/Fonts/meiryob.ttc', 'C:/Windows/Fonts/meiryo.ttc', 'C:/Windows/Fonts/msgothic.ttc']
    : ['/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc', '/Library/Fonts/Arial Unicode.ttf',
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', '/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc'];
  return cands.find((f) => fs.existsSync(f)) || '';
}
function stampSources(project, payload, assetsPath, outPath) {
  const news = project.news || {};
  const items = Array.isArray(news.items) ? news.items : [];
  const font = findJaFont();
  if (!font || !items.length || !fs.existsSync(outPath)) return false;
  // 入れるのは、置き場所を実際の動画で確かめてある形（縦・キャスターあり）だけ。
  // 見出し（上から 90〜315px）と吹き出し（420px〜）のあいだに 1 行で置く。横長やキャスターなしは、重なるおそれがあるので入れない
  if (project.brief.aspect !== '9:16' || project.brief.useCharacter === false) return false;
  // 場面（読み上げ文）→ 入れる 1 行
  const maxUnits = 26;
  const lineOf = new Map();
  let ni = -1, last = '';
  for (const s of project.script.scenes) {
    let line = '';
    if (s.kind === 'news') { ni++; line = items[ni] ? sourceLine(items[ni], maxUnits) : ''; last = line; }
    else if (s.kind === 'comment') line = last;
    else if (s.kind === 'opening') line = 'AIがまとめたニュースです';
    else if (s.kind === 'japan') line = 'ここは見方です。出典もご確認ください';
    if (line) lineOf.set(s.narration, line);
  }
  // 場面ごとの長さは、Short Movie が声の長さに合わせて直したもの（_assets.json）を使う
  let scenes = payload.scenes;
  try { const a = JSON.parse(fs.readFileSync(assetsPath, 'utf8')); if (a && Array.isArray(a.scenes) && a.scenes.length) scenes = a.scenes; } catch {}
  const workDir = path.join(project.dir, 'work', 'stamp');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const W = payload.width, H = payload.height;
  const size = Math.round(W / 30);            // 1080 幅で 36px
  const y = Math.round(H * STAMP_Y);
  const esc = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const parts = [];
  let t = 0, k = 0;
  for (const s of scenes) {
    const d = Number(s.durationSec) || 0;
    const line = lineOf.get(s.narration);
    if (line && d > 0.6) {
      const f = `s${String(++k).padStart(2, '0')}.txt`;
      fs.writeFileSync(path.join(workDir, f), line);
      parts.push(`drawtext=fontfile='${esc(font)}':textfile=${f}:fontsize=${size}:fontcolor=white:x=(w-text_w)/2:y=${y}:box=1:boxcolor=0x101a30@0.72:boxborderw=${Math.round(size * 0.4)}:enable='between(t,${(t + 0.15).toFixed(2)},${(t + d - 0.15).toFixed(2)})'`);
    }
    t += d;
  }
  if (!parts.length) return false;
  const tmp = path.join(workDir, 'stamped.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', outPath, '-vf', parts.join(','), '-c:v', 'libx264', '-crf', '19', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', tmp],
    { cwd: workDir, stdio: 'ignore', timeout: 15 * 60 * 1000 });
  if (!fs.existsSync(tmp) || fs.statSync(tmp).size < 10000) return false;
  fs.copyFileSync(tmp, outPath);
  fs.rmSync(workDir, { recursive: true, force: true });
  return true;
}
// 出典の 1 行を置く高さ（画面の上からの割合）。見出しのすぐ下・吹き出しの上（1920 の高さで 350px あたり）
const STAMP_Y = 0.1823;

function youtubeLoggedIn() { return fs.existsSync(YT_PROFILE_DIR); }

function runUploadScript(args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'youtube-upload.mjs'), ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve({ error: 'アップロードがタイムアウトしました（20 分）' }); }, timeoutMs || 20 * 60 * 1000);
    child.on('close', () => {
      clearTimeout(timer);
      const m = out.match(/RESULT (\{.*\})/);
      if (!m) { resolve({ error: 'アップロード結果が取得できませんでした: ' + (err.trim().split('\n').pop() || out.trim().split('\n').pop() || '').slice(0, 300) }); return; }
      try { resolve(JSON.parse(m[1])); } catch { resolve({ error: 'アップロード結果のパースに失敗' }); }
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ error: String(e) }); });
  });
}

async function stageUpload(cfg, project, job) {
  const mp4 = path.join(project.dir, 'movie.mp4');
  if (!fs.existsSync(mp4)) throw new Error('movie.mp4 がありません');
  if (!youtubeLoggedIn()) throw new Error('YouTube にまだログインしていません。設定の「YouTube にログイン」を一度押してください（動画は、もうできています）');
  setStage(job, 'upload', STAGE_LABEL.upload, STAGE_PROGRESS.upload, 'YouTube の画面を開いています（5〜10 分）');
  const title = render.youtubeTitle(project);
  const description = render.youtubeDescription(project);
  fs.writeFileSync(path.join(project.dir, 'description.txt'), `${title}\n\n${description}`);
  project.outputs.description = 'description.txt';
  const r = await runUploadScript([`--file=${mp4}`, `--title=${title}`, `--description=${description}`, `--privacy=${project.brief.privacy}`]);
  if (r.error) { logLine(job, r.error); throw new Error('YouTube に投稿できませんでした（動画は、もうできています）。ログインし直してから、投稿だけやり直してください'); }
  project.youtube = { url: r.url, videoId: r.videoId, privacy: project.brief.privacy, uploadedAt: Date.now() };
  store.saveProject(cfg.dataDir, project);
}

function stageReport(cfg, lic, project, job) {
  setStage(job, 'report', STAGE_LABEL.report, STAGE_PROGRESS.report, '');
  // タイトル・説明文は毎回作り直す（番組名やリンクの設定変更を反映するため）
  if (project.news) {
    fs.writeFileSync(path.join(project.dir, 'description.txt'), `${render.youtubeTitle(project)}\n\n${render.youtubeDescription(project)}`);
    project.outputs.description = 'description.txt';
  }
  fs.writeFileSync(path.join(project.dir, 'report.html'), render.renderHtml(project, {}));
  project.outputs.html = 'report.html';
  store.saveProject(cfg.dataDir, project);
}

async function runFrom(cfg, lic, project, job, fromStage) {
  const start = Math.max(0, STAGES.indexOf(fromStage || 'research'));
  for (const stage of STAGES.slice(start)) {
    project.stage = stage;
    store.saveProject(cfg.dataDir, project);
    if (stage === 'research') await stageResearch(cfg, project, job);
    else if (stage === 'script') await stageScript(cfg, project, job);
    else if (stage === 'images') await stageImages(cfg, project, job);
    else if (stage === 'render') {
      await stageRender(cfg, lic, project, job);
      // 縦（ショート）なのに 3 分を超えたら、尺を詰めて台本から一度だけ作り直す
      const limit = project.brief.shortMaxSec || 175;
      const dur = (project.video && project.video.durationSec) || 0;
      if (project.brief.aspect === '9:16' && dur > limit && !project.shrunk) {
        project.shrunk = true;
        const before = project.brief.durationSec;
        project.brief.durationSec = Math.max(60, Math.floor(before * (limit / dur) * 0.93));
        job.detail = `3 分を超えたので、短くして作り直します`;
        store.saveProject(cfg.dataDir, project);
        await stageScript(cfg, project, job);
        await stageImages(cfg, project, job);
        await stageRender(cfg, lic, project, job);
      }
    }
    else if (stage === 'upload') { if (project.brief.upload) await stageUpload(cfg, project, job); }
    else if (stage === 'report') stageReport(cfg, lic, project, job);
  }
}

function runJob(cfg, lic, project, job, fromStage) {
  enqueue(async () => {
    try {
      setProjectStatus(cfg, project, 'running', '制作中');
      await runFrom(cfg, lic, project, job, fromStage);
      project.stage = 'done';
      setProjectStatus(cfg, project, 'done', '完了');
      setStage(job, 'done', '完了', 100, project.youtube ? project.youtube.url : '');
    } catch (e) {
      // 失敗時は report だけ書いておく（途中成果を画面で見られるように）
      try { if (project.news) stageReport(cfg, lic, project, job); } catch {}
      const msg = friendly(e.message, job);
      setProjectStatus(cfg, project, 'error', '失敗', msg);
      job.error = msg;
      setStage(job, 'error', 'うまくいきませんでした', job.progress, '');
    }
  });
}

// ---- 公開 API ----
function submit(cfg, lic, brief) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const project = store.createProject(cfg.dataDir, brief);
  project.dir = path.join(cfg.dataDir, project.id);
  const job = newJob(project.brief.topic || project.title, project.id);
  runJob(cfg, lic, project, job, 'research');
  return { project, job };
}

/** 失敗した案件を指定ステージからやり直す（upload だけ再実行、など） */
function resume(cfg, lic, project, fromStage) {
  if (!STAGES.includes(fromStage)) throw new Error('ステージが不正です');
  if (fromStage === 'upload') project.brief.upload = true;
  const job = newJob(project.title, project.id);
  runJob(cfg, lic, project, job, fromStage);
  return job;
}

async function environment(cfg) {
  const st = sm.shortMovieState(cfg);
  let ffmpeg = false; try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); ffmpeg = true; } catch {}
  const voicepeak = fs.existsSync('/Applications/voicepeak.app/Contents/MacOS/voicepeak') || fs.existsSync('C:\\Program Files\\VOICEPEAK\\voicepeak.exe');
  let playwright = false; try { require.resolve('playwright', { paths: [ROOT] }); playwright = true; } catch {}
  return {
    codex: await which('codex'),
    shortMovieDir: st.dir, shortMovieBuilt: st.built, shortMovieRenderApi: st.hasRenderApi,
    shortMovieRunning: await sm.ping(parseInt(cfg.shortMoviePort, 10) || 4561, '/api/voice-info', 1500),
    voicepeak, ffmpeg, playwright,
    youtubeLogin: youtubeLoggedIn(),
    characters: !!resolveCharacters({ charactersDir: cfg.charactersDir }),
    commentator: !!(resolveCharacters({ charactersDir: cfg.charactersDir }) || {}).commentator,
  };
}

module.exports = { STAGES, STAGE_LABEL, submit, resume, listJobs, waitIdle, environment, youtubeLoggedIn };
