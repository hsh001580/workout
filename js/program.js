// 4일 로테이션 웨이트 + 가민 기록 기반 러닝 주간 프로그램
// 웨이트: A(오버헤드프레스+스쿼트) → B(벤치+데드리프트) → C(등+팔 + 오버헤드프레스 2회차) → D(휴식) 반복
// coach 컨텍스트가 있으면 코칭 엔진(coach.js)이 블록 단계·기록·자세·컨디션으로 처방을 만든다.
import { phaseAt, prescribe, accessoryScale, garminCheckin, plateStep } from './coach.js';

export const DAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'];

// 주차별 강도 (트레이닝 맥스 대비 %)
export const WAVE = [
  { name: '적응 주간', heavy: { sets: 5, reps: 5, pct: 75 }, backoff: { reps: 8, pct: 65 }, runMul: 1.0, quality: 'tempo' },
  { name: '누적 주간', heavy: { sets: 5, reps: 4, pct: 80 }, backoff: { reps: 7, pct: 68 }, runMul: 1.05, quality: 'interval' },
  { name: '강화 주간', heavy: { sets: 5, reps: 3, pct: 85 }, backoff: { reps: 6, pct: 72 }, runMul: 1.1, quality: 'cruise' },
  { name: '디로드 주간', heavy: { sets: 3, reps: 5, pct: 60 }, backoff: null, runMul: 0.7, quality: 'strides', deload: true },
];

export const LIFT_KO = { squat: '백 스쿼트', bench: '벤치프레스', deadlift: '데드리프트', ohp: '오버헤드 프레스' };

export const ROTATION = [
  { key: 'A', title: '오버헤드프레스 + 스쿼트', lifts: ['squat', 'ohp'], hyp: [['레그 프레스', 3, '10-12'], ['사이드 레터럴 레이즈', 3, '15']] },
  { key: 'B', title: '벤치 + 데드리프트', lifts: ['bench', 'deadlift'], hyp: [['인클라인 덤벨 프레스', 3, '8-12'], ['트라이셉스 푸시다운', 3, '12']] },
  {
    key: 'C', title: '등 + 팔 + 오버헤드프레스', lifts: [], secondary: ['ohp'], hyp: [
      ['풀업 / 랫풀다운', 4, '8-10'], ['바벨 로우', 3, '8'], ['시티드 케이블 로우', 3, '10-12'], ['페이스 풀', 3, '15'],
      ['바벨 컬', 3, '10'], ['해머 컬', 3, '12'], ['오버헤드 트라이셉스 익스텐션', 3, '12'], ['딥스 / 클로즈그립 벤치', 3, '10'],
    ],
  },
  { key: 'D', title: '웨이트 휴식', lifts: [], hyp: [] },
];

const RUN_WEIGHT = { easy: 1, quality: 1.25, long: 1.8 };

