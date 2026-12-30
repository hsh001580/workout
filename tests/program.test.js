// 12주 프로그램: 일정(휴식 넣기), 무게 진행, 러닝
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { progOf, slotAt, dateOf, withRest, sessionFor, planDay, weekPlan, missedSince, shiftToToday, baseSuggestions, longRun, dayDiff, addDays, rpeOf, isLight, DAYS } from '../js/program.js';
import { defaultState } from '../js/storage.js';

const mk = (over = {}, settings = {}) => { const s = defaultState(); Object.assign(s.settings, { startDate: '2026-12-14' }, settings); return Object.assign(s, over); };
const prog = (start, rests = {}, base) => ({ coach: { prog: { start, rests, ...(base ? { base } : {}) } } });
const today = '2026-12-30';
const o = { today };

test('기본 일정: 12-30은 휴식, 12-31이 1일차 스쿼트. 저장된 값이 없어도 같은 결과', () => {
  const s = mk();
  assert.equal(sessionFor(s, '2026-12-29', o).outside, 'before');
  const t = sessionFor(s, today, o);
  assert.ok(t.rest && t.inserted);
  assert.equal(sessionFor(s, '2026-12-31', o).title, '스쿼트');
  assert.equal(s.coach.prog, undefined);
  // 예전 버전의 일정 값(plan·history)은 영향 없음
  assert.equal(sessionFor(mk({ coach: { plan: { '2026-12-31': 'B' }, history: { '2026-12-28': 'C' } } }), '2026-12-31', o).title, '스쿼트');
  // 나중에 처음 설치하면 그 주부터
  assert.equal(progOf(mk({}, { startDate: '2027-05-03' })).start, '2027-05-03');
});

test('휴식 넣기: 순서는 그대로, 뒤만 하루씩 밀리고 84일이 빈틈·중복 없이 이어짐', () => {
  let s = mk(prog('2027-01-04'));
  const order = () => Array.from({ length: DAYS }, (_, n) => planDay(s, n, o).title);
  const before = order();
  s = mk(prog('2027-01-04', withRest({ rests: { 3: 1 } }, 3, 1)));
  s.coach.prog.rests = withRest(progOf(s), 20, 1);
  assert.deepEqual(order(), before);
  const p = progOf(s);
  assert.equal(dateOf(p, 2), '2027-01-06');
  assert.equal(dateOf(p, 3), '2027-01-09');
  assert.equal(dateOf(p, 83), addDays('2027-01-04', 86));
  const seen = [];
  for (let d = '2027-01-04'; d <= dateOf(p, 83); d = addDays(d, 1)) { const x = slotAt(p, d); assert.ok(x, d); seen.push(x.rest ? 'R' : x.n); }
  assert.deepEqual(seen.filter((x) => x !== 'R'), Array.from({ length: DAYS }, (_, n) => n));
  assert.equal(seen.filter((x) => x === 'R').length, 3);
  assert.equal(slotAt(p, '2027-01-03'), null);
  assert.deepEqual(withRest({ rests: { 3: 1 } }, 3, -1), {});
  const all = Array.from({ length: 12 }, (_, i) => weekPlan(s, i + 1, o).days).flat().map((d) => d.date);
  all.forEach((d, i) => assert.equal(dayDiff('2027-01-04', d), i));
});

test('빠진 날: 기록 없는 첫 세션을 오늘로 옮기고, 이미 지난 휴식은 다시 나오지 않음', () => {
  const s = mk({ ...prog('2027-01-04', { 2: 1 }), formLogs: [{ date: '2027-01-04', lift: 'squat', weight: 100, reps: 6, rpe: 7 }] });
  // 1/5 벤치, 1/6 휴식, 1/7 OHP. 1/8에 열었는데 벤치부터 안 함
  const m = missedSince(s, '2027-01-08');
  assert.deepEqual([m.n, m.date, m.days], [1, '2027-01-05', 3]);
  s.coach.prog.rests = shiftToToday(s, '2027-01-08');
  assert.deepEqual(['2027-01-04', '2027-01-08', '2027-01-09', '2027-01-10'].map((d) => sessionFor(s, d, o).title), ['스쿼트', '벤치프레스', 'OHP 무겁게', '데드리프트']);
  assert.equal(missedSince(s, '2027-01-08'), null);
  // 완료 체크도 한 것으로 봄
  s.done = { '2027-01-08-hyp-acc-2': true };
  assert.equal(missedSince(s, '2027-01-09'), null);
  assert.equal(missedSince(mk(prog('2026-01-05')), '2026-12-30'), null); // 끝난 프로그램
});

