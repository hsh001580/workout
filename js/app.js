import { load, save, todayISO, uid, defaultState, migrateSettings } from './storage.js';
import { progOf, slotAt, withRest, sessionFor, weekPlan, didLift, lastDone, missedSince, shiftToToday, baseSuggestions, attempts, expected, titleOf, peakOf, addDays, dowOf, LIFT_KEYS, fmtPace, fmtDuration, parseTime } from './program.js';
import { CHECKLIST, checklistScore, LIFT_LABEL } from './form-analysis.js';
import { evaluateForm, VIEWS } from './form-eval.js';
import { getThresholds, PRESETS, THRESHOLD_META } from './thresholds.js';
import { estimate1RM } from './bar-analysis.js';
import { evaluateRun, runStats, RUN_TYPES, hrFitness, predictTime, hrPaces } from './run-analysis.js';
import { fetchGarmin, toRunLog } from './garmin.js';
import { importGarminFile, isSameRun } from './garmin-import.js';
import { syncOnce, loadSyncConf, saveSyncConf } from './sync.js';
import { e1rmTrend, rpeTrend, aerobicTrend, weeklyLoad, LIFTS } from './trends.js';
import { liftE1rm, fatigueSignals, LIFT_KO, garminCheckin, readinessOf, plateStep } from './coach.js';

const state = load();
if (migrateSettings(state.settings)) save(state);
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const scoreClass = (s) => (s >= 85 ? 's-good' : s >= 65 ? 's-warn' : 's-bad');
let editGen = 0;
const persist = () => { save(state); editGen++; scheduleSync(); };

// ---------- 기기 간 동기화 ----------
let syncTimer = null;
let syncing = null;
function scheduleSync(delay = 4000) {
  if (!loadSyncConf().token) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(false), delay);
}
async function runSync(manual) {
  const conf = loadSyncConf();
  if (!conf.token || !conf.pass) return;
  if (syncing) return syncing;
  const status = document.querySelector('#syncStatus');
  if (!navigator.onLine) { if (status) status.textContent = '오프라인: 연결되면 자동으로 동기화합니다.'; return; }
  syncing = (async () => {
    try {
      if (status) status.textContent = '동기화 중…';
      const gen = editGen;
      const r = await syncOnce(state, conf);
      if (gen !== editGen) {
        // 동기화하는 동안 새로 기록함 → 덮어쓰지 않고 곧 다시 동기화
        saveSyncConf({ ...conf, gistId: r.conf.gistId });
        scheduleSync(500);
        return;
      }
      saveSyncConf(r.conf);
      if (r.state) {
        Object.assign(state, r.state);
        // 다른 기기의 옛 설정에 없는 항목(새로 생긴 설정)은 기본값으로 채움
        state.settings = { ...defaultState().settings, ...state.settings };
        migrateSettings(state.settings);
        save(state);
        rerenderActive();
        // 설정 탭을 보고 있으면 입력란도 갱신 (옛 값으로 다시 저장해 덮어쓰는 것 방지)
        if (document.querySelector('.tabs button.active')?.dataset.tab === 'settings') fillSettings();
      }
      if (status) status.textContent = `동기화 완료 ${new Date(r.conf.lastSync).toLocaleString('ko-KR')}${r.state ? ' · 다른 기기 기록 반영됨' : ''}`;
    } catch (err) {
      if (status) status.textContent = `동기화 실패: ${err.message}`;
      if (manual) alert(`동기화 실패: ${err.message}`);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}
const gdata = () => state.garmin.data || { daily: {}, activities: [], profile: {} };
const stats = (date = new Date()) => {
  const s = runStats(state.runLogs, date, state.garmin.vo2max);
  const p = gdata().profile;
  // 가민 레이스 예측이 있으면 훈련 페이스 기준으로 사용 (VO2max 환산보다 개인화됨)
  if (s && p?.racePredictions?.time5K) { s.fiveKSec = p.racePredictions.time5K; s.vo2Source = '가민 레이스 예측'; }
  // 오래 쉬었다 복귀: 최근 러닝의 페이스·심박으로 본 지금 체력이 더 낮으면 그걸 기준으로 (예전 체력 기준 페이스는 너무 빠름)
  const hf = s && hrFitness(state.runLogs, state.settings, date);
  if (hf) {
    const t = Math.round(predictTime(hf.vo2, 5000));
    s.hrVo2 = hf.vo2;
    if (!s.fiveKSec || t > s.fiveKSec) { s.fiveKSec = t; s.vo2 = hf.vo2; s.vo2Source = `최근 러닝 ${hf.n}회 페이스·심박`; s.paces = hrPaces(hf.vo2); }
  }
  return s;
};
function fbList(items) {
  return `<ul class="fb">${items.map((i) => `<li class="${i.level}">${esc(i.text)}</li>`).join('')}</ul>`;
}

// ---------- 탭 ----------
// 상단 탭으로 세트 기록에 들어가면 날짜는 오늘로 (지난 날짜 기록은 '그 날짜로 기록' 버튼이나 날짜 칸으로)
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tab === 'form' && $('#formDate').value !== todayISO()) { $('#formDate').value = todayISO(); prefillForm(); }
  showTab(b.dataset.tab);
}));
function showTab(name, keepWeek = false) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'today') renderToday();
  if (name === 'program') { viewWeek = keepWeek ? viewWeek : null; renderWeek(); }
  if (name === 'run') renderGarminRuns();
  if (name === 'history') renderHistory();
  if (name === 'settings') fillSettings();
  window.scrollTo(0, 0);
}
function rerenderActive(keepScroll = false) {
  const y = scrollY;
  const active = document.querySelector('.tabs button.active')?.dataset.tab;
  if (active && active !== 'settings' && active !== 'form') showTab(active, true);
  if (keepScroll) scrollTo(0, y);
}

// ---------- 프로그램 ----------
const opts = () => ({ stats: stats(), today: todayISO() });
const md = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8))}`;
let viewWeek = null; // null = 오늘이 있는 주
const currentWeek = () => { const p = progOf(state); const t = todayISO(); const s = slotAt(p, t); return s ? Math.floor(s.n / 7) + 1 : t < p.start ? 1 : 12; };
const setProg = (patch) => { state.coach = state.coach || {}; const p = progOf(state); state.coach.prog = { ...(state.coach.prog || {}), start: p.start, rests: p.rests, ...patch }; persist(); };

const PLATE = { 25: ['#c8102e', 46], 20: ['#1552b0', 46], 15: ['#f0b400', 41], 10: ['#2c8a43', 35], 5: ['#f4f4f2', 27], 2.5: ['#c8102e', 22], 1.25: ['#9aa0a8', 18], 0.5: ['#d8dbe0', 14] };
function plateHTML(kg) {
  let x = (kg - 20) / 2;
  const out = [];
  const min = Number(state.settings.minPlate) || 1.25;
  for (const p of [25, 20, 15, 10, 5, 2.5, 1.25, 0.5]) while (p >= min && x >= p - 1e-9) { out.push(p); x -= p; }
  return `<div class="bar" role="img" aria-label="한쪽 원판 ${out.join(', ') || '없음'}"><u></u><s></s>${out.map((p) => `<i style="height:${PLATE[p][1]}px;background:${PLATE[p][0]}"></i>`).join('')}<span>한쪽 ${out.join(' + ') || '빈 봉'}</span></div>`;
}
const rpeText = (r) => `RPE ${r}${r <= 5 ? ' 이하' : ''}`;
const itemKey = (iso, it, i) => `${iso}-${it.type}-${it.lift || it.runType || 'acc'}-${i}`;

function itemHTML(it, key) {
  const done = key && state.done[key];
  let body = '';
  if (it.type === 'lift') {
    body = it.attempts
      ? `<div class="big">${it.attempts.join(' → ')}kg</div><div class="n">세 번째는 두 번째가 RPE 9 이하였을 때만. 시도 사이 5분 이상 쉬기</div>`
      : `${it.single ? `<div class="single">먼저 싱글 <b>${it.single.kg}kg × 1</b> · ${rpeText(it.single.rpe)}</div>` : ''}
        <div class="big">${it.kg}kg <span>× ${it.reps}회 × ${it.sets}세트</span></div><div class="n">${rpeText(it.rpe)}</div>${it.kind === 'heavy' ? plateHTML(it.kg) : ''}
        ${it.back ? `<div class="back">백오프 <b>${it.back.kg}kg × ${it.back.reps}회 × ${it.back.sets}세트</b></div>` : ''}`;
    body += [...it.notes, ...it.cues].map((x) => `<div class="tip">${esc(x)}</div>`).join('');
  } else if (it.type === 'hyp') {
    body = `<ul class="acc">${it.list.map((a) => `<li><span>${esc(a.name)}</span><b>${esc(a.reps)}회 × ${a.sets}</b></li>`).join('')}</ul><div class="n">2회 남기고 멈추기${it.extra ? ` · 자세 보완으로 추가: ${esc(it.extra)}` : ''}</div>`;
  } else {
    body = `<div class="big">${esc(it.head)}</div><div class="n">${esc(it.detail)}</div>${it.pace ? `<div class="n">${esc(it.pace)}</div>` : ''}`;
  }
  return `<div class="item ${it.type} ${it.kind || ''}${done ? ' done' : ''}">
    <div class="item-h"><span class="t">${esc(it.title)}</span>${key ? `<label class="check"><input type="checkbox" data-done="${key}" ${done ? 'checked' : ''} aria-label="${esc(it.title)} 완료"/><span>완료</span></label>` : ''}</div>
    ${body}
  </div>`;
}
const itemsHTML = (d) => d.items.map((it, i) => itemHTML(it, itemKey(d.date, it, i))).join('');
// 접힌 카드의 한 줄 요약
function briefHTML(d) {
  const main = d.items.filter((i) => i.type !== 'hyp').map((i) => (i.type === 'run' ? `${i.title} ${i.head}` : i.attempts ? i.title : `${i.kind === 'heavy' ? '' : `${i.title.replace(/ \(.*/, '')} `}${i.back ? `${i.kg}kg × ${i.reps}, 백오프 ${i.back.kg}kg × ${i.back.reps} × ${i.back.sets}세트` : `${i.kg}kg × ${i.reps} × ${i.sets}세트`}`));
  return main.map((x) => `<span>${esc(x)}</span>`).join('');
}
function bindDone(root) {
  root.querySelectorAll('[data-done]').forEach((c) => c.addEventListener('change', () => {
    if (c.checked) state.done[c.dataset.done] = true; else delete state.done[c.dataset.done];
    c.closest('.item').classList.toggle('done', c.checked);
    persist();
  }));
}

// 휴식 넣기·빼기: 이미 한 운동보다 앞쪽 일정은 건드리지 않음
function setRests(rests, msg) {
  const before = progOf(state).rests;
  setProg({ rests });
  rerenderActive(true);
  toast(msg, () => { setProg({ rests: before }); rerenderActive(true); });
}
const changeRest = (n, k) => setRests(withRest(progOf(state), n, k), k > 0 ? '휴식을 넣었습니다. 뒤 일정이 하루씩 밀렸습니다.' : '휴식을 뺐습니다. 뒤 일정이 하루씩 당겨졌습니다.');
let toastTimer = null;
function toast(text, undo) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>되돌리기</button>' : ''}`;
  el.classList.add('on');
  el.querySelector('button')?.addEventListener('click', () => { el.classList.remove('on'); undo(); });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 6000);
}
function bindRest(root) {
  root.querySelectorAll('[data-rest]').forEach((b) => b.addEventListener('click', () => changeRest(Number(b.dataset.rest), Number(b.dataset.k))));
}

