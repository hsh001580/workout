// 코칭 계산: 추정 1RM(기록·RPE·바벨 속도), 자세 결함 → 큐·보조, 통증 대체, 컨디션·피로 신호 (순수 함수, DOM 없음)
// 세트·무게 처방은 program.js의 12주 표가 정함

export const LIFT_KO = { squat: '백 스쿼트', bench: '벤치프레스', deadlift: '데드리프트', ohp: '오버헤드 프레스' };

// ---------- RPE 표 (RTS 계열 근사): 유효 반복(반복 + 남은 반복) → 1RM 대비 비율 ----------
const PCT = [1, 1, 0.955, 0.922, 0.892, 0.863, 0.837, 0.811, 0.786, 0.762, 0.739, 0.707, 0.68, 0.653, 0.626, 0.599];

export function pctOf(reps, rpe) {
  const r = Math.min(15, Math.max(1, reps + (10 - rpe)));
  const lo = Math.floor(r);
  const hi = Math.min(15, lo + 1);
  return PCT[lo] + (PCT[hi] - PCT[lo]) * (r - lo);
}
export const e1rmOf = (kg, reps, rpe) => kg / pctOf(reps, rpe);
// 가장 작은 원판(한쪽) × 2 = 바벨 무게 단위. 1.25kg 원판이 없으면 5kg 단위
// 설정이 없을 때(예전 백업·다른 기기에서 동기화된 옛 설정)도 기본값 1.25kg 원판 → 2.5kg 단위
export const plateStep = (settings) => 2 * (Number(settings?.minPlate) > 0 ? Number(settings.minPlate) : 1.25);
export const roundLoad = (kg, step = 2.5) => Math.round(kg / step) * step;
export const loadFor = (e1, reps, rpe, step = 2.5) => roundLoad(e1 * pctOf(reps, rpe), step);

// ---------- 자세 결함 코드 (평가 문구 → 코드) ----------
const FLAG_RULES = [
  ['depth', /깊이 미달|깊이 경계|깊이 부족|거의 패러렐/],
  ['downward', /상승 중 하강|당기는 중 하강|프레스 중 하강|히칭/],
  ['elbowDepth', /팔꿈치 깊이 (미달|경계)/],
  ['headLift', /머리 들림/],
  ['consistency', /깊이가 회차마다|상체각이 회차마다|시작 자세가 회차마다|등 각도 변화가 회차마다|젖힘이 회차마다/],
  ['hipShoot', /엉덩이가 먼저|엉덩이 먼저 뜸|고관절 모멘트암 \d+% 증가|상체가 0\.2초|기준보다 크게 숙여짐/],
  ['valgus', /무릎이 안쪽으로|무릎이 발끝 방향보다/],
  ['hipShift', /골반이 (왼|오른)쪽으로/],
  ['heel', /뒤꿈치 .*들림/],
  ['barPath', /미드풋|바 경로|바가 미드풋/],
  ['brace', /재브레이싱|복압이 풀린/],
  ['lumbar', /허리가 (조금 )?(둥글게 )?말림/],
  ['fatigue', /세트 후반에 자세 무너짐|끝까지 유지하기 어려운/],
  ['lockout', /락아웃 불완전|락아웃에서 바가 미드풋/],
  ['jcurve', /어깨 쪽으로 돌아오지 않고|락아웃 위치가 어깨 위가 아님|락아웃에서 바가 어깨 관절/],
  ['touchHigh', /터치 위치가 높음/],
  ['touchLow', /터치 위치가 낮음/],
  ['touchVar', /터치 위치가 회차마다/],
  ['buttLift', /엉덩이가 벤치에서 뜸/],
  ['shoulderLift', /어깨가 들림/],
  ['feet', /발이 움직임|발 위치 이동|발을 옮김/],
  ['descentFast', /하강이 너무 빠름/],
  ['layback', /젖힘|젖혀짐|과신전/],
  ['kneeDip', /무릎 반동/],
  ['pause', /정지 없음/],
  ['forearm', /전완|팔꿈치가 바 (아래|바로)/],
  ['flare', /팔꿈치 벌어짐/],
  ['barTilt', /바벨이 좌우로/],
  ['dlStart', /미드풋에서 멀리 떨어진 채 시작|미드풋보다 앞에서 시작|어깨가 바 뒤에|스모인데 무릎/],
];

