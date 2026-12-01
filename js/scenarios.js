// 情境腳本與播放引擎（UI 層）。只透過 arm-logic 的事件介面驅動狀態機，
// 同一份腳本可以即時播放（main.js），也可以離線跑出追溯資料（generateHistory）。
//
// 腳本時間軸為示意，已壓縮：每顆螺絲約 4.5 秒、承盤依節拍在 26 秒開始下降。
// 實際工站一階段約 78 秒，整合進場域模型時改用場域模型的時間軸即可。

import { createArmLogic } from './arm-logic.js';
import { SPEC } from './arm-params.js';

export const TRAY_DUE = 26;
const STEP = 4.5; // 每顆螺絲的節奏（示意）

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 一側作業員的動作，依序往後排時間
class Track {
  constructor(side, steps, ctx, t = 0) {
    Object.assign(this, { side, steps, ctx, t });
  }
  at(t) { this.t = t; return this; }
  wait(dt) { this.t += dt; return this; }
  push(step, dt = 0) { this.steps.push({ side: this.side, ...step, t: +(this.t + dt).toFixed(2) }); return this; }
  note(text, dt = 0) { return this.push({ note: text }, dt); }
  move(zoneId, boltIndex) {
    this.push({ move: { zoneId, boltIndex } });
    this.push({ ev: { type: 'tool:position', zoneId } }, 1.2);
    this.t += 1.4;
    return this;
  }
  rest() {
    this.push({ move: null });
    this.push({ ev: { type: 'tool:position', zoneId: null } }, 0.5);
    this.t += 1;
    return this;
  }
  trigger() { this.push({ ev: { type: 'tool:trigger' } }); this.t += 0.4; return this; }
  // 手臂麥克風：回覆「收到」、口頭回報異常（不移動時間軸）
  ack(text = '收到', dt = 0) { return this.push({ ev: { type: 'voice:ack', text }, voice: { kind: 'ack', text } }, dt); }
  report(text, dt = 0) { return this.push({ ev: { type: 'voice:report', text }, voice: { kind: 'report', text } }, dt); }
  // 工具回報扭力。torque 省略時取該區域目標扭力 ±4%
  torque(zoneId, torque, angle) {
    const sp = this.ctx.spec[zoneId];
    const r = this.ctx.rand;
    const tq = torque ?? sp.torque.v * (1 + (r() - 0.5) * 0.08);
    const ang = angle ?? 50 + r() * 40;
    this.push({ ev: { type: 'tool:torque', torqueNm: tq, angleDeg: ang } }, 1.2);
    this.t += 1.2;
    return this;
  }
  bolt(zoneId, i, opt = {}) {
    const t0 = this.t;
    this.move(zoneId, i).trigger().torque(opt.torqueZone ?? zoneId, opt.torque, opt.angle);
    this.t = t0 + STEP;
    return this;
  }
  bolts(zoneId, n, from = 0) {
    for (let i = from; i < n; i++) this.bolt(zoneId, i);
    return this;
  }
  // 原地重鎖（扭力 NG 後）
  retry(zoneId, torque) {
    const t0 = this.t;
    this.trigger().torque(zoneId, torque);
    this.t = t0 + STEP - 1.4;
    return this;
  }
}

function base(ctx, variant) {
  const steps = [];
  const L = new Track('L', steps, ctx);
  const R = new Track('R', steps, ctx);
  const all = (t, step) => steps.push({ side: 'all', t, ...step });
  all(0.5, { ev: { type: 'cycle:start', trayDueAt: TRAY_DUE, greet: !!ctx.greet } });

  // 右側：步驟 1 鎖右下，之後等承盤
  if (ctx.customR) ctx.customR(R);
  else R.at(2).bolt('Z1R', 0).rest().note('右下完成，工具自動鎖住，作業員放下工具等承盤');

  // 左側依情境變化
  variant(L, all, ctx);

  // 承盤（承盤異常情境自行處理）
  if (!ctx.customTray) {
    all(TRAY_DUE, { ev: { type: 'tray:lowering' } });
    all(TRAY_DUE + 4, { ev: { type: 'tray:lowered' } });
  }
  // 步驟 3：鎖上方螺絲
  const cStart = ctx.cStart ?? TRAY_DUE + 5;
  if (!ctx.customC) L.at(cStart).bolt('Z2L', 0).rest();
  else ctx.customC(L, cStart);
  R.at(cStart + 0.8).bolt('Z2R', 0).rest();

  steps.sort((a, b) => a.t - b.t);
  return steps;
}