function runBasisText() {
  const s = stats();
  if (!s) return '러닝 시간은 최근 30일 최장 러닝에서 10%씩 늘립니다. 기록이 없으면 10분에서 시작합니다.';
  return `러닝 시간은 최근 30일 최장 러닝에서 10%씩 늘립니다. 최근 4주 평균 ${s.avg4}km${s.vo2 ? ` · ${esc(s.vo2Source)} ${s.vo2.toFixed(1)}` : ''}`;
}

function renderWeek() {
  const today = todayISO();
  const now = currentWeek();
  const wk = viewWeek ?? now;
  const w = weekPlan(state, wk, opts());
  const last = lastDone(state, today);
  const p = w.prog;
  $('#weekBars').innerHTML = Array.from({ length: 12 }, (_, i) => {
    const v = peakOf(i + 1);
    return `<button data-week="${i + 1}" aria-pressed="${wk === i + 1}" class="${now === i + 1 ? 'now' : ''}" aria-label="${i + 1}주차, 스쿼트 최고 ${Math.round(v * 100)}%"><i style="height:${Math.round(12 + ((v - 0.72) / 0.33) * 44)}px"></i>${i + 1}</button>`;
  }).join('');
  $('#weekBars').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { viewWeek = Number(b.dataset.week); renderWeek(); }));
  $('#weekTitle').textContent = `${wk}주차 · ${w.phase.name}`;
  $('#weekMeta').innerHTML = `${md(w.from)} ~ ${md(w.to)}. ${esc(w.phase.text)}<br>1RM 측정일 <b>${md(w.testDate)} ${dowOf(w.testDate)}</b>${w.restDays ? ` · 넣은 휴식 ${w.restDays}일` : ''}`;
  $('#weekGrid').innerHTML = w.days.map((d) => {
    const isToday = d.date === today;
    const free = d.date > last; // 마지막으로 한 날보다 뒤만 옮길 수 있음
    const did = !d.inserted && !d.rest && didLift(state, d.date);
    const btn = !free ? '' : d.inserted
      ? `<button class="mini" data-rest="${d.n}" data-k="-1">빼기</button>`
      : `<button class="mini" data-rest="${d.n}" data-k="1" aria-label="${md(d.date)} ${esc(d.title)} 앞에 휴식 넣기">앞에 휴식</button>`;
    return `<article class="day${isToday ? ' today' : ''}${d.rest ? ' rest' : ''}">
      <header><div class="date"><b>${md(d.date)}</b><span>${isToday ? '오늘' : d.name}</span></div><h3>${esc(d.title)}${did ? ' <span class="ok">✓</span>' : ''}</h3>${btn}</header>
      ${d.rest ? '' : `<details ${isToday ? 'open' : ''}><summary><span class="brief">${briefHTML(d)}</span></summary>${itemsHTML(d)}</details>`}
    </article>`;
  }).join('');
  $('#progSettings').innerHTML = `<summary><h2>시작일 · 기준 1RM</h2></summary>
    <p class="muted">모든 무게는 이 1RM으로 계산합니다. 처음 값은 시작일 전까지의 세트 기록으로 추정했습니다. 예전 최고 기록이 아니라 지금 들 수 있는 무게로 두세요.</p>
    <div class="grid2">
      <label>시작일 <input type="date" id="progStart" value="${p.start}" /></label>
      ${LIFT_KEYS.map((l) => `<label>${esc(LIFT_LABEL[l])} (kg)${p.auto[l] ? ' · 자동' : ''} <input type="number" step="2.5" min="20" max="500" inputmode="decimal" data-base="${l}" value="${p.base[l]}" /></label>`).join('')}
    </div>
    <p class="muted">${runBasisText()}</p>`;
  $('#progStart').addEventListener('change', (e) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) return;
    if (!confirm('시작일을 바꾸면 넣은 휴식이 지워지고 1일차가 그날로 옮겨집니다. 바꿀까요?')) { renderWeek(); return; }
    setProg({ start: e.target.value, rests: {} });
    viewWeek = null;
    renderWeek();
  });
  $('#progSettings').querySelectorAll('[data-base]').forEach((i) => i.addEventListener('change', () => {
    const v = Number(i.value);
    if (v >= 20 && v <= 500) setBase(i.dataset.base, v);
    renderWeek();
  }));
  bindDone($('#weekGrid'));
  bindRest($('#weekGrid'));
}
function setBase(lift, kg) {
  const cur = state.coach.prog || {};
  setProg({ base: { ...(cur.base || {}), [lift]: kg }, baseAt: { ...(cur.baseAt || {}), [lift]: todayISO() } });
}

// ---------- 오늘 ----------
// 세트 기록의 처방: 기록 날짜의 그 종목 (본세트 우선)
function formRx(lift) {
  const list = sessionFor(state, formDateISO(), opts()).items.filter((i) => i.type === 'lift' && i.lift === lift);
  return list.find((i) => i.kind === 'heavy') || list[0];
}

function renderToday() {
  const today = todayISO();
  const s = sessionFor(state, today, opts());
  const lifts = s.items.filter((i) => i.type === 'lift' && i.kind === 'heavy' && !i.variation);
  const formToday = state.formLogs.filter((l) => l.date === today);
  const runToday = state.runLogs.filter((l) => l.date === today);
  const touched = didLift(state, today);
  const missed = missedSince(state, today);
  const yest = addDays(today, -1);

  let action = '';
  if (s.inserted) action = lastDone(state, today) === today ? '' : `<button class="mini" data-rest="${s.n}" data-k="-1">휴식 빼고 오늘 운동</button>`;
  else if (!s.outside && !touched && !s.rest) action = `<button class="mini" data-rest="${s.n}" data-k="1">오늘 쉬기</button>`;

  const missedHTML = missed ? `<div class="notice"><b>${md(missed.date)} ${esc(titleOf(missed.n))}</b> 기록이 없습니다.
    <div class="row"><button class="primary" id="missShift">안 했음 → 오늘로 옮기기</button><button id="missDid">했음</button><button class="link" data-go="form" data-date="${missed.date}">그날 날짜로 기록</button></div></div>` : '';

  const sug = baseSuggestions(state, today).map((x) => `<div class="notice"><b>${esc(LIFT_LABEL[x.lift])} 기준 1RM ${x.from} → ${x.to}kg</b><br>최근 ${x.n}세션 기록으로는 약 ${x.est}kg입니다.
    <div class="row"><button class="primary" data-setbase="${x.lift}" data-kg="${x.to}">적용</button><button class="link" data-setbase="${x.lift}" data-kg="${x.from}">그대로 두기</button></div></div>`).join('');

  const todo = [];
  const pending = lifts.filter((l) => !formToday.some((f) => f.lift === l.lift));
  if (pending.length) todo.push(`<button class="primary wide" data-go="form" data-lift="${pending[0].lift}">${pending.map((l) => esc(LIFT_LABEL[l.lift])).join('·')} 세트 기록하기</button>`);

  // 다음 날 미리보기
  const nx = sessionFor(state, addDays(today, 1), opts());
  const nextHTML = nx.outside ? '' : `<div class="card next"><span class="muted">내일 ${md(nx.date)} ${nx.name}</span><h3>${esc(nx.title)}</h3><div class="brief">${briefHTML(nx)}</div></div>`;

  const manualCk = state.checkins?.[today];
  const gToday = gdata().daily[today];
  const ck = manualCk || garminCheckin(gToday);
  const sel = (name, label, hint) => `<label>${label} <select data-ck-field="${name}">${[1, 2, 3, 4, 5].map((v) => `<option value="${v}" ${(ck?.[name] ?? 3) == v ? 'selected' : ''}>${v}</option>`).join('')}</select><span class="muted">${hint}</span></label>`;
  const ready = ck ? readinessOf(ck).toFixed(1) : null;
  const fat = fatigueSignals(state, today, stats()?.acwr);
  const fatigueHTML = fat.score ? `<ul class="fb">${fat.signals.map((x) => `<li class="warn">${esc(x)}</li>`).join('')}<li class="info">${fat.deload ? '피로가 쌓였습니다. 하루 쉬거나, 오늘은 세트를 절반만 하세요.' : '수행이 평소와 같으면 계획대로 하세요.'}</li></ul>` : '';
  const checkinCard = `<details class="card"><summary><h2>컨디션${ck ? ` ${ready}/5` : ' 기록'}</h2><span class="muted">${ck ? `${ck.source === 'garmin' ? '가민 자동 · ' : ''}수면 ${ck.sleep} · 에너지 ${ck.energy}${ck.pain ? ` · ${esc(ck.pain)} 통증` : ''}` : '낮으면 오늘 무게와 세트를 줄입니다'}</span></summary>
      <div class="grid2">
        ${sel('sleep', '수면', '5가 아주 좋음')}
        ${sel('energy', '에너지', '5가 넘침')}
        ${sel('soreness', '근육통', '5가 심함')}
        <label>통증 부위 <select data-ck-field="pain">${['', '허리', '무릎', '고관절', '어깨', '팔꿈치', '손목'].map((v) => `<option value="${v}" ${(ck?.pain ?? '') === v ? 'selected' : ''}>${v || '없음'}</option>`).join('')}</select></label>
      </div>
      <button id="saveCheckin" class="primary">${ck ? '수정' : '저장'}</button></details>${garminCard(gToday)}${fatigueHTML ? `<div class="card"><h2>피로 신호</h2>${fatigueHTML}</div>` : ''}`;

  let main;
  if (s.outside === 'after') {
    const a = attempts(expected(progOf(state), 'ohp', 12), plateStep(state.settings));
    main = `<p>12주를 마쳤습니다. 이틀 쉰 뒤 OHP도 재 보세요: <b>${a.join(' → ')}kg</b></p><p class="muted">새로 시작하면 그동안의 기록으로 기준 1RM을 다시 계산합니다.</p><button class="primary wide" id="restart">다음 12주 시작</button>`;
  } else if (s.outside === 'before') main = `<p>${md(progOf(state).start)}에 시작합니다. 시작일은 주간 화면 아래에서 바꿀 수 있습니다.</p>`;
  else if (s.rest) main = `<p class="restmsg">${s.inserted && touched ? '완전 휴식 날에 운동해서 휴식을 내일로 옮겼습니다. 뒤 일정도 하루씩 밀립니다.' : s.inserted ? '직접 넣은 휴식입니다. 순서는 그대로 하루 밀립니다.' : s.week === 12 ? '측정을 앞두고 쉽니다. 걷기 정도만 하세요.' : '다음 스쿼트를 위해 비웁니다. 가벼운 산책은 괜찮습니다.'}</p>`;
  else main = itemsHTML(s);

  $('#tab-today').innerHTML = `
    <div class="hero"><div><p>${md(today)} ${s.name}요일${s.week ? ` · ${s.week}주차 ${esc(s.phase.name)}` : ''}</p><h2>${esc(s.title)}</h2></div>${action}</div>
    ${missedHTML}
    <div class="card session">${main}${todo.join('')}</div>
    ${sug}
    ${formToday.length || runToday.length ? `<div class="card"><h2>오늘 기록</h2>
      ${formToday.map((f) => `<div class="line"><span>${esc(LIFT_LABEL[f.lift])} ${f.weight ? `${esc(f.weight)}kg × ${esc(f.reps)}` : ''}</span><span class="badge ${scoreClass(f.score)}">${f.score}</span></div>`).join('')}
      ${runToday.map((r) => `<div class="line"><span>${esc(RUN_TYPES[r.type])} ${esc(r.distanceKm)}km</span><span class="badge ${scoreClass(r.result.score)}">${r.result.score}</span></div>`).join('')}
      ${touched ? `<button class="link" id="toYesterday">어제(${md(yest)}) 한 웨이트입니다 → 옮기기</button>` : ''}</div>`
    : touched ? `<p class="center"><button class="link" id="toYesterday">오늘 체크한 웨이트가 어제(${md(yest)}) 한 것이면 옮기기</button></p>` : ''}
    ${nextHTML}
    ${checkinCard}`;
  const T = $('#tab-today');
  bindDone(T);
  bindRest(T);
  $('#missShift')?.addEventListener('click', () => setRests(shiftToToday(state, today), `${titleOf(missed.n)}부터 오늘로 옮겼습니다.`));
  $('#missDid')?.addEventListener('click', () => { state.done[`${missed.date}-lift-manual`] = true; persist(); renderToday(); });
  T.querySelectorAll('[data-setbase]').forEach((b) => b.addEventListener('click', () => { setBase(b.dataset.setbase, Number(b.dataset.kg)); renderToday(); }));
  $('#restart')?.addEventListener('click', () => {
    if (!confirm('오늘을 1일차로 새 12주를 시작할까요?')) return;
    state.coach.prog = { start: today, rests: {} };
    persist();
    viewWeek = null;
    renderToday();
  });
  $('#toYesterday')?.addEventListener('click', () => {
    if (!confirm(`오늘 날짜의 웨이트 기록과 완료 체크를 어제(${md(yest)})로 옮길까요?`)) return;
    state.formLogs.forEach((f) => { if (f.date === today) f.date = yest; });
    for (const k of Object.keys(state.done).filter((x) => x.startsWith(today + '-') && /-(lift|hyp)-/.test(x))) { delete state.done[k]; state.done[yest + k.slice(10)] = true; }
    persist();
    renderToday();
  });
  $('#saveCheckin').addEventListener('click', () => {
    const c = {};
    document.querySelectorAll('[data-ck-field]').forEach((el) => { c[el.dataset.ckField] = el.dataset.ckField === 'pain' ? el.value : Number(el.value); });
    state.checkins = state.checkins || {};
    state.checkins[today] = c;
    persist();
    renderToday();
  });
  T.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
    $('#formDate').value = b.dataset.date || today;
    const first = b.dataset.lift || sessionFor(state, $('#formDate').value, opts()).items.find((i) => i.type === 'lift')?.lift;
    if (first) $('#formLift').value = first;
    prefillForm();
    updateGuide();
    showTab(b.dataset.go);
  }));
}

