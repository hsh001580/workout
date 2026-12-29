import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, angle } from '../js/form-analysis.js';
import { buildWeek, sessionFor, paces, fmtPace } from '../js/program.js';
import { evaluateRun, vdot, predictTime, runStats } from '../js/run-analysis.js';
import { detectType, decrypt } from '../js/garmin.js';
import { readFileSync, existsSync } from 'node:fs';

const rad = (d) => (d * Math.PI) / 180;

// 측면(오른쪽을 바라봄) 막대 인형으로 MediaPipe 형식 랜드마크 생성
function figure({ phi, shin, lean, armDown = true, elbowAng = null }) {
  const ankle = { x: 0.5, y: 0.9 };
  const toe = { x: 0.56, y: 0.9 };
  const knee = { x: ankle.x + 0.2 * Math.sin(rad(shin)), y: ankle.y - 0.2 * Math.cos(rad(shin)) };
  const hip = { x: knee.x - 0.2 * Math.sin(rad(phi)), y: knee.y - 0.2 * Math.cos(rad(phi)) };
  const shoulder = { x: hip.x + 0.25 * Math.sin(rad(lean)), y: hip.y - 0.25 * Math.cos(rad(lean)) };
  let elbow;
  let wrist;
  if (elbowAng != null) {
    elbow = { x: shoulder.x - 0.12, y: shoulder.y };
    const a = rad(180 - elbowAng);
    wrist = { x: elbow.x + 0.12 * Math.cos(a), y: elbow.y - 0.12 * Math.sin(a) };
  } else if (armDown) {
    elbow = { x: shoulder.x, y: shoulder.y + 0.13 };
    wrist = { x: shoulder.x, y: shoulder.y + 0.26 };
  } else {
    elbow = { x: shoulder.x - 0.05, y: shoulder.y + 0.05 };
    wrist = { x: shoulder.x, y: shoulder.y };
  }
  const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.1 }));
  const set = (i, p) => { lm[i] = { x: p.x, y: p.y, z: 0, visibility: 0.95 }; };
  set(12, shoulder); set(14, elbow); set(16, wrist); set(24, hip); set(26, knee); set(28, ankle); set(32, toe);
  return lm;
}

function squatFrames(phiMax, reps = 3) {
  const frames = [];
  const per = 40;
  for (let r = 0; r < reps; r++) {
    for (let i = 0; i < per; i++) {
      const u = Math.sin((Math.PI * i) / per);
      frames.push({ t: (r * per + i) / 15, lm: figure({ phi: 5 + u * (phiMax - 5), shin: u * 30, lean: 10 + u * 30, armDown: false }) });
    }
  }
  frames.push({ t: (reps * per) / 15, lm: figure({ phi: 5, shin: 0, lean: 10, armDown: false }) });
  return frames;
}

test('angle()', () => {
  assert.equal(Math.round(angle({ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 })), 90);
});

test('깊은 스쿼트: 3회 인식, 깊이 OK', () => {
  const res = analyze(squatFrames(110), 'squat');
  assert.ok(res.ok, res.error);
  assert.equal(res.reps.length, 3);
  for (const r of res.reps) {
    assert.ok(r.metrics.depth >= 0, `depth ${r.metrics.depth}`);
    assert.ok(r.issues.some((i) => i.level === 'good' && i.text.includes('깊이')));
  }
  const score = res.finalize(); assert.ok(score >= 80, `score ${score}`);
});

test('얕은 스쿼트: 깊이 부족 지적', () => {
  const res = analyze(squatFrames(65), 'squat');
  assert.ok(res.ok);
  assert.ok(res.reps.every((r) => r.issues.some((i) => i.level === 'bad' && i.text.includes('깊이 미달'))));
  assert.ok(res.finalize() < 85);
  assert.ok(res.summary.some((i) => /규정 판정: 3회 중 0회 성공/.test(i.text)));
  assert.ok(!res.summary.some((i) => /재브레이싱/.test(i.text))); // 회차 사이 서 있는 시간이 있으면 재브레이싱 경고 없음
});

