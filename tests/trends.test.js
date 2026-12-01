import { test } from 'node:test';
import assert from 'node:assert/strict';
import { e1rmTrend, rpeTrend, aerobicTrend, weeklyLoad } from '../js/trends.js';

const fl = (o) => ({ id: Math.random().toString(36), issues: [], ...o });

test('추정 1RM 추이: 날짜별 종목 최고값, 변형·통증 제외', () => {
  const logs = [
    fl({ date: '2026-11-20', lift: 'deadlift', weight: 140, reps: 3, rpe: 8 }),
    fl({ date: '2026-11-20', lift: 'deadlift', weight: 150, reps: 2, rpe: 8 }),
    fl({ date: '2026-11-22', lift: 'squat', weight: 120, reps: 5, rpe: 8 }),
    fl({ date: '2026-11-23', lift: 'deadlift', weight: 200, reps: 3, rpe: 8, variation: true }),
    fl({ date: '2026-11-24', lift: 'deadlift', weight: 200, reps: 3, rpe: 8, pain: '허리' }),
  ];
  const t = e1rmTrend(logs);
  assert.deepEqual(t.dates, ['2026-11-20', '2026-11-22']);
  assert.ok(t.series.deadlift[0] > 160 && t.series.deadlift[0] < 175);
  assert.ok(Number.isNaN(t.series.deadlift[1]));
  assert.ok(t.series.squat[1] > 140);
});

test('처방 vs 실제 RPE', () => {
  const r = rpeTrend([fl({ date: '2026-11-21', lift: 'bench', rpe: 9, target: { rpe: 8 } }), fl({ date: '2026-11-20', lift: 'bench', rpe: 8, target: { rpe: 8 } }), fl({ date: '2026-11-22', lift: 'bench', rpe: '', target: { rpe: 8 } })], 'bench');
  assert.deepEqual(r.actual, [8, 9]);
  assert.deepEqual(r.target, [8, 8]);
});

test('유산소 효율: 같은 심박에서 빨라지면 값 상승, 인터벌 제외', () => {
  const runs = [
    { date: '2026-11-01', type: 'easy', distanceKm: 8, duration: '48:00', avgHr: 145 },
    { date: '2026-11-08', type: 'easy', distanceKm: 8, duration: '45:00', avgHr: 145 },
    { date: '2026-11-09', type: 'interval', distanceKm: 6, duration: '30:00', avgHr: 170 },
  ];
  const a = aerobicTrend(runs);
  assert.equal(a.dates.length, 2);
  assert.ok(a.value[1] > a.value[0]);
});

test('주간 부하: 주별 톤수(무게×반복×세트)와 러닝 km', () => {
  const w = weeklyLoad(
    [fl({ date: '2026-11-24', lift: 'deadlift', weight: 140, reps: 3, sets: 4 }), fl({ date: '2026-11-27', lift: 'squat', weight: 100, reps: 5 })],
    [{ date: '2026-11-25', distanceKm: 10 }, { date: '2026-11-18', distanceKm: 5 }],
    4, new Date(2026, 10, 28),
  );
  assert.deepEqual(w.weeks, ['2026-11-16', '2026-11-23']);
  assert.deepEqual(w.km, [5, 10]);
  assert.deepEqual(w.tonnes, [0, 2.18]);
});