// ---------- 자세 평가 ----------
const T = () => getThresholds(state.settings);

function renderChecklist() {
  const lift = $('#formLift').value;
  $('#formChecklist').innerHTML = CHECKLIST[lift].map((c, i) => `<label><input type="checkbox" data-ck="${i}" /> ${esc(c)}</label>`).join('');
}
// 오늘 처방된 무게/반복을 기본값으로
// 기록 날짜: 기본 오늘. 지난 날짜를 고르면 그날 처방을 기준으로 기록 (로테이션은 바뀌지 않음)
const formDateISO = () => { const v = $('#formDate').value; const t = todayISO(); return v && v <= t ? v : t; };
function prefillForm() {
  renderChecklist();
  const lift = $('#formLift').value;
  const it = formRx(lift);
  if (it) { $('#formReps').value = it.reps; $('#formWeight').value = it.kg; $('#formSets').value = it.sets || 1; }
}
function updateGuide() {
  const v = $('#formView').value;
  const benchNote = $('#formLift').value === 'bench' && v === 'oblique' ? ' (벤치: 머리 쪽 위 대각선)' : $('#formLift').value === 'bench' && v === 'obliqueFront' ? ' (벤치: 발 쪽 위 대각선)' : '';
  $('#viewGuide').textContent = `📷 ${VIEWS[v].guide}${benchNote}`;
}
$('#formLift').addEventListener('change', () => { prefillForm(); updateGuide(); });
$('#formDate').addEventListener('change', () => prefillForm());
$('#formView').addEventListener('change', () => { state.settings.formView = $('#formView').value; persist(); updateGuide(); });

let videoFile = null;
let plate = null;
let plateClicks = [];

function drawPlateMarks() {
  const v = $('#formVideoEl');
  const c = $('#formCanvas');
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const w = Math.max(3, c.width / 200);
  ctx.strokeStyle = '#facc15';
  ctx.fillStyle = '#facc15';
  ctx.lineWidth = w;
  if (plateClicks[0]) { ctx.beginPath(); ctx.arc(plateClicks[0].x, plateClicks[0].y, w * 2, 0, Math.PI * 2); ctx.fill(); }
  if (plate) { ctx.beginPath(); ctx.arc(plate.cx, plate.cy, plate.rPx, 0, Math.PI * 2); ctx.stroke(); }
  $('#plateState').textContent = plate ? `✓ 원판 지정됨 (반지름 ${Math.round(plate.rPx)}px)` : plateClicks.length ? '② 원판 위쪽 가장자리를 탭하세요' : '① 원판 중심을 탭하세요';
}
function resetPlate() {
  stopPlayback(); // 원판 지정 표시를 덮어쓰지 않도록
  plate = null;
  plateClicks = [];
  $('#videoWrap').classList.add('picking');
  drawPlateMarks();
}
$('#plateReset').addEventListener('click', resetPlate);
$('#formCanvas').addEventListener('click', (e) => {
  if (!$('#videoWrap').classList.contains('picking')) return;
  const v = $('#formVideoEl');
  const rect = e.target.getBoundingClientRect();
  const pt = { x: ((e.clientX - rect.left) / rect.width) * v.videoWidth, y: ((e.clientY - rect.top) / rect.height) * v.videoHeight };
  plateClicks.push(pt);
  if (plateClicks.length === 2) {
    const [c, edge] = plateClicks;
    const r = Math.abs(edge.y - c.y) || Math.hypot(edge.x - c.x, edge.y - c.y); // 대각선 촬영 시 세로 반지름이 실제 반지름
    if (r > 5) {
      plate = { cx: c.x, cy: c.y, rPx: r };
      $('#videoWrap').classList.remove('picking');
    } else plateClicks = [];
  }
  drawPlateMarks();
});

$('#formVideo').addEventListener('change', async (e) => {
  videoFile = e.target.files[0] || null;
  stopPlayback();
  lastExtract = null;
  plate = null;
  plateClicks = [];
  if (!videoFile) { $('#videoWrap').classList.add('hidden'); $('#plateStep').classList.add('hidden'); return; }
  const { loadVideo } = await import('./pose.js');
  try {
    await loadVideo($('#formVideoEl'), videoFile);
    $('#videoWrap').classList.remove('hidden');
    $('#plateStep').classList.remove('hidden');
    resetPlate();
  } catch (err) {
    alert(err.message);
    videoFile = null;
  }
});

function setProgress(p, text) {
  const el = $('#formProgress');
  el.classList.remove('hidden');
  el.querySelector('div').style.width = `${Math.round(p * 100)}%`;
  el.querySelector('span').textContent = text;
}

const METRIC = {
  depth: ['깊이비', ''], torso: ['상체각', '°'], knee: ['무릎각', '°'], elbow: ['팔꿈치각', '°'], pause: ['정지', '초'],
  kneeStart: ['시작 무릎각', '°'], hipStart: ['시작 고관절각', '°'], hipTop: ['락아웃 고관절각', '°'], layback: ['상체 젖힘', '°'],
  mcv: ['평균 속도', 'm/s'], peak: ['최고 속도', 'm/s'], midfootCm: ['미드풋 편차', 'cm'], hipMA: ['고관절 모멘트암', 'cm'],
  kneeMA: ['무릎 모멘트암', 'cm'], hipMARise: ['고관절 MA 증가', '%'], lockoutOffsetCm: ['락아웃 바-어깨', 'cm'], travelCm: ['바 수평 이동', 'cm'],
  braceSec: ['반복 전 정지', '초'], torsoJerk: ['상체 급변', '°'],
  lumbarFlex: ['허리 굽힘 변화', '%'], thoracicFlex: ['등 상부 굽힘 변화', '%'], backShift: ['초반 등 각도 변화', '°'], kneeGap: ['바-무릎 거리', ''],
  shoulderAhead: ['어깨-바 앞뒤', ''], leanUp: ['상승 초반 상체 변화', '°'], touch: ['터치 위치', ''], jBack: ['J 경로', ''],
  buttLift: ['엉덩이 들림', '%'], shoulderLift: ['어깨 들림', '%'], elbowAbove: ['팔꿈치-어깨 높이', ''], descentSec: ['하강 시간', '초'], kneeDip: ['무릎 반동', '°'],
  valgusL: ['왼무릎 밸거스', '°'], valgusR: ['오른무릎 밸거스', '°'], kneeToe: ['무릎-발끝 차', '°'], heelCm: ['뒤꿈치 들림', 'cm'],
  flexAsym: ['좌우 굴곡차', '°'], hipShiftCm: ['힙 시프트(+오른쪽)', 'cm'], pelvisTiltCm: ['골반 높이차', 'cm'], trunkRot: ['몸통 회전', '°'],
  barTiltCm: ['바 기울기', 'cm'], flare: ['팔꿈치 벌어짐', '°'], lateralLean: ['옆 기울기', '°'],
};
const metricHTML = (m) => Object.entries(m).filter(([, v]) => v != null && Number.isFinite(v))
  .map(([k, v]) => `<span>${METRIC[k]?.[0] || k} <b>${v}${METRIC[k]?.[1] ?? ''}</b></span>`).join('');

