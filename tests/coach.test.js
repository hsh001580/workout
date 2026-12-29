import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pctOf, e1rmOf, loadFor, phaseAt, prescribe, liftE1rm, fatigueSignals, flagsOf } from '../js/coach.js';
import { buildWeek, scheduleRange, swapSessions } from '../js/program.js';

const settings = { squat1rm: 140, bench1rm: 100, deadlift1rm: 180, ohp1rm: 60, weeklyKm: 20, fiveK: '25:00', startDate: '2026-11-23' };
const st = (over = {}) => ({ formLogs: [], runLogs: [], checkins: {}, coach: {}, ...over });
const P0 = phaseAt(0, {});
// 고강도(품질·롱) 런은 하체 날(스쿼트·데드) 당일 금지, 품질 런은 하체 전날도 금지
const HARD_RUN = /템포|인터벌|롱 런|힐|파틀렉|레이스/;
function assertRunsAvoidLegs(w) {
  const leg = (d) => d && d.items.some((i) => i.type === 'lift' && (i.lift === 'squat' || i.lift === 'deadlift'));
  w.days.forEach((d, i) => {
    const hard = d.items.filter((x) => x.type === 'run' && HARD_RUN.test(x.title));
    if (!hard.length) return;
    // 하체 날은 템포·인터벌 저녁(웨이트 6시간 뒤)만 허용, 롱 런은 금지
    assert.ok(!leg(d) || hard.every((x) => x.evening), `${d.name} 하체 날에 ${hard[0].title}`);
    // 롱 런은 하체 전날 금지, 단 웨이트 없는 휴식일은 허용
    const restDay = !d.items.some((x) => x.type === 'lift' || x.type === 'hyp');
    assert.ok(restDay || !leg(w.days[i + 1]) || hard.every((x) => x.title !== '롱 런'), `${d.name} 하체 전날 롱 런`);
    if (hard.some((x) => x.title !== '롱 런')) assert.ok(!leg(w.days[i + 1]), `${d.name} 하체 전날 ${hard[0].title}`);
  });
}

test('RPE 표: 100kg×5 @RPE8 → e1RM ≈123, 역산 일치', () => {
  assert.ok(Math.abs(pctOf(5, 8) - 0.811) < 1e-9);
  const e = e1rmOf(100, 5, 8);
  assert.ok(Math.abs(e - 123.3) < 0.1);
  assert.equal(loadFor(e, 5, 8), 100);
  assert.equal(pctOf(1, 10), 1);
});

test('블록 진행: 축적3 → 강화3 → 실현1 → 디로드1 → 새 블록, 강제 디로드 후 재시작', () => {
  const keys = Array.from({ length: 9 }, (_, w) => phaseAt(w, {}).key);
  assert.deepEqual(keys, ['acc', 'acc', 'acc', 'int', 'int', 'int', 'real', 'deload', 'acc']);
  const forced = { deloadWeeks: [4] };
  assert.equal(phaseAt(4, forced).key, 'deload');
  assert.ok(phaseAt(4, forced).forced);
  assert.equal(phaseAt(5, forced).key, 'acc');
  assert.equal(phaseAt(5, forced).wi, 0);
});

test('기록 없으면 설정 1RM 기준으로 처방', () => {
  const rx = prescribe('squat', { state: st(), settings, phase: P0, date: '2026-11-23' });
  assert.equal(rx.reps, 6);
  assert.equal(rx.rpe, 7);
  assert.equal(rx.kg, loadFor(140, 6, 7, 2.5)); // 기본 최소 원판 1.25kg → 2.5kg 단위
  assert.equal(rx.backoff.sets, 3);
});

const log = (o) => ({ id: Math.random().toString(36), lift: 'squat', date: '2026-11-20', weight: 110, reps: 6, rpe: 8, score: 90, issues: [], ...o });

test('지난 세션이 목표보다 힘들면 강도·볼륨↓', () => {
  const s = st({ formLogs: [log({ rpe: 9, target: { rpe: 8, reps: 6, kg: 110 } })] });
  const rx = prescribe('squat', { state: s, settings, phase: phaseAt(2, {}), date: '2026-11-24' });
  assert.equal(rx.rpe, 7.5);
  assert.equal(rx.backoff.sets, 3);
  assert.ok(rx.reasons.some((r) => r.includes('목표보다 힘들었음')));
});

test('쉬웠고 자세가 좋으면 백오프 1세트↑, 수행 기록으로 e1RM 갱신', () => {
  const s = st({ formLogs: [log({ weight: 120, rpe: 7, target: { rpe: 8 } })] });
  const rx = prescribe('squat', { state: s, settings, phase: phaseAt(2, {}), date: '2026-11-24' });
  assert.equal(rx.backoff.sets, 5);
  const e = liftE1rm('squat', s.formLogs, settings, '2026-11-24').e1rm;
  assert.ok(e > 140, `e1rm ${e}`);
});

