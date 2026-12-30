// 12주 하이브리드 프로그램 (순수 함수, DOM 없음)
//  웨이트 4일 + OHP만 하는 짧은 날 2일 + 러닝 4회 + 휴식 1일. OHP 주 4회 (무거운 날은 3일차 하루만)
//  기반 3주 → 회복 → 강화 3주 → 회복 → 피크 2주 → 감량기 → 1RM 측정
//
// 일정 원칙: 84일의 순서는 고정. 쉬고 싶으면 아무 세션 앞에 휴식을 넣고, 그 뒤가 하루씩 밀림
//  → 휴식은 세션 사이를 벌리기만 하므로 롱 런이 스쿼트 전날로 가거나 하체 날이 붙는 일이 없음
// 시작 무게: 시작 직전에 하던 무게에서 이어감 (최근 기록을 상한 없이 반영, 1주차 본세트는 마지막 본세트보다 가볍지 않게)
// 무게 원칙: 기준 1RM은 프로그램 동안 고정 (바꿀 때는 사용자가 직접·제안 수락) → 주차 사이 무게가 저절로 흔들리지 않음
import { LIFT_KO, pctOf, liftE1rm, logE1rm, plateStep, readinessOf, garminCheckin, techniqueOf, painSwapOf, recentCount } from './coach.js';

export { LIFT_KO };
export const DAYS = 84;
export const LIFT_KEYS = ['squat', 'bench', 'deadlift', 'ohp'];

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

// ───────── 날짜 ─────────
export const isoOf = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
export const addDays = (iso, k) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + k); return isoOf(d); };
export const dayDiff = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
export const dowOf = (iso) => '일월화수목금토'[new Date(iso + 'T12:00:00').getDay()];

// ───────── 프로그램 상태 ─────────
// state.coach.prog = { start, rests: { n: 일수 }, base: { squat: kg… }, baseAt: { squat: 날짜 } } — 사용자가 바꾼 것만 저장
// (기본값을 저장하지 않아야 다른 기기를 열었을 때 이미 넣은 휴식을 덮어쓰지 않음)
// 기본: 2026-12-30은 휴식, 12-31부터 1일차
const DEFAULT = { start: '2026-12-30', rests: { 0: 1 } };
export function progOf(state) {
  const p = state.coach?.prog || {};
  const late = (state.settings?.startDate || '') > DEFAULT.start; // 그 뒤에 처음 설치한 경우
  const start = p.start || (late ? state.settings.startDate : DEFAULT.start);
  const rests = keepFullRest(state, start, p.rests || (p.start || late ? {} : DEFAULT.rests));
  const p2 = { start, rests, base: {}, auto: {}, baseAt: p.baseAt || {}, sb: {}, last: {} };
  for (const l of LIFT_KEYS) {
    // 시작일 전까지의 기록으로 추정한 1RM. 주당 상승 상한은 쓰지 않음(실제로 든 무게보다 낮게 시작하게 됨).
    // 최근 3주 기록이 없고 전체도 3세션보다 적으면 설정의 처방 보정(±kg)을 더함
    const last = lastTop(l, state.formLogs || [], start);
    const single = lastSingle(l, state.formLogs || [], start);
    const e = single ? { e1rm: single } : liftE1rm(l, hardLogs(l, state.formLogs || []), state.settings, start);
    const adj = !last && recentCount(l, state.formLogs || [], start) < 3 ? Number(state.settings[l + 'AdjKg']) || 0 : 0;
    const est = roundTo((e.uncapped ?? e.e1rm) + adj, 2.5);
    const own = Number(p.base?.[l]) > 0 ? Number(p.base[l]) : 0;
    p2.base[l] = own || est;
    if (!own) p2.auto[l] = true;
    // 표는 1주차 1RM 기준. 도중에 바꾼 값은 그 주의 1RM이므로 1주차 값으로 환산
    p2.sb[l] = p2.base[l] / (own && p2.baseAt[l] ? 1 + gainAt(weekOn(p2, p2.baseAt[l])) : 1);
    // 직접 낮춘 경우가 아니면 마지막 본세트 무게를 1주차 하한으로
    p2.last[l] = own && own < est ? null : last;
  }
  return p2;
}
/** 완전 휴식 날에 웨이트를 했으면(밀린 세션을 그날 한 경우) 그 휴식을 다음 날로 민 rests. 기록을 지우면 원래대로 돌아감 */
function keepFullRest(state, start, rests) {
  const p = { start, rests: { ...rests } };
  const did = liftedDates(state);
  for (let n = 6; n < 77; n += 7) while (did.has(dateOf(p, n))) p.rests = withRest(p, n, 1);
  return p.rests;
}
// 12주 동안 기대하는 1RM 상승: 주당 0.6% (10주차까지). 표의 비율은 1주차 1RM 기준이고 RPE는 이 상승을 반영해 계산
export const gainAt = (w) => 0.006 * (Math.min(10, Math.max(1, w)) - 1);
const weekOn = (p, iso) => { const x = iso <= p.start ? { n: 0 } : slotAt(p, iso); return x ? Math.floor(x.n / 7) + 1 : 12; };
/** w주차에 기대하는 1RM */
export const expected = (p, lift, w) => p.sb[lift] * (1 + gainAt(w));
// 일부러 가볍게 한 세트(RPE 7 미만)는 1RM 추정에서 제외 — 감량기 기록 때문에 다음 12주 무게가 내려가지 않게
const effRpe = (f) => Number(f.rpe) || Number(f.target?.rpe) || 0;
function hardLogs(lift, logs) {
  const hard = logs.filter((f) => f.lift === lift && !(effRpe(f) > 0 && effRpe(f) < 7));
  return hard.length ? hard : logs;
}
// 시작 전 3주 안에 직접 잰 1RM(1회, RPE 9 이상)이 있으면 그 값
function lastSingle(lift, logs, start) {
  const from = addDays(start, -21);
  const v = logs.filter((f) => f.lift === lift && f.date < start && f.date >= from && !f.pain && Number(f.reps) === 1 && Number(f.rpe) >= 9).map(logE1rm).filter(Boolean);
  return v.length ? Math.max(...v) : null;
}
/** 시작 전 3주 안의 마지막 세션에서 가장 무거웠던 세트 (통증·변형·RPE 9 초과 제외) */
function lastTop(lift, logs, start) {
  const from = addDays(start, -21);
  const ok = logs.filter((f) => f.lift === lift && f.date < start && f.date >= from && !f.pain && !f.variation && Number(f.weight) > 0 && Number(f.reps) > 0 && !(Number(f.rpe) > 9));
  const day = ok.map((f) => f.date).sort().at(-1);
  const top = ok.filter((f) => f.date === day).sort((a, b) => b.weight - a.weight)[0];
  return top ? { kg: Number(top.weight), reps: Number(top.reps) } : null;
}