let lastExtract = null; // 마지막 포즈 추출 결과 (구간을 바꿔 다시 분석할 때 재사용)

function runVideoEval(win) {
  const e = lastExtract;
  return evaluateForm({
    frames: e.frames, lift: e.lift, view: e.view, aspect: e.aspect, T: T(),
    bar: e.bar ? { track: e.bar, scale: e.scale } : null,
    expectedReps: Number($('#formReps').value) || 0, window: win, style: state.settings.liftStyle || {}, purpose: state.settings.evalPurpose || 'longevity',
  });
}

// ---------- 분석 결과 재생: 영상 위에 골격·바벨 궤적·회차를 실시간으로 겹쳐 보기 ----------
let playback = null;
let pbRaf = 0;
let poseMod = null;

async function startPlayback(result) {
  if (!lastExtract) return;
  poseMod = poseMod || await import('./pose.js');
  const v = $('#formVideoEl');
  playback = {
    frames: lastExtract.frames,
    bar: result?.barResult?.series || null,
    reps: result?.ok ? result.reps : [],
    lift: lastExtract.lift,
    angles: lastExtract.view === 'side',
  };
  v.playbackRate = Number(document.querySelector('#playbackBar [data-rate].on')?.dataset.rate || 0.5);
  $('#playbackBar').classList.remove('hidden');
  $('#pbReps').innerHTML = playback.reps.map((r) => `<button data-jump="${r.ecc?.[0] ?? r.conc?.[0] ?? 0}">${r.rulePass === false ? '🔴' : ''}${r.rep}</button>`).join('');
  $('#pbReps').querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => { v.currentTime = Math.max(0, Number(b.dataset.jump) - 0.3); }));
  cancelAnimationFrame(pbRaf);
  const loop = () => { drawPlayback(); pbRaf = requestAnimationFrame(loop); };
  loop();
}

function stopPlayback() {
  cancelAnimationFrame(pbRaf);
  playback = null;
  $('#playbackBar').classList.add('hidden');
  const v = $('#formVideoEl');
  if (!v.paused) v.pause();
}

function drawPlayback() {
  if (!playback || !poseMod) return;
  const v = $('#formVideoEl');
  const t = v.currentTime;
  const f = poseMod.interpFrame(playback.frames, t);
  const rep = playback.reps.find((r) => {
    const a = r.ecc?.[0] ?? r.conc?.[0];
    const b = r.conc?.[1] ?? r.ecc?.[1];
    return a != null && b != null && t >= a && t <= b;
  });
  const phase = rep ? (rep.conc && t >= rep.conc[0] ? (playback.lift === 'deadlift' ? '당기기' : '상승') : '하강') : '';
  const label = rep ? `${rep.rep}회차 · ${phase}${rep.mcv ? ` · ${rep.mcv.toFixed(2)}m/s` : ''}` : '';
  poseMod.drawOverlay($('#formCanvas'), v, f, { barPath: playback.bar, label, angles: playback.angles });
  const dur = v.duration || 1;
  if (document.activeElement !== $('#pbSeek')) $('#pbSeek').value = String(Math.round((t / dur) * 1000));
  $('#pbTime').textContent = `${t.toFixed(1)}s / ${dur.toFixed(1)}s`;
  $('#pbPlay').textContent = v.paused ? '▶ 재생' : '⏸ 정지';
}

$('#pbPlay').addEventListener('click', () => {
  const v = $('#formVideoEl');
  if (v.paused) { if (v.ended || v.currentTime >= v.duration - 0.05) v.currentTime = 0; v.play().catch(() => {}); } else v.pause();
});
$('#pbSeek').addEventListener('input', (e) => {
  const v = $('#formVideoEl');
  v.currentTime = (Number(e.target.value) / 1000) * (v.duration || 0);
});
document.querySelectorAll('#playbackBar [data-rate]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#playbackBar [data-rate]').forEach((x) => x.classList.toggle('on', x === b));
  $('#formVideoEl').playbackRate = Number(b.dataset.rate);
}));

async function drawWorst(video) {
  if (!video?.ok || !lastExtract) return;
  const pose = await import('./pose.js');
  const { frames, lift } = lastExtract;
  const worst = video.reps.reduce((a, r) => (r.score < a.score ? r : a), video.reps[0]);
  const kt = video.pts[worst.keyFrame].t;
  const raw = frames.reduce((a, f) => (Math.abs(f.t - kt) < Math.abs(a.t - kt) ? f : a), frames[0]);
  const label = `${worst.rep}회차 ${lift === 'deadlift' || lift === 'ohp' ? '시작 자세' : '최저점'}`;
  await pose.drawKeyFrame($('#formVideoEl'), $('#formCanvas'), raw, label, video.barResult?.series);
}

// 움직임 타임라인: 아래로 갈수록 하단 자세. 회색 = 준비 구간(제외), 색 띠 = 인식된 회차
function timelineHTML(video) {
  const tl = video.timeline;
  const W = 600;
  const H = 150;
  const T0 = tl.t[0];
  const T1 = tl.t[tl.t.length - 1] || T0 + 1;
  const x = (t) => ((t - T0) / (T1 - T0)) * W;
  const y = (v) => 30 + ((Math.min(1.2, Math.max(-0.2, v)) + 0.2) / 1.4) * (H - 62);
  let shade = '';
  let i = 0;
  while (i < tl.t.length) {
    if (tl.active && !tl.active[i]) {
      const a = i;
      while (i < tl.t.length && !tl.active[i]) i++;
      shade += `<rect x="${x(tl.t[a])}" y="0" width="${Math.max(2, x(tl.t[i - 1]) - x(tl.t[a]))}" height="${H - 26}" fill="var(--line)" opacity="0.8"/>`;
    } else i++;
  }
  const reps = (video.reps || []).map((r) => {
    const a = r.conc?.[0] ?? r.ecc?.[0];
    const b = r.conc?.[1] ?? r.ecc?.[1];
    if (a == null || b == null) return '';
    return `<rect x="${x(a)}" y="0" width="${Math.max(2, x(b) - x(a))}" height="${H - 26}" fill="var(--good-bg)"/><text x="${(x(a) + x(b)) / 2}" y="24" text-anchor="middle" font-weight="700">${r.rep}</text>`;
  }).join('');
  const path = tl.t.map((t, k) => `${k ? 'L' : 'M'}${x(t).toFixed(1)},${y(tl.n[k]).toFixed(1)}`).join('');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => { const t = T0 + f * (T1 - T0); return `<text x="${x(t)}" y="${H - 4}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${t.toFixed(1)}s</text>`; }).join('');
  const w = video.window || {};
  return `<h3>타임라인 · 인식 ${video.reps?.length ?? 0}회</h3>
    <svg class="chart timeline" viewBox="0 0 ${W} ${H}" role="img">${shade}${reps}<path d="${path}" fill="none" stroke="var(--primary)" stroke-width="2"/>${ticks}</svg>
    <div class="legend"><span><i style="background:var(--good-bg)"></i>인식된 회차</span><span><i style="background:var(--line)"></i>준비 구간 (제외)</span><span>선이 아래로 = 하단 자세</span></div>
    <div class="row tl-controls">
      <label>시작(초) <input type="number" id="tlStart" step="0.1" value="${(w.manual ? w.t0 : T0).toFixed(1)}"/></label>
      <label>끝(초) <input type="number" id="tlEnd" step="0.1" value="${(w.manual ? w.t1 : T1).toFixed(1)}"/></label>
      <button id="tlApply">이 구간으로 다시 분석</button>
    </div>
    <p class="muted">반복 수 칸에 실제 반복 수를 넣으면 그 수에 맞춰 인식 민감도를 자동 조정합니다.</p>`;
}

function bindTimeline(video, c) {
  $('#tlApply')?.addEventListener('click', async () => {
    if (!lastExtract) return;
    const t0 = Number($('#tlStart').value);
    const t1 = Number($('#tlEnd').value);
    if (!(t1 > t0)) { alert('끝 시점이 시작보다 뒤여야 합니다.'); return; }
    const v = runVideoEval({ t0, t1 });
    await drawWorst(v);
    await startPlayback(v);
    finishEval(v, c);
  });
}

$('#formAnalyze').addEventListener('click', async () => {
  const btn = $('#formAnalyze');
  const lift = $('#formLift').value;
  const view = $('#formView').value;
  const checks = [...document.querySelectorAll('[data-ck]')];
  const checked = checks.filter((c) => c.checked).length;
  const rpe = Number($('#formRpe').value) || null;
  const pain = $('#formPain').checked;
  const selfScore = checklistScore(checked, checks.length, rpe, pain);

  let video = null;
  if (videoFile) {
    btn.disabled = true;
    try {
      const pose = await import('./pose.js');
      const v = $('#formVideoEl');
      const aspect = v.videoWidth / v.videoHeight;
      const { frames, bar } = await pose.extractFrames(v, setProgress, { plate });
      const scale = plate ? (Number($('#plateDiam').value || 45) / 200) / (plate.rPx / v.videoHeight) : 0;
      lastExtract = { frames, bar, aspect, scale, lift, view };
      video = runVideoEval(null);
      await drawWorst(video);
      await startPlayback(video);
    } catch (err) {
      video = { ok: false, error: `영상 분석 실패: ${err.message}. 인터넷 연결을 확인하거나 체크리스트로만 평가하세요.` };
    } finally {
      btn.disabled = false;
    }
  }

  finishEval(video, { lift, view, checks, rpe, pain, selfScore });
});

// 판정 범주별 묶음: 규정(심판) → 효율 → 주의 → 일관성
const CAT_KO = { rule: '규정 (심판 판정)', risk: '부하 위험 (지속성)', fatigue: '피로 시 무너짐', eff: '효율 (힘 전달)', rom: '가동범위·통제', cons: '일관성' };
function catList(issues) {
  const groups = {};
  for (const i of issues) (groups[i.cat || 'eff'] = groups[i.cat || 'eff'] || []).push(i);
  return Object.keys(CAT_KO).filter((k) => groups[k]?.length).map((k) => `<div class="cat cat-${k}"><div class="cat-h">${CAT_KO[k]}</div>${fbList(groups[k])}</div>`).join('');
}
// 회차별 심판 판정 (규정 항목이 있는 종목만)
function refLights(reps) {
  if (!reps.some((r) => r.issues.some((i) => i.cat === 'rule'))) return '';
  return `<div class="ref-lights">${reps.map((r) => `<span title="${r.rep}회차">${r.rulePass ? '⚪⚪⚪' : '🔴🔴🔴'}<small>${r.rep}회차</small></span>`).join('')}</div>`;
}