test('완전 휴식 날에 운동하면 휴식이 다음 날로 밀림 (요일 무관), 기록을 지우면 원래대로', () => {
  const L = (date) => ({ date, lift: 'ohp', weight: 60, reps: 6, rpe: 7 });
  const s = mk({ ...prog('2027-01-04'), formLogs: ['04', '05', '06', '07', '08', '10'].map((d) => L(`2027-01-${d}`)) });
  const at = (d) => sessionFor(s, `2027-01-${d}`, o);
  assert.ok(at('10').inserted && /운동함/.test(at('10').title));
  assert.equal(at('11').title, '완전 휴식');
  assert.equal(at('12').title, '스쿼트');
  s.formLogs.push(L('2027-01-11')); // 이틀 연속이면 한 번 더
  assert.deepEqual([at('12').title, at('13').title], ['완전 휴식', '스쿼트']);
  // 그 상태에서 휴식을 넣고 빼도 중복으로 밀리지 않음
  s.coach.prog.rests = progOf(s).rests;
  assert.equal(at('12').title, '완전 휴식');
  s.coach.prog.rests = {};
  s.formLogs = s.formLogs.slice(0, 5);
  assert.deepEqual([at('10').title, at('11').title], ['완전 휴식', '스쿼트']);
  // 앞에 휴식을 넣어도 완전 휴식까지 같이 밀림
  s.coach.prog.rests = { 5: 1 };
  assert.deepEqual([at('09').title, at('11').title, at('12').title], ['휴식', '완전 휴식', '스쿼트']);
});

test('프로그램 전체 점검: 무게가 역행하거나 반복만 줄어드는 주가 없음 (1RM 60~260, 원판 3종)', () => {
  const pick = { squat: [0, 'squat', 'heavy'], bench: [1, 'bench', 'heavy'], ohp: [2, 'ohp', 'heavy'], deadlift: [3, 'deadlift', 'heavy'], pause: [3, 'squat', 'volume'], benchVol: [4, 'bench', 'volume'], ohpVol: [5, 'ohp', 'volume'] };
  for (const minPlate of [0.5, 1.25, 2.5]) for (let b = 60; b <= 260; b += 5) {
    const s = mk(prog('2027-01-04', {}, { squat: b, bench: b, deadlift: b, ohp: b }), { minPlate, ohpMinKg: 0 });
    for (const [name, [k, lift, kind]] of Object.entries(pick)) {
      let prev = null;
      let ps = 0;
      for (let w = 1; w <= 10; w++) {
        const it = planDay(s, (w - 1) * 7 + k, o).items.find((i) => i.lift === lift && i.kind === kind);
        assert.equal(Math.round((it.kg / (minPlate * 2)) * 1e6) % 1e6, 0, `${it.kg}`);
        if (isLight(w)) { assert.ok(it.kg <= prev.kg); continue; }
        if (prev) assert.ok(it.reps < prev.reps ? it.kg > prev.kg : it.kg >= prev.kg, `${name} ${b} ${w}주 ${prev.kg}×${prev.reps} → ${it.kg}×${it.reps}`);
        prev = it;
        if (it.single) { assert.ok(it.single.kg > it.kg && it.single.kg >= ps); ps = it.single.kg; }
      }
    }
  }
});

test('사용자 조건: OHP 주 4회·60kg 이상, 데드·벤치 본세트 저반복, 현실적인 1RM에서 본세트 RPE 9 이하', () => {
  const s = mk(prog('2027-01-04', {}, { squat: 150, bench: 115, deadlift: 180, ohp: 80 }));
  for (let w = 1; w <= 11; w++) {
    const days = weekPlan(s, w, o).days;
    const ohp = days.filter((d) => d.items.some((i) => i.lift === 'ohp'));
    assert.equal(ohp.length, 4, `${w}주`);
    for (const i of days.flatMap((d) => d.items).filter((x) => x.type === 'lift')) {
      if (i.lift === 'ohp') assert.ok(i.kg >= 60);
      if (i.lift === 'deadlift') assert.ok(i.reps <= 3);
      assert.ok(i.rpe <= 9, `${w}주 ${i.title} ${i.kg}×${i.reps} RPE ${i.rpe}`);
    }
  }
  // 예전에 지적된 경우: 70×3 다음이 70×2가 되지 않음
  const h = (w) => planDay(s, (w - 1) * 7 + 2, o).items[0];
  assert.equal(h(3).reps, 3);
  assert.equal(h(5).reps, 2);
  assert.ok(h(5).kg > h(3).kg);
});