const restsUpTo = (p, n) => Object.entries(p.rests).reduce((a, [k, v]) => a + (Number(k) <= n ? v : 0), 0);
/** n번째 세션(0~83)의 날짜 */
export const dateOf = (p, n) => addDays(p.start, n + restsUpTo(p, n));
/** 날짜 → { n } 또는 { n, rest: true }(n번째 세션 앞에 넣은 휴식). 프로그램 밖이면 null */
export function slotAt(p, iso) {
  for (let n = 0; n < DAYS; n++) {
    const d = dateOf(p, n);
    if (d === iso) return { n };
    if (iso < d) return iso >= addDays(d, -(p.rests[n] || 0)) ? { n, rest: true } : null;
  }
  return null;
}
/** n번째 세션 앞 휴식을 k일 더하거나 뺀 새 rests */
export function withRest(p, n, k) {
  const r = { ...p.rests };
  const v = Math.max(0, Math.min(60, (r[n] || 0) + k));
  if (v) r[n] = v; else delete r[n];
  return r;
}

/** 그날 웨이트를 했는지 (세트 기록·완료 체크) */
export const didLift = (state, iso) => liftedDates(state).has(iso);
const liftedDates = (state) => new Set([...(state.formLogs || []).map((f) => f.date), ...Object.keys(state.done || {}).filter((k) => state.done[k] && /-(lift|hyp)-/.test(k)).map((k) => k.slice(0, 10))]);
/** 마지막으로 웨이트를 한 날 (오늘까지) */
export function lastDone(state, today) {
  const ds = [...liftedDates(state)].filter((d) => d && d <= today);
  return ds.sort().at(-1) || '';
}
/** 기록 없이 지나간 세션: 마지막으로 한 날 뒤 첫 세션 n과, 오늘로 옮기려면 넣어야 할 휴식 일수. 없으면 null */
export function missedSince(state, today) {
  const p = progOf(state);
  if (!slotAt(p, today)) return null;
  const last = lastDone(state, today);
  for (let n = 0; n < DAYS; n++) {
    const d = dateOf(p, n);
    if (d >= today) return null;
    if (d > last && n % 7 !== 6 && lifts(n)) return { n, date: d, days: dayDiff(d, today) };
  }
  return null;
}
/** 놓친 세션이 오늘 오도록 휴식을 넣은 rests. 그사이 이미 지나간 휴식은 다시 나오지 않게 지움 */
export function shiftToToday(state, today) {
  const m = missedSince(state, today);
  const p = progOf(state);
  if (!m) return p.rests;
  const r = Object.fromEntries(Object.entries(p.rests).filter(([k]) => Number(k) <= m.n || addDays(dateOf(p, Number(k)), -1) >= today));
  return withRest({ rests: r }, m.n, m.days);
}
const lifts = (n) => (n < 77 ? n % 7 !== 6 : [77, 79, 82].includes(n));