const normalA = (L) => L.at(1.5).bolt('Z1L', 0).rest();

// 系統異常 A／C：機器手臂失聯（A 左側 L、C 右側 R，同一段腳本換邊）
const armLost = (T, zone) => {
  T.at(1.5).move(zone, 0).trigger();
  T.push({ ev: { type: 'tool:fault', code: 'COMM_LOST' } }, 0.5);
  T.note('機器手臂與控制器通訊中斷（假設：接頭鬆脫），工具立刻停轉，這一顆不計數', 0.7);
  T.wait(1.9).note('系統自動切換手動模式，作業員照常作業，產線不停；同時通知現場主管');
  T.wait(1.2).note('作業員以手動模式重鎖這一顆，扭力紀錄照常寫入').trigger().torque(zone);
  T.wait(1.4).rest();
  T.wait(1.5).note('現場主管到場重新插好接頭，恢復連線後自動切回自動模式');
  T.push({ ev: { type: 'tool:recover' } }, 0.3);
  return T;
};
const TOOL_FAULT = {
  id: 'tool',
  title: '系統異常 A：機器手臂 L 失聯',
  short: '鎖附中左側手臂與控制器失聯',
  expect: '立刻停轉，自動切換手動模式，產線不停；恢復連線後切回自動。',
  build: (ctx) => base(ctx, (L) => armLost(L, 'Z1L')),
};
const TOOL_FAULT_R = {
  id: 'toolC',
  title: '系統異常 C：機器手臂 R 失聯',
  short: '鎖附中右側手臂與控制器失聯',
  expect: '立刻停轉，自動切換手動模式，產線不停；恢復連線後切回自動。',
  build: (ctx) => {
    ctx.customR = (R) => armLost(R, 'Z1R');
    return base(ctx, (L) => normalA(L).note('左下完成，工具已鎖定，等承盤'));
  },
};

const VISION = {
  id: 'vision',
  title: '系統異常 B：視覺與 IoT 不一致',
  short: '攝影機看到鎖了，IoT 沒有紀錄',
  expect: '判視覺與 IoT 不一致，這一顆重鎖補上紀錄，通知現場主管。',
  build: (ctx) => base(ctx, (L) => {
    L.at(1.5).move('Z1L', 0).trigger();
    L.note('作業員鎖好左下螺絲，但扭力紀錄沒寫進系統（假設：資料寫入失敗）', 0.6);
    L.wait(1).push({ ev: { type: 'vision:check', zoneId: 'Z1L', boltIndex: 0 } });
    L.note('攝影機判定左下已鎖，IoT 卻沒有這一顆的扭力紀錄：判「系統異常 B：視覺與 IoT 不一致」', 0.2);
    L.ack('收到', 0.9);
    L.wait(1.6).note('作業員原地重鎖補上紀錄；現場主管收到通知複查').trigger().torque('Z1L');
    L.wait(1.4).rest();
  }),
};

// 承盤異常不在主管端的情境清單裡，不列進選單；手臂介紹的「承盤異常」狀態與追溯示範資料仍會用到
const TRAY_FAULT = {
  id: 'automation',
  title: '系統異常：承盤異常',
  short: '承盤下降到一半卡住',
  expect: '判承盤異常，上方不開放，通知現場主管。',
  build: (ctx) => {
    ctx.customTray = true;
    ctx.cStart = TRAY_DUE + 17.5;
    return base(ctx, (L, all) => {
      normalA(L).note('左下完成，工具已鎖定，等承盤');
      all(TRAY_DUE, { ev: { type: 'tray:lowering' } });
      all(TRAY_DUE + 2, { trayStop: true });
      all(TRAY_DUE + 8.6, { note: '承盤感測器回報 8 秒沒降到底：判「系統異常：承盤異常」。作業員照常等待；現場主管收到通知到場' });
      L.at(TRAY_DUE + 10).report('承盤卡住了');
      all(TRAY_DUE + 14, { note: '現場主管確認承盤卡住，按下承盤復歸' });
      all(TRAY_DUE + 14, { ev: { type: 'tray:lowering' } });
      all(TRAY_DUE + 16.2, { ev: { type: 'tray:lowered' } });
    });
  },
};

