// 改良版懸吊鎖附手臂的 3D 模型。
//
//   const arm = createSmartArm({ side: 'L' });   // 回傳 THREE.Group，原點在軌道吊點
//   scene.add(arm);
//   arm.setState(logic.getState());              // 依狀態機更新燈號、工具標籤
//   arm.setToolTarget(new THREE.Vector3(...));   // 工具套筒要去的位置（世界座標）
//   arm.update(dt, time);                        // 每幀呼叫：平滑移動、燈號閃爍
//
// 結構：台車（沿軌道 z 移動）→ 垂直柱 → J1 旋轉 → 第一節臂 → J2 旋轉 → 第二節臂
//       → 平衡器（垂直伸縮）→ 鎖附工具。手臂螢幕裝在平衡器外管下端，跟著工具移動、面向作業員。
//       控制器固定在軌道吊架上，不跟著工具晃。

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { P, SEQUENCE, armMount, zoneById } from './arm-params.js';
import { signalsFor, describe, PHASE_STEP } from './arm-logic.js';

export const PRINCIPLES = {
  1: { short: '不增加動作', title: '不違反人類自然行為、不增加成本', desc: '不能讓作業員多按按鈕，也不能讓他多看一個地方。' },
  2: { short: '從工具思考', title: '從工具思考，而非作業流程', desc: '防錯要靠工具與控制器本身做到。' },
  3: { short: '妥善率', title: '妥善率最重要', desc: '系統能穩定運作、有人負責，故障時有對策。' },
};

// 改良點（點部件時顯示；UI 的改良點清單與 README 都依這份）
// 和 PLC 有關的優化點：介紹頁收在同一個下拉群組裡，PLC 簡介逐項對應
export const PLC_GROUP = {
  title: 'PLC 相關優化',
  about: 'PLC（可程式邏輯控制器）是產線上控制設備動作的工業電腦，承盤什麼時候升降由它管。改良版有四個地方和它有關：',
  items: [
    ['enable', '讀 PLC 的「下降完成」：承盤沒降，上方螺絲不開放'],
    ['plc', '控制器接 PLC 的「開始下降」「下降完成」兩個訊號'],
    ['key', 'PLC 訊號故障時，現場主管轉鑰匙暫停承盤連鎖'],
    ['trayiot', '量測承盤高度，和 PLC 的訊號互相比對'],
  ],
};

