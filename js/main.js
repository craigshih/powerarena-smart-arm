// UI 層：只呼叫 arm-params、arm-logic、arm-model（以及同為 UI 層的 scenarios）。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { P, SRC, ZONES, SEQUENCE_STATUS, SPEC, PARAM_GROUPS, zoneById, boltPosition } from './arm-params.js';
import { EVENT_TYPES, CATEGORY, RESULT_LABEL, PHASE_STEP, signalsFor } from './arm-logic.js';
import { createSmartArm, drawArmScreen, PRINCIPLES } from './arm-model.js';
import { SCENARIOS, scenarioById, createRun, generateHistory } from './scenarios.js';
import { groupSelect } from './group-select.js';
import { buildEnvironment } from './environment.js';
import { createOperator } from './operator.js';
import { createAlertFx } from './alert-fx.js';
import { createProductView } from './product-view.js';
import { createStationView } from './station-view.js';
import { who } from './crew.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(`smart-arm:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`smart-arm:${k}`, JSON.stringify(v)); } catch { /* 私密模式等情況忽略 */ } },
};
const fmtT = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const SIDE_NAME = { L: '左側 L', R: '右側 R' };
const LEVEL_RANK = { info: 0, warn: 1, alarm: 2, fault: 3 };
const pchips = (list) => `<span class="pchips">${list.map((n) => `<span class="pchip p${n}">原則${'一二三'[n - 1]}・${PRINCIPLES[n].short}</span>`).join('')}</span>`;

// ── 3D 場景 ──────────────────────────────────
const viewport = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.appendChild(renderer.domElement);
const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.className = 'labels';
viewport.appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0e14);
scene.fog = new THREE.Fog(0x0a0e14, 14, 34);
scene.add(new THREE.HemisphereLight(0xbcd3ff, 0x1a1f28, 0.95));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(5, 11, 7);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004; // 避免陰影痤瘡（表面出現條紋、手和工具上的黑色鋸齒殘影）
sun.shadow.normalBias = 0.03;
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 30 });
scene.add(sun);
const fill = new THREE.PointLight(0xffe2b0, 14, 8);
fill.position.set(0, 4.2, 2);
scene.add(fill);

const view = new THREE.PerspectiveCamera(42, 1, 0.05, 80);
const controls = new OrbitControls(view, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 0.6;
controls.maxDistance = 16;

const env = buildEnvironment(scene);
const arms = { L: createSmartArm({ side: 'L', labels: true }), R: createSmartArm({ side: 'R', labels: false }) };
scene.add(arms.L, arms.R);
// 導入前：同一段情境改用現有手臂演，沒有聯鎖、燈號、語音與紀錄（情境演練的「導入前／導入後」切換）
const oldArms = { L: createSmartArm({ side: 'L', legacy: true }), R: createSmartArm({ side: 'R', legacy: true }) };
scene.add(oldArms.L, oldArms.R);
// 會動的作業員：依工具位置伸手、彎腰；等待時轉身做別的事；聽到提示會轉頭
const ops = { L: createOperator({ side: 'L' }), R: createOperator({ side: 'R' }) };
scene.add(ops.L, ops.R);
const opMeshes = [];
for (const side of ['L', 'R']) {
  const info = { title: side === 'L' ? '左側作業員' : '右側作業員', id: 'env-operator', rows: [
    ['身高', `1.75 m（業主建議標準）`],
    ['動作', '和現在一樣：拿工具、對螺絲、扣扳機，不多按任何按鈕'],
    ['等待時', '會轉身做別的事、不一定看前方，所以提示以聲音與工具本身為主'],
    ['看螢幕', '手臂螢幕跟著工具移動，低頭看工具時就在視線裡'],
  ] };
  ops[side].traverse((o) => { if (o.isMesh) { o.userData.info = info; opMeshes.push(o); } });
}
const pickables = [...env.pickables, ...arms.L.pickables, ...arms.R.pickables, ...oldArms.L.pickables, ...oldArms.R.pickables, ...opMeshes];
const fx = createAlertFx(scene); // 每種情境自己的顏色、圖示與標記

// ── 視角 ─────────────────────────────────────
const PRESETS = {
  orbit: { pos: [4.3, 4.9, 2.9], tgt: [0.1, 2.45, 1.45], fov: 42 },
  armL: { pos: [-0.9, 3.9, 3.3], tgt: [0.75, 2.85, 1.5], fov: 42 },
  armR: { pos: [0.9, 3.9, 3.3], tgt: [-0.75, 2.85, 1.5], fov: 42 },
  // 出錯時跟過去的鏡頭：從作業員肩膀後方看，看得到手臂螢幕正面、握把燈與螺絲（不放在視角按鈕裡）
  toolL: { pos: [1.55, 4.15, 2.85], tgt: [0.62, 2.55, 1.5], fov: 40 },
  toolR: { pos: [-1.55, 4.15, 2.85], tgt: [-0.62, 2.55, 1.5], fov: 40 },
  top: { pos: [0.01, 7.8, 1.7], tgt: [0, 2, 1.6], fov: 40 },
};
let tween = null;
function fitFov(base) {
  const a = view.aspect || 1.6;
  if (a >= 1.3) return base;
  return (2 * Math.atan(Math.tan((base * Math.PI) / 360) * (1.3 / a)) * 180) / Math.PI;
}
function goPreset(key, instant = false) {
  const p = PRESETS[key];
  $$('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === key));
  const to = { pos: new THREE.Vector3(...p.pos), tgt: new THREE.Vector3(...p.tgt), fov: fitFov(p.fov), key };
  if (instant) {
    view.position.copy(to.pos); controls.target.copy(to.tgt); view.fov = to.fov; view.updateProjectionMatrix();
    return;
  }
  tween = { t: 0, from: { pos: view.position.clone(), tgt: controls.target.clone(), fov: view.fov }, to };
}
let presetKey = 'orbit';
$$('[data-preset]').forEach((b) => b.addEventListener('click', () => { presetKey = b.dataset.preset; goPreset(presetKey); }));
controls.addEventListener('start', () => { tween = null; $$('[data-preset]').forEach((b) => b.classList.remove('on')); });

// ── 點選部件 ─────────────────────────────────
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, view);
  const hit = ray.intersectObjects(pickables.filter((o) => o.visible && o.parent?.visible !== false), false)[0];
  if (hit) selectInfo(hit.object.userData.info);
});

function selectInfo(info) {
  arms.L.highlight(info.key);
  arms.R.highlight(info.key);
  const rows = info.rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  $('#info').innerHTML = `
    <div class="info-head"><h3>${esc(info.title)}</h3><code>${esc(info.id)}</code>${info.principles?.length ? pchips(info.principles) : ''}</div>
    <dl class="info-rows">${rows}</dl>`;
  setTab('info');
}