test('데드리프트: 반복 인식 및 락아웃 확인', () => {
  const frames = [];
  const per = 45;
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < per; i++) {
      const u = Math.sin((Math.PI * i) / per); // 0=바닥, 1=락아웃
      frames.push({ t: (r * per + i) / 15, lm: figure({ phi: 70 * (1 - u), shin: 15 * (1 - u), lean: 60 * (1 - u) }) });
    }
  }
  frames.push({ t: 90 / 15, lm: figure({ phi: 70, shin: 15, lean: 60 }) });
  const res = analyze(frames, 'deadlift');
  assert.ok(res.ok, res.error);
  assert.equal(res.reps.length, 2);
  assert.ok(res.reps.every((r) => r.issues.some((i) => i.text.startsWith('락아웃 완료'))));
});

test('벤치: 락아웃 불완전 감지', () => {
  const frames = [];
  for (let i = 0; i <= 60; i++) {
    const u = Math.sin((Math.PI * i) / 30) ** 2; // 0=상단, 1=하단
    // 누운 자세 근사: 몸통 수평, 팔꿈치 각도 변화
    const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.1 }));
    const set = (k, x, y) => { lm[k] = { x, y, z: 0, visibility: 0.95 }; };
    const sh = { x: 0.4, y: 0.6 };
    const elbowAng = 140 - u * 60; // 140°(불완전 락아웃) → 80°
    const elbow = { x: sh.x - 0.02, y: sh.y - 0.15 * Math.sin(rad(elbowAng / 2)) * 0.2 + u * 0.05 };
    const upper = { x: elbow.x - sh.x, y: elbow.y - sh.y };
    const ua = Math.atan2(upper.y, upper.x);
    const wa = ua + Math.PI - rad(elbowAng);
    const wrist = { x: elbow.x + 0.14 * Math.cos(wa), y: elbow.y + 0.14 * Math.sin(wa) };
    set(12, sh.x, sh.y); set(14, elbow.x, elbow.y); set(16, wrist.x, wrist.y);
    set(24, 0.7, 0.62); set(26, 0.85, 0.55); set(28, 0.9, 0.8); set(32, 0.93, 0.8);
    frames.push({ t: i / 15, lm });
  }
  const res = analyze(frames, 'bench');
  assert.ok(res.ok, res.error);
  assert.ok(res.reps.some((r) => r.issues.some((i) => i.text.includes('락아웃 불완전'))));
});

test('주간 프로그램: 4일 로테이션 + 러닝 배치', () => {
  const s = { squat1rm: 140, bench1rm: 100, deadlift1rm: 180, ohp1rm: 60, tmPercent: 90, weeklyKm: 24, fiveK: '25:00', startDate: '2026-11-23' };
  const w = buildWeek(s, 0);
  const keys = w.days.map((d) => d.rotation.key).join('');
  assert.equal(keys, 'ACBDACB'); // B → 휴식 → A → C 순서
  const sq = w.days[0].items.find((i) => i.lift === 'squat');
  assert.match(sq.detail, /5세트 × 5회 @ 95kg/); // 140*0.9*0.75 = 94.5 → 95
  assert.ok(w.days[0].items.some((i) => i.lift === 'ohp'));
  assert.ok(w.days[2].items.some((i) => i.lift === 'deadlift') && w.days[2].items.some((i) => i.lift === 'bench'));
  const runs = w.days.flatMap((d) => d.items.filter((i) => i.type === 'run').map((i) => ({ ...i, rot: d.rotation.key })));
  assert.equal(runs.length, 4);
  // 고강도 러닝은 하체 날(A,B)에 배치하지 않음
  // 고강도 러닝은 하체 날(A,B)엔 저녁(웨이트 6시간 뒤) 템포·인터벌만, 롱 런은 하체 날 금지
  for (const r of runs.filter((x) => x.runType !== 'easy')) assert.ok(!['A', 'B'].includes(r.rot) || (r.evening && r.runType !== 'long'), JSON.stringify(r));
  const km = runs.reduce((a, i) => a + i.km, 0);
  assert.ok(Math.abs(km - 24) <= 2, `km ${km}`);
  assert.ok(buildWeek(s, 3).weeklyKm < w.weeklyKm); // 디로드
  assert.ok(buildWeek(s, 4).tm.squat > w.tm.squat); // 다음 주기 증량
  // 월요일이 아닌 시작일에도 요일·처방 일치
  const w2 = buildWeek({ ...s, startDate: '2026-11-26' }, 0);
  assert.equal(w2.days[0].name, '목');
  assert.equal(sessionFor({ ...s, startDate: '2026-11-26' }, new Date('2026-11-27T09:00:00')).rotation.key, 'C');
});

