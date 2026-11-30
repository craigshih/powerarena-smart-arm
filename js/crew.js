// 師傅名冊、刷卡登入狀態、個人偏好與參數建議（導入建議的示範，資料只存在這台瀏覽器）
// 人名都是示範人物；工號沿用追溯資料的 OP-001～OP-004，追溯頁的「作業員」欄位因此能顯示署名。

const KEY = 'smart-arm:crew';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 私密模式等情況忽略 */ } };

// font：md 標準／lg 大／xl 特大；vibe：low 弱／mid 中／high 強；led、volume 為 0–100
export const CREW = [
  { id: 'OP-001', name: '王師傅', en: 'Master Wang', years: 22, role: 'advisor', roleLabel: '參數顧問',
    prefs: { font: 'xl', voice: true, volume: 90, lang: 'zh', vibe: 'high', led: 80 } },
  { id: 'OP-002', name: '陳師傅', en: 'Master Chen', years: 15, role: 'senior', roleLabel: '資深作業員',
    prefs: { font: 'lg', voice: true, volume: 70, lang: 'zh', vibe: 'mid', led: 60 } },
  { id: 'OP-003', name: '林師傅', en: 'Master Lin', years: 8, role: 'senior', roleLabel: '作業員',
    prefs: { font: 'lg', voice: false, volume: 60, lang: 'zh', vibe: 'mid', led: 50 } },
  { id: 'OP-004', name: '小周', en: 'Zhou', years: 1, role: 'trainee', roleLabel: '新人',
    prefs: { font: 'md', voice: true, volume: 80, lang: 'en', vibe: 'low', led: 60 } },
];

export const crewById = (id) => CREW.find((c) => c.id === id) || null;
// 追溯頁的作業員欄位：有名冊就顯示「王師傅（OP-001）」
export const who = (id) => { const c = crewById(id); return c ? `${c.name}（${id}）` : id; };

export function getOn() { const id = load().on; return crewById(id) ? id : null; }
export function setOn(id) { const s = load(); s.on = id; save(s); }

export function getPrefs(id) {
  const c = crewById(id);
  return c ? { ...c.prefs, ...(load().prefs?.[id] || {}) } : null;
}
export function setPrefs(id, patch) {
  const s = load();
  s.prefs ||= {};
  s.prefs[id] = { ...(s.prefs[id] || {}), ...patch };
  save(s);
}
export function resetPrefs(id) { const s = load(); if (s.prefs) delete s.prefs[id]; save(s); }

export const getSuggestions = () => load().sugg || [];
export function addSuggestion(item) {
  const s = load();
  s.sugg = [{ ...item, id: Date.now(), status: 'pending' }, ...(s.sugg || [])].slice(0, 20);
  save(s);
}
export function setSuggestion(id, status) {
  const s = load();
  s.sugg = (s.sugg || []).map((x) => (x.id === id ? { ...x, status } : x));
  save(s);
}

// 問候語：上工、休息、下班三個時間點；作業中不問候
export function greeting(c, moment, lang, stats, hour = new Date().getHours()) {
  if (lang === 'en') {
    const hi = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    return {
      start: `${hi}, ${c.en}! Your arm is set up just the way you like it.`,
      break: `Great work, ${c.en}. ${stats.cars} engines done so far. Time for a short break.`,
      end: `Thanks for today, ${c.en}. All ${stats.bolts} bolts are on record. See you tomorrow!`,
    }[moment];
  }
  const hi = hour < 11 ? '早安' : hour < 18 ? '午安' : '晚安';
  return {
    start: `${c.name}${hi}！手臂已經照您的習慣調整好了，今天也麻煩您了。`,
    break: `${c.name}辛苦了，已經完成 ${stats.cars} 台，先休息一下、喝口水吧。`,
    end: `${c.name}今天辛苦了！${stats.bolts} 顆螺絲都有留下紀錄，明天見。`,
  }[moment];
}