// ── 語音與提示音 ─────────────────────────────
const voice = { muted: store.get('muted', false), zh: null, ctx: null, lastSay: '', lastAt: 0 };
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  voice.zh = vs.find((v) => /zh[-_]TW/i.test(v.lang)) || vs.find((v) => /zh[-_](HK|Hant)/i.test(v.lang)) || vs.find((v) => /^zh/i.test(v.lang)) || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.addEventListener?.('voiceschanged', pickVoice); }
function unlockAudio() {
  try {
    voice.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (voice.ctx.state === 'suspended') voice.ctx.resume();
  } catch { /* 不支援 Web Audio 時只用語音 */ }
}
function chime(level) {
  if (voice.muted || !voice.ctx) return;
  const c = voice.ctx;
  const tones = level === 'warn' ? [740] : [880, 660];
  tones.forEach((f, i) => {
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.value = f;
    o.type = 'square';
    const t0 = c.currentTime + i * 0.16;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.08, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + 0.15);
  });
}
function speak(text, urgent) {
  if (voice.muted || !text || !('speechSynthesis' in window)) return;
  const now = performance.now();
  if (text === voice.lastSay && now - voice.lastAt < 1500) return; // 兩側同時觸發的站級提示只播一次
  voice.lastSay = text;
  voice.lastAt = now;
  // 一次只播一句、句與句之間留空檔；警示插隊：清掉排隊中的提示，打斷正在播的一般提示
  if (urgent) {
    sayQ.length = 0;
    if (saying && !saying.urgent) { saying = null; speechSynthesis.cancel(); }
  }
  sayQ.push({ text, urgent, at: now });
  pumpSay();
}
const SAY_GAP = 700; // 句與句之間的空檔（毫秒）
const SAY_STALE = 5000; // 排太久的提示已過時，直接略過
const sayQ = [];
let saying = null;
function pumpSay() {
  if (saying || !sayQ.length || voice.muted) return;
  const it = sayQ.shift();
  if (performance.now() - it.at > SAY_STALE) { pumpSay(); return; }
  saying = it;
  const u = new SpeechSynthesisUtterance(it.text);
  u.lang = 'zh-TW';
  if (voice.zh) u.voice = voice.zh;
  u.rate = 1.08;
  const done = () => { if (saying !== it) return; saying = null; setTimeout(pumpSay, SAY_GAP); };
  u.onend = done;
  u.onerror = done;
  setTimeout(done, 2500 + it.text.length * 300); // 有些瀏覽器偶爾不回報念完，避免整條排隊卡住
  speechSynthesis.speak(u);
}
function stopSpeech() {
  sayQ.length = 0;
  saying = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}
function setMuted(m) {
  voice.muted = m;
  store.set('muted', m);
  $('#mute').setAttribute('aria-pressed', String(m));
  $('#mute span').textContent = m ? '靜音' : '語音';
  if (m) stopSpeech();
}
$('#mute').addEventListener('click', () => { unlockAudio(); setMuted(!voice.muted); });
setMuted(voice.muted);

// ── 鎖附規格（鎖附參數設定頁可改）──────────────────
const SPEC_KEYS = ['torque', 'tol', 'angleMin', 'angleMax'];
function specFrom(values) {
  const out = {};
  for (const [id, sp] of Object.entries(SPEC)) {
    out[id] = { ...sp };
    for (const k of SPEC_KEYS) {
      const v = values?.[id]?.[k];
      if (Number.isFinite(v) && v !== sp[k].v) out[id][k] = { ...sp[k], v, src: '鎖附參數設定頁' };
    }
  }
  return out;
}
const specValues = (spec) => Object.fromEntries(Object.entries(spec).map(([id, sp]) => [id, Object.fromEntries(SPEC_KEYS.map((k) => [k, sp[k].v]))]));
let currentSpec = specFrom(store.get('spec', null));

// ── 播放器 ───────────────────────────────────
const ui = {
  // 只回到選單裡有的情境
  scenarioId: ['normal', 'early', 'timeout', 'ng', 'tool', 'vision'].includes(store.get('scenario')) ? store.get('scenario') : 'normal',
  speed: 2,
  encoder: true,
  playing: false,
  run: null,
  runId: 0,
  marks: [],
  log: [],
  notes: { L: null, R: null, all: null },
  voiceLine: { L: null, R: null },
  dirty: true,
  before: false, // 導入前：現有手臂，系統不介入
};
const live = new Map(); // runId → 這次播放產生的事件紀錄

function newRun(id) {
  const vin = `TWPA2026B${String(20000 + ui.runId).padStart(8, '0')}`;
  ui.epoch = Date.now();
  return createRun(scenarioById(id), { encoder: ui.encoder, spec: currentSpec, vin, epoch: ui.epoch });
}

function load(id, { autoplay = false } = {}) {
  stopSpeech(); // 換情境或重播時，上一段還沒念完的提示不再播
  ui.scenarioId = id;
  store.set('scenario', id);
  ui.runId++;
  ui.run = newRun(id);
  ui.marks = ui.run.markers();
  live.set(ui.runId, []);
  resetPanels();
  for (const side of ['L', 'R']) {
    arms[side].setToolRest({ instant: true });
    oldArms[side].setToolRest({ instant: true });
    arms[side].setState(ui.run.states[side]);
  }
  consume(ui.run.advance(0), { silent: true });
  renderExpect();
  renderScenarioList();
  renderMarks();
  ui.playing = false;
  if (autoplay) play();
  syncPlay();
}

function resetPanels() {
  fx.reset();
  ui.log = [];
  ui.notes = { L: null, R: null, all: null };
  ui.voiceLine = { L: null, R: null };
  sysReset();
  ui.dirty = true;
}

function play() {
  unlockAudio();
  if (ui.run.done) load(ui.scenarioId);
  ui.playing = true;
  syncPlay();
}
function pause() { ui.playing = false; syncPlay(); }
function syncPlay() {
  for (const b of [$('#t-play')]) {
    b.classList.toggle('paused', !ui.playing);
    b.setAttribute('aria-label', ui.playing ? '暫停' : '播放');
  }
}

function seek(t) {
  const was = ui.playing;
  ui.playing = false;
  ui.run = newRun(ui.scenarioId);
  live.set(ui.runId, []);
  resetPanels();
  for (let x = 0; x < t; x += 0.25) consume(ui.run.advance(Math.min(x + 0.25, t)), { silent: true });
  for (const side of ['L', 'R']) snapArm(side);
  ui.playing = was;
  syncPlay();
}

function snapArm(side) {
  const target = ui.run.targets[side];
  for (const a of [arms[side], oldArms[side]]) {
    if (target) a.setToolTarget(toolPoint(target), { instant: true });
    else a.setToolRest({ instant: true });
  }
}
const toolPoint = (t) => new THREE.Vector3(...boltPosition(t.zoneId, t.boltIndex)).add(new THREE.Vector3(0, 0.03, 0));

// 出錯時鏡頭轉到哪裡：該側工具特寫，或能看到承盤的全景
const FOLLOW = { EARLY_ATTEMPT: 'side', SEQUENCE_ERROR: 'side', TIGHTEN_NG: 'side', TOOL_FAULT: 'side', TIMEOUT: 'side', AUTOMATION_FAULT: 'orbit' };