export function parseTime(str) {
  if (typeof str === 'number') return str;
  const parts = String(str || '').trim().split(':').map(Number);
  if (!parts.length || parts.some((n) => Number.isNaN(n))) return NaN;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function fmtPace(secPerKm) {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) return '-';
  let m = Math.floor(secPerKm / 60);
  let s = Math.round(secPerKm % 60);
  if (s === 60) { m += 1; s = 0; }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtDuration(sec) {
  if (!Number.isFinite(sec)) return '-';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.round(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// 5K 기록(초 또는 'mm:ss') 기반 훈련 페이스 (초/km)
export function paces(fiveK) {
  const p = parseTime(fiveK) / 5;
  const base = Number.isFinite(p) && p > 0 ? p : 300;
  return {
    easy: [base * 1.22, base * 1.35],
    long: [base * 1.2, base * 1.32],
    threshold: base * 1.06,
    interval: base * 0.99,
    race5k: base,
  };
}

export function roundTo(kg, step = 2.5) {
  return Math.round(kg / step) * step;
}

function midnight(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function daysBetween(startDate, date) {
  return Math.round((midnight(date) - new Date(startDate + 'T00:00:00')) / 86400000);
}

export function weekIndex(startDate, date = new Date()) {
  return Math.max(0, Math.floor(daysBetween(startDate, date) / 7));
}

// ───────── 웨이트 일정 ─────────
// 원칙: 지난 날은 '실제로 한 것'(기록), 오늘·앞으로는 마지막으로 한 세션 다음 순서 (B → 휴식 → A → C → B …: 데드·스쿼트 사이에 항상 하루 간격)
//  · 지난 날에 기록이 없으면: 휴식 차례였으면 쉰 것, 운동 차례였으면 '못 함' → 그 세션이 다음 날로 넘어옴
//  · 오늘·앞으로 날을 바꾸고 싶으면 plan[날짜] = 'A'|'B'|'C'|'D'(그 세션으로, 다음 날부터 그 다음 순서) 또는 'R'(쉬기, 세션은 하루 밀림)
//  · 기록 = coach.history[날짜](완료 체크·'했음'·직접 고침) > 그날 자세 기록 (스쿼트→A, 벤치·데드→B, OHP만→C)
export const MISSED = { key: 'S', title: '못 함 → 다음 날로', lifts: [], hyp: [], skipped: true };
export const EXTRA_REST = { key: 'R', title: '쉬는 날 (일정 밀림)', lifts: [], hyp: [], skipped: true };
export const BY_KEY = Object.fromEntries(ROTATION.map((r) => [r.key, r]));
// 반복 순서: B(벤치·데드) → 휴식 → A(OHP·스쿼트) → C(등·팔·OHP) → B …
export const ORDER = ['B', 'D', 'A', 'C'];
const SUCC = Object.fromEntries(ORDER.map((k, i) => [k, ORDER[(i + 1) % 4]]));
const addDaysIso = (iso, k) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + k); return isoOf(d); };

// 예전 달력식 로테이션 (기록이 전혀 없을 때만 씀). rotationStart = {date, key}: 그날부터 key로 다시 시작
export function calendarKey(settings, iso, coachState = {}) {
  const rs = coachState.rotationStart;
  const [from, k0] = rs?.date && iso >= rs.date && BY_KEY[rs.key] ? [rs.date, rs.key] : [settings.startDate, 'A'];
  const n = daysBetween(from, new Date(iso + 'T12:00:00')) + ORDER.indexOf(k0);
  return ORDER[((n % 4) + 4) % 4];
}

/** 날짜별 실제로 한 웨이트 세션 (A/B/C), '-' = 안 했음 확인 */
export function liftRecords(state = {}) {
  const rec = {};
  const rank = { A: 3, B: 3, C: 1 };
  const put = (iso, k) => { if (!rec[iso] || rank[k] > rank[rec[iso]]) rec[iso] = k; };
  for (const f of state.formLogs || []) {
    if (!f.date) continue;
    if (f.lift === 'squat') put(f.date, 'A');
    else if (f.lift === 'bench' || f.lift === 'deadlift') put(f.date, 'B');
    else if (f.lift === 'ohp') put(f.date, 'C'); // OHP만 기록한 날 = C (A날은 스쿼트 기록이 있으니 A로 덮어씀)
  }
  for (const k of Object.keys(state.done || {})) {
    const m = /^(\d{4}-\d{2}-\d{2})-lift-(squat|bench|deadlift)$/.exec(k);
    if (m && state.done[k]) put(m[1], m[2] === 'squat' ? 'A' : 'B');
  }
  for (const [iso, k] of Object.entries(state.coach?.history || {})) if (k === '-' || BY_KEY[k]) rec[iso] = k;
  return rec;
}

/** fromIso~toIso 날짜별 웨이트 세션. today 기준으로 지난 날은 기록, 오늘부터는 순서대로 */
export function scheduleRange(settings, state = {}, fromIso, toIso, todayIso = isoOf(new Date())) {
  const cs = state.coach || {};
  const plan = cs.plan || {};
  const rec = liftRecords(state);
  const done = (k) => ({ ...BY_KEY[k], done: true });
  const out = {};
  // 순서를 이어갈 기준: 최근 5주 안의 첫 기록 (없으면 오늘부터 달력식 로테이션으로 시작)
  const lookback = [settings.startDate, addDaysIso(todayIso, -35)].sort()[1];
  const first = Object.keys(rec).filter((d) => d >= lookback && d <= todayIso && BY_KEY[rec[d]]).sort()[0];
  const walkFrom = first || (todayIso > settings.startDate ? todayIso : settings.startDate);
  for (let d = fromIso; d <= toIso && d < walkFrom; d = addDaysIso(d, 1)) out[d] = BY_KEY[rec[d]] && rec[d] !== 'D' ? done(rec[d]) : BY_KEY[calendarKey(settings, d, cs)];
  if (toIso < walkFrom) return out;
  // 대기열: 앞으로 할 세션 순서. 다른 세션을 먼저 하면 그 세션만 빠지고 나머지 순서는 유지
  let q = [];
  const fill = () => { while (q.length < 8) q.push(SUCC[q[q.length - 1]]); };
  const startAt = (k) => { q = [k]; fill(); };
  // 한 세션(기록이든 직접 고른 것이든) 다음 날은 항상 그 세션의 다음 순서 (B→휴식→A→C→B)
  const take = (k) => startAt(SUCC[k]);
  if (first) startAt(SUCC[rec[first]]); else startAt(calendarKey(settings, walkFrom, cs));
  for (let d = walkFrom; d <= toIso; d = addDaysIso(d, 1)) {
    let r;
    const k = rec[d];
    const p = d >= todayIso ? plan[d] : null;
    if (BY_KEY[k] && !(d === first)) { take(k); r = done(k); }
    else if (d === first) r = done(k);
    else if (d < todayIso) {
      // 기록 없는 지난 날: 휴식 차례면 쉰 것, 운동 차례면 못 한 것 (그 세션은 다음 날로)
      if (q[0] === 'D') { q.shift(); fill(); r = BY_KEY.D; } else r = { ...MISSED, due: q[0] };
    } else if (p === 'R') {
      if (q[0] === 'D') { q.shift(); fill(); r = BY_KEY.D; } else r = EXTRA_REST;
    } else if (BY_KEY[p]) {
      const natural = q[0];
      take(p);
      r = p === natural ? BY_KEY[p] : { ...BY_KEY[p], moved: true };
    } else { r = BY_KEY[q.shift()]; fill(); }
    if (d >= fromIso) out[d] = r;
  }
  return out;
}

export function rotationAt(settings, date, state = {}, todayIso) {
  const iso = isoOf(date);
  return scheduleRange(settings, state, iso, iso, todayIso)[iso];
}

/** 두 날(오늘 이후)의 세션 맞바꾸기 → 새 plan. 사이 날들은 지금 보이는 대로 고정해서 순서가 꼬이지 않게 */
export function swapSessions(settings, state, isoA, isoB, todayIso = isoOf(new Date())) {
  const [a, b] = [isoA, isoB].sort();
  const after = addDaysIso(b, 1);
  const sched = scheduleRange(settings, state, a, after, todayIso);
  const fix = (r) => (r.key === 'R' ? 'R' : r.key === 'S' ? 'D' : r.key);
  const plan = { ...(state.coach?.plan || {}) };
  // 두 날 사이와 바로 다음 날까지 지금 보이는 대로 고정 → 두 날만 바뀌고 이후 순서는 그대로
  for (let d = a; d <= after; d = addDaysIso(d, 1)) plan[d] = fix(sched[d]);
  [plan[a], plan[b]] = [plan[b], plan[a]];
  // 고정할 필요 없는 날(덮어쓰기 없이도 같은 세션)은 정리
  for (let d = after; d >= a; d = addDaysIso(d, -1)) {
    const trial = { ...plan };
    delete trial[d];
    const st = scheduleRange(settings, { ...state, coach: { ...(state.coach || {}), plan: trial } }, a, addDaysIso(after, 7), todayIso);
    const cur = scheduleRange(settings, { ...state, coach: { ...(state.coach || {}), plan } }, a, addDaysIso(after, 7), todayIso);
    if (Object.keys(cur).every((x) => cur[x].key === st[x].key)) delete plan[d];
  }
  return plan;
}

function buildRun(kind, km, wave, pc) {
  const pr = (r) => `${fmtPace(r[0])}~${fmtPace(r[1])}/km`;
  if (kind === 'easy') return { title: '이지 런', km, detail: `${km}km 편하게 (대화 가능한 강도, 심박 Z2)`, pace: pr(pc.easy), runType: 'easy' };
  if (kind === 'long') return { title: '롱 런', km, detail: `${km}km 꾸준히, 마지막 2km는 살짝 빠르게 가능`, pace: pr(pc.long), runType: 'long' };
  const main = Math.max(2, Math.round((km - 3.5) * 2) / 2);
  switch (wave.quality) {
    case 'tempo':
      return { title: '템포 런', km, detail: `워밍업 2km → 역치 페이스 ${main}km → 쿨다운 1.5km`, pace: `역치 ${fmtPace(pc.threshold)}/km`, runType: 'tempo' };
    case 'interval': {
      const n = Math.min(6, Math.max(3, Math.round(main)));
      return { title: '인터벌', km, detail: `워밍업 2km → 1km × ${n}회 (휴식 2분 조깅) → 쿨다운 1.5km`, pace: `인터벌 ${fmtPace(pc.interval)}/km`, runType: 'interval' };
    }
    case 'cruise': {
      const n = Math.min(4, Math.max(2, Math.round(main / 2)));
      return { title: '크루즈 인터벌', km, detail: `워밍업 2km → 2km × ${n}회 (휴식 1분) → 쿨다운 1.5km`, pace: `역치 ${fmtPace(pc.threshold)}/km`, runType: 'tempo' };
    }
    default:
      return { title: '이지 + 스트라이드', km, detail: `${km}km 이지 런 후 20초 스트라이드 6회`, pace: pr(pc.easy), runType: 'easy' };
  }
}

// 러닝 배치 규칙 (실제 웨이트 로테이션 기준: 미루기·당기기로 하체 날이 바뀌면 러닝도 다시 배치, 미룬 날은 휴식일로 취급)
//  하체 날 = A(스쿼트)·B(데드리프트). 고강도(품질·롱) 런은 하체 날 당일 금지, 하체 전날은 크게 감점(다음 날 스쿼트·데드 저하),
//  하체 다음 날은 살짝 감점(근육통). 이지 런은 어디든 가능하되 휴식·상체 날 우선
const LEG = (k) => k === 'A' || k === 'B';
const PREF = {
  // 품질 런(템포·인터벌): 하체 전날 금지. 상체·휴식 날 우선, 없으면 하체 날 저녁(웨이트 6시간 뒤)
  quality: (r, wk, prev, next) => (LEG(next) ? 0 : { C: 3, D: 3 }[r] ? 3 - (LEG(prev) ? 0.5 : 0) : LEG(r) ? 2 : 0),
  // 롱 런: 하체 날·하체 전날은 금지 (0점 = 배치 안 함)
  // 롱 런: 하체 날 금지. 휴식일은 다음 날이 하체여도 허용 (B → 휴식 → A → C 순서에선 휴식일이 늘 스쿼트 전날), C날은 다음 날이 하체가 아닐 때만
  long: (r, wk, prev, next) => (r === 'D' ? 3 - (LEG(next) ? 0.5 : 0) : r === 'C' && !LEG(next) ? 3 : 0) + (r === 'D' || (r === 'C' && !LEG(next)) ? (wk ? 1.5 : 0) - (LEG(prev) ? 0.5 : 0) : 0),
  easy: (r, wk, prev, next) => ({ D: 4, C: 3, A: 2, B: 1 }[r] || 0) - (LEG(next) ? 0.5 : 0),
};
const runKeyOf = (rot) => (rot.skipped ? 'D' : rot.key);

function placeRuns(days, kinds) {
  const used = new Set();
  const placed = [];
  for (const kind of kinds) {
    let best = -1;
    let bestScore = 0;
    days.forEach((d, i) => {
      if (used.has(i)) return;
      let s = PREF[kind](d.runKey, d.date.getDay() === 0 || d.date.getDay() === 6, d.prevKey, d.nextKey);
      // 품질 런 다음 날 롱 런, 롱 런 다음 날 품질 런 피하기
      if (kind !== 'easy' && placed.some((p) => p.kind !== 'easy' && Math.abs(p.i - i) === 1)) s -= 1.5;
      if (s > bestScore) { bestScore = s; best = i; }
    });
    if (best >= 0) { used.add(best); placed.push({ kind, i: best }); }
    // 롱·품질 런을 둘 날이 없으면 (남은 상체·휴식 날이 전부 하체 전날) 이지 런으로 대체 (품질은 스트라이드 추가)
    else if (kind === 'long' || kind === 'quality') {
      days.forEach((d, i) => { if (used.has(i)) return; const sc = PREF.easy(d.runKey, false, d.prevKey, d.nextKey); if (sc > bestScore) { bestScore = sc; best = i; } });
      if (best >= 0) { used.add(best); placed.push({ kind: 'easy', i: best, was: kind }); }
    }
  }
  return placed;
}

const isoOf = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

// 코칭 처방 → 화면 항목
function rxItems(rx) {
  const items = [];
  let detail = '';
  if (rx.single) detail += `싱글 1회 @ ${rx.single.kg}kg (RPE ${rx.single.rpe}) → `;
  detail += `탑세트 ${rx.reps}회 @ ${rx.kg}kg (RPE ${rx.rpe})`;
  if (rx.backoff?.sets) detail += ` → 백오프 ${rx.backoff.sets}×${rx.backoff.reps} @ ${rx.backoff.kg}kg`;
  items.push({
    type: 'lift', lift: rx.lift, kind: 'heavy', title: rx.lift === 'ohp' && rx.name === LIFT_KO.ohp ? `${rx.name} (스트렝스 날)` : rx.name, detail,
    kg: rx.kg, reps: rx.reps, rpe: rx.rpe, sets: 1 + (rx.backoff?.sets || 0),
    e1rm: Math.round(rx.e1rm), note: rx.cues.join(' / '), reasons: rx.reasons,
  });
  if (rx.variation) {
    const v = rx.variation;
    items.push({
      type: 'lift', lift: rx.lift, kind: 'variation', variation: true, title: v.name,
      detail: `${v.sets}×${v.reps}${v.kg ? ` @ ${v.kg}kg` : ''}`, kg: v.kg, reps: v.reps, rpe: 7,
      note: `약점 보완: ${v.why}`, reasons: [],
    });
  }
  return items;
}

/**
 * @param settings 앱 설정
 * @param weekIdx 시작일 기준 주차 (0부터)
 * @param stats run-analysis.runStats() 결과 (가민 기록 기반, 없으면 설정값 사용)
 * @param coach { state, runAcwr, hardRunOn(iso) } 코칭 엔진 컨텍스트 (없으면 고정 % 웨이브)
 */
export function buildWeek(settings, weekIdx = 0, stats = null, coach = null) {
  let wave = WAVE[weekIdx % 4];
  let phase = null;
  if (coach) {
    phase = phaseAt(weekIdx, coach.state.coach || {});
    const wi = Math.min(phase.wi, phase.runMul.length - 1);
    wave = {
      name: phase.forced ? '디로드 (피로 누적으로 자동 배치)' : `${phase.name} ${phase.wi + 1}주차`,
      runMul: phase.runMul[wi], quality: phase.quality[Math.min(phase.wi, phase.quality.length - 1)],
      deload: !!phase.deload, phase,
    };
  }
  const cycle = Math.floor(weekIdx / 4);
  const tmPct = (settings.tmPercent || 90) / 100;
  const inc = { squat: 5, bench: 2.5, deadlift: 5, ohp: 1.25 };
  const tm = {};
  for (const l of Object.keys(inc)) tm[l] = Number(settings[l + '1rm'] || 0) * tmPct + inc[l] * cycle;

  const fiveK = stats?.fiveKSec || settings.fiveK;
  const pc = stats?.paces || paces(fiveK); // 심박 기반 페이스(복귀기)가 있으면 우선
  const baseKm = stats?.baseKm || Number(settings.weeklyKm) || 20;
  let weeklyKm = Math.round(baseKm * wave.runMul * 2) / 2;

  const start = new Date(settings.startDate + 'T00:00:00');
  const wkIso = (k) => { const d = new Date(start); d.setDate(start.getDate() + weekIdx * 7 + k); return isoOf(d); };
  const sched = scheduleRange(settings, coach?.state || {}, wkIso(-1), wkIso(7), coach?.today);
  const days = DAY_NAMES.map((_, i) => {
    const date = new Date(start);
    date.setDate(start.getDate() + weekIdx * 7 + i);
    const name = DAY_NAMES[(date.getDay() + 6) % 7];
    const rotation = sched[isoOf(date)];
    const items = [];
    const extraAcc = [];
    if (coach) {
      const iso = isoOf(date);
      const prevDay = new Date(date);
      prevDay.setDate(date.getDate() - 1);
      // 직접 기록한 컨디션 우선, 없으면 가민 회복 지표(수면·레디니스·바디 배터리)로 자동 산출
      const checkin = coach.state.checkins?.[iso] || garminCheckin(coach.state.garmin?.data?.daily?.[iso]);
      const ctx = { state: coach.state, settings, phase, date: iso, checkin, hardRunYesterday: coach.hardRunOn?.(isoOf(prevDay)) };
      for (const lift of rotation.lifts) {
        const rx = prescribe(lift, ctx);
        items.push(...rxItems(rx));
        extraAcc.push(...rx.accessories);
      }
      for (const lift of rotation.secondary || []) {
        const rx = prescribe(lift, { ...ctx, secondary: true });
        if (rx) {
          items.push({ type: 'lift', lift, kind: 'variation', variation: true, title: rx.name === LIFT_KO[lift] ? `${rx.name} (볼륨 날)` : `${rx.name} (${LIFT_KO[lift]} 볼륨 날)`, detail: `${rx.sets}×${rx.reps}${rx.kg ? ` @ ${rx.kg}kg` : ''}`, kg: rx.kg, reps: rx.reps, rpe: 7, note: rx.cues.concat(rx.reasons).join(' / '), reasons: [] });
          extraAcc.push(...rx.accessories);
        }
      }
    } else {
      for (const lift of rotation.lifts) {
        const h = wave.heavy;
        const kg = roundTo((tm[lift] * h.pct) / 100, plateStep(settings));
        let detail = `${h.sets}세트 × ${h.reps}회 @ ${kg}kg (TM ${h.pct}%)`;
        if (wave.backoff) detail += ` + 백오프 1×${wave.backoff.reps} @ ${roundTo((tm[lift] * wave.backoff.pct) / 100, plateStep(settings))}kg`;
        items.push({
          type: 'lift', lift, kind: 'heavy',
          title: LIFT_KO[lift], detail, kg, sets: h.sets, reps: h.reps,
          note: wave.deload ? '디로드: 가볍게, 자세에 집중' : '탑세트 RPE 8 이하. 영상 촬영 후 자세 평가',
        });
      }
    }
    if (rotation.hyp.length || extraAcc.length) {
      const f = coach ? accessoryScale(phase, coach.state.checkins?.[isoOf(date)] || garminCheckin(coach.state.garmin?.data?.daily?.[isoOf(date)]), coach.runAcwr) : (wave.deload ? 0.67 : 1);
      const list = rotation.hyp.map(([n, sets, r]) => `${n} ${Math.max(1, Math.round(sets * f))}×${r}`);
      const uniq = [...new Set(extraAcc)];
      items.push({
        type: 'hyp',
        title: rotation.key === 'C' ? '등 + 팔 근비대' : '보조 근비대',
        detail: [...uniq.map((a) => `★${a}`), ...list].join(' · '),
        note: `세트당 RIR 1-2${uniq.length ? ' · ★ 약점 보완 운동 우선' : ''}${f < 0.95 ? ` · 볼륨 ${Math.round(f * 100)}%` : ''}`,
      });
    }
    // 러닝은 실제 웨이트 로테이션(미루기·당기기 반영)에 맞춰 하체와 겹치지 않게 배치
    const near = (k) => runKeyOf(sched[wkIso(i + k)]);
    return { dayIdx: i, name, date, rotation, runKey: runKeyOf(rotation), prevKey: near(-1), nextKey: near(1), items };
  });

  // 러닝 횟수: 주간 거리에 따라 3~5회
  // 러닝 복귀(최근 8주 러닝 4회 미만, 기록이 전혀 없으면 앱이 알려줄 때만): 처음 2주는 고강도 없이 이지 위주, 주간 거리도 낮게 시작
  // 주 4회 이상 (거리 35km 이상이면 5회). 복귀 모드도 4회로 짧게 자주
  const comeback = stats ? (stats.count ?? 0) < 4 : !!coach?.noRecentRuns;
  if (comeback) weeklyKm = Math.min(weeklyKm, 14);
  const n = weeklyKm < 35 ? 4 : 5;
  // 롱 런이 먼저 날을 고름 (하체 전날 금지라 둘 곳이 가장 적음), 그다음 품질 런
  const kinds = comeback ? ['long', 'easy', 'easy', 'easy'] : ['long', 'quality', ...Array(n - 2).fill('easy')];
  const placed = placeRuns(days, kinds);
  const totalW = placed.reduce((a, p) => a + RUN_WEIGHT[p.kind], 0);
  const kmOf = {};
  placed.forEach((p) => { kmOf[p.i] = Math.max(3, Math.round(((weeklyKm * RUN_WEIGHT[p.kind]) / totalW) * 2) / 2); });
  // 롱 런은 최근 최장 거리 + 2km 이내로 제한하고 남는 거리는 이지 런에 분배
  const longP = placed.find((p) => p.kind === 'long');
  if (longP && stats?.longest) {
    const cap = Math.max(6, Math.round((stats.longest + 2) * 2) / 2);
    if (kmOf[longP.i] > cap) {
      const extra = kmOf[longP.i] - cap;
      kmOf[longP.i] = cap;
      const easies = placed.filter((p) => p.kind === 'easy');
      easies.forEach((p) => { kmOf[p.i] = Math.round((kmOf[p.i] + extra / easies.length) * 2) / 2; });
    }
  }
  placed.forEach((p) => {
    const run = buildRun(p.kind, kmOf[p.i], wave, pc);
    // 4일 로테이션상 피할 수 없을 때: 하체 전날 롱 런은 빌드업 없이 완전 이지
    if (p.kind === 'quality' && LEG(days[p.i].runKey)) Object.assign(run, { title: `${run.title} (저녁)`, detail: `${run.detail} · 웨이트 먼저, 6시간 이상 지나 저녁에 (힘든 날을 하루에 몰아 다음 날 회복)`, evening: true });
    if (p.was === 'long') run.detail += ' (이번 주는 롱 런 둘 날이 모두 하체 날·하체 전날이라 이지로 대체)';
    if (p.was === 'quality') Object.assign(run, { title: '이지 + 스트라이드', detail: `${kmOf[p.i]}km 이지 런 후 20초 스트라이드 4~6회 (이번 주는 템포·인터벌 둘 날이 하체 전날뿐이라 다리 부담 적게)` });
    if (p.kind === 'long' && comeback) run.detail = `${kmOf[p.i]}km 이지 페이스 그대로 오래 (복귀기: 마지막 빌드업 없음)`;
    // 이지·롱: 목표 심박 범위 표시 (페이스보다 심박 우선, 복귀기엔 넘으면 걷기 섞기)
    if (p.kind !== 'quality') {
      const mx = Number(settings.hrMax) || 190;
      const rs = Number(settings.hrRest) || 60;
      run.detail += ` · 심박 ${Math.round(rs + 0.6 * (mx - rs))}~${Math.round(rs + 0.7 * (mx - rs))}${comeback ? ' (넘으면 30초~1분 걷고 다시)' : ''}`;
    }
    days[p.i].items.push({ type: 'run', ...run });
  });
  days.forEach((d) => { d.rest = d.items.length === 0; });

  return { weekIdx, wave, phase, cycle, tm, days, weeklyKm, comeback, fiveKSec: parseTime(fiveK), stats };
}

// 특정 날짜의 처방
export function sessionFor(settings, date, stats = null, coach = null) {
  const w = weekIndex(settings.startDate, date);
  const week = buildWeek(settings, w, stats, coach);
  const i = Math.min(6, Math.max(0, daysBetween(settings.startDate, date) - w * 7));
  return week.days[i];
}
