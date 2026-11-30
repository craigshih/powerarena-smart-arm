// 手臂・師傅登入：刷員工卡 → 手臂照這位師傅的偏好運作，螢幕笑臉＋語音問候；參數顧問可提出建議，品質主管核准才生效
import { CREW, crewById, getOn, setOn, getPrefs, setPrefs, resetPrefs, getSuggestions, addSuggestion, setSuggestion, greeting } from './crew.js';
import { ZONES, zoneById } from './arm-params.js';

const FONT = { md: '標準', lg: '大', xl: '特大' };
const VIBE = { low: '弱', mid: '中', high: '強' };
const LANG = { zh: '國語', en: 'English' };
const MOMENT = { start: '上工', break: '休息', end: '下班' };

// 螢幕上的笑臉：上工睜眼眨眼，休息與下班瞇眼笑；右上角小圖示分別是太陽、杯子、月亮
const FACE = (m) => `<svg class="bd-face" data-m="${m}" viewBox="0 0 120 120" aria-hidden="true">
  <circle cx="60" cy="60" r="50" class="f-head"/>
  ${m === 'start'
    ? '<g class="f-eyes"><ellipse cx="42" cy="50" rx="6" ry="8"/><ellipse cx="78" cy="50" rx="6" ry="8"/></g>'
    : '<path class="f-line" d="M34 52q8-9 16 0M70 52q8-9 16 0"/>'}
  <path class="f-line" d="M38 72q22 22 44 0"/>
  <circle cx="30" cy="68" r="6" class="f-cheek"/><circle cx="90" cy="68" r="6" class="f-cheek"/>
</svg>`;
const ICON = {
  start: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></svg>',
  break: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3v3M12 3v3"/></svg>',
  end: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z"/></svg>',
};