export function flagsOf(texts = []) {
  const out = {};
  for (const t of texts) {
    for (const [code, re] of FLAG_RULES) if (re.test(t)) out[code] = (out[code] || 0) + 1;
    const m = t.match(/스티킹 포인트: 상승 (\d+)%/);
    if (m) out.sticking = Math.max(out.sticking || 0, Number(m[1]));
  }
  return out;
}

// 결함 → 큐, 보조 운동
const FIX = {
  squat: {
    lumbar: { cue: '하단에서 골반이 말려 들어가지 않는 깊이까지, 벨트에 360° 복압을 유지', acc: ['데드버그 3×8/쪽', '버드독 3×8/쪽'] },
    downward: { cue: '하단에서 한 번에 일어서기: 멈칫해도 다시 내려가지 않게 가속 유지 (실격 사유)' },
    feet: { cue: '셋업에서 발 위치를 정하고 반복 내내 발 전체로 지면 누르기' },
    consistency: { cue: '매 회차 같은 깊이·상체각: 하강 템포를 일정하게' },
    depth: { cue: '하강 끝에서 고관절을 무릎 아래까지, 정지 중에도 복압 유지' },
    hipShoot: { cue: '올라올 때 가슴과 엉덩이를 같은 속도로, 등 상부로 바를 밀기', acc: ['프론트 스쿼트 또는 SSB 스쿼트 3×6'] },
    valgus: { cue: '발 삼각지지로 바닥을 벌리듯, 무릎은 두 번째 발가락 방향', acc: ['힙 어브덕션 3×15', '불가리안 스플릿 스쿼트 3×8/다리'] },
    hipShift: { cue: '양발에 같은 압력, 하강 중 골반 수평 유지', acc: ['코펜하겐 플랭크 3×20초', '90/90 고관절 가동성 2분'] },
    heel: { cue: '뒤꿈치로 지면 누르기, 발목 가동성 확보', acc: ['발목 무릎-벽 드릴 2×10/다리'] },
    barPath: { cue: '바를 미드풋 위 수직으로, 발 전체로 지면 누르기' },
    brace: { cue: '반복마다 숨을 다시 채우고 360° 복압, 갈비뼈 고정', acc: ['데드버그 3×8/쪽', '팔로프 프레스 3×12/쪽'] },
    stickLow: { cue: '스티킹 구간에서 가속 의도 유지' },
  },
  deadlift: {
    lumbar: { cue: '바닥에서 떼기 전 슬랙 제거·복압, 허리 중립을 유지할 수 있는 무게로', acc: ['백 익스텐션 (허리 중립) 3×12'] },
    downward: { cue: '락아웃까지 한 번에: 허벅지에 바를 얹거나 다시 내렸다 올리지 않기 (실격 사유)', acc: ['힙 쓰러스트 3×8'] },
    feet: { cue: '셋업 후 발 고정' },
    consistency: { cue: '매 회차 같은 셋업 순서: 발 → 그립 → 슬랙 제거 → 숨 → 당기기' },
    hipShoot: { cue: '다리로 바닥을 밀며 가슴과 엉덩이를 같이 올리기' },
    dlStart: { cue: '정강이를 바에 붙이고, 엉덩이 높이는 어깨와 무릎 사이' },
    barPath: { cue: '광배근으로 바를 몸에 붙이기 (겨드랑이 조이기)', acc: ['스트레이트암 풀다운 3×12'] },
    lockout: { cue: '둔근으로 골반을 밀어 마무리, 허리 젖히지 않기', acc: ['힙 쓰러스트 3×8'] },
    layback: { cue: '락아웃은 똑바로 서는 것까지, 뒤로 젖히지 않기' },
    brace: { cue: '슬랙 제거 후 숨 채우고 당기기', acc: ['데드버그 3×8/쪽'] },
    stickLow: { cue: '바닥에서 다리로 밀어 출발 속도 올리기' },
    stickHigh: { cue: '무릎 지나서 엉덩이를 앞으로' },
  },
  bench: {
    downward: { cue: '밀기 시작한 뒤 바가 다시 내려가지 않게 끝까지 가속 (실격 사유)' },
    elbowDepth: { cue: '바를 가슴(명치)까지 완전히 내려 팔꿈치가 어깨 높이 이하로 (2023 IPF 규정)' },
    headLift: { cue: '뒤통수로 벤치를 누른 채 프레스 (머리 들면 실격)' },
    buttLift: { cue: '레그 드라이브는 발로 바닥을 머리 쪽으로 밀기, 엉덩이는 벤치에 붙인 채', acc: ['힙 브릿지 홀드 3×30초'] },
    shoulderLift: { cue: '견갑을 뒤로·아래로 고정하고 바를 구부리듯 쥐기, 락아웃에서 어깨를 내밀지 않기', acc: ['페이스 풀 3×15', '밴드 풀어파트 3×20'] },
    touchVar: { cue: '하강 중 견갑 고정 유지, 매 회차 같은 지점(명치)에 터치' },
    touchHigh: { cue: '바를 명치 부근으로 내리고 팔꿈치를 몸 쪽으로 살짝 모으기' },
    touchLow: { cue: '팔꿈치를 과하게 붙이지 말고 가슴 아래쪽에 터치' },
    descentFast: { cue: '하강은 통제하며 1~2초, 가슴에서 튕기지 않기' },
    jcurve: { cue: '가슴에서 밀어낼 때 바를 얼굴 방향으로 밀어 어깨 위에서 락아웃 (J 경로)' },
    feet: { cue: '셋업에서 발 위치를 정하고 반복 내내 고정' },
    pause: { cue: '가슴에서 완전히 멈춘 뒤 프레스' },
    lockout: { cue: '팔꿈치를 끝까지 펴며 어깨 위에서 마무리', acc: ['트라이셉스 푸시다운 +1세트'] },
    flare: { cue: '하강 시 팔꿈치 45~70°, 바는 명치 쪽으로' },
    forearm: { cue: '하단에서 전완 수직: 그립 너비를 1칸 조정해 보기' },
    barTilt: { cue: '양손에 같은 힘, 약한 쪽에 집중' },
    stickLow: { cue: '가슴에서 폭발적으로 출발' },
    stickHigh: { cue: '중간 이후 삼두로 끝까지 밀기', acc: ['클로즈그립 벤치 3×6'] },
  },
  ohp: {
    layback: { cue: '둔근·복근 조여 갈비뼈를 내린 채 프레스', acc: ['데드버그 3×8/쪽'] },
    kneeDip: { cue: '무릎을 잠그고 다리 반동 없이' },
    lockout: { cue: '머리를 바 아래로 밀어 넣으며 끝까지' },
    forearm: { cue: '랙 자세에서 팔꿈치를 바 바로 아래나 살짝 앞으로' },
    barTilt: { cue: '양팔 같은 속도로' },
    stickLow: { cue: '쇄골에서 폭발적으로 출발' },
    stickHigh: { cue: '이마를 지나면 머리를 바 아래로 넣으며 가속' },
  },
};