// 분석 결과 → 기록 저장 + 화면 (구간을 바꿔 다시 분석하면 같은 기록을 교체)
function finishEval(video, c) {
  const { lift, view, checks, rpe, pain, selfScore } = c;
  const score = video?.ok ? Math.round(video.score * 0.7 + selfScore * 0.3) : selfScore;
  const missed = checks.filter((c) => !c.checked).map((c) => CHECKLIST[lift][Number(c.dataset.ck)]);
  const tips = [];
  if (pain) tips.push({ level: 'bad', text: '통증 발생: 다음 세션은 대체 운동에 무게 20%↓로 바뀝니다, 통증이 지속되면 전문가 상담' });
  if (rpe >= 9.5) tips.push({ level: 'warn', text: `RPE ${rpe}: 많이 힘들었습니다. 남은 세트는 5% 내리세요.` });
  else if (rpe && rpe <= 7) tips.push({ level: 'good', text: `RPE ${rpe}: 여유 있음. 계획대로 진행하세요.` });
  if (rpe && video?.ok && video.stats.rir != null) {
    const vRpe = 10 - video.stats.rir;
    if (Math.abs(vRpe - rpe) >= 1.5) tips.push({ level: 'info', text: `체감 RPE ${rpe} vs 속도 기반 추정 RPE ${vRpe.toFixed(1)}: 차이가 큽니다. 기록이 쌓이면 개인 속도 기준이 정확해집니다.` });
  }
  missed.forEach((m) => tips.push({ level: 'warn', text: `다음 세트 집중 큐: ${m}` }));

  const rx = formRx(lift);
  const issueCount = {};
  if (video?.ok) {
    [...video.summary, ...video.reps.flatMap((r) => r.issues)].forEach((i) => {
      if (i.level === 'good' || (i.level === 'info' && !i.text.startsWith('스티킹 포인트'))) return;
      const k = i.text;
      issueCount[k] = issueCount[k] || { level: i.level, text: i.text, cat: i.cat, n: 0 };
      issueCount[k].n++;
    });
  }
  const isVariation = $('#formVariation').checked;
  const log = {
    id: uid(), date: formDateISO(), lift, view, variation: isVariation,
    target: rx && !isVariation ? { kg: rx.kg, reps: rx.reps, rpe: rx.rpe } : null,
    issues: Object.values(issueCount),
    weight: $('#formWeight').value, reps: $('#formReps').value, sets: Number($('#formSets').value) || 1, rpe, pain,
    note: $('#formNote').value.trim(),
    score, selfScore, videoScore: video?.ok ? video.score : null,
    stats: video?.ok ? video.stats : null,
    mcvs: video?.ok ? video.reps.map((r) => (r.mcv ? +r.mcv.toFixed(3) : null)) : null,
    videoSummary: video?.ok ? [...video.summary, ...video.reps.flatMap((r) => r.issues.filter((i) => i.level === 'bad'))].slice(0, 6) : [],
    tips,
  };
  if (c.replaceId) state.formLogs = state.formLogs.filter((l) => l.id !== c.replaceId);
  state.formLogs.push(log);
  persist();
  const next = isVariation ? null : nextSessionPreview(lift);

  const diag = video?.ok ? video.reps.flatMap((r) => r.issues.filter((i) => i.text.startsWith('스티킹 포인트')).map((i) => `${r.rep}회차 · ${i.text}`)) : [];
  $('#formResult').innerHTML = `<div class="card">
    <div class="score"><div class="num ${scoreClass(score)}">${score}</div>
      <div><h2>${esc(LIFT_LABEL[lift])} ${log.weight ? esc(log.weight) + 'kg' : ''} ${log.reps ? '× ' + esc(log.reps) : ''}</h2>
      <div class="muted">${video?.ok ? `${esc(VIEWS[view].name)} · 영상 ${video.score}점 (70%) + 체크리스트 ${selfScore}점 (30%)` : `체크리스트 ${selfScore}점`}</div></div></div>
    ${video && !video.ok ? fbList([{ level: 'warn', text: video.error }]) : ''}
    ${diag.length ? `<h3>힘이 새는 지점</h3>${diag.map((d) => `<div class="diag">${esc(d)}</div>`).join('')}` : ''}
    ${video?.timeline ? timelineHTML(video) : ''}
    ${video?.ok ? `${refLights(video.reps)}<h3>세트 요약</h3>${catList(video.summary.length ? video.summary : [{ level: 'info', text: `${video.reps.length}회 반복 인식` }])}
      ${!plate ? '<p class="muted">원판을 지정하면 바벨 속도·스티킹 포인트·모멘트암도 분석합니다.</p>' : ''}
      <h3>반복별 분석</h3><p class="muted">가장 낮은 점수의 반복만 펼쳐 둡니다. 눌러서 다른 반복을 확인하세요.</p>
      <div class="reps">${video.reps.map((r) => `<details class="rep" ${r.score === Math.min(...video.reps.map((x) => x.score)) ? 'open' : ''}>
        <summary><h4><span>${r.rulePass === false ? '🔴' : r.rulePass ? '⚪' : ''} ${r.rep}회차${r.mcv ? ` · ${r.mcv.toFixed(2)}m/s` : ''}</span><span class="badge ${scoreClass(r.score)}">${r.score}</span></h4></summary>
        <div class="kv">${metricHTML(r.metrics)}${r.ascent != null ? `<span>상승 시간 <b>${r.ascent.toFixed(2)}초</b></span>` : ''}</div>
        ${catList(r.issues.filter((i) => !i.text.startsWith('스티킹 포인트')))}</details>`).join('')}</div>` : ''}
    ${tips.length ? `<h3>코칭</h3>${fbList(tips)}` : ''}
    ${next ? `<h3>다음 ${esc(LIFT_KO[lift])} 본세트 (${md(next.date)})</h3>${itemHTML(next.item)}` : ''}
  </div>`;
  $('#formResult').scrollIntoView({ behavior: 'smooth' });
  if (video?.timeline) bindTimeline(video, { ...c, replaceId: log.id });
}


// ---------- 러닝 평가 ----------
// 계획(처방) 대비 평가. 계획된 러닝이 있으면 그 종류 기준, 없으면 자동 분류 기준
function evaluateLog(run) {
  const date = new Date(run.date + 'T12:00:00');
  const st = stats(date);
  const plan = { stats: st, today: run.date };
  const day = sessionFor(state, run.date, plan);
  const planned = day.items.find((i) => i.type === 'run');
  const detected = run.type;
  const evalRun = { ...run, type: planned && run.source === 'garmin' ? planned.runType : run.type };
  const history = state.runLogs.filter((r) => r.date < run.date || (r.date === run.date && r.id !== run.id && r.result));
  // 가민 VO2max/최근 기록이 있으면 그 기준 페이스로 평가
  const settings = st?.fiveKSec ? { ...state.settings, fiveK: st.fiveKSec } : state.settings;
  const result = evaluateRun(evalRun, settings, history, sessionFor(state, addDays(run.date, 1), plan));
  if (!result.ok) return result;
  if (run.source === 'garmin') {
    if (planned) {
      if (planned.runType !== detected && !(planned.runType === 'easy' && detected === 'long')) {
        result.items.unshift({ level: 'warn', text: `계획은 ${planned.title}(${planned.head})였는데 ${RUN_TYPES[detected]} 강도로 달렸습니다.` });
        result.score = Math.max(0, result.score - 5);
      } else {
        result.items.unshift({ level: 'good', text: `계획한 ${planned.title}을(를) 수행 (${Math.round(parseTime(run.duration) / 60)}분 / 계획 ${planned.min}분)` });
      }
      const over = parseTime(run.duration) / 60 - planned.min;
      if (over > Math.max(3, planned.min * 0.2)) result.items.push({ level: 'warn', text: `계획보다 ${Math.round(over)}분 더 뛰었습니다. 한 번에 확 늘리면 부상 위험이 커집니다.` });
    } else if (!day.outside) {
      result.items.unshift({ level: 'info', text: '계획에 없던 러닝입니다. 주간 거리에 포함됩니다.' });
    }
    const g = run.garmin || {};
    if (g.aerobicTE) result.items.push({ level: 'info', text: `가민 트레이닝 효과: 유산소 ${g.aerobicTE.toFixed(1)} / 무산소 ${(g.anaerobicTE || 0).toFixed(1)}${g.teLabel ? ' · ' + g.teLabel : ''}` });
  }
  result.planned = planned ? { title: planned.title, min: planned.min, runType: planned.runType } : null;
  return result;
}

function storeResult(run, result) {
  run.result = {
    score: result.score, load: result.load, zone: result.zone, efficiency: result.efficiency,
    pace: result.pace, vdot: result.vdot, acwr: result.acwr, items: result.items, planned: result.planned,
  };
}

function runCard(r, open = false) {
  const res = r.result;
  return `<details class="card run-card" ${open ? 'open' : ''}>
    <summary><div class="score"><div class="num ${scoreClass(res.score)}">${res.score}</div>
      <div><b>${esc(RUN_TYPES[r.type])} ${Number(r.distanceKm).toFixed(1)}km</b>
      <div class="muted">${esc(r.date)} · ${fmtPace(res.pace)}/km · ${res.zone ? 'Z' + res.zone : '심박 없음'}${r.source === 'garmin' ? ' · 가민' : ''}</div>
      ${res.planned ? `<div class="muted">계획: ${esc(res.planned.title)} ${res.planned.min ? `${res.planned.min}분` : `${res.planned.km}km`}</div>` : ''}</div></div></summary>
    <div class="stats">
      <div class="stat"><div class="l">시간</div><div class="v">${fmtDuration(parseTime(r.duration))}</div></div>
      <div class="stat"><div class="l">평균 심박</div><div class="v">${r.avgHr || '-'}</div></div>
      <div class="stat"><div class="l">케이던스</div><div class="v">${r.cadence || '-'}</div></div>
      <div class="stat"><div class="l">훈련 부하</div><div class="v">${res.load}</div></div>
      <div class="stat"><div class="l">ACWR</div><div class="v">${res.acwr ? res.acwr.toFixed(2) : '-'}</div></div>
    </div>
    ${fbList(res.items)}
  </details>`;
}

function renderGarminRuns() {
  const g = state.garmin;
  const runs = [...state.runLogs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);
  const st = stats();
  $('#garminRuns').innerHTML = `
    <div class="card">
      <div class="row between"><h2>러닝 평가</h2>${g.passphrase ? '<button id="garminRefresh">가민 새로고침</button>' : ''}</div>
      ${g.passphrase
        ? `<p class="muted">가민 동기화 ${g.updated ? new Date(g.updated).toLocaleString('ko-KR') : '-'} · 확인 ${g.lastSync ? new Date(g.lastSync).toLocaleString('ko-KR') : '-'}</p>`
        : '<p class="muted">설정 탭에서 가민 연동을 켜면 러닝이 자동으로 들어와 평가됩니다.</p>'}
      ${st ? `<div class="stats">
        <div class="stat"><div class="l">최근 4주 평균</div><div class="v">${st.avg4}km</div></div>
        <div class="stat"><div class="l">지난 7일</div><div class="v">${st.lastWeek}km</div></div>
        <div class="stat"><div class="l">VO2max</div><div class="v">${st.vo2 ? st.vo2.toFixed(1) : '-'}</div></div>
        <div class="stat"><div class="l">5K 환산</div><div class="v">${st.fiveKSec ? fmtDuration(st.fiveKSec) : '-'}</div></div>
      </div>` : ''}
    </div>
    ${runs.length ? runs.map((r, i) => runCard(r, i === 0)).join('') : '<div class="card muted">아직 러닝 기록이 없습니다.</div>'}`;
  $('#garminRefresh')?.addEventListener('click', () => syncGarmin(true));
}