test('자세 결함(무릎 밸거스) → 변형 운동·보조·큐 + 자세 점수 낮으면 RPE 상한', () => {
  const issues = [{ level: 'bad', text: '오른쪽 무릎이 안쪽으로 16° 모임: 발 삼각지지로', n: 3 }, { level: 'warn', text: '무릎이 발끝 방향보다 20° 안쪽을 향함' }];
  const s = st({ formLogs: [log({ score: 62, issues })] });
  const rx = prescribe('squat', { state: s, settings, phase: phaseAt(2, {}), date: '2026-11-24' });
  assert.ok(rx.rpe <= 7.5);
  assert.match(rx.variation.name, /템포 스쿼트/);
  assert.ok(rx.accessories.some((a) => a.includes('힙 어브덕션')));
  assert.ok(rx.cues.some((c) => c.includes('두 번째 발가락')));
});

test('스티킹 포인트 높이로 변형 선택 (벤치 상단 → 핀 프레스)', () => {
  assert.equal(flagsOf(['스티킹 포인트: 상승 64% 지점(가슴에서 조금 위)에서']).sticking, 64);
  const s = st({ formLogs: [log({ lift: 'bench', weight: 80, reps: 4, issues: [{ level: 'info', text: '스티킹 포인트: 상승 64% 지점에서 속도 0.15m/s로 급감' }] })] });
  const rx = prescribe('bench', { state: s, settings, phase: P0, date: '2026-11-24' });
  assert.match(rx.variation.name, /핀 프레스/);
});

test('통증 부위가 관련되면 대체 운동, 무게 20%↓', () => {
  const ctx = { state: st(), settings, phase: P0, date: '2026-11-24', checkin: { sleep: 4, energy: 4, soreness: 2, pain: '무릎' } };
  const rx = prescribe('squat', ctx);
  assert.match(rx.name, /박스 스쿼트/);
  assert.ok(rx.kg < loadFor(140, 6, 7));
  assert.ok(rx.rpe <= 7);
  assert.equal(prescribe('bench', ctx).name, '벤치프레스'); // 무릎 통증은 벤치와 무관
});