// 통증 시 대체
const PAIN_SWAP = {
  squat: ['박스 스쿼트 (통증 없는 깊이)', '레그 프레스'],
  bench: ['플로어 프레스', '덤벨 벤치프레스'],
  deadlift: ['트랩바 데드리프트', '랙 풀 (무릎 아래)'],
  ohp: ['랜드마인 프레스', '덤벨 숄더 프레스 (중립 그립)'],
};

function pickFix(lift, flags) {
  if (!flags) return null;
  const table = FIX[lift] || {};
  // 부하 위험(허리·어깨) → 통제(재하강·히칭) → 가동범위 순으로 먼저 고치고, 그다음 많이 나온 결함
  const PRIORITY = ['lumbar', 'buttLift', 'shoulderLift', 'touchHigh', 'layback', 'downward', 'elbowDepth', 'depth', 'headLift', 'feet', 'lockout'];
  const rank = (k) => { const i = PRIORITY.indexOf(k); return i < 0 ? 99 : i; };
  const ranked = Object.entries(flags).filter(([k]) => k !== 'sticking' && table[k]).sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1]);
  if (ranked.length) return { code: ranked[0][0], ...table[ranked[0][0]] };
  if (flags.sticking) {
    const k = flags.sticking >= 55 ? 'stickHigh' : 'stickLow';
    if (table[k]) return { code: k, ...table[k] };
  }
  return null;
}

// ---------- 기록 분석 ----------
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);

export function logE1rm(log) {
  const kg = Number(log.weight);
  const reps = Number(log.reps);
  if (!(kg > 0) || !(reps >= 1 && reps <= 12) || log.variation) return null;
  let rpe = Number(log.rpe);
  if (!(rpe >= 5 && rpe <= 10)) rpe = log.stats?.rir != null ? 10 - Math.min(4, log.stats.rir) : log.target?.rpe;
  if (!rpe) return null;
  return e1rmOf(kg, reps, rpe);
}