$('#runType').innerHTML = Object.entries(RUN_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
$('#runDate').value = todayISO();

$('#runEval').addEventListener('click', () => {
  const run = {
    id: uid(), source: 'manual',
    date: $('#runDate').value || todayISO(),
    type: $('#runType').value,
    distanceKm: $('#runKm').value,
    duration: $('#runTime').value,
    avgHr: $('#runHr').value,
    cadence: $('#runCad').value,
    elevGain: $('#runElev').value,
    rpe: $('#runRpe').value,
    note: $('#runNote').value.trim(),
  };
  const result = evaluateLog(run);
  if (!result.ok) { $('#runResult').innerHTML = `<div class="card">${fbList([{ level: 'bad', text: result.error }])}</div>`; return; }
  storeResult(run, result);
  state.runLogs.push(run);
  persist();
  $('#runResult').innerHTML = runCard(run, true);
  $('#runResult').scrollIntoView({ behavior: 'smooth' });
});

// ---------- 가민 동기화 / 파일 가져오기 ----------
// 새 러닝만 평가해 추가 (같은 활동이 다른 경로로 이미 있으면 건너뜀). 추가된 개수 반환
function ingestRuns(runs) {
  let added = 0;
  const valid = runs.filter((r) => r.distanceKm > 0.5 && r.durationSec > 0).sort((a, b) => a.start.localeCompare(b.start));
  for (const gr of valid) {
    const log = toRunLog(gr, state.settings);
    if (state.runLogs.some((r) => r.id === log.id || isSameRun(r, { ...log, durationSec: gr.durationSec, distanceKm: gr.distanceKm }) || (r.source !== 'manual' && isSameRun({ ...r, durationSec: parseTime(r.duration) }, { date: gr.date, distanceKm: gr.distanceKm, durationSec: gr.durationSec })))) continue;
    const result = evaluateLog(log);
    if (!result.ok) continue;
    storeResult(log, result);
    state.runLogs.push(log);
    state.runLogs.sort((a, b) => a.date.localeCompare(b.date));
    added++;
  }
  const observedMax = Math.max(0, ...runs.map((r) => r.maxHr || 0));
  if (observedMax > state.settings.hrMax && observedMax < 225) state.settings.hrMax = observedMax;
  persist();
  return added;
}

$('#garminFiles').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  const status = $('#garminImportStatus');
  status.textContent = '가민 파일 읽는 중…';
  const runs = [];
  const errors = [];
  for (const f of files) {
    try { runs.push(...await importGarminFile(f.name, await f.arrayBuffer())); } catch (err) { errors.push(`${f.name}: ${err.message}`); }
  }
  const added = ingestRuns(runs);
  status.textContent = `러닝 ${runs.length}개 읽음 → 새로 추가 ${added}개${runs.length - added ? ` (중복 ${runs.length - added}개 제외)` : ''}${errors.length ? ` · 실패: ${errors.join(' / ')}` : ''}`;
  e.target.value = '';
  renderE1rmTable();
});

// ---------- 다음 세션 ----------
// 오늘 가민 회복 지표 카드
const STATUS_KO = { BALANCED: '균형', UNBALANCED: '불균형', LOW: '낮음', POOR: '나쁨', HIGH: '높음', MODERATE: '보통', PRIME: '최상', GOOD: '좋음', FAIR: '보통', EXCELLENT: '최상' };
function garminCard(day) {
  if (!day) return '';
  const st = (l, v) => (v == null ? '' : `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div></div>`);
  return `<div class="card"><h2>가민 회복 지표</h2><div class="stats">
    ${st('수면', day.sleepScore != null ? `${day.sleepScore}점${day.sleepHours ? ` · ${day.sleepHours}h` : ''}` : day.sleepHours ? `${day.sleepHours}h` : null)}
    ${st('HRV', day.hrv != null ? `${day.hrv}ms${day.hrvStatus ? ` · ${STATUS_KO[day.hrvStatus] || day.hrvStatus}` : ''}` : null)}
    ${st('트레이닝 레디니스', day.readiness != null ? `${day.readiness}${day.readinessLevel ? ` · ${STATUS_KO[day.readinessLevel] || day.readinessLevel}` : ''}` : null)}
    ${st('바디 배터리', day.bbHigh != null ? `${day.bbLow ?? '-'}~${day.bbHigh}` : null)}
    ${st('안정시 심박', day.restingHr)}
    ${st('스트레스', day.stressAvg)}
    ${st('회복 필요', day.recoveryHours != null ? `${day.recoveryHours}h` : null)}
  </div>${day.readinessFeedback ? `<p class="muted">${esc(day.readinessFeedback)}</p>` : ''}</div>`;
}

function nextSessionPreview(lift) {
  const o = opts();
  for (let k = 1, d = todayISO(); k <= 21; k++) {
    d = addDays(d, 1);
    const item = sessionFor(state, d, o).items.find((i) => i.type === 'lift' && i.lift === lift && i.kind === 'heavy');
    if (item) return { date: d, item };
  }
  return null;
}

function renderE1rmTable() {
  const el = $('#e1rmTable');
  if (!el) return;
  el.innerHTML = Object.keys(LIFT_KO).map((l) => {
    const e = liftE1rm(l, state.formLogs, state.settings);
    return `<div class="stat"><div class="l">${esc(LIFT_KO[l])}</div><div class="v">${Math.round(e.e1rm)}kg</div><div class="l">${esc(e.source)}</div></div>`;
  }).join('');
}

async function syncGarmin(manual = false) {
  const g = state.garmin;
  const status = $('#garminStatus');
  if (!g.passphrase) return;
  try {
    status.textContent = '가민 데이터 불러오는 중…';
    const data = await fetchGarmin(g.url, g.passphrase);
    g.lastSync = new Date().toISOString();
    g.updated = data.updated;
    if (data.vo2max) g.vo2max = data.vo2max;
    g.data = { daily: data.daily || {}, activities: data.activities || [], profile: data.profile || {} };
    if (g.data.profile.hrMax) state.settings.hrMax = g.data.profile.hrMax;
    if (data.restingHr) { g.restingHr = data.restingHr; state.settings.hrRest = data.restingHr; }
    const observedMax = Math.max(0, ...data.runs.map((r) => r.maxHr || 0));
    if (observedMax > state.settings.hrMax && observedMax < 225) state.settings.hrMax = observedMax;

    const fresh = ingestRuns(data.runs);
    status.textContent = `완료: 새 러닝 ${fresh} · 전체 ${data.runs.length}개 (가민 동기화 ${new Date(data.updated).toLocaleString('ko-KR')})`;
    if (fresh || manual) rerenderActive();
  } catch (err) {
    status.textContent = `가민 불러오기 실패: ${err.message}`;
    if (manual) alert(status.textContent);
  }
}

// ---------- 기록 ----------
function avg(arr) { return arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : '-'; }