export const ARM_PARTS = [
  {
    key: 'enable', n: 1, title: '工具內建智能鎖定', tag: '智能鎖定', principles: [1, 2],
    short: '承盤沒降，工具不轉', beforeShort: '工具隨時能轉',
    spec: ['controllerPsets', 'toolTorqueRange'],
    before: '工具隨時都能轉，靠作業員自己記得等承盤。',
    what: '控制器讀承盤 PLC 的「下降完成」訊號。步驟 1 只開放下方螺絲，鎖滿就自動鎖住工具；承盤降到底才開放步驟 3 的上方螺絲。',
    why: '作業員照原本的肌肉記憶作業，不用多按按鈕；能不能鎖由工具決定，而不是靠人記得。',
    fault: '控制器斷線時工具預設鎖住（失效即安全）；現場主管可用鑰匙切到降級模式。',
  },
  {
    key: 'torque', n: 2, title: '扭力／角度感測', tag: '扭力角度', principles: [2],
    short: '每顆回報扭力、角度', beforeShort: '鎖得好不好沒人知道',
    spec: ['toolTorqueRange', 'toolAngleRes'],
    before: '不回報扭力與角度，鎖得好不好沒人知道。',
    what: '工具內建扭力感測器與角度編碼器，每顆螺絲回報扭力與角度，控制器當場判 OK／NG。NG 不計數，要原地重鎖。',
    why: '「有沒有鎖緊」由工具量測，不用另外抽檢；每顆都留下履歷。',
    fault: '感測器自我檢查失敗 → 記為系統異常 A，工具鎖住並通知現場主管。',
  },
  {
    key: 'ring', n: 3, title: '握把 LED 環＋震動', tag: 'LED 環', principles: [1],
    short: '握把燈號＋震動', beforeShort: '沒有任何提示',
    spec: ['ringSignals'],
    before: '握把上沒有任何燈號或震動。',
    what: '和 Andon 燈號一致：綠燈＝正常作業、紅燈＝作業異常（閃爍＝需要處理）；錯誤時握把震動。',
    why: '提示出現在作業員手上、本來就在看的位置，不用多看一個地方。這是電動鎖附工具的內建功能，不是加裝在工具上的外掛裝置。',
    fault: 'LED 故障不影響連鎖；語音與 Andon 燈號仍會提示。',
  },
  {
    key: 'controller', n: 4, title: '控制器 Andon 燈號＋喇叭', tag: '燈號喇叭', principles: [1, 3],
    short: '語音廣播＋Andon 燈號', beforeShort: '沒有聲音、燈號',
    spec: ['speakerLevel'],
    before: '沒有語音、沒有工位燈號。',
    what: '控制器固定在軌道吊架上，不在工具上，不會晃。喇叭播「降前鎖附！降前鎖附！」等語音；Andon 燈號同步工位狀態：綠燈＝正常作業、紅燈＝作業異常。',
    why: '作業員等待時不一定看前方，所以以聲音為主、燈號為輔；要看細節時再看手臂螢幕。',
    fault: '每班開工自動自我檢查（燈號＋試播語音），異常即通知維護。',
  },
  {
    key: 'encoder', n: 5, title: '關節編碼器（選配，評估中）', tag: '編碼器', principles: [1, 2, 3],
    short: '知道工具在哪個孔位', beforeShort: '不知道工具在哪',
    spec: ['encoderRes', 'encoderZoneTol'],
    before: '不知道工具停在哪個區域。',
    what: '台車、兩個旋轉關節與平衡器升降都裝編碼器，控制器算出工具停在哪個區域。順序錯了直接鎖住工具，不必靠攝影機。',
    why: '作業員不用多做任何動作；裝在手臂結構上，不在工具上。風險在妥善率：需要校正，車輛若隨輸送線移動還要補償位置。',
    fault: '編碼器故障時只關閉順序檢查，承盤連鎖照常運作，不讓產線停下來。',
  },
  {
    key: 'plc', n: 6, title: '承盤 PLC 訊號（I/O）', tag: 'PLC 訊號', principles: [2, 3],
    short: '告訴工具承盤降好了沒', beforeShort: '和承盤沒有連線',
    spec: ['plcSignals', 'trayFaultTimeout'],
    before: '工具和承盤沒有連線，各做各的。',
    what: '控制器接承盤 PLC 的「開始下降」「下降完成」數位訊號，決定步驟 3 開不開放。PLC 只管設備訊號；扭力判定、順序、超時與視覺比對由控制器與上層系統負責。',
    why: '直接用設備本身的訊號判斷時機，不靠作業員或攝影機推測。',
    fault: '訊號遺失 → 步驟 3 維持鎖定並通知現場主管，紀錄歸在系統異常：承盤異常。',
  },
  {
    key: 'key', n: 7, title: '現場主管鑰匙開關（降級模式）', tag: '鑰匙開關', principles: [3],
    short: '故障時現場主管切降級', beforeShort: '只能停線或照做',
    spec: ['keyModes'],
    before: '故障時只能停線或照做，沒有任何紀錄。',
    what: '故障時由現場主管轉鑰匙切換，承盤連鎖暫停、回到現行作業方式，全程記錄 BYPASS 事件。',
    why: '妥善率：系統故障不會變成停線的理由，也清楚由誰負責切換。',
    fault: '鑰匙由現場主管保管；降級期間手臂螢幕持續顯示「降級模式」。',
  },
  {
    key: 'screen', n: 8, title: '手臂螢幕', tag: '手臂螢幕', principles: [1, 3],
    short: '低頭就看到狀態與修正方式', beforeShort: '沒有螢幕',
    spec: ['screenSize', 'screenBrightness', 'screenRating', 'screenDistance'],
    before: '沒有螢幕，靠記憶與現場主管口頭提醒。',
    what: '小螢幕裝在平衡器外管下端，跟著工具移動、面向作業員：大字顯示目前步驟、這一側每顆螺絲的狀態，錯誤時整面變色並寫出怎麼修正。',
    why: '作業員低頭看工具時螢幕就在同一個視線裡，不用另外看站旁；錯了當場看得到是哪一顆、要怎麼處置。',
    fault: '裝在手臂外管上、不在工具本體，選用工業級防震螢幕。螢幕故障不影響連鎖，語音與握把燈仍會提示。業主曾否決「在鎖附機器上加裝裝置」，裝在外管上是否可接受需再確認。',
  },
  {
    key: 'mic', n: 9, title: '手臂麥克風（作業員回報）', tag: '麥克風', principles: [1, 3],
    short: '說「收到」或口頭回報異常', beforeShort: '只能喊人或離開工位',
    spec: ['micType', 'micKeywords'],
    before: '有狀況只能喊人或離開工位找現場主管，提示有沒有被聽到也沒有紀錄。',
    what: '降噪麥克風裝在手臂螢幕旁。聽到喇叭提示後說「收到」，系統記下已確認；遇到異常直接說「扭矩槍沒反應」「承盤卡住」，系統記一筆回報、通知現場主管，喇叭回播「已收到回報」。',
    why: '不用放下工具、不用多按按鈕，開口就能回報；每次提示有沒有被聽到、誰回報了什麼都留下紀錄。',
    fault: '只辨識固定關鍵詞。麥克風故障時提示照常，系統接收區塊標示「麥克風中斷」，作業員改用原本的方式找現場主管。',
  },
  {
    key: 'trayiot', n: 10, title: '承盤感測器', tag: '承盤', principles: [2, 3],
    short: '承盤高度與到位即時回傳', beforeShort: '承盤到位只能用看的',
    spec: ['trayIotSensor', 'trayIotRate'],
    before: '承盤有沒有降到位只能用看的，卡住時要等人發現。',
    what: '承盤側面加裝測距感測器，持續回傳高度、下降進度與是否到位，並和 PLC 的「下降完成」訊號互相比對。',
    why: '工具開不開放看的是承盤真正的位置；承盤卡住時感測器先發現，現場主管直接收到通知。',
    fault: '感測器斷線時改用 PLC 訊號判斷，系統接收區塊標示「承盤感測器中斷」。',
  },
];