// 기준 무게 (설정, 예: 오버헤드프레스 6회 60kg · 3회 70kg, RPE 8 기준)
// 표준 RPE 표 대신 내 반복-무게 관계를 그대로 따름: 두 점 사이·바깥은 반복 수에 대해 직선
export function anchorsOf(settings, lift) {
  const a6 = Number(settings?.[lift + 'Ref6']);
  const a3 = Number(settings?.[lift + 'Ref3']);
  return a6 > 0 && a3 > 0 && a3 > a6 ? { a6, a3 } : null;
}
// 기준 무게가 뜻하는 e1RM (기록과 비교해 성장 배율 계산용)
export const anchorE1rm = (an) => (e1rmOf(an.a6, 6, 8) + e1rmOf(an.a3, 3, 8)) / 2;
/** 날짜순 세션별 최고 e1RM (통증·변형 세션 제외) */
function recentE1rms(lift, logs, beforeDate) {
  const byDate = {};
  for (const l of logs) {
    if (l.lift !== lift || l.date >= beforeDate || l.pain) continue;
    const e = logE1rm(l);
    if (e) byDate[l.date] = Math.max(byDate[l.date] || 0, e);
  }
  return Object.entries(byDate).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
}
/** 리프트의 현재 e1RM: 최근 3세션 중앙값 (기록이 적으면 설정 1RM과 섞음). 통증 세션은 제외 */
function baseE1rm(lift, logs, settings, beforeDate) {
  const an = anchorsOf(settings, lift);
  const prior = an ? anchorE1rm(an) : Number(settings[lift + '1rm']) || 0;
  const vals = recentE1rms(lift, logs, beforeDate).slice(-3);
  if (!vals.length) return { e1rm: prior, source: '설정 1RM', n: 0 };
  if (vals.length < 3 && prior) {
    const all = [...vals, prior];
    return { e1rm: all.reduce((a, b) => a + b, 0) / all.length, source: `기록 ${vals.length}회 + 설정`, n: vals.length };
  }
  const s = [...vals].sort((a, b) => a - b);
  return { e1rm: s[Math.floor(s.length / 2)], source: `최근 ${vals.length}세션`, n: vals.length };
}

// 주당 추정 1RM 상승 상한 (이전 최고 대비 %, 없으면 현재 추정 1RM 대비).
// [이전 최고 90% 미만, 이상]. 벤치·OHP는 상체라 근육량이 적고 5kg 단위가 상대적으로 커서 더 천천히.
// 예: 스쿼트 180 → 주당 2.7kg, 데드 220 → 3.3kg, 벤치 145 → 1.45kg (90% 미만 구간)
export const GROWTH_CAP = { squat: [0.015, 0.0075], deadlift: [0.015, 0.0075], bench: [0.01, 0.005], ohp: [0.01, 0.005] };
export function growthCapKg(lift, settings, e1rm) {
  const best = Number(settings?.[lift + 'Best']) || 0;
  const [lo, hi] = GROWTH_CAP[lift] || [0.01, 0.005];
  return (best || e1rm) * (best && e1rm < best * RETRAIN_END ? lo : hi);
}
const nextDay = (iso) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10); };

/** 리프트의 현재 e1RM. 기록 기반 추정치(재훈련 모드 포함)를 세션마다 따라가되
 *  주당 상승 폭을 GROWTH_CAP으로 제한 (좋은 하루 한 번에 처방이 튀지 않게). 하락은 그대로 반영 */
export function liftE1rm(lift, logs, settings, beforeDate = '9999-12-31') {
  const raw = rawE1rm(lift, logs, settings, beforeDate);
  if (!raw.n) return raw;
  // 처음 3세션은 보정 구간(설정 1RM이 실제와 다를 수 있음): 상한 없이 기록을 그대로 따라감
  const all = [...new Set(logs.filter((l) => l.lift === lift && l.date < beforeDate && !l.pain && logE1rm(l)).map((l) => l.date))].sort();
  if (all.length <= 3) return raw;
  const dates = all.slice(Math.max(2, all.length - 16));
  let cap = null;
  let prev = null;
  for (const d of dates) {
    const v = d === dates.at(-1) ? raw.e1rm : rawE1rm(lift, logs, settings, nextDay(d)).e1rm;
    cap = cap == null ? v : Math.min(v, cap + (growthCapKg(lift, settings, cap) * daysBetween(prev, d)) / 7);
    prev = d;
  }
  if (cap >= raw.e1rm - 1e-9) return raw;
  const best = retrainOf(lift, settings);
  return { ...raw, e1rm: cap, source: `${raw.source} · 주당 상승 상한`, capped: true, uncapped: raw.e1rm, retrain: !!best && cap < best * RETRAIN_END, best: best || undefined };
}