// ───────── 처방 표: [세트, 반복, 기준 1RM 비율] · 1~11주 ─────────
const PRESS = [[3, 3, 0.86], [4, 3, 0.865], [4, 3, 0.875], [2, 3, 0.78], [3, 3, 0.89], [4, 2, 0.915], [4, 2, 0.935], [2, 2, 0.82], [3, 2, 0.945], [2, 2, 0.96], [2, 2, 0.87]];
const MAIN = {
  squat: [[3, 5, 0.8], [3, 5, 0.81], [3, 5, 0.825], [2, 4, 0.74], [3, 4, 0.85], [4, 3, 0.88], [3, 3, 0.9], [2, 3, 0.78], [3, 2, 0.93], [2, 2, 0.95], [2, 2, 0.85]],
  bench: PRESS,
  // OHP는 한 단위(2.5kg)가 1RM의 3%라 5주차에 3회로 올리면 RPE 9 → 2회부터 올림
  ohp: PRESS.map((x, i) => (i === 4 ? [4, 2, 0.905] : x)),
  deadlift: [[3, 3, 0.83], [3, 3, 0.85], [3, 3, 0.875], [2, 3, 0.75], [3, 3, 0.89], [3, 2, 0.905], [3, 2, 0.925], [2, 2, 0.78], [3, 2, 0.935], [2, 2, 0.95], [1, 2, 0.84]],
  pauseSquat: [[3, 5, 0.65], [3, 5, 0.67], [3, 5, 0.69], [2, 5, 0.58], [3, 4, 0.71], [3, 4, 0.73], [3, 4, 0.75], [2, 4, 0.6], [2, 3, 0.78], [2, 3, 0.8]],
  benchVol: [[3, 6, 0.73], [3, 6, 0.745], [3, 6, 0.76], [2, 6, 0.66], [3, 5, 0.78], [3, 5, 0.8], [3, 5, 0.815], [2, 5, 0.68], [3, 3, 0.85], [2, 3, 0.865]],
  ohpVol: [[3, 6, 0.75], [3, 6, 0.765], [3, 6, 0.78], [2, 4, 0.75], [3, 5, 0.8], [3, 5, 0.82], [3, 5, 0.835], [2, 4, 0.75], [3, 4, 0.86], [2, 4, 0.875], [2, 3, 0.77]],
};
// 본세트는 탑세트 1개(지금 무게에 익숙함 유지) + 백오프(반복 수 확보). [탑세트 대비 무게, 반복 가감]
// 벤치를 무거운 3회 세트로만 채우면 주당 반복이 거의 반으로 줄어서, 백오프는 반복을 2회 더 함
// 표의 세트 수 = 백오프 세트 수 (회복·감량 주는 하나 적게). 예: OHP 70×3 → 62.5×4×3세트
// 기반(1~4주)은 10%쯤 내려 반복을 쌓고, 강화부터 스쿼트·데드는 5%만 내려 80% 이상에서 하는 반복을 확보
const BACK = {
  squat: (w) => (w <= 3 ? [0.92, 1] : [w === 4 ? 0.9 : 0.95, 0]),
  deadlift: (w) => [w <= 4 ? 0.92 : 0.95, 0],
  bench: () => [0.9, 2],
  ohp: (w) => [0.9, w >= 5 && w <= 7 ? 2 : 1],
};
// 본세트 전 무거운 싱글 (주차: 비율). 강화 구간은 탑세트가 같은 역할이라 측정을 앞둔 주에만
const TOP1 = { 9: 0.98, 10: 1 };
const SINGLE = {
  squat: TOP1,
  bench: TOP1,
  deadlift: { 10: 1, 11: 0.94 },
  ohp: TOP1,
};
const LIFT_OF = { pauseSquat: 'squat', benchVol: 'bench', ohpVol: 'ohp' };
export const isLight = (w) => w === 4 || w === 8 || w === 11;
export const PHASES = [
  { from: 1, to: 3, name: '기반', text: '지금 하던 무게에서 이어서 세트를 늘리고 조금씩 올립니다.' },
  { from: 4, to: 4, name: '회복 주', text: '무게는 조금만 내리고 세트를 절반으로 줄입니다.' },
  { from: 5, to: 7, name: '강화', text: '반복을 줄이고 무게를 올립니다. 탑세트가 RPE 9를 넘으면 백오프를 5% 내립니다.' },
  { from: 8, to: 8, name: '회복 주', text: '무거운 구간에 들어가기 전에 피로를 뺍니다.' },
  { from: 9, to: 10, name: '피크', text: '보조 운동을 줄이고 90% 안팎에 익숙해집니다.' },
  { from: 11, to: 11, name: '감량기', text: '무거운 싱글만 남기고 전체 세트를 절반 정도로 줄입니다.' },
  { from: 12, to: 12, name: '측정', text: '가볍게 풀고 6일차에 1RM을 잽니다.' },
];
export const phaseOf = (w) => PHASES.find((x) => w >= x.from && w <= x.to);
/** 주차별 스쿼트 최고 강도 (주차 막대용) */
export const peakOf = (w) => (w === 12 ? 1.05 : Math.max(MAIN.squat[w - 1][2], SINGLE.squat[w] || 0, w === 11 ? 0.94 : 0));