test('컨디션 낮으면 당일 강도·볼륨↓', () => {
  const rx = prescribe('squat', { state: st(), settings, phase: phaseAt(1, {}), date: '2026-11-24', checkin: { sleep: 1, energy: 2, soreness: 5 } });
  assert.equal(rx.rpe, 7); // 축적 2주차 RPE 8 → 1↓
  assert.ok(rx.reasons.some((r) => r.includes('컨디션 낮음')));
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

test('주간 프로그램(코칭): A일 스쿼트+OHP RPE 처방, C일 오버헤드프레스 2회차, 디로드 주 러닝 감소', () => {
  const coach = { state: st(), runAcwr: null, hardRunOn: () => false };
  const w = buildWeek(settings, 0, null, coach);
  const a = w.days[0];
  assert.equal(a.rotation.key, 'A');
  assert.ok(a.items.some((i) => i.lift === 'squat' && /RPE 7/.test(i.detail)));
  assert.ok(a.items.some((i) => i.lift === 'ohp'));
  const c = w.days[1];
  assert.equal(c.rotation.key, 'C');
  const ohp2 = c.items.find((i) => i.lift === 'ohp' && i.variation);
  assert.ok(ohp2 && /볼륨 날/.test(ohp2.title), JSON.stringify(c.items.map((i) => i.title)));
  assert.ok(!c.items.some((i) => i.lift === 'bench'), 'C일에 벤치 없음');
  const dl = buildWeek(settings, 7, null, coach);
  assert.ok(dl.weeklyKm < w.weeklyKm);
  assert.match(dl.wave.name, /디로드/);
});

import { garminCheckin, garminFatigue, readinessOf } from '../js/coach.js';

test('가민 지표 → 자동 컨디션 (수면 점수·레디니스)', () => {
  const good = garminCheckin({ sleepScore: 88, readiness: 80 });
  assert.deepEqual([good.sleep, good.energy, good.soreness, good.source], [5, 5, 3, 'garmin']);
  const bad = garminCheckin({ sleepScore: 45, readiness: 20 });
  assert.ok(readinessOf(bad) < 2.5);
  assert.equal(garminCheckin({ sleepHours: 7.5, bbHigh: 70 }).energy, 4); // 레디니스 없으면 바디 배터리
  assert.equal(garminCheckin({ steps: 100 }), null);
});

test('가민 자동 컨디션이 처방에 반영됨', () => {
  const s = st({ garmin: { data: { daily: { '2026-11-25': { sleepScore: 40, readiness: 15 } } } } });
  const w = buildWeek(settings, 0, null, { state: s, runAcwr: null, hardRunOn: () => false });
  const bench = w.days[2].items.find((i) => i.lift === 'bench' && !i.variation);
  assert.ok(bench.reasons.some((r) => r.includes('컨디션')), JSON.stringify(bench.reasons));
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

test('데드리프트는 전용 저반복 체계: 세트당 3회 이하, 총 반복이 스쿼트보다 적음', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  const state = { formLogs: [], coach: {} };
  for (let w = 0; w < 8; w++) {
    const phase = phaseAt(w, {});
    const ctx = { state, settings, phase, date: '2026-12-01' };
    const dl = prescribe('deadlift', ctx);
    const sq = prescribe('squat', ctx);
    assert.ok(dl.reps <= 3 && (dl.backoff?.reps ?? 0) <= 3 && (dl.backoff?.sets ?? 0) <= 4, `w${w} ${JSON.stringify([dl.reps, dl.backoff])}`);
    const tot = (r) => r.reps + (r.backoff?.sets || 0) * (r.backoff?.reps || 0);
    if (!phase.deload) assert.ok(tot(dl) < tot(sq), `w${w} dl ${tot(dl)} sq ${tot(sq)}`);
  }
});

test('오버헤드프레스는 탑세트를 더 무겁게 (같은 주차 스쿼트보다 1RM 대비 강도가 높거나 같음)', async () => {
  const { prescribe, phaseAt, pctOf } = await import('../js/coach.js');
  const state = { formLogs: [], coach: {} };
  for (const w of [0, 3, 5]) {
    const phase = phaseAt(w, {});
    const ctx = { state, settings, phase, date: '2026-12-01' };
    const o = prescribe('ohp', ctx);
    const q = prescribe('squat', ctx);
    assert.ok(pctOf(o.reps, o.rpe) >= pctOf(q.reps, q.rpe) && o.reps <= q.reps, `w${w} ohp ${o.reps}@${o.rpe} sq ${q.reps}@${q.rpe}`);
    assert.ok(o.kg / settings.ohp1rm >= q.kg / settings.squat1rm - 0.02, `w${w} ${o.kg} ${q.kg}`);
  }
});

test('1.25kg 원판이 없으면 모든 바벨 무게가 5kg 단위, 백오프는 탑세트보다 가벼움', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  const state = { formLogs: [], coach: {} };
  for (const minPlate of [2.5, 1.25]) {
    const unit = minPlate * 2;
    for (let w = 0; w < 8; w++) {
      const phase = phaseAt(w, {});
      for (const lift of ['squat', 'bench', 'deadlift', 'ohp']) {
        for (const secondary of [false, true]) {
          const r = prescribe(lift, { state, settings: { ...settings, minPlate }, phase, date: '2026-12-01', secondary });
          if (!r) continue;
          for (const kg of [r.kg, r.backoff?.kg, r.single?.kg, r.variation?.kg].filter((x) => x != null)) {
            assert.equal(Math.abs(kg / unit - Math.round(kg / unit)) < 1e-9, true, `${lift} w${w} ${kg}kg not multiple of ${unit}`);
          }
          if (r.backoff?.sets) assert.ok(r.backoff.kg < r.kg, `${lift} w${w} backoff ${r.backoff.kg} >= ${r.kg}`);
        }
      }
    }
  }
});

test('오버헤드프레스 최소 훈련 중량(60kg): 탑세트·백오프·싱글·2회차 모두 60kg 이상, 무거워진 만큼 반복 감소', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  const state = { formLogs: [], coach: {} };
  const s = { ...settings, ohp1rm: 66, ohpMinKg: 60, minPlate: 2.5 };
  for (let w = 0; w < 8; w++) {
    const phase = phaseAt(w, {});
    const r = prescribe('ohp', { state, settings: s, phase, date: '2026-12-01' });
    const r2 = prescribe('ohp', { state, settings: s, phase, date: '2026-12-01', secondary: true });
    for (const kg of [r.kg, r.backoff?.kg, r.single?.kg, r2.kg].filter((x) => x != null)) assert.ok(kg >= 60, `w${w} ${kg}`);
  }
  const acc = prescribe('ohp', { state, settings: s, phase: phaseAt(0, {}), date: '2026-12-01' });
  assert.ok(acc.kg >= 60 && acc.reasons.some((x) => /최소 훈련 중량 60kg/.test(x)), JSON.stringify([acc.kg, acc.reps, acc.reasons]));
  // 0이면 제한 없음
  const free = prescribe('ohp', { state, settings: { ...s, ohpMinKg: 0 }, phase: phaseAt(0, {}), date: '2026-12-01' });
  assert.ok(free.kg < 60);
});

test('오버헤드프레스 기준 무게(6회 60kg · 3회 70kg)를 따라 처방하고, 기록이 좋아지면 같이 오름', async () => {
  const { prescribe, phaseAt, anchorLoad } = await import('../js/coach.js');
  const an = { a6: 60, a3: 70 };
  assert.equal(Math.round(anchorLoad(an, 6, 8)), 60);
  assert.equal(Math.round(anchorLoad(an, 3, 8)), 70);
  const s = { ...settings, ohp1rm: 60, ohpMinKg: 60, ohpRef6: 60, ohpRef3: 70, minPlate: 2.5 };
  const rx = (logs, w) => prescribe('ohp', { state: { formLogs: logs, coach: {} }, settings: s, phase: phaseAt(w, {}), date: '2026-12-01' });
  const acc = rx([], 0); // 축적 1주차 스트렝스 날: 3회 = 기준 70kg
  assert.equal(acc.reps, 3);
  assert.equal(acc.kg, 70);
  assert.equal(acc.backoff.kg, 65);
  // 70kg 6회를 RPE 8로 3세션 연속 → 기준보다 강해짐 → 무게 상승
  const strong = ['2026-11-20', '2026-11-24', '2026-11-27'].map((date, i) => ({ id: 'o' + i, lift: 'ohp', date, weight: 70, reps: 6, rpe: 8, score: 90, issues: [] }));
  assert.ok(rx(strong, 0).kg > 70, `${rx(strong, 0).kg}`);
});

test('스쿼트 처방 보정 +10kg: 탑세트·백오프 모두 10kg 무겁게', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  const ctx = (s) => ({ state: { formLogs: [], coach: {} }, settings: s, phase: phaseAt(0, {}), date: '2026-12-12' });
  const a = prescribe('squat', ctx({ ...settings, minPlate: 2.5 }));
  const b = prescribe('squat', ctx({ ...settings, minPlate: 2.5, squatAdjKg: 10 }));
  assert.equal(b.kg - a.kg, 10);
  assert.equal(b.backoff.kg - a.backoff.kg, 10);
  assert.ok(b.reasons.some((r) => /보정 \+10kg/.test(r)));
});