// 재훈련 모드: 예전 최고 기록(설정)의 90% 미만이면 근육 기억을 믿고 빠르게 회복.
// 3세션 중앙값 대신 최근 2세션 중 좋은 값을 쓰되 90% 지점을 넘기지 않음 (마지막 10%는 일반 속도)
export const RETRAIN_END = 0.9;
export function retrainOf(lift, settings) {
  const best = Number(settings?.[lift + 'Best']) || 0;
  return best > 0 && settings?.retrain !== 'off' ? best : 0;
}
function rawE1rm(lift, logs, settings, beforeDate) {
  const base = baseE1rm(lift, logs, settings, beforeDate);
  const best = retrainOf(lift, settings);
  if (!best || !base.n || base.e1rm >= best * RETRAIN_END) return { ...base, retrain: false };
  const recent = recentE1rms(lift, logs, beforeDate).slice(-2);
  const fast = Math.min(Math.max(...recent), best * RETRAIN_END);
  if (fast <= base.e1rm) return { ...base, retrain: true, best };
  return { e1rm: fast, source: `재훈련: 최근 ${recent.length}세션 중 최고`, n: base.n, retrain: true, best };
}

export function readinessOf(checkin) {
  if (!checkin) return null;
  const { sleep = 3, energy = 3, soreness = 3 } = checkin;
  return (Number(sleep) + Number(energy) + (6 - Number(soreness))) / 3;
}

/** 피로 신호 (최근 10일) → 2점 이상이면 쉬기 권장 */
export function fatigueSignals(state, today, runAcwr = null) {
  const logs = state.formLogs.filter((l) => { const d = daysBetween(l.date, today); return d >= 0 && d <= 10; });
  const sig = []; // 수행·주관 신호 (실제로 들어 본 결과, 직접 입력한 컨디션)
  const bio = []; // 생체 신호 (가민 HRV·레디니스·심박, 러닝 부하) — 한 가지 출처라 묶어서 1개로 셈
  const over = logs.filter((l) => l.target?.rpe && Number(l.rpe) - l.target.rpe >= 1).length;
  if (over >= 2) sig.push(`목표보다 RPE가 1 이상 높았던 세션 ${over}회`);
  const pains = logs.filter((l) => l.pain).length;
  if (pains >= 2) sig.push(`통증 보고 ${pains}회`);
  for (const lift of Object.keys(LIFT_KO)) {
    const ls = state.formLogs.filter((l) => l.lift === lift && !l.variation).sort((a, b) => a.date.localeCompare(b.date));
    const es = ls.map(logE1rm).filter(Boolean);
    if (es.length >= 3) {
      const last = es[es.length - 1];
      const best = Math.max(...es.slice(-5, -1));
      if (last < best * 0.95 && daysBetween(ls[ls.length - 1].date, today) <= 10) sig.push(`${LIFT_KO[lift]} 추정 1RM ${Math.round((1 - last / best) * 100)}% 하락`);
    }
  }
  const recent = [];
  for (let i = 0; i <= 4; i++) {
    const d = new Date(today + 'T12:00:00');
    d.setDate(d.getDate() - i);
    const iso = d.toISOString().slice(0, 10);
    const manual = state.checkins?.[iso];
    if (manual) recent.push(readinessOf(manual));
  }
  if (recent.length >= 2 && recent.reduce((a, b) => a + b, 0) / recent.length <= 2.3) sig.push('직접 기록한 컨디션 평균이 낮음');
  if (runAcwr && runAcwr > 1.5) bio.push(`러닝 부하 급증 (ACWR ${runAcwr.toFixed(2)})`);
  bio.push(...garminFatigue(state.garmin?.data?.daily, state.garmin?.data?.profile, today));
  // 쉬기 권장은 실제 수행이 떨어졌거나 본인이 힘들다고 기록했을 때만.
  // 가민 지표만 나쁜 경우(HRV·레디니스 등)는 경고만 (몸 상태는 본인이 더 잘 앎)
  const counted = sig.length + (bio.length ? 1 : 0);
  return { score: sig.length + bio.length, signals: [...sig, ...bio], perf: sig, bio, deload: sig.length >= 1 && counted >= 2 };
}