/** 반복·비율 → RPE (0.5 단위, 5 이하는 5) */
export function rpeOf(reps, pct) {
  let best = 5;
  for (let r = 5; r <= 10; r += 0.5) if (Math.abs(pctOf(reps, r) - pct) < Math.abs(pctOf(reps, best) - pct)) best = r;
  return best;
}

// 무게 단위 반올림 때문에 생기는 역행 방지 (모든 표 공통, 회복·감량 주 제외):
//  어떤 주도 앞 주보다 가볍지 않고, 반복이 줄면 반드시 한 단위 이상 무겁게 (70×3 다음에 70×2가 나오지 않게)
// last: 시작 직전 본세트. 1주차 반복 수 이상으로 든 무게면 거기서부터 시작
function loadOf(key, w, base, step, min = 0, last = null) {
  const t = MAIN[key];
  const rnd = (p) => Math.max(20, min, roundTo(base * p, step));
  if (isLight(w)) return rnd(t[w - 1][2]);
  let kg = last && last.reps >= t[0][1] ? roundTo(last.kg, step) : 0;
  let reps = 0;
  for (let i = 1; i <= w; i++) {
    if (isLight(i)) continue;
    const [, r, p] = t[i - 1];
    kg = Math.max(rnd(p), kg + (reps && r < reps ? step : 0));
    reps = r;
  }
  return kg;
}
// 싱글은 그 주 본세트보다 무겁고, 앞 주 싱글보다 가볍지 않게
function singleOf(lift, w, base, step, min, last) {
  if (!SINGLE[lift][w]) return null;
  let kg = 0;
  for (let i = 1; i <= w; i++) {
    if (!SINGLE[lift][i] || (isLight(i) && i !== w)) continue;
    const v = Math.max(roundTo(base * SINGLE[lift][i], step), loadOf(lift, i, base, step, min, last) + step);
    kg = isLight(i) ? v : Math.max(kg, v);
  }
  return kg;
}

// ───────── 러닝: 시간 기준 ─────────
// 롱 런은 최근 30일 최장 러닝보다 10% 넘게 길어지지 않음. 지난 기록이 있으면 실제 기록, 앞으로는 계획대로 뛴다고 보고 계산
export function longRun(state, p, w, today) {
  const min = (r) => Math.floor(parseTime(r.duration) / 60);
  let planned = 0;
  for (let i = 1; i <= Math.min(w, 11); i++) {
    const from = dateOf(p, (i - 1) * 7);
    const lo = addDays(from, -30);
    const logged = Math.max(0, ...(state.runLogs || []).filter((r) => r.date >= lo && r.date < from && r.date <= today).map(min).filter(Number.isFinite));
    // 앞 주가 아직 안 끝났으면 계획값도 인정
    const mx = Math.min(90, Math.max(logged, from > today ? planned : 0, 10));
    const L = i === 4 || i === 8 ? Math.round(mx * 0.7) : i === 11 ? Math.round(mx * 0.6) : i === 1 ? mx : Math.min(90, Math.max(mx, Math.floor(mx * 1.1)));
    if (i === w) return { min: L, max: Math.max(mx, L) };
    planned = Math.max(planned, L);
  }
  return { min: 10, max: 10 };
}

