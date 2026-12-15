// 로컬 저장소(브라우저 localStorage) 기반 상태 관리
const KEY = 'workout-app-v1';

export function todayISO(d = new Date()) {
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 10);
}

// 이번 주 월요일을 기본 시작일로 사용
function thisMonday() {
  const d = new Date();
  const day = (d.getDay() + 6) % 7; // 월=0
  d.setDate(d.getDate() - day);
  return todayISO(d);
}

export function defaultState() {
  return {
    settings: {
      squat1rm: 140,
      bench1rm: 100,
      deadlift1rm: 180,
      ohp1rm: 60,
      ohpMinKg: 60, // 오버헤드프레스 최소 훈련 중량 (0이면 제한 없음)
      ohpRef6: 60, // 오버헤드프레스 기준 무게: 6회 (RPE 8) — 비우면 1RM·표준 RPE 표 사용
      ohpRef3: 70, // 3회 (RPE 8)
      // 이전 최고 기록 (그래프 점선·회복률 표시용, 0이면 표시 안 함)
      squatBest: 180,
      benchBest: 145,
      deadliftBest: 220,
      ohpBest: 0,
      retrain: 'on',
      // 처방 무게 보정 (kg, 종목별 가감)
      squatAdjKg: 10,
      benchAdjKg: 0,
      deadliftAdjKg: 0,
      ohpAdjKg: 0,
      tmPercent: 90,
      minPlate: 1.25, // 가장 작은 원판 (한쪽, kg) → 무게 단위 = ×2
      weeklyKm: 20, // 가민 기록이 없을 때만 사용
      fiveK: '25:00',
      hrMax: 190,
      hrRest: 60,
      startDate: thisMonday(),
      formPreset: 'balanced',
      formView: 'side',
      customThresholds: {},
    },
    formLogs: [],
    runLogs: [],
    done: {},
    checkins: {},
    coach: { deloadWeeks: [], deloadNotes: {} },
    garmin: {
      url: 'data/garmin.enc.json',
      passphrase: '',
      lastSync: null,
      updated: null,
      vo2max: null,
      restingHr: null,
    },
  };
}

// 일회성 설정 변경 (이미 저장된 설정에도 적용). 바뀌었으면 true
// plateRev 2: 1.25kg 원판 구매 → 무게 단위 2.5kg
export function migrateSettings(s) {
  if (!s || s.plateRev >= 2) return false;
  s.minPlate = 1.25;
  s.plateRev = 2;
  return true;
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    return {
      ...base,
      ...parsed,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      garmin: { ...base.garmin, ...(parsed.garmin || {}) },
    };
  } catch {
    return defaultState();
  }
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