test('오버헤드프레스 스트렝스 날은 볼륨 날보다 항상 무겁고, 볼륨 날은 5회', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  for (const extra of [{ ohpRef6: 60, ohpRef3: 70 }, { ohp1rm: 80 }, { ohp1rm: 100 }]) {
    const s = { ...settings, ohpMinKg: 60, minPlate: 2.5, ...extra };
    for (let w = 0; w < 8; w++) {
      const c = { state: { formLogs: [], coach: {} }, settings: s, phase: phaseAt(w, {}), date: '2026-12-15' };
      const str = prescribe('ohp', c);
      const vol = prescribe('ohp', { ...c, secondary: true });
      const lightest = Math.min(str.kg, str.backoff?.sets ? str.backoff.kg : Infinity);
      assert.ok(str.kg > vol.kg, `w${w} ${JSON.stringify(extra)} top ${str.kg} vol ${vol.kg}`);
      if (!c.phase.deload) assert.ok(lightest > vol.kg, `w${w} ${JSON.stringify(extra)} lightest ${lightest} vol ${vol.kg}`);
      assert.equal(vol.reps, 5);
      assert.ok(vol.kg >= 60);
    }
  }
});

test('벤치는 스트렝스만: 세트당 3회 이하, 고반복 백오프 없음', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  for (let w = 0; w < 8; w++) {
    const r = prescribe('bench', { state: { formLogs: [], coach: {} }, settings: { ...settings, minPlate: 2.5 }, phase: phaseAt(w, {}), date: '2026-12-15' });
    assert.ok(r.reps <= 3 && (r.backoff?.reps ?? 0) <= 3 && (r.backoff?.sets ?? 0) <= 3, `w${w} ${r.reps} ${JSON.stringify(r.backoff)}`);
  }
});