test('가민 기록 기반 러닝 처방', () => {
  const today = new Date('2026-11-23T08:00:00');
  const logs = [];
  for (let d = 1; d <= 28; d += 2) {
    const date = new Date(today); date.setDate(today.getDate() - d);
    logs.push({ date: date.toISOString().slice(0, 10), distanceKm: d % 6 === 1 ? 12 : 6, duration: 2400, type: 'easy' });
  }
  const st = runStats(logs, today, 52);
  assert.ok(st.avg4 > 20 && st.avg4 < 40, `avg4 ${st.avg4}`);
  assert.ok(st.baseKm <= st.avg4 * 1.08 + 0.5);
  assert.equal(st.longest, 12);
  assert.ok(st.fiveKSec > 1100 && st.fiveKSec < 1250, `5k ${st.fiveKSec}`); // VO2max 52 ≈ 19분대
  const s = { squat1rm: 140, bench1rm: 100, deadlift1rm: 180, ohp1rm: 60, tmPercent: 90, weeklyKm: 10, fiveK: '30:00', startDate: '2026-11-23' };
  const w = buildWeek(s, 0, st);
  assert.equal(w.weeklyKm, st.baseKm);
  const long = w.days.flatMap((d) => d.items).find((i) => i.runType === 'long');
  assert.ok(long.km <= 14, `long ${long.km}`); // 최장 12km + 2km 이내
  assert.equal(runStats([], today), null);
});

test('가민 활동 분류', () => {
  const s = { hrMax: 190, hrRest: 60 };
  assert.equal(detectType({ teLabel: 'TEMPO', durationSec: 1800 }, s), 'tempo');
  assert.equal(detectType({ teLabel: 'BASE', durationSec: 5400 }, s), 'long');
  assert.equal(detectType({ avgHr: 180, durationSec: 1500 }, s), 'interval');
});

test('페이스 계산', () => {
  assert.equal(fmtPace(paces('25:00').race5k), '5:00');
});

test('VDOT: 5K 20:00 ≈ 49.8, 역산 일치', () => {
  const v = vdot(5000, 1200);
  assert.ok(Math.abs(v - 49.8) < 0.5, `vdot ${v}`);
  assert.ok(Math.abs(predictTime(v, 5000) - 1200) < 2);
});

test('러닝 평가: 너무 빠른 이지 런 감점', () => {
  const settings = { fiveK: '25:00', hrMax: 190, hrRest: 60, squat1rm: 140, bench1rm: 100, deadlift1rm: 180, days: 5, weeklyKm: 20, startDate: '2026-11-23' };
  const easyOk = evaluateRun({ type: 'easy', distanceKm: 6, duration: '38:00', avgHr: 140, rpe: 3, date: '2026-11-24' }, settings);
  const easyFast = evaluateRun({ type: 'easy', distanceKm: 6, duration: '29:00', avgHr: 178, rpe: 7, date: '2026-11-24' }, settings);
  assert.ok(easyOk.ok && easyFast.ok);
  assert.equal(easyOk.zone, 2);
  assert.ok(easyFast.score < easyOk.score - 20, `${easyFast.score} vs ${easyOk.score}`);
  const bad = evaluateRun({ type: 'easy', distanceKm: 0, duration: '' }, settings);
  assert.equal(bad.ok, false);
});

test('가민 암호화 파일 복호화 (파이썬 스크립트 출력)', { skip: !existsSync(new URL('./fixtures/garmin.enc.json', import.meta.url)) }, async () => {
  const payload = JSON.parse(readFileSync(new URL('./fixtures/garmin.enc.json', import.meta.url)));
  const data = await decrypt(payload, 'test-pass');
  assert.equal(data.runs.length, 2);
  assert.equal(data.runs[0].distanceKm, 8.012);
  await assert.rejects(decrypt(payload, 'wrong'), /비밀번호/);
});

// ---------- 실제 촬영 환경 견고성 ----------
function transform(frames, fn) {
  return frames.map((f, i) => ({ ...f, lm: f.lm.map((p) => (p.visibility > 0.5 ? { ...p, ...fn(p, i, f.t) } : p)) }));
}