function consume(out, { silent = false } = {}) {
  const t = ui.run.t;
  if (ui.before) { consumeBefore(out, silent); return; }
  if (out.records.length) live.get(ui.runId)?.push(...out.records);
  fx.onRecords(out.records, { pops: !silent });
  for (const r of out.records) {
    sysRecord(r);
    if (r.type === 'VOICE_ACK' || r.type === 'VOICE_REPORT') continue; // 由下方的麥克風紀錄顯示內容
    if (['TOOL_ENABLED', 'TRAY_LOWERING'].includes(r.type) && ui.log.length > 60) continue;
    const meta = EVENT_TYPES[r.type];
    const lv = { OK: 'ok', NG: 'alarm', BLOCKED: 'alarm', FAULT: 'fault', WARN: 'warn' }[r.result] ?? 'info';
    const where = r.zoneId ? ` · ${zoneById(r.zoneId).label}${r.boltIndex != null ? ` #${r.boltIndex + 1}` : ''}` : '';
    const val = r.torqueNm != null ? ` · ${r.torqueNm} N·m / ${r.angleDeg}°` : '';
    ui.log.unshift({ sim: (Date.parse(r.ts) - ui.epoch) / 1000, lv, text: `<b>${r.side}</b> ${meta.label}${where}${val}` });
  }
  for (const a of out.alerts) {
    sysBroadcast(a, t);
    ui.voiceLine[a.side] = { text: a.say || a.text, level: a.level, t };
    if (!silent) ops[a.side].say(`「${a.say || a.text}」`, a.level === 'info' ? 'info' : 'voice', 3.2);
    if (!silent && FOLLOW[a.type] && $('#opt-follow').checked && viewNow === 'arm') {
      presetKey = FOLLOW[a.type] === 'side' ? `tool${a.side}` : FOLLOW[a.type];
      goPreset(presetKey);
    }
    if (!silent) {
      if (a.level !== 'info') chime(a.level);
      speak(a.say, LEVEL_RANK[a.level] >= 2);
    }
  }
  for (const v of out.voices) {
    sysVoice(v);
    if (!silent) ops[v.side].say(`「${v.text}」`, 'mic', 2.6);
    ui.log.unshift({ sim: v.t, lv: 'mic', text: `<b>${v.side}</b> 麥克風：「${esc(v.text)}」${v.kind === 'report' ? '（已通知現場主管）' : ''}` });
  }
  for (const n of out.notes) {
    ui.notes[n.side] = { t: n.t, text: n.text };
    ui.log.unshift({ sim: n.t, lv: 'note', text: `<b>${n.side === 'all' ? '現場主管' : n.side}</b> ${esc(n.text)}` });
  }
  for (const m of out.moves) {
    if (m.target) arms[m.side].setToolTarget(toolPoint(m.target));
    else arms[m.side].setToolRest();
  }
  ui.log.sort((a, b) => b.sim - a.sim);
  ui.log.length = Math.min(ui.log.length, 120);
  for (const side of ['L', 'R']) arms[side].setState(ui.run.states[side]);
  if (out.records.length || out.alerts.length || out.notes.length || out.voices.length) ui.dirty = true;
}