export function createBadgeView({ $, esc, speak, beep, unlockAudio, getSpec, getStats, onLogin }) {
  const root = $('#badge-root');
  const st = { moment: 'start', text: '', tapping: null };

  function sayGreeting(moment) {
    const id = getOn();
    if (!id) return;
    const c = crewById(id);
    const p = getPrefs(id);
    st.moment = moment;
    st.text = greeting(c, moment, p.lang, getStats(id));
    renderScreen();
    if (p.voice) speak(st.text, true, { volume: p.volume / 100, lang: p.lang });
  }

  function login(id) {
    unlockAudio();
    beep();
    st.tapping = id;
    render();
    setTimeout(() => {
      st.tapping = null;
      setOn(id);
      onLogin?.(id);
      render();
      sayGreeting('start');
    }, 450);
  }

  function logout() {
    setOn(null);
    onLogin?.(null);
    st.text = '';
    render();
  }

  function screenHtml() {
    const id = getOn();
    if (!id) {
      return `<div class="bd-screen idle"><div class="bd-idle"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h4M7 14h7"/></svg>
        <p>請刷員工卡</p><small>未登入時以標準設定運作，聯鎖照常</small></div></div>`;
    }
    const c = crewById(id);
    const p = getPrefs(id);
    st.text ||= greeting(c, st.moment, p.lang, getStats(id)); // 重新整理後仍顯示問候，但不重播語音
    return `<div class="bd-screen" data-font="${p.font}">
      <div class="bd-screen-top"><span class="bd-who">${esc(c.name)}<small>${esc(c.roleLabel)}・${c.id}</small></span><span class="bd-mom">${ICON[st.moment]}${MOMENT[st.moment]}</span></div>
      <div class="bd-hello">${FACE(st.moment)}<p class="bd-text">${esc(st.text)}</p></div>
      <div class="bd-screen-foot">
        <span><i class="bd-led" style="--a:${0.25 + (p.led / 100) * 0.75}"></i>LED ${p.led}%</span>
        <span>震動 ${VIBE[p.vibe]}</span>
        <span>語音 ${p.voice ? `${LANG[p.lang]}・${p.volume}%` : '關閉'}</span>
        <span>字體 ${FONT[p.font]}</span>
      </div>
    </div>`;
  }

  function renderScreen() {
    const el = $('#bd-screen-slot');
    if (el) el.innerHTML = screenHtml();
  }

  function prefsHtml(id) {
    if (!id) return '<p class="muted small">刷卡登入後，這裡會載入這位師傅的偏好。</p>';
    const p = getPrefs(id);
    const seg = (k, map) => `<div class="seg" role="group">${Object.entries(map).map(([v, t]) => `<button type="button" data-pref="${k}" data-val="${v}" class="${p[k] === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    return `<div class="bd-form">
      <div class="bd-row"><span>螢幕字體</span>${seg('font', FONT)}</div>
      <div class="bd-row"><span>語音語言</span>${seg('lang', LANG)}</div>
      <div class="bd-row"><span>語音問候</span><label class="toggle"><input type="checkbox" data-pref="voice" ${p.voice ? 'checked' : ''}><span></span>${p.voice ? '開' : '關'}</label></div>
      <div class="bd-row"><span>語音音量</span><input type="range" min="20" max="100" step="10" value="${p.volume}" data-pref="volume" aria-label="語音音量"><b class="num">${p.volume}%</b></div>
      <div class="bd-row"><span>握把震動</span>${seg('vibe', VIBE)}</div>
      <div class="bd-row"><span>LED 亮度</span><input type="range" min="20" max="100" step="10" value="${p.led}" data-pref="led" aria-label="LED 亮度"><b class="num">${p.led}%</b></div>
      <button id="bd-reset" class="btn" type="button">還原這位師傅的預設</button>
    </div>`;
  }

  function lockHtml() {
    const spec = getSpec();
    const rows = Object.entries(spec).map(([z, s]) => `<li><span>${esc(zoneById(z)?.label ?? z)}</span><b class="num">${s.torque.v} N·m ±${s.tol.v}%・${s.angleMin.v}–${s.angleMax.v}°</b></li>`).join('');
    return `<div class="bd-lock">
      <h4><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>品質標準：誰刷卡都一樣</h4>
      <ul>${rows}<li><span>聯鎖條件</span><b>承盤沒降到底，上方不開放</b></li><li><span>鎖附順序・異常判定</span><b>不因人改變</b></li></ul>
    </div>`;
  }

  function advisorHtml(id) {
    const c = id ? crewById(id) : null;
    const can = c?.role === 'advisor';
    const list = getSuggestions();
    const STATUS = { pending: ['待品質主管核准', 'chip-assumed'], approved: ['已核准生效', 'chip-confirmed'], rejected: ['已退回', 'chip-no'] };
    const items = list.map((s) => `<li>
      <div><b>${esc(s.zone)}</b>・${esc(s.kind)}：${esc(s.text)}<span class="chip ${STATUS[s.status][1]}">${STATUS[s.status][0]}</span>
      <small>提案者：${esc(s.by)}${s.status === 'approved' ? `　→　螢幕與參數表標註「本建議由${esc(s.by)}提出」` : ''}</small></div>
      ${s.status === 'pending' ? `<div class="bd-act"><button class="btn primary" type="button" data-sugg="${s.id}" data-to="approved">品質主管核准</button><button class="btn" type="button" data-sugg="${s.id}" data-to="rejected">退回</button></div>` : ''}
    </li>`).join('');
    return `<h3>③ 參數顧問：老師傅提案，品質主管把關</h3>
      ${can ? `<form id="bd-sugg" class="bd-sugg">
        <select name="zone" aria-label="螺絲">${ZONES.map((z) => `<option>${z.label}</option>`).join('')}</select>
        <select name="kind" aria-label="建議類型"><option>提示用詞</option><option>扭力</option><option>角度</option><option>其他</option></select>
        <input name="text" required maxlength="60" placeholder="例：等承盤時改說「先放手，等它降」" aria-label="建議內容">
        <button class="btn primary" type="submit">送出建議</button>
      </form>` : `<p class="muted small">${c ? `${esc(c.name)}目前不是參數顧問。` : ''}參數顧問刷卡後才能提出建議（示範請刷王師傅的卡）。</p>`}
      <ol class="bd-list">${items || '<li class="muted small">還沒有建議</li>'}</ol>
      <p class="muted small">Mock-up 只示範流程，核准後不會實際改動鎖附參數。</p>`;
  }

  function render() {
    const on = getOn();
    root.innerHTML = `
      <header class="page-head"><h2>師傅登入<span class="chip chip-assumed">導入建議</span></h2>
        <p>每班上工刷一次卡，手臂就照這位師傅的習慣運作；偏好可以個人化，品質標準不因人改變。</p></header>
      <div class="bd-grid">
        <section class="card bd-reader">
          <h3>① 刷員工卡</h3>
          <div class="bd-pad ${st.tapping ? 'beep' : ''} ${on ? 'ok' : ''}" aria-live="polite">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a8 8 0 0 1 0 8M9.5 9.5a4 4 0 0 1 0 5M13 11a1.5 1.5 0 0 1 0 2"/></svg>
            <span>${st.tapping ? '嗶！讀取中…' : on ? `已登入：${esc(crewById(on).name)}` : '讀卡機待命（每班刷一次）'}</span>
          </div>
          <div class="bd-cards">${CREW.map((c) => `<button type="button" class="bd-card ${on === c.id ? 'on' : ''}" data-login="${c.id}">
            <b>${esc(c.name)}</b><span>${esc(c.roleLabel)}・年資 ${c.years} 年</span><code>${c.id}</code></button>`).join('')}</div>
          <button id="bd-logout" class="btn" type="button" ${on ? '' : 'disabled'}>登出</button>
          <p class="muted small">人名為示範人物；工號沿用異常事件追溯的資料，登入後追溯頁會顯示署名。</p>
        </section>
        <section class="bd-center">
          <div id="bd-screen-slot">${screenHtml()}</div>
          <div class="bd-moments">
            <span class="muted small">示範問候時間點</span>
            <div class="seg" role="group" aria-label="問候時間點">${Object.entries(MOMENT).map(([k, t]) => `<button type="button" data-moment="${k}" ${on ? '' : 'disabled'} class="${on && st.moment === k ? 'on' : ''}">${t}</button>`).join('')}</div>
          </div>
          <p class="muted small">問候只在上工、休息、下班出現，作業中不打擾；異常提示另由情境演練示範。</p>
        </section>
        <section class="card bd-prefs">
          <h3>② 個人偏好${on ? `：${esc(crewById(on).name)}` : ''}</h3>
          ${prefsHtml(on)}
          ${lockHtml()}
        </section>
      </div>
      <section class="card bd-advisor">${advisorHtml(on)}</section>`;
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const on = getOn();
    if (b.dataset.login) login(b.dataset.login);
    else if (b.id === 'bd-logout') logout();
    else if (b.dataset.moment) { unlockAudio(); sayGreeting(b.dataset.moment); render(); }
    else if (b.dataset.pref && on) { setPrefs(on, { [b.dataset.pref]: b.dataset.val }); if (b.dataset.pref === 'lang') st.text = ''; render(); }
    else if (b.id === 'bd-reset' && on) { resetPrefs(on); st.text = ''; render(); }
    else if (b.dataset.sugg) { setSuggestion(Number(b.dataset.sugg), b.dataset.to); render(); }
  });
  root.addEventListener('change', (e) => {
    const on = getOn();
    const k = e.target.dataset.pref;
    if (!on || !k) return;
    setPrefs(on, { [k]: e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value) });
    render();
  });
  root.addEventListener('input', (e) => {
    if (e.target.type === 'range') e.target.nextElementSibling.textContent = `${e.target.value}%`;
  });
  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const on = getOn();
    const f = new FormData(e.target);
    if (!on || !String(f.get('text')).trim()) return;
    addSuggestion({ by: crewById(on).name, zone: f.get('zone'), kind: f.get('kind'), text: String(f.get('text')).trim() });
    render();
  });

  return { render };
}