test('재훈련 모드: 이전 최고 90% 미만이면 최근 2세션 중 좋은 값 반영 + 목표 이하·자세 좋으면 한 단위 추가', () => {
  const s = { ...settings, minPlate: 2.5, squatBest: 180 };
  const logs = [
    { lift: 'squat', date: '2026-11-10', weight: 120, reps: 3, rpe: 8, score: 90, target: { rpe: 8 } },
    { lift: 'squat', date: '2026-11-14', weight: 115, reps: 3, rpe: 8, score: 90, target: { rpe: 8 } },
    { lift: 'squat', date: '2026-11-18', weight: 125, reps: 3, rpe: 7.5, score: 90, target: { rpe: 8 } },
  ];
  const normal = liftE1rm('squat', logs, { ...s, retrain: 'off' }, '2026-11-23');
  const fast = liftE1rm('squat', logs, s, '2026-11-23');
  assert.ok(fast.retrain);
  assert.ok(fast.e1rm > normal.e1rm, `${fast.e1rm} > ${normal.e1rm}`);
  assert.ok(Math.abs((fast.uncapped ?? fast.e1rm) - e1rmOf(125, 3, 7.5)) < 1e-9);
  const ctx = (set, extra = {}) => ({ state: st({ formLogs: logs }), settings: set, phase: P0, date: '2026-11-23', ...extra });
  const off = prescribe('squat', ctx({ ...s, retrain: 'off' }));
  const on = prescribe('squat', ctx(s));
  assert.ok(on.kg >= off.kg + 5, `${on.kg} vs ${off.kg}`);
  assert.ok(on.reasons.some((r) => r.includes('재훈련 모드') && r.includes('+5kg')));
  assert.ok(on.backoff.kg < on.kg);
});

test('재훈련 모드: 지난 세션이 힘들었거나 자세가 흔들렸으면 추가 증량 보류', () => {
  const s = { ...settings, minPlate: 2.5, squatBest: 180 };
  const base = [{ lift: 'squat', date: '2026-11-14', weight: 120, reps: 3, rpe: 8, score: 90, target: { rpe: 8 } }];
  const mk = (last) => prescribe('squat', { state: st({ formLogs: [...base, last] }), settings: s, phase: P0, date: '2026-11-23' });
  const hard = mk({ lift: 'squat', date: '2026-11-18', weight: 125, reps: 3, rpe: 9.5, score: 90, target: { rpe: 8 } });
  assert.ok(hard.reasons.some((r) => r.includes('추가 증량 보류')));
  assert.ok(!hard.reasons.some((r) => r.includes('+5kg')));
  const ugly = mk({ lift: 'squat', date: '2026-11-18', weight: 125, reps: 3, rpe: 8, score: 60, target: { rpe: 8 } });
  assert.ok(ugly.reasons.some((r) => r.includes('자세가 흔들림')));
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
  const rx = prescribe('squat', { state: st({ formLogs: high }), settings: s, phase: P0, date: '2026-11-23' });
  assert.ok(!rx.reasons.some((x) => x.includes('재훈련')));
});

test('주당 상승 상한: 처음 3세션 보정 후 벤치 추정 1RM이 주당 이전 최고의 1%를 넘지 않음, 추가 +5kg 없음', () => {
  const s = { ...settings, minPlate: 2.5, benchBest: 145 };
  const logs = [
    ['2026-10-01', 100], ['2026-10-05', 100], ['2026-10-09', 100], ['2026-10-13', 120], ['2026-10-17', 125],
  ].map(([date, w]) => ({ lift: 'bench', date, weight: w, reps: 3, rpe: 8, score: 90, target: { rpe: 8 } }));
  const r = liftE1rm('bench', logs, s, '2026-10-20');
  assert.ok(r.capped);
  const base = e1rmOf(100, 3, 8);
  assert.ok(r.e1rm <= base + (1.45 * 8) / 7 + 1e-3, `${r.e1rm}`);
  const rx = prescribe('bench', { state: st({ formLogs: logs }), settings: s, phase: P0, date: '2026-10-20' });
  assert.ok(!rx.reasons.some((x) => x.includes('+5kg')));
  assert.ok(rx.reasons.some((x) => x.includes('재훈련 목표')));
  const early = liftE1rm('bench', logs.slice(0, 3), s, '2026-10-20');
  assert.ok(!early.capped);
});

test('처방 보정(+10kg)은 기록 3세션 이상이면 해제', () => {
  const s = { ...settings, minPlate: 2.5, squatAdjKg: 10 };
  const logs = ['2026-11-10', '2026-11-14', '2026-11-18'].map((date) => ({ lift: 'squat', date, weight: 120, reps: 5, rpe: 8, score: 90, target: { rpe: 8 } }));
  const two = prescribe('squat', { state: st({ formLogs: logs.slice(0, 2) }), settings: s, phase: P0, date: '2026-11-23' });
  const three = prescribe('squat', { state: st({ formLogs: logs }), settings: s, phase: P0, date: '2026-11-23' });
  assert.ok(two.reasons.some((x) => x.includes('설정 보정 +10kg 적용')));
  assert.ok(three.reasons.some((x) => x.includes('보정 +10kg 해제')));
});