const BASE_PARTS = {
  trolley: { title: '軌道台車', rows: [['作用', '沿上方工具軌道前後移動，讓工具跟著車位'], ['來源', '沿用工廠原有軌道與吊點']] },
  arm: { title: '水平臂（兩節）', rows: [['作用', '水平方向的兩個旋轉關節，讓工具到達兩側鎖附區域'], ['長度', `${P.link1.v} m ＋ ${P.link2.v} m（假設）`]] },
  balancer: { title: '平衡器', rows: [['作用', '抵銷工具重量，作業員只需輕推即可上下'], ['來源', '工廠原有平衡器']] },
};

// ── 手臂螢幕的畫面 ─────────────────────────────
// 3D 模型裡的螢幕與「手臂螢幕」頁的放大畫面共用這個函式，內容一定一致。
// 依畫布寬度等比例縮放（基準 480 × 320）。
const SCREEN_TONE = { orange: '#ff8a3d', yellow: '#f0b545', teal: '#3dd6d0', green: '#3ccf6b', muted: '#5d6a80' };
const SCREEN_RING = { green: '#3ccf6b', yellow: '#f0b545', red: '#e0303a', blue: '#4ea8ff', off: '#5d6a80' };
export const SCREEN_FIX = {
  EARLY_ATTEMPT: '放開扳機，等承盤降下',
  SEQUENCE_ERROR: '先鎖亮白框的那一顆',
  TIGHTEN_NG: '原地重鎖這一顆',
  TIMEOUT: '盡快補完剩下的螺絲',
  PHASE_WARNING: '加快完成這一階段',
  AUTOMATION_FAULT: '不用處理，等現場主管復歸承盤',
  TOOL_FAULT: '停止作業，通知現場主管',
  MANUAL: '產線照常，手動鎖附並留紀錄',
  VISION_MISMATCH: '原地重鎖這一顆，補上紀錄',
};