function runItem(kind, w, L, ctx) {
  const easy = Math.max(8, Math.round(L.min * 0.7));
  const mx = Number(ctx.settings.hrMax) || 190;
  const rs = Number(ctx.settings.hrRest) || 60;
  const hr = `심박 ${Math.round(rs + 0.6 * (mx - rs))}~${Math.round(rs + 0.7 * (mx - rs))}`;
  const pc = ctx.stats?.paces || paces(ctx.stats?.fiveKSec || ctx.settings.fiveK);
  const pr = (r) => `${fmtPace(r[0])}~${fmtPace(r[1])}/km`;
  const calm = '말할 수 있는 강도. 숨이 차면 1분 걷고 다시';
  if (kind === 'long') return { type: 'run', runType: 'long', title: '롱 런', min: L.min, head: `${L.min}분`, detail: `${calm}. 앞뒤로 10분씩 걷기`, pace: `${hr} · ${pr(pc.long)}` };
  if (kind === 'easy') return { type: 'run', runType: 'easy', title: '이지 런', min: easy, head: `${easy}분`, detail: calm, pace: `${hr} · ${pr(pc.easy)}` };
  if (w <= 3 || isLight(w)) return { type: 'run', runType: 'easy', title: '이지 런 + 짧은 질주', min: easy, head: `${easy}분`, detail: `안에 20초 가볍게 빨리 × ${isLight(w) ? 4 : w + 3}, 사이는 완전히 회복`, pace: `${hr} · ${pr(pc.easy)}` };
  const total = `준비·정리 조깅까지 뛰는 시간 ${L.max}분 이내`;
  if (w <= 7) {
    const m = Math.max(2, Math.round((L.max * [0.4, 0.45, 0.5][w - 5]) / 3));
    return { type: 'run', runType: 'tempo', title: '역치 런', min: L.max, head: `${m}분 × 3`, detail: `사이 2분 걷기. 한두 마디만 말할 수 있는 강도. ${total}`, pace: `${fmtPace(pc.threshold)}/km` };
  }
  return { type: 'run', runType: 'interval', title: '인터벌', min: L.max, head: `2분 × ${Math.max(3, Math.round((L.max * 0.35) / 2))}`, detail: `사이 2분 걷기. RPE 8. ${total}`, pace: `${fmtPace(pc.interval)}/km` };
}

// ───────── 하루 처방 ─────────
const TITLES = ['스쿼트', '벤치프레스', 'OHP 무겁게', '데드리프트', '벤치 볼륨 + 등·팔', 'OHP 볼륨 + 롱 런', '완전 휴식'];
const TEST_TITLES = ['가볍게 풀기', '회복 러닝', '벤치 + OHP 가볍게', '휴식', '휴식', '1RM 측정', '휴식'];
export const titleOf = (n) => (n >= 77 ? TEST_TITLES : TITLES)[n % 7];
const ACC = {
  0: [['루마니안 데드리프트', 3, '6~8'], ['레그 컬', 3, '10~12'], ['카프 레이즈', 3, '10~15'], ['팔로프 프레스', 2, '12']],
  1: [['중량 풀업 / 랫풀다운', 4, '6~8'], ['케이블 로우', 3, '8~10'], ['사이드 레터럴 레이즈', 2, '12~20']],
  3: [['불가리안 스플릿 스쿼트', 3, '8~10'], ['행잉 레그 레이즈', 3, '8~15']],
  4: [['가슴 받친 로우', 4, '8~10'], ['바벨 컬', 3, '8~12'], ['오버헤드 트라이셉스', 2, '10~12'], ['페이스 풀', 2, '15~20']],
};
export const attempts = (base, step = 2.5) => [0.91, 0.97, 1.02].map((p) => roundTo(base * p, step));