test('러닝 복귀: 최근 러닝 기록이 거의 없으면 주 4회, 고강도 없이 이지·롱, 주 14km 이하', () => {
  const coach = { state: st(), runAcwr: null, hardRunOn: () => false, noRecentRuns: true };
  const w = buildWeek({ ...settings, weeklyKm: 30 }, 0, null, coach);
  assert.ok(w.comeback);
  const runs = w.days.flatMap((d) => d.items.filter((i) => i.type === 'run'));
  assert.equal(runs.length, 4);
  assert.ok(runs.every((r) => r.runType === 'easy' || r.runType === 'long'), runs.map((r) => r.title).join(','));
  assert.ok(w.weeklyKm <= 14);
  const normal = buildWeek({ ...settings, weeklyKm: 30 }, 0, { baseKm: 30, count: 8, longest: 12 }, { ...coach, noRecentRuns: false });
  assert.ok(!normal.comeback);
  assert.ok(normal.days.some((d) => d.items.some((i) => i.type === 'run' && i.runType !== 'easy' && i.runType !== 'long')));
  assertRunsAvoidLegs(normal);
});

// ───── 일정: 기록 기준 (지난 날 = 실제로 한 것, 오늘부터 = 마지막 세션 다음 순서) ─────
const S14 = { ...settings, startDate: '2026-12-14' }; // 월
const flog = (date, lift, variation = false) => ({ id: date + lift, date, lift, variation, weight: 100, reps: 5, rpe: 8, score: 80, issues: [] });
const keysOf = (state, today, from = '2026-12-21', to = '2026-12-27') => Object.values(scheduleRange(S14, state, from, to, today)).map((r) => r.key).join('');

test('일정: 기록이 없으면 달력 순서 (B 휴식 A C)', () => {
  assert.equal(keysOf(st(), '2026-12-21'), 'DACBDAC');
});