// 간단한 꺾은선 차트 (세션 순서가 x축)
function lineChart(labels, series, unit = '') {
  const W = innerWidth < 700 ? 360 : 600; // 폰에서도 글자가 작아지지 않게
  const H = 170;
  const pad = { l: 40, r: 10, t: 10, b: 24 };
  const all = series.flatMap((s) => s.values).filter(Number.isFinite);
  if (!all.length || labels.length < 2) return '<p class="muted">기록이 2개 이상 쌓이면 그래프가 표시됩니다.</p>';
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
  const span = hi - lo;
  lo -= span * 0.1; hi += span * 0.1;
  const x = (i) => pad.l + (i * (W - pad.l - pad.r)) / (labels.length - 1);
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const ticks = [lo + (hi - lo) * 0.1, (lo + hi) / 2, hi - (hi - lo) * 0.1];
  const fmt = (v) => (Math.abs(hi - lo) < 5 ? v.toFixed(2) : Math.round(v));
  const grid = ticks.map((t) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/><text x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('');
  const xl = `<text x="${x(0)}" y="${H - 6}">${esc(labels[0])}</text><text x="${x(labels.length - 1)}" y="${H - 6}" text-anchor="end">${esc(labels[labels.length - 1])}</text>`;
  const lines = series.map((s) => {
    const pts = s.values.map((v, i) => (Number.isFinite(v) ? [x(i), y(v)] : null));
    let d = '';
    let pen = false;
    // connect: 기록이 없는 날을 건너뛰고 이어 그림 (종목마다 기록 날짜가 다를 때)
    pts.forEach((p) => { if (!p) { if (!s.connect) pen = false; return; } d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`; pen = true; });
    const dots = s.dash ? '' : pts.filter(Boolean).map((p) => `<circle class="dot" cx="${p[0]}" cy="${p[1]}" r="3.5" fill="${s.color}"/>`).join('');
    return `<path class="line${s.dash ? ' dash' : ''}" d="${d}" stroke="${s.color}"/>${dots}`;
  }).join('');
  const shown = series.filter((s) => !s.hideLegend);
  const legend = `<div class="legend">${shown.map((s) => `<span><i class="${s.dash ? 'dash' : ''}" style="${s.dash ? `border-color:${s.color}` : `background:${s.color}`}"></i>${esc(s.name)}${unit && shown.length === 1 ? ` (${unit})` : ''}</span>`).join('')}${unit && shown.length > 1 ? `<span>단위: ${esc(unit)}</span>` : ''}</div>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${grid}${xl}${lines}</svg>${legend}`;
}

const SPORT_KO = { strength_training: '근력 운동', cycling: '사이클', indoor_cycling: '실내 사이클', walking: '걷기', hiking: '하이킹', lap_swimming: '수영', open_water_swimming: '수영', yoga: '요가', hiit: 'HIIT', cardio: '유산소', elliptical: '일립티컬', indoor_rowing: '로잉', stair_climbing: '계단' };
const STATUS_PHRASE = (p) => (p || '').replace(/_\d+$/, '').replace(/_/g, ' ').toLowerCase();

function garminHistoryCard() {
  const { daily, activities, profile: p } = gdata();
  const dates = Object.keys(daily).sort().slice(-30);
  if (!dates.length && !activities.length && !Object.keys(p).length) {
    return '<div class="card"><h2>가민 데이터</h2><p class="muted">설정 탭에서 가민 자동 연동을 켜면 수면·HRV·레디니스·체성분·모든 활동이 여기에 표시됩니다.</p></div>';
  }
  const st = (l, v) => (v == null || v === '' ? '' : `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div></div>`);
  const rp = p.racePredictions || {};
  const lastWeight = [...Object.keys(daily)].sort().reverse().map((d) => daily[d]).find((x) => x.weightKg);
  const labels = dates.map((d) => d.slice(5));
  const series = (k) => dates.map((d) => (daily[d][k] != null ? Number(daily[d][k]) : NaN));
  const wDates = Object.keys(daily).sort().filter((d) => daily[d].weightKg).slice(-30);
  const setsText = (sets) => {
    const by = {};
    for (const x of sets || []) { const k = (x.category || x.exercise || '').replace(/_/g, ' ').toLowerCase(); (by[k] = by[k] || []).push(`${x.reps ?? '-'}${x.kg ? `×${x.kg}kg` : ''}`); }
    return Object.entries(by).map(([k, v]) => `${k}: ${v.join(', ')}`).join(' / ');
  };
  const recentActs = [...activities].sort((a, b) => (b.start || '').localeCompare(a.start || '')).slice(0, 15);
  return `<div class="card"><h2>가민 데이터</h2>
    <h3>능력·상태</h3><div class="stats">
      ${st('VO2max', p.vo2max)}
      ${st('트레이닝 상태', p.trainingStatus ? esc(STATUS_PHRASE(p.trainingStatus)) : null)}
      ${st('급성/만성 부하', p.acuteLoad != null ? `${p.acuteLoad}/${p.chronicLoad ?? '-'}${p.acwr ? ` (${p.acwr})` : ''}` : null)}
      ${st('5K 예측', rp.time5K ? fmtDuration(rp.time5K) : null)}
      ${st('10K 예측', rp.time10K ? fmtDuration(rp.time10K) : null)}
      ${st('하프 예측', rp.timeHalfMarathon ? fmtDuration(rp.timeHalfMarathon) : null)}
      ${st('풀 예측', rp.timeMarathon ? fmtDuration(rp.timeMarathon) : null)}
      ${st('젖산 역치', p.ltHr ? `${p.ltHr}bpm${p.ltPaceSec ? ` · ${fmtPace(p.ltPaceSec)}/km` : ''}` : null)}
      ${st('지구력 점수', p.enduranceScore)}
      ${st('언덕 점수', p.hillScore)}
      ${st('피트니스 나이', p.fitnessAge != null ? `${Math.round(p.fitnessAge)}세${p.age ? ` (실제 ${p.age})` : ''}` : null)}
      ${st('체중', lastWeight ? `${lastWeight.weightKg}kg${lastWeight.bodyFat ? ` · 체지방 ${lastWeight.bodyFat}%` : ''}` : null)}
      ${(p.oneRepMax || []).filter((x) => x.kg).slice(0, 4).map((x) => st(`가민 1RM · ${esc(String(x.exercise).replace(/_/g, ' ').toLowerCase())}`, `${x.kg}kg`)).join('')}
    </div>
    ${dates.length ? `<h3>회복 (최근 30일)</h3>${lineChart(labels, [
      { name: '수면 점수', color: 'var(--run)', values: series('sleepScore') },
      { name: '트레이닝 레디니스', color: 'var(--lift)', values: series('readiness') },
    ])}
    ${lineChart(labels, [
      { name: 'HRV (ms)', color: 'var(--hyp)', values: series('hrv') },
      { name: '안정시 심박 (bpm)', color: 'var(--run)', values: series('restingHr') },
    ])}` : ''}
    ${wDates.length >= 2 ? `<h3>체중</h3>${lineChart(wDates.map((d) => d.slice(5)), [{ name: '체중', color: 'var(--lift)', values: wDates.map((d) => daily[d].weightKg) }], 'kg')}` : ''}
    ${recentActs.length ? `<h3>러닝 외 활동</h3><div class="table-wrap"><table>
      <tr><th>날짜</th><th>종류</th><th>시간</th><th>심박</th><th>세트</th></tr>
      ${recentActs.map((a) => `<tr><td>${esc((a.date || '').slice(5))}</td><td>${esc(SPORT_KO[a.sport] || (a.sport || '').replace(/_/g, ' '))}</td><td>${a.durationSec ? fmtDuration(a.durationSec) : '-'}</td><td>${a.avgHr ?? '-'}</td><td class="muted">${esc(setsText(a.sets)) || '-'}</td></tr>`).join('')}
    </table></div>` : ''}
  </div>`;
}

let historyLift = 'squat';
const LIFT_COLOR = { squat: '#3b82f6', bench: '#f59e0b', deadlift: '#ef4444', ohp: '#10b981' };

// 1) 종목별 추정 1RM 추이 + 이전 최고 기록(점선)
function growthCard() {
  const { dates, series } = e1rmTrend(state.formLogs);
  const labels = dates.map((d) => d.slice(5));
  const lines = [];
  for (const l of LIFTS) {
    if (!series[l].some(Number.isFinite)) continue;
    lines.push({ name: LIFT_LABEL[l], color: LIFT_COLOR[l], values: series[l], connect: true });
    const best = Number(state.settings[l + 'Best']);
    if (best > 0) lines.push({ name: `${LIFT_LABEL[l]} 이전 최고 ${best}`, color: LIFT_COLOR[l], values: dates.map(() => best), dash: true });
  }
  const now = LIFTS.map((l) => {
    const v = [...series[l]].reverse().find(Number.isFinite);
    const best = Number(state.settings[l + 'Best']);
    return v ? `<div class="stat"><div class="l">${esc(LIFT_LABEL[l])}</div><div class="v">${Math.round(v)}kg</div>${best > 0 ? `<div class="l">이전 최고 ${best}kg</div>` : ''}</div>` : '';
  }).join('');
  return `<div class="card"><h2>추정 1RM 추이</h2>
    <p class="muted">세트 기록의 무게·반복·RPE로 계산 (변형·통증 세션 제외). 점선은 설정의 이전 최고 기록.</p>
    ${now ? `<div class="stats">${now}</div>` : ''}
    ${lineChart(labels, lines, 'kg')}</div>`;
}

// 2) 처방 RPE vs 실제 RPE
function rpeChart(lift) {
  const r = rpeTrend(state.formLogs, lift);
  if (r.dates.length < 2) return '<p class="muted">RPE를 입력한 세트 기록이 2개 이상 쌓이면 표시됩니다.</p>';
  const over = r.actual.slice(-3).filter((a, i) => a - r.target.slice(-3)[i] >= 1).length;
  return `${lineChart(r.dates.map((d) => d.slice(5)), [
    { name: '처방', color: 'var(--muted)', values: r.target, dash: true },
    { name: '실제', color: LIFT_COLOR[lift], values: r.actual },
  ], 'RPE')}${over >= 2 ? '<p class="warn-text">최근 3회 중 2회 이상 처방보다 1 이상 힘들었음 → 피로 누적 신호 (다음 처방에서 자동으로 강도·볼륨을 낮춤)</p>' : ''}`;
}

// 3) 러닝 유산소 효율
function aerobicCard() {
  const a = aerobicTrend(state.runLogs);
  if (!a.dates.length) return '';
  const first = a.avg[Math.min(4, a.avg.length - 1)];
  const last = a.avg[a.avg.length - 1];
  const ch = a.avg.length >= 6 ? ((last / first - 1) * 100) : null;
  return `<div class="card"><h2>러닝 유산소 효율</h2>
    <p class="muted">이지·롱런에서 심박 1회당 이동 거리. 같은 심박으로 더 멀리 가면(값 ↑) 유산소 능력이 좋아지는 중. 날씨·코스 영향이 커서 5회 평균선을 함께 봅니다.</p>
    ${ch != null ? `<p><b>${ch >= 0 ? '+' : ''}${ch.toFixed(1)}%</b> <span class="muted">(초기 5회 평균 대비 최근)</span></p>` : ''}
    ${lineChart(a.dates.map((d) => d.slice(5)), [
      { name: '각 러닝', color: 'var(--run)', values: a.value },
      { name: '5회 평균', color: 'var(--lift)', values: a.avg, dash: true },
    ], 'm/박동')}</div>`;
}

// 4) 주간 부하: 웨이트 볼륨 + 러닝 거리
function loadCard() {
  const w = weeklyLoad(state.formLogs, state.runLogs, 12);
  if (w.weeks.length < 2) return '';
  const labels = w.weeks.map((d) => d.slice(5));
  return `<div class="card"><h2>주간 부하 (최근 12주)</h2>
    <h3>웨이트 볼륨</h3>${lineChart(labels, [{ name: '무게×반복×세트', color: 'var(--lift)', values: w.tonnes }], '톤')}
    <p class="muted">세트 기록 기준 (메인 리프트 탑세트 무게로 계산한 추정치)</p>
    <h3>러닝 거리</h3>${lineChart(labels, [{ name: '주간 거리', color: 'var(--run)', values: w.km }], 'km')}
    <p class="muted">두 그래프가 같은 주에 함께 치솟으면 회복이 부족해지기 쉬움: 한쪽이 많은 주에는 다른 쪽을 유지 수준으로</p></div>`;
}

const logList = (list, row) => (!list.length ? '<p class="muted">아직 기록이 없습니다.</p>'
  : list.slice(0, 8).map(row).join('') + (list.length > 8 ? `<details class="more"><summary>이전 기록 ${list.length - 8}개 더 보기</summary>${list.slice(8).map(row).join('')}</details>` : ''));
function renderHistory() {
  const forms = [...state.formLogs].sort((a, b) => b.date.localeCompare(a.date));
  const runs = [...state.runLogs].sort((a, b) => b.date.localeCompare(a.date));
  const byLift = (l) => state.formLogs.filter((f) => f.lift === l).slice(-5).map((f) => f.score);
  const lf = state.formLogs.filter((f) => f.lift === historyLift);
  const labels = lf.map((f) => f.date.slice(5));
  const e1rm = estimate1RM(lf.filter((f) => f.stats?.bestMcv && f.weight).map((f) => ({ kg: Number(f.weight), mcv: f.stats.bestMcv })), historyLift);
  const C = { a: 'var(--lift)', b: 'var(--hyp)', c: 'var(--run)' };

  $('#tab-history').innerHTML = `
    <div class="card"><h2>최근 추세</h2><div class="stats">
      ${['squat', 'bench', 'deadlift', 'ohp'].map((l) => `<div class="stat"><div class="l">${LIFT_LABEL[l]} 최근 5회</div><div class="v">${avg(byLift(l))}</div></div>`).join('')}
      <div class="stat"><div class="l">러닝 최근 5회</div><div class="v">${avg(state.runLogs.slice(-5).map((r) => r.result.score))}</div></div>
    </div></div>
    ${growthCard()}
    ${loadCard()}
    ${aerobicCard()}
    ${garminHistoryCard()}
    <div class="card">
      <div class="row between"><h2>종목별 추이</h2>
        <select id="historyLift">${['squat', 'bench', 'deadlift', 'ohp'].map((l) => `<option value="${l}" ${l === historyLift ? 'selected' : ''}>${LIFT_LABEL[l]}</option>`).join('')}</select></div>
      ${e1rm ? `<p><b>속도 기반 추정 1RM: ${e1rm}kg</b> <span class="muted">(무게별 최고 속도로 계산한 하중-속도 관계, 참고용)</span></p>` : '<p class="muted">원판을 지정해 서로 다른 무게로 2번 이상 기록하면 속도 기반 1RM을 추정합니다.</p>'}
      <h3>처방 RPE vs 실제 RPE</h3>${rpeChart(historyLift)}
      <h3>자세 점수</h3>${lineChart(labels, [{ name: '점수', color: C.a, values: lf.map((f) => f.score) }])}
      <h3>좌우 움직임 (대각선·정면 촬영)</h3>${lineChart(labels, [
        { name: '최대 무릎 밸거스', color: C.b, values: lf.map((f) => f.stats?.valgus ?? NaN) },
        { name: '힙 시프트', color: C.c, values: lf.map((f) => (f.stats?.hipShiftCm != null ? Math.abs(f.stats.hipShiftCm) : NaN)) },
      ])}<p class="muted">밸거스는 °, 힙 시프트는 cm</p>
      <h3>바벨 속도</h3>${lineChart(labels, [
        { name: '최고 평균속도', color: C.a, values: lf.map((f) => f.stats?.bestMcv ?? NaN) },
      ], 'm/s')}
    </div>
    <div class="card"><h2>세트 기록</h2>${logList(forms, (f) => `<div class="log"><div class="log-h"><b>${esc(LIFT_LABEL[f.lift])} ${esc(f.weight || '-')}kg × ${esc(f.reps || '-')}</b><span class="badge ${scoreClass(f.score)}">${f.score}</span></div>
        <div class="muted">${md(f.date)} ${dowOf(f.date)}${f.rpe ? ` · RPE ${esc(f.rpe)}` : ''} · ${esc(VIEWS[f.view]?.name.split(' ')[0] || '-')}</div>
        <div class="log-t">${esc([...(f.videoSummary || []), ...(f.tips || [])].slice(0, 2).map((i) => i.text).join(' / ') || f.note || '')}</div>
        <div class="row"><button class="link" data-date-form="${f.id}">날짜 바꾸기</button><button class="link" data-del-form="${f.id}">삭제</button></div></div>`)}</div>
    <div class="card"><h2>러닝 기록</h2>${logList(runs, (r) => `<div class="log"><div class="log-h"><b>${esc(RUN_TYPES[r.type])} ${Number(r.distanceKm).toFixed(1)}km</b><span class="badge ${scoreClass(r.result.score)}">${r.result.score}</span></div>
        <div class="muted">${md(r.date)} ${dowOf(r.date)} · ${fmtPace(r.result.pace)}/km · ${r.result.zone ? 'Z' + r.result.zone : '심박 없음'} · 부하 ${r.result.load}${r.source === 'garmin' ? ' · 가민' : ''}</div>
        ${r.source === 'garmin' ? '' : `<button class="link" data-del-run="${r.id}">삭제</button>`}</div>`)}</div>`;
  $('#historyLift').addEventListener('change', (e) => { historyLift = e.target.value; renderHistory(); });
  $('#tab-history').querySelectorAll('[data-del-form]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm('이 기록을 삭제할까요?')) return;
    state.formLogs = state.formLogs.filter((f) => f.id !== b.dataset.delForm); persist(); renderHistory();
  }));
  $('#tab-history').querySelectorAll('[data-date-form]').forEach((b) => b.addEventListener('click', () => {
    const f = state.formLogs.find((x) => x.id === b.dataset.dateForm);
    const v = f && prompt('이 기록의 운동 날짜 (YYYY-MM-DD)', f.date);
    if (!v) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v > todayISO()) { alert('날짜 형식(YYYY-MM-DD)이 맞지 않거나 미래 날짜입니다.'); return; }
    f.date = v; persist(); renderHistory();
  }));
  $('#tab-history').querySelectorAll('[data-del-run]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm('이 기록을 삭제할까요?')) return;
    state.runLogs = state.runLogs.filter((r) => r.id !== b.dataset.delRun); persist(); renderHistory();
  }));
}

// ---------- 자세 평가 기준 (프리셋) ----------
function renderPreset() {
  const ls = state.settings.liftStyle || {};
  $('#styleSquat').value = ls.squat || 'auto';
  $('#styleDeadlift').value = ls.deadlift || 'auto';
  $('#evalPurpose').value = state.settings.evalPurpose || 'longevity';
  const sel = $('#formPreset');
  const cur = state.settings.formPreset || 'balanced';
  sel.innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  renderThresholdEditor(cur);
}
function renderThresholdEditor(presetKey) {
  $('#presetDesc').textContent = PRESETS[presetKey].desc;
  const base = getThresholds({ formPreset: presetKey });
  const custom = state.settings.customThresholds || {};
  let html = '';
  let group = '';
  for (const [k, meta] of Object.entries(THRESHOLD_META)) {
    if (meta.group !== group) { group = meta.group; html += `<h4>${esc(group)}</h4>`; }
    const v = custom[k] ?? base[k];
    html += `<label>${esc(meta.label)} <input type="number" step="any" data-th="${k}" value="${v}" class="${k in custom ? 'custom' : ''}"/></label>`;
  }
  $('#thresholdEditor').innerHTML = html;
}
$('#formPreset').addEventListener('change', (e) => renderThresholdEditor(e.target.value));
$('#resetThresholds').addEventListener('click', () => {
  state.settings.customThresholds = {};
  renderThresholdEditor($('#formPreset').value);
});
$('#savePreset').addEventListener('click', () => {
  const key = $('#formPreset').value;
  const base = getThresholds({ formPreset: key });
  const custom = {};
  document.querySelectorAll('[data-th]').forEach((i) => {
    const v = Number(i.value);
    if (i.value !== '' && Number.isFinite(v) && v !== base[i.dataset.th]) custom[i.dataset.th] = v;
  });
  state.settings.formPreset = key;
  state.settings.customThresholds = custom;
  state.settings.liftStyle = { squat: $('#styleSquat').value, deadlift: $('#styleDeadlift').value };
  state.settings.evalPurpose = $('#evalPurpose').value;
  persist();
  renderThresholdEditor(key);
  $('#presetMsg').textContent = `저장됨 (직접 수정 ${Object.keys(custom).length}개)`;
  setTimeout(() => { $('#presetMsg').textContent = ''; }, 2500);
});

// ---------- 설정 ----------
function fillSettings() {
  renderPreset();
  renderE1rmTable();
  const f = $('#settingsForm');
  for (const [k, v] of Object.entries(state.settings)) if (f.elements[k]) f.elements[k].value = v;
  $('#garminPass').value = state.garmin.passphrase;
  $('#garminUrl').value = state.garmin.url;
}
$('#saveSettings').addEventListener('click', () => {
  const f = $('#settingsForm');
  const numeric = ['squat1rm', 'bench1rm', 'deadlift1rm', 'ohp1rm', 'squatBest', 'benchBest', 'deadliftBest', 'ohpBest', 'ohpMinKg', 'ohpRef6', 'ohpRef3', 'minPlate', 'hrMax', 'hrRest'];
  for (const k of Object.keys(state.settings)) {
    if (!f.elements[k]) continue;
    const v = f.elements[k].value;
    state.settings[k] = numeric.includes(k) ? Number(v) : v;
  }
  if (!Number.isFinite(parseTime(state.settings.fiveK))) state.settings.fiveK = '25:00';
  persist();
  $('#settingsMsg').textContent = '저장되었습니다.';
  setTimeout(() => { $('#settingsMsg').textContent = ''; }, 2000);
});
$('#garminSync').addEventListener('click', async () => {
  state.garmin.passphrase = $('#garminPass').value;
  state.garmin.url = $('#garminUrl').value.trim() || 'data/garmin.enc.json';
  persist();
  await syncGarmin(true);
});
$('#exportData').addEventListener('click', () => {
  const copy = { ...state, garmin: { ...state.garmin, passphrase: '' } };
  const blob = new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `workout-backup-${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#importData').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.settings) throw new Error('형식 오류');
    const base = defaultState();
    const pass = state.garmin.passphrase;
    Object.assign(state, base, data, { settings: { ...base.settings, ...data.settings }, garmin: { ...base.garmin, ...(data.garmin || {}), passphrase: pass } });
    persist();
    alert('가져오기 완료');
    showTab('today');
  } catch {
    alert('백업 파일을 읽을 수 없습니다.');
  }
});
$('#syncNow').addEventListener('click', async () => {
  const token = $('#syncToken').value.trim();
  const pass = $('#syncPass').value;
  if (!token || !pass) { alert('GitHub 토큰과 동기화 비밀번호를 모두 입력하세요.'); return; }
  const conf = loadSyncConf();
  // 토큰이나 비밀번호가 바뀌면 처음 연결처럼 다룸 (이미 동기화된 데이터 우선)
  const fresh = conf.token !== token || conf.pass !== pass ? { token, pass } : conf;
  saveSyncConf(fresh);
  await runSync(true);
});
$('#syncOff').addEventListener('click', () => {
  if (!confirm('이 기기의 동기화 연결을 해제할까요? (기록은 그대로 남습니다)')) return;
  saveSyncConf({});
  $('#syncToken').value = '';
  $('#syncPass').value = '';
  $('#syncStatus').textContent = '연결 해제됨';
});
addEventListener('online', () => runSync(false));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runSync(false); });

$('#resetData').addEventListener('click', () => {
  if (!confirm('모든 기록과 설정을 삭제할까요? 되돌릴 수 없습니다.\n(이 기기만 초기화되고 동기화 연결은 해제됩니다. 다른 기기의 기록은 지워지지 않음)')) return;
  saveSyncConf({});
  Object.assign(state, defaultState());
  persist();
  showTab('settings');
});

// ---------- 초기화 ----------
let firstVisit = false;
try { firstVisit = !localStorage.getItem('workout-app-v1'); } catch { /* 저장소 사용 불가 */ }
$('#formView').value = state.settings.formView || 'side';
{
  // 세트 기록 탭은 오늘 처방된 첫 메인 리프트로 시작
  const first = sessionFor(state, todayISO(), opts()).items.find((i) => i.type === 'lift');
  if (first) $('#formLift').value = first.lift;
}
$('#formDate').value = todayISO();
prefillForm();
updateGuide();
renderToday();
if (firstVisit) {
  persist();
  showTab('settings');
  $('#settingsMsg').textContent = '처음이시네요! 1RM과 심박 정보를 입력하고 저장한 뒤, 가민 연동을 설정하세요.';
} else {
  syncGarmin();
}
{
  const c = loadSyncConf();
  if (c.token) {
    $('#syncToken').value = c.token;
    $('#syncPass').value = c.pass || '';
    $('#syncStatus').textContent = c.lastSync ? `마지막 동기화 ${new Date(c.lastSync).toLocaleString('ko-KR')}` : '';
    runSync(false);
  }
}