export function drawArmScreen(c, state, side) {
  side = state.side ?? side; // 手臂介紹會把右側的狀態放到展示用的那支手臂上
  const W = c.canvas.width;
  const H = c.canvas.height;
  const k = W / 480;
  const d = describe(state);
  const sigNow = signalsFor(state);
  const a = state.alarm;
  const bad = a && (a.level === 'alarm' || a.level === 'fault');
  const warn = a && a.level === 'warn';
  c.save();
  c.scale(k, k);
  const w = W / k;
  const h = H / k;
  c.fillStyle = bad ? '#5c0d13' : warn ? '#4a3606' : '#070b11';
  c.fillRect(0, 0, w, h);
  const font = (px, wt = 700) => `${wt} ${px}px -apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
  // 車輛進站打招呼：笑臉＋問候，搭配喇叭語音
  if (a && a.type === 'GREET') {
    const cx = w / 2;
    const cy = h * 0.38;
    c.fillStyle = '#3ccf6b';
    c.beginPath();
    c.arc(cx, cy, 72, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#0a0e14';
    for (const dx of [-24, 24]) {
      c.beginPath();
      c.arc(cx + dx, cy - 16, 9, 0, Math.PI * 2);
      c.fill();
    }
    c.strokeStyle = '#0a0e14';
    c.lineWidth = 9;
    c.lineCap = 'round';
    c.beginPath();
    c.arc(cx, cy + 4, 36, Math.PI * 0.18, Math.PI * 0.82);
    c.stroke();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#ffffff';
    c.font = font(40);
    c.fillText(a.title ?? '你好！辛苦了', cx, h * 0.72, w - 32);
    c.fillStyle = '#9aa6b8';
    c.font = font(24, 500);
    c.fillText(a.sub ?? '這台車開始鎖附', cx, h * 0.86, w - 32);
    c.restore();
    return;
  }
  // 步驟
  c.fillStyle = SCREEN_TONE[d.tone];
  c.fillRect(16, 16, 96, 96);
  c.fillStyle = '#0a0e14';
  c.font = font(70, 800);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(d.step, 64, 68);
  c.textAlign = 'left';
  c.fillStyle = '#ffffff';
  c.font = font(40);
  c.fillText(d.title, 128, 46);
  c.fillStyle = SCREEN_RING[sigNow.ring];
  c.font = font(28, 600);
  c.fillText(`工具${sigNow.label}`, 128, 92);
  if (state.remaining != null) {
    c.textAlign = 'right';
    c.fillStyle = state.timedOut ? '#ff6b73' : state.remaining <= P.phaseWarnLead.v ? '#f0b545' : '#8b98ad';
    c.fillText(state.timedOut ? '超時' : `${Math.ceil(state.remaining)}s`, w - 18, 46);
    c.textAlign = 'left';
  }
  // 這一側每顆螺絲（白框＝下一顆）
  let y = 150;
  c.font = font(26, 500);
  for (const id of SEQUENCE[side]) {
    const z = zoneById(id);
    const cur = state.expected?.zoneId === id;
    c.fillStyle = cur ? '#ffffff' : '#9aa6b8';
    c.fillText(`${z.step} ${z.label}`, 18, y);
    state.bolts[id].forEach((b, i) => {
      const x = w - 30 - (state.bolts[id].length - 1 - i) * 34;
      c.beginPath();
      c.arc(x, y, 12, 0, Math.PI * 2);
      c.fillStyle = b === 'OK' ? '#3ccf6b' : b === 'NG' ? '#e0303a' : '#2a3448';
      c.fill();
      if (cur && state.expected.boltIndex === i && (state.phase === 'A' || state.phase === 'C')) {
        c.lineWidth = 4;
        c.strokeStyle = '#ffffff';
        c.stroke();
      }
    });
    y += 40;
  }
  // 手臂麥克風：等作業員回覆時顯示「聆聽中」，聽到後顯示聽到的話（5 秒）
  const heard = state.heard && state.t - state.heard.at < 5 ? state.heard : null;
  const listening = !heard && a && a.level !== 'info' && a.type !== 'VOICE_REPORT';
  if (state.phase !== 'IDLE') {
    const my = h - 100; // 固定在警示列上方，位置不跳
    const tone = heard ? '#3ccf6b' : listening ? '#3dd6d0' : '#5d6a80';
    drawMic(c, 18, my, tone);
    c.font = font(heard || listening ? 20 : 18, heard ? 700 : 500);
    c.fillStyle = tone;
    c.textBaseline = 'middle';
    c.fillText(heard
      ? (heard.kind === 'report' ? `已回報「${heard.text}」→ 已通知現場主管` : `聽到「${heard.text}」→ 已確認`)
      : listening ? '聆聽中：請說「收到」' : '麥克風待命・可口頭回報異常', 40, my);
  }
  // 警示與處置
  if (a && a.level !== 'info') {
    const by = h - 76;
    c.fillStyle = bad ? '#e0303a' : '#f0b545';
    c.fillRect(0, by, w, 76);
    c.fillStyle = bad ? '#ffffff' : '#1a1407';
    // 預警文字跟著倒數；太長就縮小字級，不截斷
    const text = a.type === 'PHASE_WARNING' && state.remaining != null
      ? `步驟 ${PHASE_STEP[state.phase]} 剩 ${Math.ceil(state.remaining)} 秒`
      : a.text;
    let px = 28;
    c.font = font(px);
    while (px > 18 && c.measureText(text).width > w - 32) c.font = font(--px);
    c.fillText(text, 16, by + 25);
    c.font = font(24, 500);
    c.fillText(`→ ${SCREEN_FIX[a.type] ?? '依提示處置'}`, 16, by + 58);
  }
  c.restore();
}

// 麥克風小圖示（中心點 x, y）
function drawMic(c, x, y, color) {
  c.save();
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = 2.4;
  c.beginPath();
  c.roundRect(x - 5, y - 13, 10, 16, 5);
  c.fill();
  c.beginPath();
  c.arc(x, y - 3, 9, 0.15 * Math.PI, 0.85 * Math.PI);
  c.stroke();
  c.beginPath();
  c.moveTo(x, y + 6);
  c.lineTo(x, y + 11);
  c.stroke();
  c.restore();
}

const NUM = ['', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
const LIGHT = { green: 0x3ccf6b, yellow: 0xf0b545, red: 0xe0303a, blue: 0x4ea8ff, off: 0x1e232c };

const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.35, ...o });

function mesh(geo, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
const box = (w, h, d, m, x, y, z) => mesh(new THREE.BoxGeometry(w, h, d), m, x, y, z);
const cyl = (r, h, m, x, y, z, segs = 24) => mesh(new THREE.CylinderGeometry(r, r, h, segs), m, x, y, z);

function partInfo(key) {
  const p = ARM_PARTS.find((x) => x.key === key);
  if (p) {
    return {
      key, id: `arm-${key}`, n: p.n, title: `${NUM[p.n]} ${p.title}`, principles: p.principles,
      rows: [['作用', p.what], ['為何這樣設計', p.why], ['故障時', p.fault]],
    };
  }
  const b = BASE_PARTS[key];
  return { key, id: `arm-${key}`, title: b.title, rows: b.rows, principles: [] };
}

// legacy: true 時畫出現行手臂（沒有控制器、編碼器、LED 環與扭力感測），給「現行 vs IoT」對比用。
export function createSmartArm({ side = 'L', labels = true, mount = true, legacy = false } = {}) {
  if (legacy) labels = false;
  const s = side === 'L' ? 1 : -1; // 外側（高台方向）的 x 符號
  const L1 = P.link1.v;
  const L2 = P.link2.v;
  const drop = P.columnDrop.v;
  const tube = P.tubeLength.v;
  const toolLen = P.toolLength.v;
  const wristY = -drop - 0.055;

  const M = {
    yellow: mat(0xf2c230, { roughness: 0.5, metalness: 0.2 }),
    arm: mat(0x3a4354, { roughness: 0.5, metalness: 0.5 }),
    steel: mat(0x7d8696, { metalness: 0.7, roughness: 0.35 }),
    chrome: mat(0xc9d1dc, { metalness: 0.9, roughness: 0.2 }),
    dark: mat(0x1d2128, { metalness: 0.4, roughness: 0.5 }),
    body: mat(0x2a2f38, { metalness: 0.3, roughness: 0.45 }),
    sensor: mat(0x3dd6d0, { emissive: 0x3dd6d0, emissiveIntensity: 0.25, metalness: 0.4, roughness: 0.4 }),
    encoder: mat(0x3dd6d0, { emissive: 0x3dd6d0, emissiveIntensity: 0.6, metalness: 0.2, roughness: 0.4 }),
    cabinet: mat(0x4a5366, { roughness: 0.6, metalness: 0.3 }),
    grille: mat(0x0e1116, { roughness: 0.9, metalness: 0.1 }),
    trigger: mat(0xd2552c, { roughness: 0.5 }),
    ring: mat(LIGHT.off, { emissive: LIGHT.off, emissiveIntensity: 0, roughness: 0.3, metalness: 0.1 }),
  };
  const lampMats = ['red', 'green'].map((c) => mat(LIGHT[c], { // Andon 只有紅、綠
    emissive: LIGHT[c], emissiveIntensity: 0.04, transparent: true, opacity: 0.9, roughness: 0.3, metalness: 0,
  }));
  const micMat = mat(LIGHT.off, { emissive: LIGHT.green, emissiveIntensity: 0.35, roughness: 0.3, metalness: 0 });

  const root = new THREE.Group();
  root.name = `smart-arm-${side}`;
  if (mount) root.position.fromArray(armMount(side));

  const pickables = [];
  const byKey = {};
  const tags = [];
  const encoders = [];
  function tagPart(obj, key) {
    const info = partInfo(key);
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.userData.info = info;
      pickables.push(o);
      (byKey[key] ||= []).push(o);
    });
    return obj;
  }
  function addTag(parent, text, cls, x, y, z) {
    const el = document.createElement('div');
    el.className = `tag ${cls}`;
    el.textContent = text;
    const t = new CSS2DObject(el);
    t.center.set(0.5, 1);
    t.position.set(x, y, z);
    parent.add(t);
    tags.push(t);
    return el;
  }
  const numTag = (parent, key, x, y, z) => {
    if (!labels) return;
    const p = ARM_PARTS.find((a) => a.key === key);
    const el = addTag(parent, `${NUM[p.n]} ${p.tag}`, 'tag-num', x, y, z);
    el.dataset.part = key;
    if (key === 'encoder') el.classList.add('tag-encoder');
  };

  // ── 台車 ─────────────────────────────────
  const trolley = new THREE.Group();
  root.add(trolley);
  const carriage = new THREE.Group();
  carriage.add(box(0.15, 0.07, 0.28, M.yellow, 0, -0.06, 0));
  for (const dz of [-0.09, 0.09]) {
    const w = cyl(0.025, 0.17, M.dark, 0, -0.02, dz, 14);
    w.rotation.z = Math.PI / 2;
    carriage.add(w);
  }
  carriage.add(cyl(0.035, drop - 0.08, M.steel, 0, -(0.09 + (drop - 0.08) / 2) + 0.02, 0));
  trolley.add(tagPart(carriage, 'trolley'));
  // 台車位置編碼器
  const encT = box(0.04, 0.05, 0.08, M.encoder, s * 0.095, -0.06, 0.06);
  trolley.add(tagPart(encT, 'encoder'));
  encoders.push(encT);

  // ── 兩節水平臂 ───────────────────────────
  const j1 = new THREE.Group();
  j1.position.y = -drop;
  trolley.add(j1);
  const hub1 = cyl(0.06, 0.08, M.steel, 0, 0, 0);
  const link1 = box(L1, 0.05, 0.075, M.arm, L1 / 2, 0, 0);
  const cap1 = cyl(0.045, 0.012, M.yellow, L1, 0.031, 0);
  j1.add(tagPart(new THREE.Group().add(hub1, link1, cap1), 'arm'));
  const enc1 = new THREE.Mesh(new THREE.TorusGeometry(0.066, 0.011, 10, 32), M.encoder);
  enc1.rotation.x = Math.PI / 2;
  enc1.position.y = 0.045;
  j1.add(tagPart(enc1, 'encoder'));
  encoders.push(enc1);

  const j2 = new THREE.Group();
  j2.position.set(L1, -0.055, 0);
  j1.add(j2);
  const hub2 = cyl(0.05, 0.06, M.steel, 0, 0, 0);
  const link2 = box(L2, 0.045, 0.07, M.arm, L2 / 2, 0, 0);
  j2.add(tagPart(new THREE.Group().add(hub2, link2), 'arm'));
  const enc2 = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.01, 10, 32), M.encoder);
  enc2.rotation.x = Math.PI / 2;
  enc2.position.y = -0.036;
  j2.add(tagPart(enc2, 'encoder'));
  encoders.push(enc2);
  numTag(j2, 'encoder', 0, 0.09, 0);

  // ── 平衡器與工具（腕部保持與世界座標同向）──
  const wrist = new THREE.Group();
  wrist.position.x = L2;
  j2.add(wrist);
  const balancer = new THREE.Group();
  balancer.add(cyl(0.045, 0.06, M.steel, 0, -0.01, 0));
  balancer.add(cyl(0.038, tube, M.steel, 0, -0.03 - tube / 2, 0));
  const rod = cyl(0.02, 1, M.chrome, 0, 0, 0, 16);
  balancer.add(rod);
  wrist.add(tagPart(balancer, 'balancer'));
  const encZ = box(0.012, tube * 0.8, 0.02, M.encoder, s * 0.04, -0.03 - tube / 2, 0);
  wrist.add(tagPart(encZ, 'encoder'));
  encoders.push(encZ);

  // 手臂螢幕：外管下端的支架，面向外側（作業員站的那一邊），略往上仰
  const scr = { canvas: null, ctx: null, tex: null, key: '' };
  const display = new THREE.Group();
  display.position.set(s * 0.06, -0.03 - tube + 0.07, 0);
  display.rotation.y = s * Math.PI / 2;
  display.rotateX(-0.32);
  if (!legacy) {
    scr.canvas = document.createElement('canvas');
    scr.canvas.width = 480;
    scr.canvas.height = 320;
    scr.ctx = scr.canvas.getContext('2d');
    scr.tex = new THREE.CanvasTexture(scr.canvas);
    scr.tex.colorSpace = THREE.SRGBColorSpace;
    scr.tex.anisotropy = 4;
    const scrParts = new THREE.Group();
    scrParts.add(box(0.26, 0.18, 0.02, M.dark, 0, 0, 0.005));
    scrParts.add(box(0.05, 0.04, 0.06, M.steel, 0, 0, -0.03));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.16), new THREE.MeshBasicMaterial({ map: scr.tex, toneMapped: false }));
    face.position.z = 0.0155;
    scrParts.add(face);
    display.add(tagPart(scrParts, 'screen'));
    // 手臂麥克風：螢幕左側的短鵝頸，收音頭朝向作業員；等作業員回覆時 LED 亮藍色
    const micParts = new THREE.Group();
    const neck = cyl(0.004, 0.06, M.dark, -0.15, 0.03, -0.005, 8);
    neck.rotation.z = -0.35;
    micParts.add(neck);
    const head = mesh(new THREE.CapsuleGeometry(0.012, 0.026, 4, 10), M.dark, -0.162, 0.06, 0.012);
    head.rotation.x = Math.PI / 2;
    micParts.add(head);
    const micLed = new THREE.Mesh(new THREE.TorusGeometry(0.012, 0.003, 8, 20), micMat);
    micLed.position.set(-0.162, 0.06, 0.04);
    micParts.add(micLed);
    display.add(tagPart(micParts, 'mic'));
    wrist.add(display);
  }

  const tool = new THREE.Group(); // 原點 = 套筒尖端
  wrist.add(tool);
  const spinner = new THREE.Group();
  spinner.add(cyl(0.02, 0.05, M.chrome, 0, 0.025, 0, 6));
  spinner.add(cyl(0.012, 0.03, M.steel, 0, 0.065, 0, 12));
  tool.add(spinner);
  const toolBody = new THREE.Group();
  toolBody.add(cyl(0.032, 0.07, M.dark, 0, 0.115, 0));
  toolBody.add(cyl(0.036, 0.17, M.body, 0, 0.275, 0));
  toolBody.add(cyl(0.031, 0.02, M.yellow, 0, 0.35, 0));
  // 側握把：沿車身前後方向、朝作業員右手那一側。螺絲在引擎室開口下方，
  // 握把若朝外側（作業員那一邊）會插進葉子板，作業員的手也會跟著穿進車身
  const hz = -s; // 左側作業員面向 −X，右手在 −Z；右側相反
  toolBody.add(box(0.026, 0.024, 0.12, M.body, 0, 0.3, hz * 0.09));
  toolBody.add(box(0.032, 0.13, 0.026, M.body, 0, 0.25, hz * 0.15));
  toolBody.add(box(0.016, 0.03, 0.012, M.trigger, s * 0.02, 0.27, hz * 0.15));
  tool.add(tagPart(toolBody, 'enable'));
  const transducer = cyl(0.039, 0.03, M.sensor, 0, 0.165, 0);
  tool.add(tagPart(transducer, 'torque'));
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.009, 10, 32), M.ring);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.198;
  tool.add(tagPart(ring, 'ring'));
  const toolTag = addTag(tool, `機器手臂 ${side}`, 'tag-tool', 0, toolLen + 0.08, 0);
  numTag(display, 'screen', 0, 0.12, 0);
  if (!legacy) numTag(display, 'mic', -0.26, 0.02, 0.02);
  numTag(tool, 'torque', -s * 0.11, 0.17, 0);
  numTag(tool, 'ring', -s * 0.11, 0.245, 0);

  // ── 控制器（固定在軌道吊架，不跟工具移動）──
  const ctrl = new THREE.Group();
  ctrl.position.set(s * 0.17, 0, -0.25); // 作業員身後，不擋視線
  root.add(ctrl);
  const cabY = -0.62;
  const cab = new THREE.Group();
  cab.add(cyl(0.014, 0.44, M.steel, 0, -0.22, 0, 10));
  cab.add(box(0.28, 0.36, 0.14, M.cabinet, 0, cabY, 0));
  cab.add(box(0.2, 0.08, 0.004, M.grille, 0, cabY + 0.09, -0.071));
  tagPart(cab, 'enable');
  ctrl.add(cab);
  const speaker = cyl(0.05, 0.012, M.grille, -0.06, cabY - 0.07, -0.074);
  speaker.rotation.x = Math.PI / 2;
  const lamps = new THREE.Group();
  lampMats.forEach((m, i) => lamps.add(cyl(0.032, 0.06, m, 0.09, cabY + 0.21 + (1 - i) * 0.062, 0, 20)));
  lamps.add(cyl(0.012, 0.03, M.steel, 0.09, cabY + 0.19, 0, 10));
  ctrl.add(tagPart(new THREE.Group().add(speaker, lamps), 'controller'));
  const keySw = cyl(0.018, 0.02, M.yellow, 0.08, cabY - 0.08, -0.078, 16);
  keySw.rotation.x = Math.PI / 2;
  ctrl.add(tagPart(keySw, 'key'));
  const io = new THREE.Group();
  io.add(box(0.05, 0.08, 0.06, M.dark, -s * 0.165, cabY - 0.05, 0));
  io.add(cyl(0.008, 0.62, M.dark, -s * 0.18, cabY + 0.26, 0, 8));
  ctrl.add(tagPart(io, 'plc'));
  numTag(ctrl, 'enable', -0.02, cabY + 0.02, -0.08);
  numTag(ctrl, 'controller', 0.09, cabY + 0.42, 0);
  numTag(ctrl, 'plc', -s * 0.2, cabY - 0.1, 0);
  numTag(ctrl, 'key', 0.1, cabY - 0.12, -0.08);

  // ── 逆向運動學 ───────────────────────────
  const REST = new THREE.Vector3(-s * 0.2, -1.44, 1.15);
  const goal = REST.clone();
  const cur = REST.clone();
  let elbow = 1;
  const tipMax = wristY - 0.03 - tube - toolLen - 0.03;

  function solve() {
    const z0 = P.railZMin.v - root.position.z;
    const z1 = P.railZMax.v - root.position.z;
    const tz = THREE.MathUtils.clamp(cur.z - P.trolleyLead.v, z0, z1);
    trolley.position.z = tz;
    // rotation.y = θ 會把 +X 轉到 (cosθ, 0, −sinθ)，所以在 (x, −z) 平面解兩節臂
    let u = cur.x;
    let w = -(cur.z - tz);
    let d = Math.hypot(u, w);
    const dMin = Math.abs(L1 - L2) + 0.02;
    const dMax = L1 + L2 - 0.02;
    const k = d < 1e-6 ? 1 : THREE.MathUtils.clamp(d, dMin, dMax) / d;
    u *= k; w *= k; d = Math.hypot(u, w);
    const c2 = THREE.MathUtils.clamp((d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2), -1, 1);
    // 手肘朝外側（高台上方），避免伸進引擎室
    let best = null;
    for (const sign of [1, -1]) {
      const t2 = sign * Math.acos(c2);
      const t1 = Math.atan2(w, u) - Math.atan2(L2 * Math.sin(t2), L1 + L2 * Math.cos(t2));
      const score = s * L1 * Math.cos(t1) + (sign === elbow ? 0.02 : 0);
      if (!best || score > best.score) best = { t1, t2, sign, score };
    }
    elbow = best.sign;
    j1.rotation.y = best.t1;
    j2.rotation.y = best.t2;
    wrist.rotation.y = -(best.t1 + best.t2);
    const tipY = THREE.MathUtils.clamp(cur.y, -2.6, tipMax);
    tool.position.y = tipY - wristY + (running ? -0.012 : 0);
    const top = -0.03 - tube;
    const bottom = tool.position.y + toolLen;
    rod.scale.y = Math.max(top - bottom, 0.01);
    rod.position.y = (top + bottom) / 2;
  }

  // ── 狀態與燈號 ───────────────────────────
  let sig = { ring: 'off', ringBlink: false, stack: { red: 'off', yellow: 'off', green: 'off' }, label: '待機' };
  let running = false;
  let listening = false; // 有提示等作業員回覆時，麥克風 LED 亮藍色
  let tone = '';

  function setState(state) {
    if (legacy) {
      running = state.tool === 'RUNNING';
      toolTag.textContent = `現行機器手臂 ${side}・${running ? '鎖附中' : '隨時可轉'}`;
      return;
    }
    sig = signalsFor(state);
    running = state.tool === 'RUNNING';
    listening = !!state.alarm && state.alarm.level !== 'info';
    drawScreen(state);
    const next = sig.ring === 'red' ? 'tag-red' : sig.ring === 'yellow' ? 'tag-yellow' : sig.ring === 'green' || sig.ring === 'blue' ? 'tag-green' : '';
    if (next !== tone) {
      if (tone) toolTag.classList.remove(tone);
      if (next) toolTag.classList.add(next);
      tone = next;
    }
    toolTag.textContent = `機器手臂 ${side}・${sig.label}`;
  }

  // 螢幕內容由 drawArmScreen 繪製；狀態沒變就不重畫
  function drawScreen(state) {
    if (!scr.ctx) return;
    const a = state.alarm;
    const key = JSON.stringify([state.phase, state.tray, state.tool, state.lockReason, a?.type, a?.text, state.bolts, state.expected, state.remaining == null ? null : Math.ceil(state.remaining)]);
    if (key === scr.key) return;
    scr.key = key;
    drawArmScreen(scr.ctx, state, side);
    scr.tex.needsUpdate = true;
  }

  function applyLights(time) {
    if (legacy) return;
    const blinkOn = time % 0.8 < 0.45;
    const rc = LIGHT[sig.ring];
    const ringOn = sig.ring !== 'off' && (!sig.ringBlink || blinkOn);
    M.ring.color.setHex(sig.ring === 'off' ? LIGHT.off : rc);
    M.ring.emissive.setHex(rc);
    M.ring.emissiveIntensity = ringOn ? 1.6 : 0.05;
    micMat.emissive.setHex(listening ? LIGHT.blue : LIGHT.green);
    micMat.emissiveIntensity = listening ? 0.7 + 0.7 * Math.sin(time * 7) : 0.35;
    ['red', 'green'].forEach((c, i) => {
      const v = sig.stack[c];
      lampMats[i].emissiveIntensity = v === 'on' || (v === 'blink' && blinkOn) ? 1.5 : 0.04;
    });
  }

  function update(dt, time = performance.now() / 1000) {
    const k = 1 - Math.exp(-dt * 5);
    cur.lerp(goal, k);
    solve();
    if (running) spinner.rotation.y += dt * 40;
    applyLights(time);
  }

  function setToolTarget(v, { instant = false } = {}) {
    root.updateWorldMatrix(true, false);
    goal.copy(root.worldToLocal(v.clone()));
    if (instant) { cur.copy(goal); solve(); }
  }
  function setToolRest({ instant = false } = {}) {
    goal.copy(REST);
    if (instant) { cur.copy(goal); solve(); }
  }
  function getToolTip(target = new THREE.Vector3()) {
    return tool.getWorldPosition(target);
  }

  function setEncoderEnabled(on) {
    encoders.forEach((m) => (m.visible = on));
    tags.forEach((t) => t.element.classList.contains('tag-encoder') && (t.visible = on));
  }
  function setLabelsVisible(on) {
    tags.forEach((t) => {
      if (t.element.classList.contains('tag-num')) t.visible = on && (!t.element.classList.contains('tag-encoder') || encoders[0].visible);
    });
  }

  // 點選高亮：暫時換成發光材質
  const saved = new Map();
  function highlight(keys) {
    for (const [m, original] of saved) m.material = original;
    saved.clear();
    for (const m of [keys].flat().flatMap((k) => byKey[k] || [])) {
      if (m.material === M.ring || m.material === micMat || lampMats.includes(m.material)) continue; // 燈號材質要持續更新
      if (!m.material.isMeshStandardMaterial) continue; // 螢幕畫面是不受光材質，不能加發光
      saved.set(m, m.material);
      const h = m.material.clone();
      h.emissive = new THREE.Color(0xf2c230);
      h.emissiveIntensity = 0.55;
      m.material = h;
    }
  }

  // 每個部件的放大位置：target 是部件中心，offset 是攝影機相對部件的方向與距離（世界座標）
  const FOCUS = {
    enable: [tool, [0, 0.27, 0], [0.62, 0.22, 0.52]],
    torque: [tool, [0, 0.165, 0], [0.5, 0.16, 0.4]],
    ring: [tool, [0, 0.198, 0], [0.48, 0.18, 0.38]],
    screen: [display, [0, 0, 0], [0.62, 0.22, 0.2]],
    mic: [display, [-0.16, 0.05, 0.02], [0.4, 0.14, 0.24]],
    encoder: [j2, [0, 0, 0], [0.36, 0.32, 0.5]],
    controller: [ctrl, [0, cabY + 0.14, 0], [0.42, 0.22, -1.2]],
    key: [ctrl, [0.08, cabY - 0.08, -0.078], [0.2, 0.06, -0.6]],
    plc: [ctrl, [-s * 0.165, cabY - 0.05, 0], [-0.62, 0.1, -0.46]],
    trolley: [trolley, [0, -0.06, 0], [0.55, 0.22, 0.8]],
    arm: [j1, [L1 / 2, 0, 0], [0.7, 0.55, 0.95]],
    balancer: [wrist, [0, -0.32, 0], [0.62, 0.12, 0.62]],
  };
  function getPartFocus(key) {
    const f = FOCUS[key];
    if (!f) return null;
    const target = f[0].localToWorld(new THREE.Vector3(...f[1]));
    const offset = new THREE.Vector3(f[2][0] * s, f[2][1], f[2][2]);
    return { target, offset };
  }

  // 握把、工具頂端、控制器燈號的世界座標（給作業員模型伸手與轉頭用）
  const getGrip = (t = new THREE.Vector3()) => tool.localToWorld(t.set(0, 0.29, -s * 0.15)); // 握在側握把上段
  const getToolTop = (t = new THREE.Vector3()) => tool.localToWorld(t.set(0, 0.33, 0));
  const getControllerPos = (t = new THREE.Vector3()) => ctrl.localToWorld(t.set(0.09, cabY + 0.27, 0));

  if (legacy) {
    for (const m of encoders) m.removeFromParent();
    ctrl.removeFromParent();
    ring.visible = false;
    transducer.material = M.body;
    const info = { key: 'legacy', id: 'arm-legacy', title: '現行鎖附工具', principles: [],
      rows: [['現況', '工具隨時都能轉，不知道承盤有沒有降下來'], ['回饋', '沒有燈號、語音，也不回報扭力與角度'], ['紀錄', '沒有每顆螺絲的履歷']] };
    pickables.length = 0;
    tool.traverse((o) => { if (o.isMesh) { o.userData.info = info; pickables.push(o); } });
  }

  solve();
  return Object.assign(root, {
    side, legacy, pickables, tags,
    setState, setToolTarget, setToolRest, getToolTip, getGrip, getToolTop, getControllerPos, getPartFocus, update,
    setEncoderEnabled, setLabelsVisible, highlight,
  });
}