// 오늘 통증 부위가 이 리프트와 관련되는지
const PAIN_AREAS = { squat: ['무릎', '허리', '고관절'], deadlift: ['허리', '고관절', '무릎'], bench: ['어깨', '팔꿈치', '손목'], ohp: ['어깨', '팔꿈치', '허리'] };

/** 지난 7일 안의 통증 기록이나 오늘 통증 부위가 이 리프트와 관련되면 대체 운동 */
export function painSwapOf(lift, logs, checkin, date) {
  const area = checkin?.pain;
  if (area && PAIN_AREAS[lift].includes(area)) return { name: PAIN_SWAP[lift][0], why: `${area} 통증` };
  const prev = lastLog(lift, logs, date);
  return prev?.pain && daysBetween(prev.date, date) <= 7 ? { name: PAIN_SWAP[lift][0], why: '지난 세션 통증' } : null;
}
const lastLog = (lift, logs, date) => logs.filter((l) => l.lift === lift && l.date < date && !l.variation).sort((a, b) => b.date.localeCompare(a.date))[0];

/** 지난 세트의 자세 결함 → 큐와 보조 운동 */
export function techniqueOf(lift, logs, date) {
  const prev = lastLog(lift, logs, date);
  const fix = prev && pickFix(lift, flagsOf((prev.issues || prev.videoSummary || []).map((i) => i.text || i)));
  return fix ? { cue: fix.cue, acc: fix.acc || [] } : null;
}
export const recentCount = (lift, logs, before) => recentE1rms(lift, logs, before).length;

// ---------- 가민 회복 데이터 ----------
const band = (v, cuts) => (v == null ? null : cuts.findIndex((c) => v < c) === -1 ? 5 : cuts.findIndex((c) => v < c) + 1);

/** 가민 하루 지표 → 컨디션 체크인 (직접 기록이 없을 때 사용). 근육통은 측정 불가라 보통(3) */
export function garminCheckin(day) {
  if (!day) return null;
  // 수면: 수면 점수 우선, 없으면 수면 시간
  const sleep = day.sleepScore != null ? band(day.sleepScore, [50, 65, 75, 85]) : band(day.sleepHours, [5, 6, 7, 8]);
  // 에너지: 트레이닝 레디니스 → 기상 바디 배터리 → 하루 최고 바디 배터리
  let energy = null;
  if (day.readiness != null) energy = band(day.readiness, [25, 45, 60, 75]);
  else if (day.bbWake != null || day.bbHigh != null) energy = band(day.bbWake ?? day.bbHigh, [30, 50, 65, 80]);
  if (sleep == null && energy == null) return null;
  return { sleep: sleep ?? 3, energy: energy ?? 3, soreness: 3, pain: '', source: 'garmin' };
}

/** 가민 지표 기반 피로 신호 (최근 며칠) */
export function garminFatigue(daily = {}, profile = {}, today) {
  const sig = [];
  const days = Object.keys(daily).filter((d) => d <= today).sort();
  const last = (n) => days.slice(-n).map((d) => daily[d]);
  const hrvBad = last(5).filter((x) => /LOW|UNBALANCED|POOR/i.test(x.hrvStatus || '')).length;
  if (hrvBad >= 3) sig.push(`HRV 낮음·불균형 ${hrvBad}일 (최근 5일)`);
  const lowReady = last(3).filter((x) => x.readiness != null && x.readiness < 35).length;
  if (lowReady >= 2) sig.push(`가민 트레이닝 레디니스 낮음 ${lowReady}일 (최근 3일)`);
  const base = days.slice(-33, -3).map((d) => daily[d].restingHr).filter(Number.isFinite).sort((a, b) => a - b);
  if (base.length >= 10) {
    const med = base[Math.floor(base.length / 2)];
    const high = last(3).filter((x) => x.restingHr >= med + 5).length;
    if (high >= 2) sig.push(`안정시 심박이 평소(${med})보다 5 이상 높음 ${high}일`);
  }
  if (/OVERREACHING|STRAINED|UNPRODUCTIVE/i.test(profile.trainingStatus || '')) sig.push(`가민 트레이닝 상태: ${profile.trainingStatus}`);
  return sig;
}