test('순간 오인식 프레임(튀는 좌표)이 있어도 반복 인식', () => {
  const frames = squatFrames(110, 3);
  [10, 55, 90].forEach((i) => { frames[i] = { ...frames[i], lm: frames[i].lm.map((p) => (p.visibility > 0.5 ? { ...p, y: p.y - 0.5 } : p)) }; });
  const res = analyze(frames, 'squat');
  assert.ok(res.ok, res.error);
  assert.equal(res.reps.length, 3);
});

test('손떨림·줌으로 화면 위치와 크기가 변해도 반복 인식', () => {
  const frames = transform(squatFrames(110, 3), (p, i, t) => {
    const z = 1 + 0.5 * (t / 8); // 8초 동안 1.5배 줌
    return { x: 0.5 + (p.x - 0.5) * z + 0.03 * Math.sin(t * 3), y: 0.3 + (p.y - 0.3) * z + 0.15 * Math.sin(t * 0.7) };
  });
  const res = analyze(frames, 'squat');
  assert.ok(res.ok, res.error);
  assert.equal(res.reps.length, 3);
});

test('걸어 나오기 + 반복 사이 휴식 구간이 있어도 반복 인식', () => {
  const stand = (n, t0, dx = 0) => Array.from({ length: n }, (_, i) => ({ t: t0 + i / 15, lm: figure({ phi: 5, shin: 0, lean: 10, armDown: false }).map((p) => (p.visibility > 0.5 ? { ...p, x: p.x + dx * (i / n) } : p)) }));
  const reps = squatFrames(110, 3).map((f) => ({ ...f, t: f.t + 3 }));
  const frames = [...stand(45, 0, 0.2), ...reps, ...stand(30, reps[reps.length - 1].t + 0.1)];
  const res = analyze(frames, 'squat');
  assert.ok(res.ok, res.error);
  assert.equal(res.reps.length, 3);
});

test('움직임이 없으면 이유를 알려줌', () => {
  const frames = Array.from({ length: 60 }, (_, i) => ({ t: i / 15, lm: figure({ phi: 5, shin: 0, lean: 10, armDown: false }) }));
  const res = analyze(frames, 'squat');
  assert.equal(res.ok, false);
  assert.match(res.error, /움직임이 거의 잡히지 않았습니다/);
});

test('심박 기반 현재 체력: 같은 페이스라도 심박이 높으면 체력이 낮게 추정', async () => {
  const { hrFitness, predictTime } = await import('../js/run-analysis.js');
  const today = new Date('2026-12-16T12:00:00');
  const st = { hrMax: 190, hrRest: 60 };
  const run = (hr) => [{ date: '2026-12-15', distanceKm: 5, duration: '32:30', avgHr: hr }]; // 6:30/km
  const fit = hrFitness(run(130), st, today); // HRR 54% → 여유 있음
  const tired = hrFitness(run(165), st, today); // HRR 81% → 같은 페이스가 힘듦
  assert.ok(fit.vo2 > tired.vo2);
  // 6:30/km를 HRR 81%로 뛰면 5K 예상은 대략 27~33분 (예전 25분보다 느림)
  const t = predictTime(tired.vo2, 5000) / 60;
  assert.ok(t > 26 && t < 34, String(t));
  assert.equal(hrFitness([{ date: '2026-11-01', distanceKm: 5, duration: '30:00', avgHr: 150 }], st, today), null); // 3주 지난 기록은 안 씀
});

test('심박 기반 페이스: 실제로 뛴 심박에서의 페이스가 그대로 재현되고, 1km대 짧은 러닝도 반영', async () => {
  const { hrFitness, paceAtHrr } = await import('../js/run-analysis.js');
  const st = { hrMax: 205, hrRest: 55 };
  const f = hrFitness([{ date: '2026-12-15', distanceKm: 1.2, duration: '9:51', avgHr: 158 }], st, new Date('2026-12-16T12:00:00'));
  assert.ok(f, '1.2km·9분대 러닝도 사용');
  const hrr = (158 - 55) / (205 - 55);
  assert.ok(Math.abs(paceAtHrr(f.vo2, hrr) - 591 / 1.2) < 2); // 7:54/km
});