test('러닝: 힘든 러닝·롱 런은 하체 날과 그 전날에 없음, 주 4회', () => {
  const s = mk(prog('2027-01-04', { 5: 1, 16: 2 }));
  const leg = (d) => d?.items.some((i) => ['squat', 'deadlift'].includes(i.lift));
  const days = Array.from({ length: 11 }, (_, i) => weekPlan(s, i + 1, o).days).flat();
  days.forEach((d, i) => {
    const r = d.items.find((x) => x.type === 'run');
    if (r && r.runType !== 'easy') assert.ok(!leg(d) && !leg(days[i + 1]), `${d.date} ${r.title}`);
  });
  assert.equal(days.filter((d) => d.items.some((i) => i.type === 'run')).length, 44);
});

test('롱 런: 계획은 최장 러닝 +10% 이내로 늘고, 실제로 덜 뛰었으면 그 기록에서 다시 계산', () => {
  const run = (date, min) => ({ id: date, date, duration: min * 60, distanceKm: min / 7 });
  const s = mk({ ...prog('2027-01-04'), runLogs: [run('2026-12-20', 20)] });
  const p = progOf(s);
  const L = (w, t) => longRun(s, p, w, t).min;
  assert.deepEqual([1, 2, 3, 4, 5].map((w) => L(w, '2027-01-04')), [20, 22, 24, 17, 26]);
  // 3주차에 와서 보니 최근 30일 최장이 15분뿐
  s.runLogs = [run('2027-01-10', 15)];
  assert.equal(L(3, '2027-01-18'), 16);
  s.runLogs = [];
  assert.equal(L(1, '2027-01-04'), 10);
});

test('컨디션·통증은 그날 처방만 바꿈', () => {
  const s = mk(prog('2027-01-04', {}, { squat: 150 }));
  const base = planDay(s, 0, o).items[0];
  s.checkins = { '2027-01-04': { sleep: 1, energy: 1, soreness: 5, pain: '' } };
  const low = planDay(s, 0, o).items[0];
  assert.ok(low.kg < base.kg && low.back.sets === base.back.sets - 1);
  s.checkins = { '2027-01-04': { sleep: 4, energy: 4, soreness: 2, pain: '무릎' } };
  const pain = planDay(s, 0, o).items[0];
  assert.match(pain.title, /박스 스쿼트/);
  assert.equal(planDay(s, 7, o).items[0].title, '백 스쿼트');
});

test('기준 1RM: 시작 뒤 기록으로 저절로 바뀌지 않고, 2세션 이상 다르면 최대 5%만 제안', () => {
  const s = mk(prog('2027-01-04'));
  const b = progOf(s).base.squat;
  const log = (date, weight, rpe = 7) => ({ date, lift: 'squat', weight, reps: 4, rpe });
  s.formLogs = [log('2027-01-04', 150)];
  assert.equal(progOf(s).base.squat, b);
  assert.deepEqual(baseSuggestions(s, '2027-01-05'), []);
  s.formLogs.push(log('2027-01-11', 155));
  const [g] = baseSuggestions(s, '2027-01-12');
  assert.equal(g.lift, 'squat');
  assert.ok(g.to > b && g.to <= b * 1.05 + 1.25);
  s.coach.prog.base = { squat: g.to };
  s.coach.prog.baseAt = { squat: '2027-01-12' };
  assert.deepEqual(baseSuggestions(s, '2027-01-12'), []);
});

test('시작 무게: 시작 직전에 하던 무게에서 이어짐 (벤치 105×3 다음이 87.5나 75가 되지 않음)', () => {
  const L = (date, lift, weight, reps, rpe = 8) => ({ date, lift, weight, reps, rpe });
  const s = mk({ formLogs: [
    L('2026-12-15', 'bench', 95, 3), L('2026-12-18', 'bench', 97.5, 3), L('2026-12-22', 'bench', 100, 3), L('2026-12-25', 'bench', 102.5, 3), L('2026-12-29', 'bench', 105, 3),
    L('2026-12-28', 'squat', 125, 5), L('2026-12-24', 'ohp', 70, 3), L('2026-12-26', 'deadlift', 160, 3),
  ] });
  const first = (k) => planDay(s, k, o).items[0];
  assert.deepEqual([first(1).kg, first(1).reps], [105, 3]);
  assert.ok(Math.abs(first(0).kg - 125) <= 2.5, `스쿼트 ${first(0).kg}`);
  assert.equal(first(2).kg, 70);
  assert.ok(Math.abs(first(3).kg - 160) <= 5, `데드 ${first(3).kg}`);
  assert.ok(first(4).kg >= 105 * 0.8 && first(4).reps <= 6); // 볼륨 날
  s.formLogs[4].rpe = 9; // 힘들었어도 하던 무게보다 내려가지 않음
  assert.equal(first(1).kg, 105);
  s.coach = { prog: { start: '2026-12-30', rests: { 0: 1 }, base: { bench: 110 }, baseAt: { bench: '2026-12-30' } } }; // 직접 낮추면 따름
  assert.ok(first(1).kg < 100);
});