// 導入前：只照情境腳本移動工具與承盤；沒有紀錄、燈號、語音、麥克風，也沒有人收到通知。鏡頭仍跟到出錯的那一側，方便和導入後對照
function consumeBefore(out, silent) {
  for (const a of out.alerts) {
    if (!silent && FOLLOW[a.type] && $('#opt-follow').checked && viewNow === 'arm') {
      presetKey = FOLLOW[a.type] === 'side' ? 'tool' + a.side : FOLLOW[a.type];
      goPreset(presetKey);
    }
  }
  for (const m of out.moves) {
    for (const a of [arms[m.side], oldArms[m.side]]) {
      if (m.target) a.setToolTarget(toolPoint(m.target));
      else a.setToolRest();
    }
  }
  for (const side of ['L', 'R']) arms[side].setState(ui.run.states[side]);
}
// 現有手臂沒有聯鎖：作業員扣扳機時工具就會轉，包括系統會攔下的那一刻
function oldToolRunning(side) {
  const s = ui.run.states[side];
  if (s.tool === 'RUNNING') return true;
  const a = s.alarm;
  return !!ui.run.targets[side] && !!a && ['EARLY_ATTEMPT', 'SEQUENCE_ERROR'].includes(a.type) && ui.run.t - a.at < 3;
}
const BEFORE_TEXT = {
  normal: '導入前：靠作業員自己記得等承盤，工具隨時能轉，沒有提示也沒有紀錄。',
  early: '導入前：承盤還沒降，工具照轉，上方螺絲照樣鎖上；沒有提示，也沒有人知道。',
  timeout: '導入前：沒有倒數，超時沒人知道，也沒有紀錄。',
  ng: '導入前：不量扭力與角度，鎖沒鎖好不知道，問題流到下一站。',
  tool: '導入前：工具停了只能喊人或離開工位，停了多久、為什麼停都沒有紀錄。',
  vision: '導入前：沒有攝影機比對，漏鎖或漏記沒人發現。',
};
function renderExpect() {
  const sc = scenarioById(ui.scenarioId);
  $('#hud-expect').textContent = ui.before ? BEFORE_TEXT[ui.scenarioId] ?? '導入前：沒有聯鎖、提示與紀錄。'
    : sc.needsEncoder && !ui.encoder ? '編碼器已關閉：控制器不知道工具在哪個區域，這個錯誤抓不到。'
    : sc.expect;
}
// CSS2DRenderer 不會沿用父層的 visible，手臂上的文字標籤要一起切換
function showArm(arm, on) {
  arm.visible = on;
  arm.traverse((o) => { if (o.isCSS2DObject) o.visible = on; });
}
function setEra(before) {
  if (before === ui.before) return;
  ui.before = before;
  $$('[data-era]').forEach((b) => {
    const on = (b.dataset.era === 'before') === before;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  for (const side of ['L', 'R']) { showArm(arms[side], !before); showArm(oldArms[side], before); }
  if (!before) arms.L.setLabelsVisible($('#opt-labels').checked);
  env.setLayer('zones', !before && $('#opt-zones').checked);
  fx.setVisible(!before); // 光束、異常標籤、承盤外框都是新系統的提示
  $('#side-cards').hidden = before;
  for (const side of ['L', 'R']) ops[side].say(''); // 收起上一個模式留下的對話泡泡
  stopSpeech();
  seek(ui.run.t); // 停在同一個時刻，方便前後對照
  renderExpect();
  renderMarks();
}
$$('[data-era]').forEach((b) => b.addEventListener('click', () => setEra(b.dataset.era === 'before')));
for (const side of ['L', 'R']) showArm(oldArms[side], false);

function tick(dt) {
  if (!ui.playing) return;
  const out = ui.run.advance(ui.run.t + dt * ui.speed);
  consume(out);
  if (ui.run.done) { ui.playing = false; syncPlay(); ui.dirty = true; }
}

// ── 左側：情境清單、播放控制 ─────────────────────
// 情境用下拉選單，內容與順序同主管端模組
// 情境選單：項目與文字一字不差照最新版情境設計
const SCENARIO_MENU = [
  ['normal', '正常情境'],
  ['early', '順序異常｜降前鎖附'],
  ['timeout', '時間異常｜超過鎖附時間'],
  ['ng', '品質異常｜扭力或角度超規 、扭力不足'],
  ['tool', '連線異常｜機器手臂L /R失聯'],
  ['vision', '資料異常｜視覺與 IoT 不一致'],
];
$('#scenario-select').innerHTML = SCENARIO_MENU.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
function renderScenarioList() {
  $('#scenario-select').value = ui.scenarioId;
}
groupSelect($('#scenario-select'));
$('#scenario-select').addEventListener('change', (e) => load(e.target.value, { autoplay: true }));
$('#t-play').addEventListener('click', () => (ui.playing ? pause() : play()));
$('#t-restart').addEventListener('click', () => load(ui.scenarioId, { autoplay: true }));
$$('[data-speed]').forEach((b) => b.addEventListener('click', () => {
  ui.speed = +b.dataset.speed;
  $$('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
}));
const slider = $('#t-slider');
slider.addEventListener('input', () => seek(+slider.value));

$('#opt-encoder').addEventListener('change', (e) => {
  ui.encoder = e.target.checked;
  arms.L.setEncoderEnabled(ui.encoder);
  arms.R.setEncoderEnabled(ui.encoder);
  arms.L.setLabelsVisible($('#opt-labels').checked);
  load(ui.scenarioId, { autoplay: ui.playing });
});
$('#opt-labels').addEventListener('change', (e) => arms.L.setLabelsVisible(e.target.checked));
$('#opt-zones').addEventListener('change', (e) => env.setLayer('zones', e.target.checked && !ui.before));

function renderMarks() {
  const d = ui.run.duration;
  slider.max = d;
  const color = { warn: '#f0b545', alarm: '#e0303a', fault: '#ff5c8a' };
  const seen = new Set();
  if (ui.before) { $('#t-marks').innerHTML = ''; return; } // 導入前沒有事件
  $('#t-marks').innerHTML = ui.marks.filter((m) => {
    const k = `${m.type}@${Math.round(m.t)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).map((m) => `<i style="left:${(m.t / d) * 100}%;--c:${color[m.level]}" title="${esc(EVENT_TYPES[m.type]?.label ?? m.type)}"></i>`).join('');
}

function renderTimeline() {
  const { t, duration } = ui.run;
  slider.value = t;
  $('#t-fill').style.width = `${(t / duration) * 100}%`;
  $('#t-time').textContent = `${fmtT(t)} / ${fmtT(duration)}`;
}

// ── 右側：即時狀態（每側一塊：手臂螢幕畫面＋聲音＋作業員處置）──
const sideBlocks = {};
function buildSideCards() {
  $('#side-cards').innerHTML = ['L', 'R'].map((side) => `
    <div class="sc" data-side="${side}">
      <div class="sc-head"><b>${SIDE_NAME[side]}</b><span class="pill"></span></div>
      <canvas class="sc-screen" width="480" height="320" aria-label="${SIDE_NAME[side]}手臂螢幕"></canvas>
      <p class="sc-voice"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 0 1 0 7"/></svg><span>—</span></p>
      <p class="sc-note" hidden></p>
    </div>`).join('') + '<p class="sc-boss" hidden></p>';
  for (const side of ['L', 'R']) {
    const el = $(`.sc[data-side="${side}"]`);
    sideBlocks[side] = { el, pill: $('.pill', el), ctx: $('.sc-screen', el).getContext('2d'), voice: $('.sc-voice', el), note: $('.sc-note', el), key: '' };
  }
}
const RING_TONE = { green: 't-green', blue: 't-blue', yellow: 't-yellow', red: 't-red', off: 't-off' };
function renderSideCards() {
  for (const side of ['L', 'R']) {
    const b = sideBlocks[side];
    const s = ui.run.states[side];
    const sig = signalsFor(s);
    b.pill.className = `pill ${RING_TONE[sig.ring]}`;
    b.pill.textContent = sig.label;
    const key = JSON.stringify([s.phase, s.tray, s.tool, s.lockReason, s.alarm?.type, s.alarm?.text, s.bolts, s.expected, s.remaining == null ? null : Math.ceil(s.remaining), s.heard && s.t - s.heard.at < 5 ? s.heard : null]);
    if (key !== b.key) { b.key = key; drawArmScreen(b.ctx, s, side); }
    const v = ui.voiceLine[side];
    b.voice.classList.toggle('hot', !!v && v.level !== 'info');
    b.voice.lastChild.textContent = v ? `「${v.text}」` : '—';
    const n = ui.notes[side];
    b.note.hidden = !n;
    if (n) b.note.textContent = n.text;
  }
  const boss = $('.sc-boss');
  boss.hidden = !ui.notes.all;
  if (ui.notes.all) boss.textContent = `現場主管：${ui.notes.all.text}`;
}
// ── 右側：系統接收（喇叭播報有沒有被收到、作業員麥克風回報、各裝置連線）──
const sys = { feed: [], seen: {} };
function sysReset() {
  sys.feed = [];
  sys.seen = { gunL: null, gunR: null, spk: null, micL: null, micR: null, cam: null };
}
sysReset();
function sysBroadcast(a, t) {
  if (!a.say) return;
  sys.feed.push({ kind: 'spk', t, side: a.side, text: a.say, wait: a.level !== 'info', ack: null });
  sys.feed.sort((x, y) => y.t - x.t);
  sys.feed.length = Math.min(sys.feed.length, 12);
  sys.seen.spk = t;
}
function sysVoice(v) {
  sys.seen[`mic${v.side}`] = v.t;
  // 回覆「收到」或直接口頭回報，都算作業員回應了最近一則待回覆的播報
  const b = sys.feed.find((x) => x.kind === 'spk' && x.side === v.side && x.wait && x.ack == null);
  if (b) Object.assign(b, { ack: v.t, reply: v.kind === 'ack' ? '收到' : '已口頭回報' });
  if (v.kind === 'report') {
    sys.feed.push({ kind: 'mic', t: v.t, side: v.side, text: v.text });
    sys.feed.sort((x, y) => y.t - x.t);
  }
}
function sysRecord(r) {
  const t = (Date.parse(r.ts) - ui.epoch) / 1000;
  if (r.type.startsWith('TIGHTEN') || r.type.startsWith('TOOL_')) sys.seen[`gun${r.side}`] = t;
  if (r.type === 'VISION_MISMATCH') sys.seen.cam = t;
}
const TRAY_TEXT = { UP: '撐起', LOWERING: '下降中', DOWN: '已到位', STUCK: '卡住' };
function sysHtml() {
  if (ui.before) return '<section class="sys-card"><h3>導入前</h3><p class="muted small">工具、承盤與作業員之間沒有連線：沒有喇叭、麥克風、承盤感測器與攝影機比對，系統收不到任何訊號。</p></section>';
  const t = ui.run.t;
  const S = ui.run.states;
  const ago = (x) => (x == null ? '—' : t - x < 1.5 ? '剛剛' : `${Math.round(t - x)} 秒前`);
  const waiting = (side) => sys.feed.some((x) => x.kind === 'spk' && x.side === side && x.wait && x.ack == null && t - x.t < 8);
  const stuck = ui.run.trayStopped;
  const tray = stuck ? 'STUCK' : S.L.tray;
  const camBad = ['L', 'R'].some((k) => S[k].alarm?.type === 'VISION_MISMATCH');
  const dev = (name, tone, text, last) => `<li class="dev d-${tone}"><i></i><b>${name}</b><span>${text}</span><time>${last}</time></li>`;
  const devices = [
    ...['L', 'R'].map((k) => dev(`機器手臂 ${k}`, S[k].fault ? 'bad' : 'ok', S[k].fault ? '失聯' : '連線中', ago(sys.seen[`gun${k}`]))),
    dev('喇叭', 'ok', '連線中', ago(sys.seen.spk)),
    ...['L', 'R'].map((k) => dev(`麥克風 ${k}`, waiting(k) ? 'listen' : 'ok', waiting(k) ? '等待回覆' : '連線中', ago(sys.seen[`mic${k}`]))),
    dev('承盤感測器', stuck ? 'warn' : 'ok', stuck ? '回報卡住' : '連線中', S.L.phase === 'IDLE' ? '—' : '剛剛'),
    dev('攝影機（視覺）', camBad ? 'warn' : 'ok', camBad ? '與 IoT 不一致' : '比對一致', ago(sys.seen.cam)),
  ].join('');
  const mm = Math.round(ui.run.trayPos * P.trayDrop.v * 1000);
  const total = Math.round(P.trayDrop.v * 1000);
  const plc = S.L.tray === 'DOWN' ? '下降完成' : S.L.tray === 'LOWERING' ? '開始下降' : '未下降';
  const feed = sys.feed.length ? sys.feed.map((x) => x.kind === 'spk'
    ? `<li class="rx"><time>${fmtT(x.t)}</time><b>${x.side} 喇叭</b><q>${esc(x.text)}</q><span class="chk ok">系統已接收</span>${x.wait ? `<span class="chk ${x.ack != null ? 'ok' : 'wait'}">${x.ack != null ? `作業員：${x.reply}（${fmtT(x.ack)}）` : '等待作業員回覆'}</span>` : ''}</li>`
    : `<li class="rx rx-mic"><time>${fmtT(x.t)}</time><b>${x.side} 麥克風</b><q>${esc(x.text)}</q><span class="chk ok">系統已接收</span><span class="chk ok">已通知現場主管</span></li>`).join('')
    : '<li class="rx empty">按下播放後，喇叭播報與作業員回報會出現在這裡</li>';
  return `
    <section class="sys-card"><h3>裝置連線</h3><ul class="dev-list">${devices}</ul></section>
    <section class="sys-card"><h3>承盤</h3>
      <div class="tray-iot d-${stuck ? 'warn' : tray === 'DOWN' ? 'ok' : 'run'}">
        <div class="tray-row"><b>${TRAY_TEXT[tray]}</b><span class="num">${mm} / ${total} mm</span></div>
        <div class="tray-bar"><i style="width:${Math.round(ui.run.trayPos * 100)}%"></i></div>
        <p class="muted small">感測器回傳高度約每 0.1 秒一次；PLC 訊號：${plc}${stuck ? '・感測器 8 秒沒動，判承盤異常' : ''}</p>
      </div>
    </section>
    <section class="sys-card"><h3>喇叭播報與麥克風回報</h3><ol class="rx-list">${feed}</ol></section>`;
}

const lastHtml = new WeakMap();
function paint(el, html) {
  if (lastHtml.get(el) === html) return;
  lastHtml.set(el, html);
  el.innerHTML = html;
}
function logHtml() {
  if (ui.before) return '<li class="lv-info"><span>導入前：手臂沒有螢幕、燈號與語音，也沒有任何紀錄</span></li>';
  if (!ui.log.length) return '<li class="lv-info"><span>按下播放開始</span></li>';
  return ui.log.slice(0, 8).map((l) => `<li class="lv-${l.lv}"><time>${fmtT(l.sim)}</time><span>${l.text}</span></li>`).join('');
}

let tabNow = 'live';
function setTab(key) {
  tabNow = key;
  $$('.tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === key)));
  $$('[data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== key));
  ui.dirty = true;
}
$$('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
setTab('live');

// ── 參數 ─────────────────────────────────────
function renderParams() {
  const chip = (st) => `<span class="chip chip-${st}">${{ confirmed: '已確認', derived: '推算', assumed: '假設' }[st]}</span>`;
  const row = (it) => `<tr><th>${esc(it.label)}${it.note ? `<small>${esc(it.note)}</small>` : ''}<small>${esc(it.src)}</small></th>
    <td class="num">${esc(it.v)}<i> ${esc(it.unit)}</i></td><td>${chip(it.status)}</td></tr>`;
  const groups = PARAM_GROUPS.map(([title, keys]) => `<h4>${title}</h4><table class="ptable">${keys.map((k) => row(P[k])).join('')}</table>`).join('');
  const spec = `<h4>鎖附規格（鎖附參數設定頁可改）</h4><table class="ptable">${ZONES.map((z) => {
    const sp = currentSpec[z.id];
    return `<tr><th>${z.label}<small>${z.id} · ${z.bolts} 顆 · Pset ${sp.pset.v}</small></th>
      <td class="num">${sp.torque.v}<i> N·m ±${sp.tol.v}%</i><br>${sp.angleMin.v}–${sp.angleMax.v}<i>°</i></td><td>${chip('assumed')}</td></tr>`;
  }).join('')}${row(SEQUENCE_STATUS)}</table>
  <p class="src-note">來源：${Object.values(SRC).join('、')}。所有數值集中在 js/arm-params.js。</p>`;
  $('#params').innerHTML = groups + spec;
}

// ── 畫面切換 ─────────────────────────────────
const VIEWS = ['station', 'product', 'arm', 'settings', 'trace'];
const GROUP_OF = { station: 'station', product: 'arm', arm: 'arm', settings: 'arm', trace: 'trace' };
let stationView = null;
let productView = null;
let viewNow = 'station';
function go(v, { push = true } = {}) {
  const toScreen = v === 'screen'; // 舊的「手臂螢幕」頁已併入手臂介紹
  if (!VIEWS.includes(v)) v = toScreen ? 'product' : 'station';
  viewNow = v;
  document.body.dataset.view = v;
  $$('main > .view').forEach((s) => (s.hidden = s.dataset.view !== v));
  $$('.ng').forEach((g) => g.classList.toggle('on', g.dataset.group === GROUP_OF[v]));
  $$('.ng-sub [data-go]').forEach((b) => b.classList.toggle('on', b.dataset.go === v));
  if (push && location.hash !== `#${v}`) history.replaceState(null, '', `#${v}`);
  $(`.ng[data-group="${GROUP_OF[v]}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (v === 'arm') requestAnimationFrame(resize);
  if (v === 'station') {
    pause();
    stationView ||= createStationView({ $ });
    requestAnimationFrame(stationView.resize);
  }
  if (v === 'product') {
    pause();
    productView ||= createProductView({ $, esc, speak, unlockAudio, getSpec: () => currentSpec });
    requestAnimationFrame(productView.resize);
  }
  if (v === 'trace') renderTrace();
  if (v === 'settings') renderSettings();
  if (v !== 'arm' && v !== 'station') window.scrollTo(0, 0);
  if (toScreen) requestAnimationFrame(() => $('#pd-screen')?.scrollIntoView({ block: 'start' }));
}
$$('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
window.addEventListener('hashchange', () => go(location.hash.slice(1), { push: false }));
const navScroll = $('.nav-scroll');
const navEnd = () => navScroll.classList.toggle('at-end', navScroll.scrollLeft + navScroll.clientWidth >= navScroll.scrollWidth - 4);
navScroll.addEventListener('scroll', navEnd, { passive: true });

// 情境演練：右側面板可收起，3D 畫面變寬
const sideToggle = $('#side-toggle');
sideToggle.addEventListener('click', () => {
  const app = $('.view[data-view="arm"]');
  const closed = app.classList.toggle('side-closed');
  sideToggle.setAttribute('aria-expanded', String(!closed));
  sideToggle.title = closed ? '展開右側面板' : '收起右側面板';
  sideToggle.lastElementChild.textContent = closed ? '面板' : '收起';
  requestAnimationFrame(resize);
});

// ── 鎖附參數設定 ─────────────────────────────────
let draft = specValues(currentSpec);
const FIELDS = [
  { k: 'torque', label: '目標扭力', unit: 'N·m', step: 1, min: 5, max: 400 },
  { k: 'tol', label: '扭力容差 ±', unit: '%', step: 1, min: 1, max: 30 },
  { k: 'angleMin', label: '角度下限', unit: '°', step: 5, min: 0, max: 720 },
  { k: 'angleMax', label: '角度上限', unit: '°', step: 5, min: 5, max: 720 },
];
function renderSettings() {
  $('#set-grid').innerHTML = ZONES.map((z) => {
    const v = draft[z.id];
    const lo = (v.torque * (1 - v.tol / 100)).toFixed(1);
    const hi = (v.torque * (1 + v.tol / 100)).toFixed(1);
    return `<article class="zcard" style="--c:${z.phase === 'A' ? '#ff8a3d' : '#3dd6d0'}">
      <header><b>${z.label}</b><small>${z.id} · 步驟 ${z.step} · ${z.bolts} 顆 · Pset ${SPEC[z.id].pset.v}</small></header>
      ${FIELDS.map((f) => `<label class="field"><span>${f.label}</span>
        <span class="stepper"><button type="button" data-z="${z.id}" data-k="${f.k}" data-d="-1" aria-label="${f.label}減少">−</button>
        <input type="number" inputmode="decimal" data-z="${z.id}" data-k="${f.k}" value="${v[f.k]}" min="${f.min}" max="${f.max}" step="${f.step}" aria-label="${z.label}${f.label}">
        <button type="button" data-z="${z.id}" data-k="${f.k}" data-d="1" aria-label="${f.label}增加">＋</button></span></label>`).join('')}
      <div class="zrange">判 OK：<b>${lo}–${hi} N·m</b>，角度 <b>${v.angleMin}–${v.angleMax}°</b></div>
    </article>`;
  }).join('');
}
function setDraft(z, k, val) {
  const f = FIELDS.find((x) => x.k === k);
  let v = THREE.MathUtils.clamp(Math.round(val / f.step) * f.step, f.min, f.max);
  if (k === 'angleMin') v = Math.min(v, draft[z].angleMax - 5);
  if (k === 'angleMax') v = Math.max(v, draft[z].angleMin + 5);
  draft[z][k] = v;
  $('#set-status').textContent = '尚未套用';
  renderSettings();
}
$('#set-grid').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-d]');
  if (!b) return;
  const f = FIELDS.find((x) => x.k === b.dataset.k);
  setDraft(b.dataset.z, b.dataset.k, draft[b.dataset.z][b.dataset.k] + f.step * +b.dataset.d);
});
$('#set-grid').addEventListener('change', (e) => {
  const i = e.target.closest('input[data-z]');
  if (i && i.value !== '') setDraft(i.dataset.z, i.dataset.k, +i.value);
});
$('#set-apply').addEventListener('click', () => {
  currentSpec = specFrom(draft);
  store.set('spec', draft);
  $('#set-status').textContent = '已套用，下一台車開始生效';
  renderParams();
  productView?.refresh();
  load(ui.scenarioId);
});
$('#set-reset').addEventListener('click', () => {
  draft = specValues(SPEC);
  $('#set-status').textContent = '已還原預設值（尚未套用）';
  renderSettings();
});

// ── 異常事件追溯 ─────────────────────────────────
let historyData = null;
const trace = { mode: 'bolt', limit: 150 };
const tsFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fmtTs = (ts) => tsFmt.format(new Date(ts));
const where = (r) => (r.zoneId ? `${zoneById(r.zoneId).label} #${(r.boltIndex ?? 0) + 1}` : '—');

function allRecords() {
  historyData ||= generateHistory();
  const mine = [...live.values()].flat();
  return { records: historyData.concat(mine), liveVins: new Set(mine.map((r) => r.vin)) };
}

function boltRows(records) {
  const rows = new Map();
  const autoByVin = new Map();
  const key = (r) => `${r.vin}|${r.side}|${r.zoneId}|${r.boltIndex}`;
  const sorted = records.slice().sort((a, b) => a.ts.localeCompare(b.ts));
  for (const r of sorted) {
    if (r.type === 'AUTOMATION_FAULT') autoByVin.set(r.vin, r);
    if (!r.zoneId || r.boltIndex == null) continue;
    let row = rows.get(key(r));
    if (!row) rows.set(key(r), (row = { vin: r.vin, station: r.station, side: r.side, operator: r.operator, zoneId: r.zoneId, boltIndex: r.boltIndex, phase: zoneById(r.zoneId).phase, attempts: 0, cats: new Set(), notes: [] }));
    if (r.type === 'TIGHTEN_OK' || r.type === 'TIGHTEN_NG') {
      row.attempts++;
      Object.assign(row, { ts: r.ts, torqueNm: r.torqueNm, angleDeg: r.angleDeg, result: r.result });
    }
    if (r.errorCategory) {
      row.cats.add(r.errorCategory);
      row.notes.push(r.type === 'TIGHTEN_NG' ? `NG ${r.torqueNm} N·m` : EVENT_TYPES[r.type].label);
    }
  }
  const list = [...rows.values()].filter((r) => r.result);
  for (const row of list) {
    if (row.attempts > 1) row.notes.push(`重鎖 ${row.attempts - 1} 次`);
  }
  return list;
}

function traceFilters() {
  return {
    vin: $('#f-vin').value.trim().toUpperCase(),
    side: $('#f-side').value,
    zone: $('#f-zone').value,
    result: $('#f-result').value,
    cat: $('#f-cat').value,
  };
}
function matches(r, f, cats) {
  if (f.vin && !r.vin.includes(f.vin)) return false;
  if (f.side && r.side !== f.side) return false;
  if (f.zone && r.zoneId !== f.zone) return false;
  if (f.result && r.result !== f.result) return false;
  if (f.cat === 'ANY' && !cats.size) return false;
  if (f.cat && f.cat !== 'ANY' && !cats.has(f.cat)) return false;
  return true;
}

function renderTraceSelects() {
  $('#f-zone').innerHTML = `<option value="">全部位置</option>${ZONES.map((z) => `<option value="${z.id}">${z.label}（${z.id}）</option>`).join('')}`;
  const results = trace.mode === 'bolt' ? ['OK', 'NG'] : Object.keys(RESULT_LABEL);
  $('#f-result').innerHTML = `<option value="">全部結果</option>${results.map((r) => `<option value="${r}">${RESULT_LABEL[r]}</option>`).join('')}`;
}

function traceData() {
  const { records, liveVins } = allRecords();
  const f = traceFilters();
  const rows = trace.mode === 'bolt'
    ? boltRows(records).filter((r) => matches(r, f, r.cats))
    : records.filter((r) => matches(r, f, new Set(r.errorCategory ? [r.errorCategory] : [])));
  rows.sort((a, b) => b.ts.localeCompare(a.ts));
  return { rows, records, liveVins, f };
}

function renderTrace() {
  const { rows, records, liveVins, f } = traceData();
  // 摘要：依 VIN／側／位置篩選後的錯誤事件數
  const scope = records.filter((r) => matches(r, { ...f, result: '', cat: '' }, new Set()));
  const bolts = boltRows(scope);
  const fpy = bolts.length ? Math.round((bolts.filter((b) => b.attempts === 1 && !b.cats.size).length / bolts.length) * 1000) / 10 : 0;
  const count = (c) => scope.filter((r) => r.errorCategory === c).length;
  $('#trace-summary').innerHTML = `
    <div class="stat c-ok"><span>螺絲履歷 · 一次合格率</span><b>${bolts.length} 顆 · ${fpy}%</b></div>
    ${Object.entries(CATEGORY).map(([k, label]) => `<button type="button" class="stat c-${k}${f.cat === k ? ' on' : ''}" data-cat="${k}"><span>${label}</span><b>${count(k)}</b></button>`).join('')}
    <div class="stat"><span>車輛數</span><b>${new Set(scope.map((r) => r.vin)).size}</b></div>`;

  const shown = rows.slice(0, trace.limit);
  const liveChip = (vin) => (liveVins.has(vin) ? '<span class="chip chip-live">本次播放</span>' : '');
  const catHtml = (cats) => [...cats].map((c) => `<span class="cat cat-${c}">${CATEGORY[c]}</span>`).join('') || '—';
  let head;
  let body;
  if (trace.mode === 'bolt') {
    head = ['時間', 'VIN', '工位', '側', '作業員', '螺絲位置', '扭力 N·m', '角度 °', '結果', '錯誤分類', '說明'];
    body = shown.map((r) => `<tr>
      <td data-label="時間">${fmtTs(r.ts)}</td><td data-label="VIN" class="full"><code>${r.vin}</code>${liveChip(r.vin)}</td>
      <td data-label="工位">${r.station}</td><td data-label="側">${r.side}</td><td data-label="作業員">${esc(who(r.operator))}</td>
      <td data-label="螺絲位置">${where(r)}</td><td data-label="扭力 N·m" class="n">${r.torqueNm}</td><td data-label="角度 °" class="n">${r.angleDeg}</td>
      <td data-label="結果"><span class="res res-${r.result}">${RESULT_LABEL[r.result]}</span></td>
      <td data-label="錯誤分類">${catHtml(r.cats)}</td><td data-label="說明" class="wrap full">${esc(r.notes.join('；')) || '—'}</td></tr>`).join('');
  } else {
    head = ['時間', 'VIN', '工位', '側', '作業員', '螺絲位置', '步驟', '事件', '扭力 N·m', '角度 °', '結果', '錯誤分類'];
    body = shown.map((r) => `<tr>
      <td data-label="時間">${fmtTs(r.ts)}</td><td data-label="VIN" class="full"><code>${r.vin}</code>${liveChip(r.vin)}</td>
      <td data-label="工位">${r.station}</td><td data-label="側">${r.side}</td><td data-label="作業員">${esc(who(r.operator))}</td>
      <td data-label="螺絲位置">${where(r)}</td><td data-label="步驟">${PHASE_STEP[r.phase] ?? '—'}</td>
      <td data-label="事件">${EVENT_TYPES[r.type].label}<br><code>${r.type}</code></td>
      <td data-label="扭力 N·m" class="n">${r.torqueNm ?? '—'}</td><td data-label="角度 °" class="n">${r.angleDeg ?? '—'}</td>
      <td data-label="結果"><span class="res res-${r.result}">${RESULT_LABEL[r.result]}</span></td>
      <td data-label="錯誤分類">${r.errorCategory ? catHtml([r.errorCategory]) : '—'}</td></tr>`).join('');
  }
  $('#trace-table').innerHTML = `<thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${head.length}">沒有符合條件的紀錄</td></tr>`}</tbody>`;
  $('#trace-count').textContent = `共 ${rows.length} 筆${rows.length > shown.length ? `，顯示前 ${shown.length} 筆` : ''}`;
  $('#trace-more').hidden = rows.length <= shown.length;
}

$('#trace-summary').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  $('#f-cat').value = $('#f-cat').value === b.dataset.cat ? '' : b.dataset.cat;
  trace.limit = 150;
  renderTrace();
});
$$('.filters [data-mode]').forEach((b) => b.addEventListener('click', () => {
  trace.mode = b.dataset.mode;
  trace.limit = 150;
  $$('.filters [data-mode]').forEach((x) => x.classList.toggle('on', x === b));
  const keep = $('#f-result').value;
  renderTraceSelects();
  if ([...$('#f-result').options].some((o) => o.value === keep)) $('#f-result').value = keep;
  renderTrace();
}));
for (const id of ['#f-side', '#f-zone', '#f-result', '#f-cat']) $(id).addEventListener('change', () => { trace.limit = 150; renderTrace(); });
$('#f-vin').addEventListener('input', () => { trace.limit = 150; renderTrace(); });
$('#f-clear').addEventListener('click', () => {
  for (const id of ['#f-vin', '#f-side', '#f-zone', '#f-result', '#f-cat']) $(id).value = '';
  renderTrace();
});
$('#trace-more').addEventListener('click', () => { trace.limit += 300; renderTrace(); });

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const exportRows = () => {
  const { rows } = traceData();
  if (trace.mode === 'event') return rows;
  return rows.map((r) => ({
    ts: r.ts, vin: r.vin, station: r.station, side: r.side, operator: r.operator, zoneId: r.zoneId, boltIndex: r.boltIndex,
    phase: r.phase, attempts: r.attempts, torqueNm: r.torqueNm, angleDeg: r.angleDeg, result: r.result,
    errorCategory: [...r.cats].join('|'), note: r.notes.join('；'),
  }));
};
$('#f-json').addEventListener('click', () => download(`smart-arm-${trace.mode}.json`, JSON.stringify(exportRows(), null, 2), 'application/json'));
$('#f-csv').addEventListener('click', () => {
  const rows = exportRows();
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const cell = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  download(`smart-arm-${trace.mode}.csv`, `﻿${cols.join(',')}\n${rows.map((r) => cols.map((c) => cell(r[c])).join(',')).join('\n')}`, 'text/csv');
});

// 匯出 PDF：用 html2pdf（html2canvas＋jsPDF）把淺色報表轉成 A4 橫式 PDF；中文以圖像方式輸出，不需要另外嵌字型
let pdfLib = null;
function loadPdfLib() {
  pdfLib ||= new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
    sc.onload = () => resolve(window.html2pdf);
    sc.onerror = () => { pdfLib = null; reject(new Error('PDF 元件載入失敗')); };
    document.head.appendChild(sc);
  });
  return pdfLib;
}
const PDF_LIMIT = 400;
$('#f-pdf').addEventListener('click', async () => {
  const btn = $('#f-pdf');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '產生中…';
  try {
    const html2pdf = await loadPdfLib();
    const { rows, liveVins, f } = traceData();
    const bolt = trace.mode === 'bolt';
    const used = rows.slice(0, PDF_LIMIT);
    const filters = [f.vin && `VIN 含 ${f.vin}`, f.side && `${f.side} 側`, f.zone && zoneById(f.zone).label, f.result && RESULT_LABEL[f.result],
      f.cat && (f.cat === 'ANY' ? '只看有錯誤' : CATEGORY[f.cat])].filter(Boolean).join('、') || '全部';
    const cat = (c) => `<span style="display:inline-block;padding:0 6px;border-radius:8px;border:1px solid #999;font-size:9px;margin-right:2px">${CATEGORY[c]}</span>`;
    const head = bolt
      ? ['時間', 'VIN', '工位', '側', '作業員', '螺絲位置', '扭力 N·m', '角度 °', '結果', '錯誤分類', '說明']
      : ['時間', 'VIN', '工位', '側', '作業員', '螺絲位置', '步驟', '事件', '扭力 N·m', '角度 °', '結果', '錯誤分類'];
    const body = used.map((r) => {
      const cells = bolt
        ? [fmtTs(r.ts), r.vin + (liveVins.has(r.vin) ? '＊' : ''), r.station, r.side, who(r.operator), where(r), r.torqueNm, r.angleDeg, RESULT_LABEL[r.result], [...r.cats].map(cat).join('') || '—', esc(r.notes.join('；')) || '—']
        : [fmtTs(r.ts), r.vin + (liveVins.has(r.vin) ? '＊' : ''), r.station, r.side, who(r.operator), where(r), PHASE_STEP[r.phase] ?? '—', EVENT_TYPES[r.type].label, r.torqueNm ?? '—', r.angleDeg ?? '—', RESULT_LABEL[r.result], r.errorCategory ? cat(r.errorCategory) : '—'];
      const bad = ['NG', 'FAULT', 'BLOCKED'].includes(r.result);
      return `<tr style="page-break-inside:avoid${bad ? ';background:#fff1f1' : ''}">${cells.map((c) => `<td style="padding:4px 6px;border-bottom:1px solid #ddd">${c}</td>`).join('')}</tr>`;
    }).join('');
    const now = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
    const report = `<div style="font-family:-apple-system,'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif;color:#111;padding:4px">
      <h1 style="font-size:18px;margin:0 0 4px">異常事件追溯報表｜${bolt ? '螺絲履歷' : '全部事件'}</h1>
      <p style="font-size:11px;color:#555;margin:0 0 10px">工位 ${P.station.v} · 篩選：${esc(filters)} · 共 ${rows.length} 筆${rows.length > used.length ? `（列出前 ${used.length} 筆）` : ''} · 匯出 ${now}${liveVins.size ? ' · ＊為本次播放' : ''}</p>
      <table style="width:100%;border-collapse:collapse;font-size:10px">
        <thead><tr>${head.map((h) => `<th style="text-align:left;padding:5px 6px;background:#f2f4f7;border-bottom:2px solid #bbb">${h}</th>`).join('')}</tr></thead>
        <tbody>${body}</tbody></table>
      <p style="font-size:9px;color:#888;margin-top:8px">示範資料由情境腳本與狀態機產生；數值為假設。</p></div>`;
    await html2pdf().set({
      margin: [8, 8, 10, 8],
      filename: `smart-arm-${trace.mode}-${new Date().toISOString().slice(0, 10)}.pdf`,
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' },
      pagebreak: { mode: ['css', 'legacy'] },
    }).from(report).save();
  } catch (err) {
    alert(`${err.message}，請改用 CSV 或稍後再試。`);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

// ── 迴圈 ─────────────────────────────────────
function resize() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  labelRenderer.setSize(w, h);
  view.aspect = w / h;
  if (!tween) view.fov = fitFov(PRESETS[presetKey].fov);
  view.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);

const clock = new THREE.Clock();
let uiTimer = 0;
let elapsed = 0;
function step(dt) {
  elapsed += dt;
  const time = elapsed;
  tick(dt);

  if (viewNow === 'arm') {
    if (tween) {
      tween.t = Math.min(1, tween.t + dt * 1.6);
      const k = 1 - (1 - tween.t) ** 3;
      view.position.lerpVectors(tween.from.pos, tween.to.pos, k);
      controls.target.lerpVectors(tween.from.tgt, tween.to.tgt, k);
      view.fov = THREE.MathUtils.lerp(tween.from.fov, tween.to.fov, k);
      view.updateProjectionMatrix();
      if (tween.t >= 1) tween = null;
    }
    controls.update();
    for (const side of ['L', 'R']) {
      const arm = ui.before ? oldArms[side] : arms[side];
      if (ui.before) {
        const run = oldToolRunning(side);
        if (run !== oldArms[side].wasRunning) { oldArms[side].wasRunning = run; oldArms[side].setState({ tool: run ? 'RUNNING' : 'ENABLED' }); }
      }
      arm.update(dt, time);
      const target = ui.run.targets[side];
      const a = ui.run.states[side].alarm;
      ops[side].update(dt, time, {
        mode: target ? 'work' : 'wait',
        grip: target ? arm.getGrip() : null,
        top: target ? arm.getToolTop() : null,
        react: !ui.before && a && a.level !== 'info' && ui.run.t - a.at < 2.5 ? arm.getControllerPos() : null,
      });
    }
    // 承盤與螺絲狀態
    env.tray.position.y = -P.trayDrop.v * ui.run.trayPos;
    if (ui.before) {
      if (viewport.dataset.fx !== '') viewport.dataset.fx = '';
      env.setAndon(-1, time); // 現有工站沒有異常燈號
    } else {
      fx.update(dt, time, { states: ui.run.states, arms, tray: env.tray });
      if (viewport.dataset.fx !== fx.mood) viewport.dataset.fx = fx.mood;
      env.paintBolts(ui.run.states, time);
      env.setTraySensor(ui.run.trayStopped ? 'stuck' : 'ok', time);
      env.setAndon(Math.max(...['L', 'R'].map((k) => LEVEL_RANK[ui.run.states[k].alarm?.level] ?? -1)), time);
    }
    renderer.render(scene, view);
    labelRenderer.render(scene, view);
  }

  if (viewNow === 'product' && productView) productView.frame(dt, time);
  if (viewNow === 'station' && stationView) stationView.frame(dt, time);

  uiTimer += dt;
  if (ui.dirty || uiTimer > 0.2) {
    uiTimer = 0;
    ui.dirty = false;
    renderTimeline();
    if (viewNow === 'arm') {
      renderSideCards();
      paint($('#event-log'), logHtml());
      if (tabNow === 'sys') paint($('#sys-pane'), sysHtml());
    }
  }
}
function frame() {
  step(Math.min(clock.getDelta(), 0.1));
  requestAnimationFrame(frame);
}
// 測試用：網址加 ?debug 時可用 __step(dt, n) 手動推進畫面（背景分頁不跑動畫時）
if (new URLSearchParams(location.search).has('debug')) window.__step = (dt = 1 / 30, n = 1) => { for (let i = 0; i < n; i++) step(dt); };
if (new URLSearchParams(location.search).has('debug')) window.__views = { get product() { return productView; }, get station() { return stationView; }, main: { scene, arms, oldArms, ops, env, ui }, resize };

// ── 啟動 ─────────────────────────────────────
buildSideCards();
renderParams();
arms.L.setLabelsVisible($('#opt-labels').checked);
renderTraceSelects();
goPreset('orbit', true);
load(ui.scenarioId);
go(location.hash.slice(1) || 'station', { push: false }); // 預設打開廠房情境
navEnd();
requestAnimationFrame(frame);
