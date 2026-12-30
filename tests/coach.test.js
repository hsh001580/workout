import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pctOf, e1rmOf, loadFor, liftE1rm, fatigueSignals, flagsOf, techniqueOf, painSwapOf, garminCheckin, garminFatigue, readinessOf } from '../js/coach.js';

const settings = { squat1rm: 140, bench1rm: 100, deadlift1rm: 180, ohp1rm: 60 };
const st = (over = {}) => ({ formLogs: [], runLogs: [], checkins: {}, coach: {}, ...over });
const log = (o) => ({ id: Math.random().toString(36), lift: 'squat', date: '2026-11-20', weight: 110, reps: 6, rpe: 8, score: 90, issues: [], ...o });

test('RPE 표: 100kg×5 @RPE8 → e1RM ≈123, 역산 일치', () => {
  assert.ok(Math.abs(pctOf(5, 8) - 0.811) < 1e-9);
  const e = e1rmOf(100, 5, 8);
  assert.ok(Math.abs(e - 123.3) < 0.1);
  assert.equal(loadFor(e, 5, 8), 100);
  assert.equal(pctOf(1, 10), 1);
});

test('수행 기록으로 e1RM 갱신', () => {
  const s = st({ formLogs: [log({ weight: 120, rpe: 7, target: { rpe: 8 } })] });
  const e = liftE1rm('squat', s.formLogs, settings, '2026-11-24').e1rm;
  assert.ok(e > 140, `e1rm ${e}`);
});

test('피로 신호 2개 이상이면 디로드 권장', () => {
  const s = st({ formLogs: [
    log({ date: '2026-11-20', rpe: 9.5, target: { rpe: 8 } }),
    log({ lift: 'bench', date: '2026-11-21', rpe: 9, target: { rpe: 8 }, pain: true }),
  ] });
  const f = fatigueSignals(s, '2026-11-24', 1.6);
  assert.ok(f.deload, JSON.stringify(f));
  assert.equal(fatigueSignals(st(), '2026-11-24').deload, false);
});

test('가민 지표 → 자동 컨디션 (수면 점수·레디니스)', () => {
  const good = garminCheckin({ sleepScore: 88, readiness: 80 });
  assert.deepEqual([good.sleep, good.energy, good.soreness, good.source], [5, 5, 3, 'garmin']);
  const bad = garminCheckin({ sleepScore: 45, readiness: 20 });
  assert.ok(readinessOf(bad) < 2.5);
  assert.equal(garminCheckin({ sleepHours: 7.5, bbHigh: 70 }).energy, 4); // 레디니스 없으면 바디 배터리
  assert.equal(garminCheckin({ steps: 100 }), null);
});

test('가민 피로 신호: HRV 불균형, 레디니스 저하, 안정시 심박 상승, 트레이닝 상태', () => {
  const daily = {};
  for (let i = 1; i <= 30; i++) daily[`2026-10-${String(i).padStart(2, '0')}`] = { restingHr: 50 };
  Object.assign(daily, {
    '2026-11-20': { hrvStatus: 'UNBALANCED', restingHr: 50 },
    '2026-11-21': { hrvStatus: 'LOW', readiness: 30, restingHr: 56 },
    '2026-11-22': { hrvStatus: 'BALANCED', readiness: 20, restingHr: 57 },
    '2026-11-23': { hrvStatus: 'LOW', readiness: 50, restingHr: 52 },
    '2026-11-24': { hrvStatus: 'UNBALANCED', readiness: 25, restingHr: 56 },
  });
  const sig = garminFatigue(daily, { trainingStatus: 'OVERREACHING_1' }, '2026-11-24');
  assert.equal(sig.length, 4, JSON.stringify(sig));
  // 가민 지표만 나쁘면 경고만, 디로드는 안 함 (실제 수행이 괜찮을 수 있음)
  const f = fatigueSignals(st({ garmin: { data: { daily, profile: {} } } }), '2026-11-24');
  assert.ok(f.score >= 3 && !f.deload, JSON.stringify(f));
  // 수행 저하(목표보다 RPE 1 이상 높음) 근거가 더해지면 디로드
  const over = [1, 2].map((i) => ({ id: 'x' + i, lift: 'squat', date: `2026-11-2${i}`, weight: 100, reps: 5, rpe: 9.5, target: { rpe: 8 }, issues: [] }));
  const f2 = fatigueSignals(st({ formLogs: over, garmin: { data: { daily, profile: {} } } }), '2026-11-24');
  assert.ok(f2.deload, JSON.stringify(f2));
  assert.equal(garminFatigue({}, {}, '2026-11-24').length, 0);
});