// 選單內容與順序照主管端模組的情境下拉選單（A 左側、C 右側機器手臂失聯，同一段腳本換邊）
export const SCENARIOS = [
  {
    id: 'normal',
    title: '正常流程',
    short: '下方 → 承盤 → 上方',
    expect: '每顆 OK；鎖完自動鎖住，承盤降下自動開放。',
    build: (ctx) => base({ ...ctx, greet: true }, (L) => { // 只有正常流程有進站問候
      normalA(L).note('左下完成，工具已鎖定，等承盤');
    }),
  },
  {
    id: 'early',
    title: '降前鎖附',
    short: '承盤沒降就鎖上方',
    expect: '工具不轉、紅燈閃、廣播「降前鎖附！」',
    build: (ctx) => base(ctx, (L) => {
      normalA(L);
      L.at(13).note('等承盤時，作業員順手想先鎖左上螺絲').move('Z2L', 0).trigger();
      L.ack('收到', 0.6);
      L.wait(1.4).note('聽到「降前鎖附！」，握把閃紅並震動；作業員回覆「收到」，放開扳機、放回工具').rest();
    }),
  },
  {
    id: 'timeout',
    title: '超過鎖附時間',
    short: '左下對不準，拖過檢查點',
    expect: '剩 15 秒預警，超時記錄，不停線。',
    build: (ctx) => base(ctx, (L) => {
      L.at(1.5).move('Z1L', 0).note('左下螺絲套筒對不上，作業員反覆調整');
      L.wait(8).note('聽到「還剩 15 秒」，回覆「收到」並加快調整').ack('收到', 0.4);
      L.wait(13.5).trigger().torque('Z1L');
      L.note('聽到「超過鎖附時間」：照常補完，系統記錄超時給現場主管追蹤', -1.2).wait(1).rest();
    }),
  },
  {
    id: 'sequence',
    title: '錯誤步驟',
    short: '先鎖上方、跳過下方',
    expect: '工具停在錯的孔位就鎖住，廣播「請先鎖左下」。',
    needsEncoder: true,
    build: (ctx) => {
      if (!ctx.encoder) {
        // 沒有編碼器：控制器只會照順序換程式，實際孔位和紀錄對不上
        ctx.customC = (L, t) => {
          L.at(t).note('承盤降下後才補鎖左下，控制器卻記成左上：兩顆位置都對不上').move('Z1L', 0).trigger().torque('Z2L');
          L.wait(1.4).rest();
        };
      }
      return base(ctx, (L) => {
        L.at(1.5).note('作業員憑習慣先去鎖左上螺絲').move('Z2L', 0);
        if (ctx.encoder) {
          L.trigger().torque('Z2L');
          L.wait(0.4).note('工具不轉、握把紅燈閃；廣播「錯誤步驟，請先鎖左下螺絲」，作業員回覆「收到」改鎖左下').ack('收到', 0.2);
          L.wait(0.2).bolt('Z1L', 0).rest();
        } else {
          L.trigger().torque('Z1L');
          L.wait(0.4).note('沒有編碼器：控制器以為鎖的是左下，紀錄顯示 OK');
          L.wait(1.4).rest();
        }
      });
    },
  },
  {
    id: 'ng',
    title: '扭力不足',
    short: '左下只鎖到 52 N·m',
    expect: '判 NG 不計數，原地重鎖。',
    build: (ctx) => base(ctx, (L) => {
      L.at(1.5).note('套筒沒有完全咬合（假設原因），扭力只到 52 N·m', 2.6).bolt('Z1L', 0, { torque: 52, angle: 41 });
      L.ack('收到', -1).note('聽到「扭力不足，請重鎖」；作業員回覆「收到」，調整套筒原地再扣一次扳機').retry('Z1L', 66);
      L.rest();
    }),
  },
  TOOL_FAULT,
  VISION,
  TOOL_FAULT_R,
];

const ALL = [...SCENARIOS, TRAY_FAULT];

export const scenarioById = (id) => ALL.find((s) => s.id === id) ?? SCENARIOS[0];