/** n번째 세션의 처방 */
export function planDay(state, n, { stats = null, today = isoOf(new Date()) } = {}) {
  const p = progOf(state);
  const w = Math.floor(n / 7) + 1;
  const k = n % 7;
  const date = dateOf(p, n);
  const { settings } = state;
  const step = plateStep(settings);
  const items = [];
  // 컨디션은 그날 것만 반영
  const checkin = state.checkins?.[date] || garminCheckin(state.garmin?.data?.daily?.[date]);
  const ready = readinessOf(checkin);
  const low = ready == null || isLight(w) ? 0 : ready <= 2 ? 2 : ready < 3 ? 1 : 0;
  const lift = (key, kind, title, spec) => {
    const l = LIFT_OF[key] || key;
    const min = l === 'ohp' ? Number(settings.ohpMinKg) || 0 : 0;
    const base = p.sb[l];
    const now = expected(p, l, w);
    const last = kind === 'heavy' ? p.last[l] : null;
    let [sets, reps] = spec || MAIN[key][w - 1];
    let kg = spec ? Math.max(20, min, roundTo(base * spec[2], step)) : loadOf(key, w, base, step, min, last);
    let single = kind === 'heavy' && !spec ? singleOf(l, w, base, step, min, last) : null;
    if (l === 'squat' && w === 11) single = null;
    const notes = [];
    let name = title || LIFT_KO[l];
    if (low) {
      sets = Math.max(1, sets - 1);
      if (low === 2) { kg = Math.max(20, min, roundTo(kg * 0.95, step)); single = null; }
      notes.push(`오늘 컨디션 ${ready.toFixed(1)}/5 → ${low === 2 ? '무게 5%↓, ' : ''}1세트↓`);
    }
    const swap = painSwapOf(l, state.formLogs || [], checkin, date);
    if (swap) { name = swap.name; kg = Math.max(20, roundTo(kg * 0.8, step)); single = null; notes.push(`${swap.why} → 대체 운동, 무게 20%↓`); }
    const it = { type: 'lift', lift: l, kind, title: name, sets, reps, kg, rpe: rpeOf(reps, kg / now), pct: kg / base, single: single ? { kg: single, rpe: rpeOf(1, single / now) } : null, notes, cues: [] };
    if (kind === 'heavy' && !spec && BACK[l]) {
      const [drop, plus] = BACK[l](w);
      const n1 = isLight(w) ? sets - 1 : sets;
      it.sets = 1;
      if (n1 > 0) it.back = { sets: n1, reps: reps + plus, kg: Math.min(kg, Math.max(20, min, roundTo(kg * drop, step))) };
    }
    if (key === 'pauseSquat' || key === 'benchVol' || swap) it.variation = true;
    if (kind === 'heavy') {
      const t = techniqueOf(l, state.formLogs || [], date);
      if (t) { it.cues = [t.cue]; it.extra = t.acc; }
      if (w === 3) notes.push('마지막 세트는 RPE 9까지 반복');
    }
    items.push(it);
    return it;
  };
  const acc = () => {
    const f = (s) => (w === 4 || w === 8 ? Math.ceil(s / 2) : w === 11 ? 1 : w >= 9 ? Math.max(1, s - 1) : s);
    const list = ACC[k].map(([name, s, r]) => ({ name, sets: f(s), reps: r }));
    // 지난 세트에서 잡힌 자세 결함용 보조 1개만 (전체 양을 늘리지 않게)
    const x = items.find((i) => i.extra?.length)?.extra[0];
    items.push({ type: 'hyp', title: '보조 운동', list, extra: x || null });
  };
  const light = () => lift('ohp', 'light', 'OHP 가볍고 빠르게', [isLight(w) ? 1 : 2, 3, 0.75]);

  if (w === 12) {
    if (k === 0) { lift('squat', 'light', '', [2, 2, 0.72]); lift('bench', 'light', '', [2, 2, 0.75]); lift('deadlift', 'light', '', [1, 2, 0.65]); }
    if (k === 1) items.push({ type: 'run', runType: 'easy', title: '이지 런', min: 15, head: '15분', detail: '또는 걷기 30분', pace: '' });
    if (k === 2) { lift('bench', 'light', '', [3, 1, 0.75]); lift('ohp', 'light', '', [2, 2, 0.75]); }
    if (k === 5) {
      for (const l of ['squat', 'bench', 'deadlift']) {
        const a = attempts(expected(p, l, 12), step);
        items.push({ type: 'lift', lift: l, kind: 'heavy', test: true, title: `${LIFT_KO[l]} 측정`, attempts: a, kg: a[1], reps: 1, sets: 3, rpe: 9, single: null, notes: [], cues: [] });
      }
    }
  } else {
    const L = longRun(state, p, w, today);
    const ctx = { settings, stats };
    const run = (kind) => items.push(runItem(kind, w, L, ctx));
    if (k === 0) { lift('squat', 'heavy'); acc(); }
    if (k === 1) { lift('bench', 'heavy'); light(); acc(); run('quality'); }
    if (k === 2) { lift('ohp', 'heavy'); run('easy'); }
    if (k === 3) {
      if (w === 11) lift('squat', 'light', '스쿼트 싱글 (데드 전에)', [1, 1, 0.94]);
      lift('deadlift', 'heavy');
      if (w < 11) lift('pauseSquat', 'volume', '멈춤 스쿼트 (하단 2초)');
      acc();
    }
    if (k === 4) {
      if (w < 11) lift('benchVol', 'volume', '벤치 볼륨 (가슴 1초 멈춤)');
      else { lift('bench', 'light', '벤치 싱글', [1, 1, 0.94]); lift('bench', 'light', '벤치 백오프', [2, 2, 0.85]); }
      light(); acc(); run('easy');
    }
    if (k === 5) { lift('ohpVol', 'volume', 'OHP 볼륨'); run('long'); }
  }
  return { n, week: w, dayNo: k + 1, date, name: dowOf(date), title: titleOf(n), items, rest: items.length === 0, phase: phaseOf(w) };
}

