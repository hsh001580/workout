// 기록 탭 그래프용 데이터 계산 (화면과 분리해 테스트 가능)
import { logE1rm } from './coach.js';
import { parseTime } from './program.js';

export const LIFTS = ['squat', 'bench', 'deadlift', 'ohp'];

/** 종목별 추정 1RM 추이: 날짜별 그날 최고값 (변형·통증 세션 제외) */
export function e1rmTrend(formLogs) {
  const byDate = {};
  for (const l of formLogs) {
    if (!LIFTS.includes(l.lift) || l.variation || l.pain) continue;
    const e = logE1rm(l);
    if (!e) continue;
    byDate[l.date] = byDate[l.date] || {};
    byDate[l.date][l.lift] = Math.max(byDate[l.date][l.lift] || 0, e);
  }
  const dates = Object.keys(byDate).sort();
  const series = Object.fromEntries(LIFTS.map((k) => [k, dates.map((d) => (byDate[d][k] ? Math.round(byDate[d][k] * 10) / 10 : NaN))]));
  return { dates, series };
}

/** 처방 RPE vs 실제 RPE (한 종목) */
export function rpeTrend(formLogs, lift) {
  const rows = formLogs
    .filter((l) => l.lift === lift && !l.variation && Number(l.rpe) >= 5 && l.target?.rpe)
    .sort((a, b) => a.date.localeCompare(b.date));
  return { dates: rows.map((l) => l.date), target: rows.map((l) => Number(l.target.rpe)), actual: rows.map((l) => Number(l.rpe)) };
}

/** 유산소 효율: 이지·롱런의 심박 1회당 이동 거리 (m/박동). 같은 심박으로 더 멀리 = 효율 향상 */
export function aerobicTrend(runLogs) {
  const rows = runLogs
    .filter((r) => (r.type === 'easy' || r.type === 'long') && Number(r.avgHr) > 80 && Number(r.distanceKm) >= 2)
    .map((r) => {
      const sec = parseTime(r.duration);
      if (!(sec > 0)) return null;
      const mPerMin = (Number(r.distanceKm) * 1000) / (sec / 60);
      return { date: r.date, v: mPerMin / Number(r.avgHr), pace: sec / Number(r.distanceKm), hr: Number(r.avgHr) };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
  // 하루하루 편차(날씨·코스)가 커서 최근 5회 이동평균을 같이 표시
  const avg = rows.map((_, i) => {
    const w = rows.slice(Math.max(0, i - 4), i + 1);
    return w.reduce((a, x) => a + x.v, 0) / w.length;
  });
  return { dates: rows.map((r) => r.date), value: rows.map((r) => +r.v.toFixed(3)), avg: avg.map((v) => +v.toFixed(3)), rows };
}

const mondayOf = (iso) => {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 주간 부하: 웨이트 볼륨(무게×반복×세트, 톤)과 러닝 거리(km), 최근 n주 */
export function weeklyLoad(formLogs, runLogs, weeks = 12, today = new Date()) {
  const lift = {};
  const run = {};
  for (const l of formLogs) {
    const kg = Number(l.weight);
    const reps = Number(l.reps);
    if (!(kg > 0 && reps > 0)) continue;
    const sets = Number(l.sets) > 0 ? Number(l.sets) : 1;
    const w = mondayOf(l.date);
    lift[w] = (lift[w] || 0) + (kg * reps * sets) / 1000;
  }
  for (const r of runLogs) {
    const km = Number(r.distanceKm);
    if (!(km > 0)) continue;
    const w = mondayOf(r.date);
    run[w] = (run[w] || 0) + km;
  }
  const end = mondayOf(`${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`);
  const keys = [];
  const d = new Date(end + 'T00:00:00');
  for (let i = 0; i < weeks; i++) { keys.unshift(mondayOf(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)); d.setDate(d.getDate() - 7); }
  // 기록이 시작되기 전 빈 주는 잘라냄
  const first = keys.findIndex((k) => lift[k] || run[k]);
  const ks = first < 0 ? [] : keys.slice(first);
  return { weeks: ks, tonnes: ks.map((k) => +(lift[k] || 0).toFixed(2)), km: ks.map((k) => +(run[k] || 0).toFixed(1)) };
}