// ── 播放引擎 ─────────────────────────────────────
// 依時間推進腳本，把事件送進左右兩個狀態機，並回報這段時間內的輸出。
export function createRun(scenario, opts = {}) {
  const o = {
    encoder: true,
    spec: SPEC,
    vin: 'TWPA2026A00012345',
    epoch: Date.now(),
    operators: { L: 'OP-001', R: 'OP-002' },
    seed: 7,
    ...opts,
  };
  const ctx = { encoder: o.encoder, spec: o.spec, rand: rng(o.seed) };
  const steps = scenario.build(ctx);
  const duration = Math.ceil(steps[steps.length - 1].t + 3);
  const logic = {
    L: createArmLogic({ side: 'L', encoder: o.encoder, spec: o.spec, epoch: o.epoch, vin: o.vin, operator: o.operators.L, stationEvents: true }),
    R: createArmLogic({ side: 'R', encoder: o.encoder, spec: o.spec, epoch: o.epoch, vin: o.vin, operator: o.operators.R, stationEvents: false }),
  };
  const states = { L: logic.L.getState(), R: logic.R.getState() };
  const targets = { L: null, R: null };
  const tray = { pos: 0, from: 0, startT: null, stopped: false };
  let idx = 0;
  let t = 0;

  function send(side, ev, out) {
    for (const k of side === 'all' ? ['L', 'R'] : [side]) {
      const r = logic[k].dispatch({ ...ev, t: ev.t ?? t });
      states[k] = r.state;
      out.records.push(...r.records);
      out.alerts.push(...r.alerts);
    }
  }

  function trayAt(time) {
    if (tray.startT == null || tray.stopped) return tray.pos;
    return Math.min(1, tray.from + (time - tray.startT) / 4);
  }

  function advance(toT) {
    const out = { records: [], alerts: [], notes: [], moves: [], steps: [], voices: [] };
    toT = Math.min(toT, duration);
    while (idx < steps.length && steps[idx].t <= toT) {
      const st = steps[idx++];
      t = st.t;
      out.steps.push(st);
      send('all', { type: 'timer' }, out);
      if (st.ev) {
        send(st.side, st.ev, out);
        if (st.ev.type === 'tray:lowering') Object.assign(tray, { from: tray.pos, startT: t, stopped: false });
        if (st.ev.type === 'tray:lowered') Object.assign(tray, { pos: 1, startT: null, stopped: false });
      }
      if (st.trayStop) Object.assign(tray, { pos: trayAt(t), stopped: true });
      if (st.note) out.notes.push({ t, side: st.side, text: st.note });
      if (st.voice) out.voices.push({ t, side: st.side, ...st.voice });
      if ('move' in st) {
        targets[st.side] = st.move;
        out.moves.push({ side: st.side, target: st.move });
      }
    }
    t = Math.max(t, toT);
    send('all', { type: 'timer' }, out);
    if (tray.startT != null && !tray.stopped) tray.pos = trayAt(t);
    return out;
  }

  return {
    scenario, steps, duration, logic, states, targets,
    get t() { return t; },
    get trayPos() { return tray.pos; },
    get trayStopped() { return tray.stopped; },
    get done() { return t >= duration; },
    advance,
    // 標出時間軸上的提示位置（播放前先離線跑一次）
    markers() {
      const probe = createRun(scenario, { ...o });
      const marks = [];
      for (let x = 0; x <= duration; x += 0.25) {
        for (const a of probe.advance(x).alerts) {
          if (a.level !== 'info') marks.push({ t: x, level: a.level, type: a.type, side: a.side });
        }
      }
      return marks;
    },
  };
}

// 一次跑完整個情境，只取事件紀錄
export function runHeadless(scenario, opts) {
  const run = createRun(scenario, opts);
  const records = [];
  for (let x = 0; x <= run.duration; x += 0.25) records.push(...run.advance(x).records);
  return records;
}

// 示範用的追溯資料：用同一套腳本與狀態機跑出昨天到今天的車
export function generateHistory({ count = 36, start = Date.parse('2026-10-21T08:00:00+08:00'), spec = SPEC } = {}) {
  const r = rng(2026);
  const plan = ['normal', 'normal', 'normal', 'ng', 'normal', 'early', 'normal', 'normal', 'timeout', 'vision', 'toolC', 'normal',
    'normal', 'early', 'normal', 'tool', 'normal', 'normal', 'ng', 'normal', 'normal', 'timeout', 'normal', 'early'];
  const shifts = [{ L: 'OP-001', R: 'OP-002' }, { L: 'OP-003', R: 'OP-004' }];
  const records = [];
  for (let n = 0; n < count; n++) {
    const id = plan[n % plan.length];
    // 前一半是早班（08:00 起），後一半是晚班（20:00 起），每台間隔約一個工站節拍
    const night = n >= count / 2;
    const k = night ? n - Math.ceil(count / 2) : n;
    const epoch = start + k * 480 * 1000 + Math.floor(r() * 60) * 1000 + (night ? 12 * 3600 * 1000 : 0);
    const vin = `TWPA2026A${String(10001 + n * 7).padStart(8, '0')}`;
    records.push(...runHeadless(scenarioById(id), {
      vin, epoch, spec, encoder: true, seed: 100 + n, operators: shifts[night ? 1 : 0],
    }));
  }
  return records;
}