test('재훈련 모드: 이전 최고의 90%를 넘지 않고, 넘으면 일반 속도', () => {
  const s = { ...settings, minPlate: 2.5, squatBest: 180 };
  const near = [
    { lift: 'squat', date: '2026-11-10', weight: 130, reps: 3, rpe: 8, score: 90 },
    { lift: 'squat', date: '2026-11-18', weight: 150, reps: 3, rpe: 8, score: 90 },
  ];
  const r = liftE1rm('squat', near, s, '2026-11-23');
  assert.ok(r.e1rm <= 180 * 0.9 + 1e-9);
  const high = [1, 2, 3].map((i) => ({ lift: 'squat', date: `2026-11-1${i}`, weight: 155, reps: 3, rpe: 8, score: 90 }));
  const h = liftE1rm('squat', high, s, '2026-11-23');
  assert.equal(h.retrain, false);
});

test('주당 상승 상한: 처음 3세션 보정 후 벤치 추정 1RM이 주당 이전 최고의 1%를 넘지 않음', () => {
  const s = { ...settings, minPlate: 2.5, benchBest: 145 };
  const logs = [
    ['2026-10-01', 100], ['2026-10-05', 100], ['2026-10-09', 100], ['2026-10-13', 120], ['2026-10-17', 125],
  ].map(([date, w]) => ({ lift: 'bench', date, weight: w, reps: 3, rpe: 8, score: 90, target: { rpe: 8 } }));
  const r = liftE1rm('bench', logs, s, '2026-10-20');
  assert.ok(r.capped);
  const base = e1rmOf(100, 3, 8);
  assert.ok(r.e1rm <= base + (1.45 * 8) / 7 + 1e-3, `${r.e1rm}`);
  const early = liftE1rm('bench', logs.slice(0, 3), s, '2026-10-20');
  assert.ok(!early.capped);
});

test('자세 결함 → 큐·보조 운동, 규정 위반(히칭)을 먼저', () => {
  const issues = [{ text: '오른쪽 무릎이 안쪽으로 16° 모임: 발 삼각지지로' }];
  const v = techniqueOf('squat', [log({ issues })], '2026-12-30');
  assert.match(v.cue, /두 번째 발가락/);
  assert.ok(v.acc.some((a) => a.includes('힙 어브덕션')));
  const dl = [log({ lift: 'deadlift', issues: [{ text: '무릎 높이에서 바가 미드풋에서 멀어짐' }, { text: '당기는 중 하강·히칭 (실격)' }] })];
  assert.match(techniqueOf('deadlift', dl, '2026-12-30').cue, /락아웃까지 한 번에/);
  assert.equal(techniqueOf('squat', [], '2026-12-30'), null);
});

test('통증: 관련 부위면 대체 운동, 아니면 그대로', () => {
  assert.match(painSwapOf('squat', [], { pain: '무릎' }, '2026-11-24').name, /박스 스쿼트/);
  assert.equal(painSwapOf('bench', [], { pain: '무릎' }, '2026-11-24'), null);
  assert.ok(painSwapOf('squat', [log({ date: '2026-11-20', pain: true })], null, '2026-11-24'));
});