/** 특정 날짜의 처방. 프로그램 밖이면 items가 빈 날 (outside) */
export function sessionFor(state, iso, opts = {}) {
  const p = progOf(state);
  const s = slotAt(p, iso);
  if (!s) return { date: iso, name: dowOf(iso), title: iso < p.start ? '프로그램 시작 전' : '12주 완료', items: [], rest: true, outside: iso < p.start ? 'before' : 'after' };
  const w = Math.floor(s.n / 7) + 1;
  if (s.rest) return { n: s.n, week: w, date: iso, name: dowOf(iso), title: didLift(state, iso) ? '운동함 · 휴식은 다음 날로' : '휴식', items: [], rest: true, inserted: true, phase: phaseOf(w) };
  return planDay(state, s.n, opts);
}

/** 한 주 (직접 넣은 휴식 포함) */
export function weekPlan(state, w, opts = {}) {
  const p = progOf(state);
  const days = [];
  for (let n = (w - 1) * 7; n < w * 7; n++) {
    const d = dateOf(p, n);
    for (let i = p.rests[n] || 0; i > 0; i--) days.push(sessionFor(state, addDays(d, -i), opts));
    days.push(planDay(state, n, opts));
  }
  return { week: w, phase: phaseOf(w), days, from: days[0].date, to: days.at(-1).date, testDate: dateOf(p, 82), restDays: restsUpTo(p, DAYS), prog: p };
}

/** 기준 1RM 조정 제안: 프로그램 중 기록 2세션 이상의 추정 1RM이 기준과 2.5% 넘게 다르면 (한 번에 최대 5%) */
export function baseSuggestions(state, today) {
  const p = progOf(state);
  const out = [];
  for (const l of LIFT_KEYS) {
    const since = p.baseAt[l] || p.start;
    const by = {};
    for (const f of state.formLogs || []) {
      if (f.lift !== l || f.date < since || f.date > today || f.pain || f.variation || !(Number(f.rpe) >= 7)) continue;
      const e = logE1rm(f);
      if (e) by[f.date] = Math.max(by[f.date] || 0, e);
    }
    const v = Object.entries(by).sort(([a], [b]) => a.localeCompare(b)).slice(-3).map(([, e]) => e);
    if (v.length < 2) continue;
    const est = v.reduce((a, b) => a + b, 0) / v.length;
    const cur = expected(p, l, weekOn(p, today)); // 계획대로 늘었을 때의 1RM
    const r = est / cur;
    if (Math.abs(r - 1) < 0.025) continue;
    const from = roundTo(cur, 2.5);
    const to = roundTo(cur * Math.min(1.05, Math.max(0.95, r)), 2.5);
    if (to !== from) out.push({ lift: l, from, to, est: Math.round(est), n: v.length });
  }
  return out;
}
