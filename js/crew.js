// 師傅名冊（示範人物）：手臂螢幕的刷卡問候、追溯頁「作業員」欄位的署名
// 工號沿用追溯資料的 OP-001～OP-004。

export const CREW = [
  { id: 'OP-001', name: '王師傅' },
  { id: 'OP-002', name: '陳師傅' },
  { id: 'OP-003', name: '林師傅' },
  { id: 'OP-004', name: '小周' },
];

const crewById = (id) => CREW.find((c) => c.id === id) || null;
// 追溯頁的作業員欄位：有名冊就顯示「王師傅（OP-001）」
export const who = (id) => { const c = crewById(id); return c ? `${c.name}（${id}）` : id; };

// 刷卡問候：上工、休息、下班三個時間點，作業中不問候。
// title、sub 畫在手臂螢幕上（每行字數要短），say 是喇叭念的完整句子。
export function greeting(id, moment, hour = new Date().getHours()) {
  const n = crewById(id).name;
  const hi = hour < 11 ? '早安' : hour < 18 ? '午安' : '晚安';
  return {
    start: { title: `${n}${hi}！`, sub: '手臂已照您的習慣調整好了', say: `${n}${hi}！手臂已經照您的習慣調整好了，今天也麻煩您了。` },
    break: { title: `${n}辛苦了！`, sub: '先休息一下、喝口水吧', say: `${n}辛苦了，先休息一下、喝口水吧。` },
    end: { title: `${n}今天辛苦了！`, sub: '每顆螺絲都有紀錄，明天見', say: `${n}今天辛苦了！每一顆螺絲都有留下紀錄，明天見。` },
  }[moment];
}