test('일정: 운동 차례에 기록이 없으면 그 세션이 다음 날로 넘어옴 (어제 못 한 것 = 오늘)', () => {
  const state = st({ formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-22', 'ohp')] });
  // 월 A ✓, 화 C ✓, 수 B 기록 없음 → 목(오늘) B, 금 휴식
  assert.equal(keysOf(state, '2026-12-24'), 'ACSBDAC');
  const sch = scheduleRange(S14, state, '2026-12-23', '2026-12-23', '2026-12-24');
  assert.equal(sch['2026-12-23'].due, 'B');
});

test('일정: 사용자 사례 — 그제 운동을 오늘 날짜로 기록 → 그제로 옮기면 어제 세션이 오늘로', () => {
  const wrong = st({ formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-24', 'ohp')] });
  assert.equal(keysOf(wrong, '2026-12-24'), 'ASSCBDA'); // 오늘 기록이 C로 잡힘
  const fixed = st({ formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-22', 'ohp')] });
  assert.equal(keysOf(fixed, '2026-12-24').slice(3), 'BDAC'); // 오늘 B (어제 못 한 것)
});

test('일정: 휴식 차례에 기록 없음 = 쉰 것, 휴식일에 운동하면 그 휴식은 건너뜀', () => {
  const rested = st({ formLogs: [flog('2026-12-19', 'squat'), flog('2026-12-20', 'ohp', true), flog('2026-12-21', 'bench')] });
  assert.equal(keysOf(rested, '2026-12-23'), 'BDACBDA');
  const noRest = st({ formLogs: [flog('2026-12-21', 'bench'), flog('2026-12-22', 'squat')] });
  assert.equal(keysOf(noRest, '2026-12-23'), 'BACBDAC');
});

test('일정: 완료 체크·"그날 했음"(history)이 자세 기록보다 우선, "안 했음"(-)은 기록 없음과 같음', () => {
  const state = st({ formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-22', 'ohp')], coach: { history: { '2026-12-23': 'B' } } });
  assert.equal(keysOf(state, '2026-12-24'), 'ACBDACB');
  const done = st({ formLogs: [flog('2026-12-21', 'squat')], done: { '2026-12-22-lift-deadlift': true } });
  assert.equal(keysOf(done, '2026-12-23').slice(0, 3), 'ABD');
  const no = st({ formLogs: [flog('2026-12-21', 'squat')], coach: { history: { '2026-12-22': '-' } } });
  assert.equal(keysOf(no, '2026-12-23').slice(0, 3), 'ASC');
});

test('일정: 오늘 다른 세션 → 다음 날부터 그 세션의 다음 순서, 쉬기 → 세션 하루 밀림', () => {
  const base = { formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-22', 'ohp')] };
  // 오늘(수) B 차례인데 A를 함 → 목 C, 금 B, 토 휴식
  assert.equal(keysOf(st({ ...base, coach: { plan: { '2026-12-23': 'A' } } }), '2026-12-23'), 'ACACBDA');
  // 오늘 쉬기 → B가 내일로
  assert.equal(keysOf(st({ ...base, coach: { plan: { '2026-12-23': 'R' } } }), '2026-12-23'), 'ACRBDAC');
  // 지난 날의 plan은 무시 (기록이 기준)
  assert.equal(keysOf(st({ ...base, coach: { plan: { '2026-12-23': 'A' } } }), '2026-12-24'), 'ACSBDAC');
});

test('일정: 주간 드래그 맞바꾸기는 두 날만 바뀌고 이후 순서 유지, 다시 바꾸면 덮어쓰기 제거, 러닝 재배치', () => {
  const state = st({ formLogs: [flog('2026-12-21', 'squat')] });
  assert.equal(keysOf(state, '2026-12-22'), 'ACBDACB');
  const plan = swapSessions(S14, state, '2026-12-23', '2026-12-25', '2026-12-22'); // 수 B ↔ 금 A
  const s2 = st({ ...state, coach: { plan } });
  assert.equal(keysOf(s2, '2026-12-22'), 'ACADBCB');
  const w = buildWeek(S14, 1, { baseKm: 20, count: 8, longest: 10 }, { state: s2, today: '2026-12-22', runAcwr: null, hardRunOn: () => false });
  assert.ok(w.days[2].items.some((i) => i.lift === 'squat'));
  assert.ok(w.days[2].rotation.moved);
  assertRunsAvoidLegs(w);
  assert.deepEqual(swapSessions(S14, s2, '2026-12-23', '2026-12-25', '2026-12-22'), {});
  // 휴식일과 맞바꾸기
  const p3 = swapSessions(S14, state, '2026-12-24', '2026-12-25', '2026-12-22'); // 목 D ↔ 금 A
  assert.equal(keysOf(st({ ...state, coach: { plan: p3 } }), '2026-12-22'), 'ACBADCB');
});

test('일정: 못 한 날은 웨이트 없이 러닝만, 러닝은 실제 하체 일정 기준으로 하체 날·전날 고강도 없음', () => {
  for (let k = 0; k < 6; k++) {
    const logs = [flog('2026-12-14', 'squat'), flog('2026-12-15', 'ohp', true)];
    if (k % 2) logs.push(flog('2026-12-16', 'bench'));
    const today = `2026-12-${17 + k}`;
    const w = buildWeek(S14, 1, { baseKm: 25, count: 8, longest: 10 }, { state: st({ formLogs: logs }), today, runAcwr: null, hardRunOn: () => false });
    w.days.filter((d) => d.rotation.key === 'S').forEach((d) => assert.ok(!d.items.some((i) => i.type === 'lift')));
    assertRunsAvoidLegs(w);
  }
});


test('일정: OHP만 기록한 날은 변형 체크 없어도 C, 스쿼트도 있으면 A', () => {
  const c = st({ formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-22', 'bench'), flog('2026-12-23', 'ohp')] });
  assert.equal(keysOf(c, '2026-12-23'), 'ABCBDAC');
  const a = st({ formLogs: [flog('2026-12-21', 'ohp'), flog('2026-12-21', 'squat')] });
  assert.equal(keysOf(a, '2026-12-21').slice(0, 2), 'AC');
});

test('일정: 같은 세션을 이틀 연속 하면 그 다음 순서부터 다시 (다음 주기 세션을 당겨오지 않음)', () => {
  const s = st({ formLogs: [flog('2026-12-21', 'squat'), flog('2026-12-22', 'bench'), flog('2026-12-23', 'bench')] });
  assert.equal(keysOf(s, '2026-12-23'), 'ABBDACB');
});

test('일정: 사용자 사례 — 어제 A, 오늘 C, 내일 B, 모레 휴식 → 그 뒤 A C B 휴식 (B 휴식 A C 반복)', () => {
  const s = st({ formLogs: [flog('2026-12-27', 'squat'), flog('2026-12-28', 'ohp')], coach: { plan: { '2026-12-29': 'B', '2026-12-30': 'D' } } });
  assert.equal(Object.values(scheduleRange(S14, s, '2026-12-27', '2027-01-04', '2026-12-28')).map((r) => r.key).join(''), 'ACBDACBDA');
});

test('블록 전환: 반복이 줄면 무게는 반드시 올라감 (OHP 70×3 → 다음 주 2회는 70 초과)', async () => {
  const { prescribe, phaseAt } = await import('../js/coach.js');
  const s = { ...settings, ohp1rm: 80, ohpRef6: 60, ohpRef3: 70, ohpMinKg: 60, minPlate: 1.25 };
  const log = { id: 'o', date: '2026-12-31', lift: 'ohp', weight: 70, reps: 3, rpe: 8.5, score: 85, issues: [], target: { kg: 70, reps: 3, rpe: 8.5 } };
  for (const growthLogs of [[log], [{ ...log, date: '2026-12-24', weight: 67.5, reps: 3, rpe: 9 }, log]]) {
    const r = prescribe('ohp', { state: { formLogs: growthLogs, coach: {} }, settings: s, phase: phaseAt(3, {}), date: '2027-01-04' });
    assert.equal(r.reps, 2);
    assert.ok(r.kg > 70, `${r.kg}`);
  }
  // 지난 세션이 많이 힘들었으면(RPE 목표+1) 강제로 올리지 않음
  const hard = prescribe('ohp', { state: { formLogs: [{ ...log, weight: 80, rpe: 10 }], coach: {} }, settings: s, phase: phaseAt(3, {}), date: '2027-01-04' });
  assert.ok(!hard.reasons.some((x) => x.includes('반복이 줄어서')));
});

// ───── 프로그램 전체 점검: 24주 × 설정 4종 × 수행 시나리오 3종 × 4종목 ─────
// 규칙: 디로드 외에는 지난주보다 가벼워지지 않음, 반복이 줄면 무게는 반드시 오름, 백오프 < 탑, C날 볼륨 < A날, 디로드는 가벼움, RPE ≤ 9.5
test('프로그램 전체 점검: 주차가 넘어가도 무게가 역행하거나 반복만 줄어드는 주가 없음', async () => {
  const { defaultState } = await import('../js/storage.js');
  const base = defaultState().settings;
  const iso = (w, d) => { const x = new Date('2026-12-14T12:00:00'); x.setDate(x.getDate() + w * 7 + d); return x.toISOString().slice(0, 10); };
  const variants = {
    user: { ...base, startDate: '2026-12-14' },
    noAnchor: { ...base, startDate: '2026-12-14', ohpRef6: 0, ohpRef3: 0, ohp1rm: 80, retrain: 'off', squatAdjKg: 0 },
    plate25: { ...base, startDate: '2026-12-14', minPlate: 2.5 },
    strong: { ...base, startDate: '2026-12-14', bench1rm: 140, squat1rm: 200, deadlift1rm: 240, ohp1rm: 90, ohpRef6: 70, ohpRef3: 80 },
  };
  const errors = [];
  for (const [vn, s] of Object.entries(variants)) for (const mode of ['plan', 'exact', 'strong']) for (const lift of ['squat', 'bench', 'deadlift', 'ohp']) {
    const logs = [];
    let prev = null;
    const floor = Number(s[lift + 'MinKg']) || 0;
    for (let w = 0; w < 24; w++) {
      const ph = phaseAt(w, {});
      const date = iso(w, lift === 'squat' || lift === 'ohp' ? 0 : 1);
      const r = prescribe(lift, { state: { formLogs: logs, coach: {} }, settings: s, phase: ph, date });
      const sec = lift === 'ohp' ? prescribe('ohp', { state: { formLogs: logs, coach: {} }, settings: s, phase: ph, date: iso(w, 2), secondary: true }) : null;
      const at = `${vn}/${mode}/${lift} w${w} ${ph.key}${ph.wi + 1} ${r.reps}×${r.kg}@${r.rpe}`;
      if (r.backoff?.sets && r.backoff.kg >= r.kg && r.kg > floor) errors.push(`${at}: 백오프 ${r.backoff.kg} ≥ 탑`);
      if (sec?.kg != null && sec.kg > floor && sec.kg >= Math.min(r.kg, r.backoff?.sets ? r.backoff.kg : Infinity)) errors.push(`${at}: C날 ${sec.kg} ≥ A날`);
      if (prev && !ph.deload && !prev.ph.deload) {
        if (r.kg < prev.r.kg) errors.push(`${at}: 지난주 ${prev.r.kg}보다 가벼움`);
        if (r.reps < prev.r.reps && r.kg <= prev.r.kg) errors.push(`${at}: 지난주 ${prev.r.reps}×${prev.r.kg}에서 반복만 줄어듦`);
      }
      if (ph.deload && prev && r.kg >= prev.r.kg && r.kg > floor) errors.push(`${at}: 디로드가 가볍지 않음`);
      if (r.rpe > 9.5) errors.push(`${at}: RPE 과다`);
      prev = { r, ph };
      if (mode !== 'plan') logs.push({ id: lift + w, date, lift, weight: r.kg, reps: r.reps, rpe: r.rpe + (mode === 'strong' ? -0.5 : 0), score: 85, issues: [], target: { kg: r.kg, reps: r.reps, rpe: r.rpe } });
    }
  }
  assert.deepEqual(errors.slice(0, 10), []);
});