test('탑세트 + 백오프: OHP 70×3 뒤 62.5kg 백오프, 백오프는 늘 탑세트보다 가볍고 최소 중량 이상', () => {
  const s = mk({ formLogs: [{ date: '2026-12-24', lift: 'ohp', weight: 70, reps: 3, rpe: 8 }] });
  const h = planDay(s, 2, o).items[0];
  assert.deepEqual([h.kg, h.reps, h.sets, h.back], [70, 3, 1, { kg: 62.5, reps: 4, sets: 3 }]);
  // 벤치: 기반 3주의 주당 반복 수가 충분한지 (무거운 3회 세트로만 채우면 24회 안팎으로 줄어듦)
  for (let w = 1; w <= 3; w++) {
    const reps = weekPlan(s, w, o).days.flatMap((d) => d.items).filter((i) => i.lift === 'bench').reduce((n, i) => n + i.sets * i.reps + (i.back ? i.back.sets * i.back.reps : 0), 0);
    assert.ok(reps >= 35, `${w}주 벤치 ${reps}회`);
  }
  for (let w = 0; w < 11; w++) for (const k of [0, 1, 2, 3]) {
    const i = planDay(s, w * 7 + k, o).items.find((x) => x.kind === 'heavy');
    if (i.back) assert.ok(i.back.kg < i.kg && i.back.sets >= 1 && (i.lift !== 'ohp' || i.back.kg >= 60) && (i.lift !== 'deadlift' || i.back.reps <= 3));
  }
});

test('전 종목 균형: 훈련 주 탑세트 RPE 7~9(기록 없는 1주차 6.5~), 강화·피크 주 백오프도 1RM의 74% 이상, 회복 주는 반복이 60% 이하', () => {
  const s = mk(prog('2027-01-04', {}, { squat: 155, bench: 122.5, deadlift: 185, ohp: 80 }));
  const main = { squat: 0, bench: 1, ohp: 2, deadlift: 3 };
  for (const [l, k] of Object.entries(main)) {
    const reps = (w) => weekPlan(s, w, o).days.flatMap((d) => d.items).filter((i) => i.lift === l).reduce((n, i) => n + i.sets * i.reps + (i.back ? i.back.sets * i.back.reps : 0), 0);
    for (const w of [1, 2, 3, 5, 6, 7, 9, 10]) {
      const i = planDay(s, (w - 1) * 7 + k, o).items.find((x) => x.kind === 'heavy');
      assert.ok(i.rpe >= (w === 1 ? 6.5 : 7) && i.rpe <= 9, `${l} ${w}주 RPE ${i.rpe}`);
      assert.equal(!!i.single, w === 10 || (w === 9 && l !== 'deadlift'), `${l} ${w}주 싱글`);
      if (w >= 5) assert.ok(i.back.kg / (s.coach.prog.base[l] * (1 + 0.006 * (w - 1))) >= 0.74, `${l} ${w}주 백오프 ${i.back.kg}`);
    }
    assert.ok(reps(4) <= reps(3) * 0.6 && reps(8) <= reps(7) * 0.6, `${l} 회복 주`);
  }
});

test('다음 12주 기준 1RM: 감량기의 가벼운 세트는 무시, 직접 잰 1RM은 우선', () => {
  const s = mk({ formLogs: [{ date: '2026-12-28', lift: 'ohp', weight: 70, reps: 3, rpe: 8 }] });
  const p = progOf(s);
  for (let n = 0; n < DAYS; n++) {
    const d = planDay(s, n, o);
    for (const i of d.items.filter((x) => x.lift === 'ohp')) s.formLogs.push({ date: d.date, lift: 'ohp', weight: i.kg, reps: i.reps, rpe: i.rpe });
  }
  s.coach.prog = { start: addDays(dateOf(p, 83), 5), rests: {} };
  assert.ok(progOf(s).base.ohp > p.base.ohp, `${progOf(s).base.ohp}`);
  s.formLogs.push({ date: addDays(dateOf(p, 83), 3), lift: 'ohp', weight: 87.5, reps: 1, rpe: 10 });
  assert.equal(progOf(s).base.ohp, 87.5);
});

test('RPE 계산', () => {
  assert.equal(rpeOf(3, 0.863), 8);
  assert.equal(rpeOf(1, 1), 10);
  assert.equal(rpeOf(3, 0.6), 5);
});
