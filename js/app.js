import { ITEMS, ETC } from './items.js';
import { loadTemplates, processBlob, VERSION } from './recognize.js';
import { initCursor } from './cursor.js';

/* ---------- 도우미 ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => n == null || isNaN(n) ? '-' : Math.round(n).toLocaleString('ko-KR');
const sfmt = n => n == null || isNaN(n) ? '-' : (n > 0 ? '+' : '') + fmt(n);
const cls = n => n > 0 ? 'pos' : n < 0 ? 'neg' : '';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const parseNum = s => { const d = String(s).replace(/[^0-9]/g, ''); return d === '' ? null : parseInt(d, 10); };
const SIDES = ['before', 'after'];
const SIDE_KO = { before: '사냥 전', after: '사냥 후' };
const KIND_KO = { use: '소비 창', etc: '기타 창', quick: '퀵슬롯' };

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  raw(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} }
};
// 지금 올려 둔 사진은 sessionStorage: 새로고침하면 남고, 브라우저(탭)를 완전히 닫았다 열면 지워진다
const sess = {
  get(k, d) { try { const v = sessionStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v, replacer) { try { sessionStorage.setItem(k, JSON.stringify(v, replacer)); return true; } catch { return false; } }
};
const K = { cur: 'pmt2.current', hist: 'pmt2.history', prices: 'pmt2.prices', eprices: 'pmt2.etcPrices', theme: 'pmt2.theme', histOpen: 'pmt2.histOpen' };

/* ---------- 아이템 데이터 ---------- */
const USE = Object.fromEntries(ITEMS.map(i => [i.id, i]));
const ETCI = Object.fromEntries(ETC.map(i => [i.id, i]));
const ORDER = Object.fromEntries(ITEMS.map((i, n) => [i.id, n]));
const EORDER = Object.fromEntries(ETC.map((i, n) => [i.id, n]));
// 인식용 아이콘: 'u:<아이콘>' = 소비 아이템, 'e:<아이콘>' = 기타 아이템
const ICON = {};
for (const it of ITEMS) {
  const k = 'u:' + it.icon, c = ICON[k];
  // 같은 아이콘을 쓰는 아이템이 여럿이면 NPC가 파는 기본 버전
  if (!c || (c.buy == null && it.buy != null) || (/\(Alt\)/.test(c.en) && !/\(Alt\)/.test(it.en))) ICON[k] = it;
}
for (const it of ETC) if (!ICON['e:' + it.icon]) ICON['e:' + it.icon] = it;
const TEMPLATE_LIST = Object.keys(ICON).map(key => ({ key, url: key.startsWith('e:') ? `assets/etc/${key.slice(2)}.png` : `assets/items/${key.slice(2)}.png` }));
// 물약 개당 가격 기본값: 회복량으로 매긴다 (HP 2당 1메소, MP 1당 1메소. 둘 다 회복하면 더한다).
// 회복량이 %인 아이템(엘릭서 등)과 회복하지 않는 아이템(버프)은 값을 매길 수 없어서 NPC 상점가(안 팔면 0)
const byRecovery = it => typeof it.hp === 'number' && typeof it.mp === 'number' && (it.hp > 0 || it.mp > 0);
const defaultPrice = it => byRecovery(it) ? Math.round(it.hp / 2 + it.mp) : (it.buy != null ? it.buy : 0);
const priceNote = it => (byRecovery(it) ? `기본값 ${fmt(defaultPrice(it))}메소 (HP 2당 1메소, MP 1당 1메소) · ` : '')
  + (it.buy != null ? `NPC 상점가 ${fmt(it.buy)}메소` : 'NPC가 팔지 않는 아이템');
const useImg = it => `assets/items/${it.icon}.png`;
const etcImg = it => `assets/etc/${it.icon}.png`;

/* ---------- 상태 ---------- */
const empty = () => ({ before: { images: [] }, after: { images: [] }, edits: { before: {}, after: {} } });
store.raw(K.cur, null); // 예전 버전이 localStorage에 남긴 사진 정리
let cur = sess.get(K.cur, null) || empty();
cur.edits ||= { before: {}, after: {} };
let history = store.get(K.hist, []);
let prices = store.get(K.prices, {});
let eprices = store.get(K.eprices, {});
const results = new Map();          // 이미지 id → 인식 결과
const pending = new Set();          // 인식 중인 이미지 id
let activeSide = cur.before.images.length ? 'after' : 'before';

// 저장할 때는 화면에서만 쓰는 값(_로 시작: 썸네일 주소, 사진 원본)은 뺀다
const skipLocal = (k, v) => k.startsWith('_') ? undefined : v;
function saveCur() {
  if (!sess.set(K.cur, cur, skipLocal)) {
    // 너무 크면 사진은 빼고 저장 (새로고침하면 다시 올려야 함)
    sess.set(K.cur, { ...cur, before: { images: [] }, after: { images: [] } });
  }
}

/* ---------- 사진 분석 (백그라운드 작업) ---------- */
const ICON_URLS = TEMPLATE_LIST.map(t => ({ key: t.key, url: new URL(t.url, location.href).href }));
let worker = null;
const jobs = new Map(); let jobSeq = 0;
try {
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = e => { const j = jobs.get(e.data.id); if (!j) return; jobs.delete(e.data.id); e.data.error ? j.reject(new Error(e.data.error)) : j.resolve(e.data); };
  worker.onerror = e => { console.warn('worker failed, falling back', e); worker = null; for (const j of jobs.values()) j.reject(new Error('worker')); jobs.clear(); };
  worker.postMessage({ type: 'warm', icons: ICON_URLS, base: location.href }); // 아이콘 미리 받기
} catch (e) { worker = null; }
// 백그라운드 작업을 못 쓰는 브라우저에서는 화면 쪽에서 직접 분석
let localTpl = null;
// opts.loose: 확대된 캡처를 원래 크기로 되돌려 저장해 둔 사진 → 다시 읽을 때도 그렇게 읽는다
async function analyzeHere(blob, opts = {}) {
  localTpl ||= loadTemplates(ICON_URLS, location.href).then(t => { if (t.missing) localTpl = null; return t; }, err => { localTpl = null; throw err; });
  return processBlob(blob, await localTpl, opts);
}
function analyzeBlob(blob, opts = {}) {
  if (!worker) return analyzeHere(blob, opts);
  return new Promise((resolve, reject) => {
    const id = ++jobSeq; jobs.set(id, { resolve, reject });
    worker.postMessage({ id, blob, icons: ICON_URLS, base: location.href, loose: !!opts.loose });
  }).then(out => {
    if (out.v === VERSION) return out;
    // 백그라운드 쪽이 다른 버전의 인식 코드로 읽었다 (사이트가 바뀐 직후 브라우저가 예전 파일을 붙들고 있을 때).
    // 그 결과를 쓰면 화면 쪽 버전 번호가 붙어 저장돼서 새로고침해도 고쳐지지 않는다 → 버리고 화면 쪽 코드로 다시 읽는다
    console.warn('worker runs another version, analyzing here instead', out.v, VERSION);
    if (worker) { worker.terminate(); worker = null; for (const j of jobs.values()) j.reject(new Error('worker')); jobs.clear(); }
    return analyzeHere(blob, opts);
  }, () => analyzeHere(blob, opts));
}

/* ---------- 알림 ---------- */
let toastTimer;
function toast(msg, opts = {}) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show'); t.classList.toggle('warn', !!opts.warn);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), opts.ms || 2800);
}

// 사진에서 가려진 곳이 있으면 다시 찍어 달라는 문구
function warnMessage(r) {
  const w = r && r.warn; if (!w) return '';
  const parts = [];
  if (w.covered) parts.push(`인벤토리 칸 ${w.covered}개`);
  if (w.items) parts.push(`아이템 ${w.items}개`);
  if (w.counts) parts.push(`아이템 개수 숫자 ${w.counts}곳`);
  if (w.meso) parts.push('메소 칸');
  // 캡처 범위가 인벤토리 칸을 잘랐을 때: 가려진 것과는 고치는 방법이 달라서 따로 말한다
  const edge = w.clipped ? `인벤토리 가장자리가 잘려서 아이템 ${w.clipped}칸이 일부만 찍혔어요. 그 칸의 숫자가 틀릴 수 있으니 창 전체가 보이게 다시 캡처해 주세요.`
    : w.cut ? '인벤토리 창이 일부만 찍혔어요. 안 찍힌 칸의 아이템은 세지 못하니 창 전체가 보이게 다시 캡처해 주세요.' : '';
  // 창이 잘려서 메소 칸만 안 보이는 것이라면 잘렸다는 말 하나로 충분하다
  if (edge && !w.cursor && parts.every(p => p === '메소 칸')) return edge;
  if (!parts.length && !w.cursor) return edge;
  const who = w.cursor ? '마우스 커서가 인벤토리를 가리고 있어요' : '무언가에 가려서 읽지 못한 곳이 있어요';
  const what = parts.length ? ` (${parts.join(', ')})` : '';
  const fix = w.cursor ? '커서를 인벤토리 밖으로 옮기고' : '마우스 커서나 다른 창을 치우고';
  return `${who}${what}. ${fix} 다시 캡처해 주세요.${edge ? ' ' + edge : ''}`;
}

/* ---------- 다크 모드 ---------- */
const media = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = document.documentElement.dataset.theme;
  const dark = t ? t === 'dark' : media.matches;
  document.documentElement.classList.toggle('is-dark', dark);
  $('#btnTheme .t-label').textContent = dark ? '밝은 모드' : '다크 모드';
  $('#btnTheme').setAttribute('aria-label', dark ? '밝은 모드로 바꾸기' : '다크 모드로 바꾸기');
}
$('#btnTheme').addEventListener('click', () => {
  const dark = document.documentElement.classList.contains('is-dark');
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  store.raw(K.theme, document.documentElement.dataset.theme);
  applyTheme();
});
media.addEventListener('change', applyTheme);

/* ---------- 캡처 방법 안내 (팝업) ---------- */
function openGuide() { $('#guide').hidden = false; $('#guideClose').focus(); }
function closeGuide() { $('#guide').hidden = true; $('#btnGuide').focus(); }
$('#btnGuide').addEventListener('click', openGuide);
$('#guideClose').addEventListener('click', closeGuide);
$('#guide').addEventListener('click', e => { if (e.target.id === 'guide') closeGuide(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#guide').hidden) closeGuide(); });

/* ---------- 사진 추가 / 인식 ---------- */
const readAsDataURL = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
const kindOf = im => im.kind || (results.get(im.id) || {}).kind || 'unknown';

// 같은 쪽에 같은 종류(소비/기타/퀵슬롯) 사진이 여럿이면 가장 나중에 넣은 것(seq가 큰 것)만 남긴다.
// 인식이 끝나는 순서와 상관없이 늘 나중에 넣은 사진이 이긴다.
// 돌려주는 값: 빠진 사진이 있으면 true
let seqNo = 0;
const nextSeq = () => Date.now() * 1000 + (seqNo++ % 1000);
const seqOf = (side, im) => im.seq ?? cur[side].images.indexOf(im); // 예전에 저장된 사진은 순서대로
function replaceSameKind(side, im) {
  const k = kindOf(im);
  if (k === 'unknown' || !cur[side].images.includes(im)) return false;
  const same = cur[side].images.filter(x => kindOf(x) === k && !pending.has(x.id));
  if (same.length < 2) return false;
  const newest = same.reduce((a, b) => seqOf(side, b) > seqOf(side, a) ? b : a);
  const drop = same.filter(x => x !== newest);
  cur[side].images = cur[side].images.filter(x => !drop.includes(x));
  drop.forEach(dropImage);
  return true;
}
function dropImage(im) { results.delete(im.id); if (im._url) { URL.revokeObjectURL(im._url); im._url = null; } }
const thumbURL = im => im._url || (im._url = im._blob ? URL.createObjectURL(im._blob) : im.dataURL || '');

// 직접 고친 숫자는 그 값을 읽어 온 사진이 바뀌었을 때만 지운다 (새 사진 값을 쓰도록)
//  물약 개수 ← 소비 창·퀵슬롯 사진, 기타 아이템 개수 ← 기타 창 사진, 메소 ← 메소를 읽어 온 사진
// sourcesOf로 바뀌기 전 상태를 적어 두고, 사진을 넣거나 뺀 뒤 dropStaleEdits에 넘긴다
function sourcesOf(side, skip) {
  const used = usedImages(side, skip);
  const by = k => (used.find(im => kindOf(im) === k) || {}).id || null;
  return { use: by('use'), quick: by('quick'), etc: by('etc'), meso: aggregate(side, skip).mesoFrom };
}
function dropStaleEdits(side, was) {
  const now = sourcesOf(side), ed = cur.edits[side]; let n = 0;
  for (const key of Object.keys(ed)) {
    const stale = key === 'meso' ? now.meso !== was.meso
      : key.startsWith('i:') ? now.use !== was.use || now.quick !== was.quick
      : key.startsWith('e:') ? now.etc !== was.etc : false;
    if (stale) { delete ed[key]; n++; }
  }
  return n;
}

// 다른 탭(장비·설치·캐시 등)이 찍힌 인벤토리 사진이면 그 탭 이름
const TAB_KO = { equip: '장비', setup: '설치', cash: '캐시', deco: '꾸미기' };
const wrongTab = r => r && r.inventory && TAB_KO[r.tab] || '';

let generation = 0; // [새로 시작]을 누르면 바뀐다 → 그 전에 넣던 사진은 버린다
async function addFiles(side, files) {
  const list = [...files].filter(f => f.type && f.type.startsWith('image/'));
  if (!list.length) { toast('이미지 파일만 올릴 수 있어요.'); return; }
  setActive(side);
  const gen = generation, msgs = [];
  let cleared = 0;
  // 넣은 순서(seq)는 넣는 순간에 한꺼번에 매긴다. 앞 사진의 인식이 끝나기를 기다리는 동안
  // 다른 사진이 들어와도 "나중에 넣은 사진이 이긴다"가 지켜지도록
  const added = list.map(f => ({ id: uid(), seq: nextSeq(), name: f.name || '붙여넣은 이미지', dataURL: null, kind: null, _blob: f }));
  for (const entry of added) { cur[side].images.push(entry); pending.add(entry.id); }
  for (const entry of added) {
    if (gen !== generation) return;
    // 차례를 기다리는 동안 사진을 뺐으면 인식하지 않는다
    if (!cur[side].images.includes(entry)) { pending.delete(entry.id); continue; }
    await runAnalysis(entry);
    // 인식하는 동안 사진을 빼거나 [새로 시작]을 눌렀으면 아무것도 하지 않는다
    if (gen !== generation || !cur[side].images.includes(entry)) { dropImage(entry); continue; }
    const kind = kindOf(entry);
    const was = sourcesOf(side, entry); // 이 사진이 없었을 때의 상태
    if (kind === 'unknown') {
      // 인식하지 못한 사진은 가장 최근 것 한 장만 남긴다 (다시 넣을 때마다 쌓이지 않도록)
      const old = cur[side].images.filter(x => x !== entry && !pending.has(x.id) && results.has(x.id) && kindOf(x) === 'unknown');
      cur[side].images = cur[side].images.filter(x => !old.includes(x));
      old.forEach(dropImage);
    } else if (replaceSameKind(side, entry)) msgs.push(cur[side].images.includes(entry)
      ? `${SIDE_KO[side]} ${KIND_KO[kind]} 사진을 새 사진으로 바꿨어요.`
      : `${SIDE_KO[side]} ${KIND_KO[kind]} 사진은 더 나중에 넣은 사진을 쓸게요.`);
    cleared += dropStaleEdits(side, was);
  }
  saveCur();
  render();
  const kept = added.filter(im => cur[side].images.includes(im));
  if (!kept.length) { if (msgs.length) toast(msgs[msgs.length - 1]); return; }
  // 가려진 곳이 있으면 아래에 잠시 빨간 알림
  const warned = kept.map(im => warnMessage(results.get(im.id))).find(Boolean);
  const unknown = kept.find(im => kindOf(im) === 'unknown'), ur = unknown && results.get(unknown.id);
  const reset = cleared ? ' 직접 고친 숫자는 새 사진 기준으로 되돌렸어요.' : '';
  if (warned) toast(warned + reset, { warn: true, ms: 6000 });
  else if (unknown) toast((ur?.error ? '이미지를 읽지 못했어요. 다른 파일로 다시 넣어 주세요.'
    : wrongTab(ur) ? `인벤토리의 ${wrongTab(ur)} 탭이 찍혔어요. 소비 탭이나 기타 탭을 누르고 다시 캡처해 주세요.`
    : ur?.inventory ? '인벤토리 창은 찾았는데 아는 아이템이 없어요. 사진 옆 목록에서 소비 창/기타 창을 골라 주세요.'
    : '사진에서 인벤토리나 퀵슬롯을 찾지 못했어요. 게임 화면을 확대·축소 없이 원본 크기로 캡처해 주세요.') + reset, { warn: true, ms: 6000 });
  else if (msgs.length) toast(msgs[msgs.length - 1] + reset);
  else if (cleared) toast('새 사진을 넣어서, 직접 고친 숫자는 새 사진 기준으로 되돌렸어요.');
  else if (side === 'before' && !cur.after.images.length) toast('사냥 전 사진을 넣었어요. 사냥이 끝나면 "사냥 후" 칸에 넣어 주세요.');
}

const MAX_KEEP = 1.5 * 1024 * 1024; // 잘라내지 못한 큰 사진은 새로고침용으로 저장하지 않는다
async function runAnalysis(entry) {
  pending.add(entry.id); render();
  try {
    const blob = entry._blob || await (await fetch(entry.dataURL)).blob();
    const { result, crop } = await analyzeBlob(blob, { loose: entry.loose });
    results.set(entry.id, result);
    entry.loose = !!result.loose; // 확대된 캡처를 되돌려 읽었으면 저장되는 사진도 되돌린 사진이다
    const { timings, ...keep } = result;
    entry.res = { v: VERSION, ...keep }; // 새로고침해도 다시 인식하지 않도록 결과도 저장
    // 화면 전체 캡처였다면 인벤토리·퀵슬롯 부분만 남긴다 (썸네일·저장·크게 보기 모두 가벼워짐)
    if (crop) {
      if (entry._url) { URL.revokeObjectURL(entry._url); entry._url = null; }
      entry._blob = crop;
      entry.dataURL = await readAsDataURL(crop);
    } else if (!entry.dataURL) {
      entry.dataURL = blob.size <= MAX_KEEP ? await readAsDataURL(blob) : null;
    }
  } catch (e) {
    console.error(e);
    results.set(entry.id, { kind: 'unknown', meso: null, known: [], error: true });
  }
  pending.delete(entry.id);
}

/* ---------- 한쪽(전/후) 합산 ---------- */
// 같은 종류 사진이 여럿이면(종류를 손으로 바꾼 경우 등) 가장 나중에 넣은 것만 계산에 쓴다
// 종류를 모르는 사진(인식 실패, 다른 탭)은 계산에 쓰지 않는다
// skip: 이 사진이 없다고 치고 고른다
function usedImages(side, skip) {
  const best = {};
  for (const im of cur[side].images) {
    if (im === skip || pending.has(im.id) || !results.get(im.id)) continue;
    const k = kindOf(im);
    if (k === 'unknown') continue;
    if (!best[k] || seqOf(side, im) > seqOf(side, best[k])) best[k] = im;
  }
  return Object.values(best);
}
function aggregate(side, skip) {
  let meso = null, mesoFromUse = false, mesoFrom = null;
  const inv = new Map(), quick = new Map(), etc = new Map();
  let hasInv = false, hasEtc = false;
  for (const im of usedImages(side, skip)) {
    const r = results.get(im.id);
    const kind = kindOf(im);
    if (r.meso != null && (meso == null || (kind === 'use' && !mesoFromUse))) { meso = r.meso; mesoFromUse = kind === 'use'; mesoFrom = im.id; }
    if (kind === 'use') hasInv = true;
    if (kind === 'etc') hasEtc = true;
    for (const k of r.known) {
      const it = ICON[k.icon]; if (!it) continue;
      const isEtc = k.icon.startsWith('e:');
      if (kind === 'use' && !isEtc) inv.set(it.id, (inv.get(it.id) || 0) + k.count);
      else if (kind === 'quick' && !isEtc) quick.set(it.id, Math.max(quick.get(it.id) || 0, k.count));
      else if (kind === 'etc' && isEtc) etc.set(it.id, (etc.get(it.id) || 0) + k.count);
    }
    // 화면 전체 캡처에 함께 찍힌 퀵슬롯
    if (kind !== 'quick') for (const k of r.quick || []) {
      const it = ICON[k.icon]; if (it) quick.set(it.id, Math.max(quick.get(it.id) || 0, k.count));
    }
  }
  // 같은 아이템은 한 번만: 퀵슬롯 숫자(그 아이템 전체 개수)가 있으면 그것, 없으면 인벤토리 칸 합계
  const items = new Map(inv);
  for (const [id, n] of quick) items.set(id, n);
  // hasUse: 물약 개수를 알 수 있는 사진(소비 창 또는 퀵슬롯)이 있음
  // mesoFrom: 메소를 읽어 온 사진, hasMesoShot: 메소 칸이 있는 사진(소비·기타 창)이 있음
  return { meso, mesoFrom, inv, quick, items, etc, hasInv, hasUse: hasInv || quick.size > 0, hasEtc, hasMesoShot: hasInv || hasEtc };
}

// 한 아이템의 사냥 전·후 개수는 같은 기준으로 비교한다
//  - 양쪽 모두 퀵슬롯에 있으면 퀵슬롯 숫자
//  - 소비 창 사진이 있는 쪽: 인벤토리 칸 합계 (없으면 퀵슬롯 숫자, 둘 다 없으면 0개)
//  - 퀵슬롯 사진만 있는 쪽: 퀵슬롯에 없는 아이템은 개수를 모름(null) → 계산에서 뺀다
function pickCounts(A, id) {
  const bothQuick = A.before.quick.has(id) && A.after.quick.has(id);
  const one = s => bothQuick ? A[s].quick.get(id)
    : A[s].inv.has(id) ? A[s].inv.get(id)
    : A[s].quick.has(id) ? A[s].quick.get(id)
    : A[s].hasInv ? 0 : null;
  return { b: one('before'), a: one('after'), src: bothQuick ? 'quick' : 'inv' };
}

/* ---------- 계산 ---------- */
function compute() {
  const A = { before: aggregate('before'), after: aggregate('after') };
  const ed = cur.edits;
  const lp = cur.price || { i: {}, e: {} }; // 불러온 기록의 개당 가격 (loadRecord)
  const val = (side, key, rec) => ed[side][key] != null ? ed[side][key] : rec;
  const editedIds = prefix => [...new Set([...Object.keys(ed.before), ...Object.keys(ed.after)].filter(k => k.startsWith(prefix)).map(k => +k.slice(2)))];

  const mb = val('before', 'meso', A.before.meso), ma = val('after', 'meso', A.after.meso);
  const meso = { before: mb, after: ma, delta: mb != null && ma != null ? ma - mb : null, recBefore: A.before.meso, recAfter: A.after.meso };

  // 물약은 사냥 전·후 모두 소비 창(또는 퀵슬롯) 사진이 있을 때만 비교한다
  const useReady = A.before.hasUse && A.after.hasUse;
  const ids = useReady ? new Set([...A.before.items.keys(), ...A.after.items.keys(), ...editedIds('i:')]) : new Set();
  const items = [...ids].filter(id => USE[id]).sort((a, b) => ORDER[a] - ORDER[b]).map(id => {
    const it = USE[id], key = 'i:' + id;
    const pc = pickCounts(A, id), rb = pc.b, ra = pc.a;
    const b = val('before', key, rb), a = val('after', key, ra);
    const price = lp.i[id] != null ? lp.i[id] : prices[id] != null ? prices[id] : defaultPrice(it);
    // 한쪽 개수를 모르면(그쪽에 소비 창 사진이 없고 퀵슬롯에도 없음) 변화를 계산하지 않는다
    const delta = a != null && b != null ? a - b : null;
    return { id, it, key, rb, ra, b, a, delta, price, value: delta == null ? 0 : delta * price, src: pc.src, unknown: delta == null };
  });

  // 기타 아이템: 사냥 후 기타 창만 있어도 계산한다
  //  both      : 사냥 전·후 모두 있음 → 개수 차이
  //  afterOnly : 사냥 후만 있음 → 사냥 전 개수를 0으로 보고 사냥 후 개수 전체를 이번 사냥 수익으로 (사냥 전 칸은 직접 고칠 수 있음)
  //  beforeOnly: 사냥 전만 있음 → 사냥 후 사진을 기다림
  const etcState = A.after.hasEtc ? (A.before.hasEtc ? 'both' : 'afterOnly') : A.before.hasEtc ? 'beforeOnly' : 'none';
  let etc = [];
  if (etcState === 'both' || etcState === 'afterOnly') {
    const eids = new Set([...A.before.etc.keys(), ...A.after.etc.keys(), ...editedIds('e:')]);
    etc = [...eids].filter(id => ETCI[id]).map(id => {
      const it = ETCI[id], key = 'e:' + id;
      const rb = A.before.etc.get(id) || 0, ra = A.after.etc.get(id) || 0;
      const b = val('before', key, rb), a = val('after', key, ra);
      const price = lp.e[id] != null ? lp.e[id] : eprices[id] != null ? eprices[id] : (it.sell || 0);
      const delta = a - b;
      return { id, it, key, rb, ra, b, a, delta, price, value: delta * price };
    }).sort((x, y) => (Math.abs(y.value) - Math.abs(x.value)) || (EORDER[x.id] - EORDER[y.id]));
  }

  const itemValue = items.reduce((s, r) => s + r.value, 0);
  const etcValue = etc.reduce((s, r) => s + r.value, 0);
  const net = meso.delta != null ? meso.delta + itemValue + etcValue : null;
  // 소비 창이 없어도 사냥 후 기타 창이 있으면 메소·기타 아이템만으로 결과를 보여 준다
  const etcReady = etcState === 'both' || etcState === 'afterOnly';
  return { A, meso, items, etc, etcState, itemValue, etcValue, net, useReady, ready: useReady || etcReady };
}

/* ---------- 그리기 ---------- */
const scaled = (src, scale) => `<img src="${src}" alt="" data-scale="${scale}">`;
const digitsHTML = n => `<span class="cnt">${String(Math.max(0, n)).split('').map(d => `<img src="assets/digit/${d}.png" alt="">`).join('')}</span>`;
function scaleIcons(root) {
  $$('img[data-scale]', root).forEach(img => {
    const f = () => { img.style.width = img.naturalWidth * img.dataset.scale + 'px'; };
    img.complete && img.naturalWidth ? f() : img.addEventListener('load', f, { once: true });
  });
}

function setActive(side) {
  activeSide = side;
  $$('.side').forEach(el => el.classList.toggle('active', el.dataset.side === side));
}

function shotDesc(im) {
  const d = shotDescBase(im), r = results.get(im.id);
  const side = SIDES.find(s => cur[s].images.includes(im));
  if (side && r && !pending.has(im.id) && kindOf(im) !== 'unknown' && !usedImages(side).includes(im))
    return { text: '같은 종류의 더 나중 사진을 쓰고 있어서 계산에 쓰지 않아요', warn: true };
  if (!pending.has(im.id) && r && r.warn && Object.keys(r.warn).length && !d.warn) {
    const cutOnly = (r.warn.clipped || r.warn.cut) && Object.keys(r.warn).every(k => k === 'clipped' || k === 'cut' || k === 'meso');
    return { text: d.text + (cutOnly ? ' · 가장자리가 잘렸어요, 다시 캡처해 주세요' : ' · 일부가 가려졌어요, 다시 캡처해 주세요'), warn: true };
  }
  return d;
}
function shotDescBase(im) {
  if (pending.has(im.id)) return { text: '인식하는 중…' };
  const r = results.get(im.id);
  if (!r) return { text: '' };
  if (r.error) return { text: '이미지를 읽지 못했어요.', warn: true };
  const kind = kindOf(im);
  const meso = r.meso != null ? ` · 메소 ${fmt(r.meso)}` : '';
  const kinds = p => new Set(r.known.filter(k => k.icon.startsWith(p) && ICON[k.icon]).map(k => ICON[k.icon].id)).size;
  const nUse = kinds('u:'), nEtc = kinds('e:');
  if (kind === 'unknown') return { text: wrongTab(r) ? `${wrongTab(r)} 탭이 찍혔어요. 소비 탭이나 기타 탭을 누르고 다시 캡처해 주세요.`
    : r.inventory ? '아는 아이템이 없어요. 소비 창인지 기타 창인지 골라 주세요.'
    : '아는 아이템을 찾지 못했어요. 원본 크기로 캡처했는지 확인해 주세요.', warn: true };
  if (kind === 'etc') return { text: `몬스터 드랍 아이템 ${nEtc}종${meso}` };
  if (kind === 'quick') return { text: `물약 ${nUse}종` };
  const nQuick = new Set((r.quick || []).map(k => ICON[k.icon] && ICON[k.icon].id).filter(Boolean)).size;
  return { text: `물약 ${nUse}종${nQuick ? ` · 퀵슬롯 ${nQuick}종` : ''}${meso}` };
}

/* ---------- 사진을 올린 시각 ---------- */
// 제목 옆에 그쪽에 마지막으로 사진을 넣은 시각을 보여 준다.
// seq는 "넣은 시각(ms) × 1000 + 순번"이라 넣은 시각을 되찾을 수 있다 (예전에 저장된 사진에는 seq가 없다)
const lastShotAt = side => cur[side].images.reduce((t, im) => Math.max(t, im.seq && !im.saved ? Math.floor(im.seq / 1000) : 0), 0) || null;
const clockOf = (t, now) => {
  const d = new Date(t), h = d.getHours();
  const day = d.toDateString() === new Date(now).toDateString() ? '' : `${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
};
function renderTimes() {
  const now = Date.now(), b = lastShotAt('before'), a = lastShotAt('after');
  const put = (side, text) => {
    const el = $(`.side[data-side="${side}"] .shot-time`);
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  };
  put('before', b ? clockOf(b, now) : '');
  put('after', a ? clockOf(a, now) : '');
}
setInterval(renderTimes, 30000); // 날짜가 바뀌면 시각 앞에 날짜가 붙는다
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderTimes(); });

// 화면 전체 캡처처럼 인벤토리 창과 퀵슬롯이 한 장에 찍혀서, 퀵슬롯 물약도 함께 읽은 사진인지
const alsoQuick = im => { const r = results.get(im.id); return !!r && !pending.has(im.id) && kindOf(im) !== 'quick' && kindOf(im) !== 'unknown' && (r.quick || []).some(k => ICON[k.icon]); };
const SAVED_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/></svg>';
function renderSide(side, agg) {
  const card = $(`.side[data-side="${side}"]`);
  const imgs = cur[side].images;
  card.classList.toggle('has-shots', imgs.length > 0);
  const shotsHTML = imgs.map(im => {
    const d = shotDesc(im), kind = kindOf(im);
    if (im.saved) return `<li class="shot saved" data-id="${im.id}">
      <span class="thumb" aria-hidden="true">${SAVED_ICON}</span>
      <div class="meta">
        <b>${KIND_KO[kind]} <small>저장한 기록 "${esc(im.name)}"에서 불러온 값</small></b>
        <span class="desc ${d.warn ? 'warn' : ''}" title="${esc(d.text)}">${esc(d.text)}</span>
      </div>
      <button class="icon-btn" title="빼기" aria-label="불러온 값 빼기">✕</button>
    </li>`;
    return `<li class="shot" data-id="${im.id}">
      <button class="thumb" style="background-image:url('${thumbURL(im)}')" title="인식 결과 크게 보기" aria-label="인식 결과 크게 보기"></button>
      <div class="meta">
        <div class="kind">
          <select aria-label="사진 종류">
            ${['use', 'etc', 'quick'].map(k => `<option value="${k}" ${kind === k ? 'selected' : ''}>${KIND_KO[k]}</option>`).join('')}
            ${kind === 'unknown' ? '<option value="" selected>종류 모름</option>' : ''}
          </select>
          ${alsoQuick(im) ? '<span class="tag plus" title="이 사진에 함께 찍힌 퀵슬롯도 읽었어요">+ 퀵슬롯</span>' : ''}
        </div>
        <span class="desc ${d.warn ? 'warn' : ''}" title="${esc(d.text)}">${esc(d.text)}</span>
      </div>
      <button class="icon-btn" title="사진 빼기" aria-label="사진 빼기">✕</button>
    </li>`;
  }).join('');
  // 바뀐 게 있을 때만 다시 그린다 (숫자를 고칠 때마다 썸네일을 다시 만들지 않도록)
  const shotsEl = $('.shots', card);
  if (shotsEl._html !== shotsHTML) { shotsEl.innerHTML = shotsHTML; shotsEl._html = shotsHTML; }

  const list = [...agg.items.entries()].filter(([id]) => USE[id]).sort((a, b) => ORDER[a[0]] - ORDER[b[0]]);
  const elist = [...agg.etc.entries()].filter(([id]) => ETCI[id]).sort((a, b) => EORDER[a[0]] - EORDER[b[0]]);
  $('.found', card).innerHTML = (agg.meso != null || list.length || elist.length) ? `
    ${agg.meso != null ? `<div class="meso"><img class="px" src="assets/coin-ui.png" alt="">${fmt(agg.meso)} <small>메소</small></div>` : ''}
    ${list.length ? `<div class="slots small">${list.map(([id, n]) => `<div class="slot" title="${esc(USE[id].ko)} ${fmt(n)}개">${scaled(useImg(USE[id]), 1)}${digitsHTML(n)}</div>`).join('')}</div>` : ''}
    ${elist.length ? `<div class="label">기타 아이템 ${elist.length}종</div><div class="slots small">${elist.map(([id, n]) => `<div class="slot" title="${esc(ETCI[id].ko)} ${fmt(n)}개">${scaled(etcImg(ETCI[id]), 1)}${digitsHTML(n)}</div>`).join('')}</div>` : ''}` : '';
  scaleIcons(card);
}

// name: 화면 읽기 프로그램용 이름 (어느 아이템의 칸인지)
function numInput(side, key, value, rec, name) {
  const edited = cur.edits[side][key] != null;
  const label = key === 'meso' ? `${SIDE_KO[side]} 메소` : `${name} ${SIDE_KO[side]} 개수`;
  return `<input class="num ${edited ? 'edited' : ''}" type="text" inputmode="numeric" maxlength="13" data-side="${side}" data-key="${key}"
    value="${value == null ? '' : fmt(value)}" placeholder="${rec == null ? '?' : fmt(rec)}" title="${edited ? `직접 고친 값 (인식: ${rec == null ? '-' : fmt(rec)})` : rec == null ? '사진으로 알 수 없어요. 눌러서 직접 넣기' : '눌러서 고치기'}" aria-label="${esc(label)}">`;
}
const trTag = it => it.tr ? '<span class="tag" title="한국 메이플에 없는 아이템이라 직접 번역한 이름">번역</span>' : '';

function effect(it) {
  if (it.kind === 'buff') return it.buff || '';
  const a = v => typeof v === 'string' ? v : '+' + v.toLocaleString('ko-KR');
  return [it.hp ? `HP ${a(it.hp)}` : '', it.mp ? `MP ${a(it.mp)}` : ''].filter(Boolean).join(' · ');
}

function rowHTML(r, img, sub, priceAttr, priceTitle) {
  return `<tr>
    <td><div class="item-name"><span class="ic px"><img src="${img}" alt=""></span><span>${esc(r.it.ko)}${trTag(r.it)}<small>${esc(sub)}</small></span></div></td>
    <td>${numInput('before', r.key, r.b, r.rb, r.it.ko)}</td>
    <td>${numInput('after', r.key, r.a, r.ra, r.it.ko)}</td>
    <td class="${cls(r.delta)}"><b>${r.delta == null ? '?' : sfmt(r.delta)}</b></td>
    <td><input class="num" type="text" inputmode="numeric" maxlength="13" ${priceAttr}="${r.id}" value="${fmt(r.price)}" title="${esc(priceTitle)}" aria-label="${esc(r.it.ko)} 개당 가격"></td>
    <td class="${cls(r.value)}">${r.delta == null ? '?' : sfmt(r.value)}</td></tr>`;
}

// 순수익을 못 내는 까닭: 메소를 모르는 쪽이 있다
function noMesoText(c) {
  return SIDES.filter(s => c.meso[s] == null)
    .map(s => `${SIDE_KO[s]} ${c.A[s].hasMesoShot ? '메소를 읽지 못했어요' : '메소가 보이는 사진(소비·기타 창)이 없어요'}`).join(' · ') + '. 아래 메소 칸에 직접 넣어도 돼요.';
}

function renderResult(c) {
  const box = $('#result');
  box.hidden = !c.ready;
  if (!c.ready) return;

  $('#totals').innerHTML = `
    <div class="total"><div class="k">메소 변화</div><div class="v ${cls(c.meso.delta)}">${sfmt(c.meso.delta)}</div></div>
    ${c.useReady ? `<div class="total"><div class="k">물약 금액 변화</div><div class="v ${cls(c.itemValue)}">${sfmt(c.itemValue)}</div></div>` : ''}
    ${c.etcState === 'both' || c.etcState === 'afterOnly' ? `<div class="total"><div class="k">기타 아이템 판매가 변화</div><div class="v ${cls(c.etcValue)}">${sfmt(c.etcValue)}</div></div>` : ''}
    <div class="total main"><div class="k">순수익</div>${c.net == null ? `<div class="v note">${esc(noMesoText(c))}</div>` : `<div class="v ${cls(c.net)}">${sfmt(c.net)}</div>`}</div>`;

  const m = c.meso;
  const rows = [`<tr class="meso-row">
      <td><div class="item-name"><span class="ic"><img class="px" src="assets/coin-ui.png" alt=""></span>메소</div></td>
      <td>${numInput('before', 'meso', m.before, m.recBefore)}</td>
      <td>${numInput('after', 'meso', m.after, m.recAfter)}</td>
      <td class="${cls(m.delta)}">${sfmt(m.delta)}</td><td></td>
      <td class="${cls(m.delta)}">${sfmt(m.delta)}</td></tr>`];
  for (const r of c.items) rows.push(rowHTML(r, useImg(r.it), effect(r.it),'data-price', priceNote(r.it)));
  if (!c.useReady) rows.push('<tr><td colspan="6" class="empty">사냥 전·후 소비 창 사진을 모두 넣으면 물약 사용량도 계산해요.</td></tr>');
  else if (!c.items.length) rows.push('<tr><td colspan="6" class="empty">사진에서 물약을 찾지 못했어요.</td></tr>');
  const unknownN = c.items.filter(r => r.unknown).length;
  if (unknownN) {
    const miss = SIDES.filter(s => !c.A[s].hasInv).map(s => SIDE_KO[s]).join('·');
    rows.push(`<tr><td colspan="6" class="empty">${miss} 소비 창 사진이 없어서, 퀵슬롯에 없던 물약 ${unknownN}종은 개수를 몰라 계산에서 뺐어요. 소비 창 사진을 넣거나 "?" 칸에 개수를 넣어 주세요.</td></tr>`);
  }
  $('#itemTable tbody').innerHTML = rows.join('');
  $('#useTitle').textContent = c.useReady ? '물약' : '메소';

  // 기타 아이템 (몬스터 드랍)
  let etcHTML = '';
  if (c.etcState === 'beforeOnly') {
    etcHTML = '<p class="hint">사냥 후 기타 창 사진을 넣으면 몬스터가 드랍한 기타 아이템의 판매 수익도 계산해요.</p>';
  } else if (c.etcState === 'both' || c.etcState === 'afterOnly') {
    const changed = c.etc.filter(r => r.delta !== 0), same = c.etc.filter(r => r.delta === 0);
    const table = rs => `<div class="table-wrap"><table class="items">
        <thead><tr><th>아이템</th><th>사냥 전</th><th>사냥 후</th><th>변화</th><th>개당 판매가</th><th>금액</th></tr></thead>
        <tbody>${rs.map(r => rowHTML(r, etcImg(r.it), r.it.en, 'data-eprice', `NPC에게 팔면 개당 ${fmt(r.it.sell)}메소`)).join('')}</tbody></table></div>`;
    etcHTML = `<div class="etc">
      <h3 class="sub">기타 아이템 <small>몬스터 드랍 · NPC 판매가 기준</small></h3>
      ${c.etcState === 'afterOnly' ? '<p class="hint" style="margin:0 0 8px">사냥 전 기타 창 사진이 없어서, 사냥 후 개수 전체를 이번 사냥에서 얻은 것으로 계산했어요. 원래 갖고 있던 아이템이 있으면 "사냥 전" 칸에 그 개수를 넣어 주세요.</p>' : ''}
      ${changed.length ? table(changed) : '<p class="hint">개수가 바뀐 기타 아이템이 없어요.</p>'}
      ${same.length ? `<details class="more"><summary>변화 없는 아이템 ${same.length}개 보기</summary>${table(same)}</details>` : ''}
    </div>`;
  }
  // "변화 없는 아이템 보기"를 펼쳐 둔 채 숫자를 고쳐도 접히지 않도록
  const wasOpen = !!$('#etcBox details.more[open]');
  $('#etcBox').innerHTML = etcHTML;
  if (wasOpen && $('#etcBox details.more')) $('#etcBox details.more').open = true;
  scaleIcons(box);
}

const NAME_MAX = 30; // 기록 이름 길이
const PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
// 새 기록의 기본 이름 "기록 N": 지금까지 쓴 번호 다음 번호
const nextRecNo = () => history.reduce((m, h) => { const k = /^기록 (\d+)$/.exec(h.name || ''); return k ? Math.max(m, +k[1]) : m; }, 0) + 1;
// 이름 없이 저장돼 있던 기록에는 오래된 것부터 차례로 이름을 붙인다
function nameRecords() {
  let changed = false;
  for (let i = history.length - 1; i >= 0; i--) if (!history[i].name) { history[i].name = `기록 ${nextRecNo()}`; changed = true; }
  if (changed) store.set(K.hist, history);
}
// 기록 한 건에는 이름과 총 손익만 보여 준다 (아이템별 내용은 저장만 해 둔다)
function renderHistory() {
  $('#btnClearHistory').hidden = !history.length;
  $('#btnHistory .n').textContent = history.length || '';
  if (!history.length) { $('#history').innerHTML = '<p class="empty">저장한 기록이 없어요. 결과가 나오면 [기록 저장]을 눌러 주세요.</p>'; syncLoaded(); return; }
  $('#history').innerHTML = history.map(h => {
    const d = new Date(h.date), p = n => String(n).padStart(2, '0');
    const when = `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    return `<div class="rec" data-id="${h.id}" tabindex="0" title="${when}에 저장 · 누르면 이 기록을 불러와요">
      <div class="rec-head">
        <span class="rec-name">${esc(h.name)}</span>
        <button class="icon-btn edit" type="button" title="이름 고치기" aria-label="이름 고치기">${PENCIL}</button>
        <button class="icon-btn del" type="button" title="이 기록 삭제" aria-label="이 기록 삭제">✕</button>
      </div>
      <div class="net ${cls(h.net)}" title="총 손익">${h.net == null ? '-' : sfmt(h.net)}</div>
    </div>`;
  }).join('');
  syncLoaded();
}
// 이름 고치기: 연필을 누르면(또는 이름을 두 번 누르면) 이름이 입력 칸으로 바뀐다. Enter나 칸 밖을 누르면 저장, Esc는 취소, 비우면 그대로 둔다
// 불러온 기록과 이어져 있는 동안에는 [기록 저장]이 그 기록을 갱신한다.
// 이어져 있다 = 불러온 값이 한쪽에라도 남아 있다. 양쪽 다 새 사진으로 바꿨거나 뺐으면 새 사냥이므로 새 기록으로 저장한다
const loadedRec = () => (cur.rec && SIDES.some(s => cur[s].images.some(im => im.saved)) && history.find(h => h.id === cur.rec)) || null;
function syncLoaded() {
  const h = loadedRec(), btn = $('#btnSave');
  btn.textContent = h ? '기록 갱신' : '기록 저장';
  btn.title = h ? `불러온 "${h.name}" 기록을 지금 값으로 바꿔요` : '';
  $$('#history .rec').forEach(el => el.classList.toggle('on', !!h && el.dataset.id === h.id));
}
let renamedAt = 0; // 이름 고치기가 끝난 때: 칸 밖을 눌러 이름을 저장한 그 누름으로 기록까지 불러오지 않게
function startRename(rec) {
  const h = history.find(h => h.id === rec.dataset.id), span = $('span.rec-name', rec);
  if (!h || !span) return;
  const input = document.createElement('input');
  input.className = 'rec-name'; input.type = 'text'; input.maxLength = NAME_MAX; input.value = h.name; input.setAttribute('aria-label', '기록 이름');
  span.replaceWith(input); input.focus(); input.select();
  let done = false;
  const finish = save => {
    if (done) return; done = true;
    const name = input.value.trim().slice(0, NAME_MAX);
    if (save && name && name !== h.name) {
      const old = h.name; h.name = name;
      if (!store.set(K.hist, history)) { h.name = old; toast('저장 공간이 가득 찼어요. 오래된 기록을 지워 주세요.'); }
    }
    renamedAt = performance.now();
    const back = document.createElement('span'); back.className = 'rec-name'; back.textContent = h.name;
    input.replaceWith(back); // 목록 전체를 다시 그리지 않는다 (방금 누른 다른 단추가 사라지지 않게)
  };
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') { e.stopPropagation(); finish(false); } });
}

function render() {
  const c = compute();
  for (const s of SIDES) renderSide(s, c.A[s]);
  renderResult(c);
  renderTimes();
  syncLoaded();
}

// 표를 다시 그려도 키보드 위치(포커스)를 잃지 않도록:
// 칸을 고치고 Tab을 누르면 change가 먼저 오고 포커스는 그 다음 칸으로 옮겨 가므로, 옮겨 간 뒤에 다시 그리고 같은 칸을 찾아 포커스를 돌려준다
const focusKey = el => {
  if (!el || !el.dataset) return null;
  if (el.dataset.key) return `[data-side="${el.dataset.side}"][data-key="${el.dataset.key}"]`;
  if (el.dataset.price) return `[data-price="${el.dataset.price}"]`;
  if (el.dataset.eprice) return `[data-eprice="${el.dataset.eprice}"]`;
  const li = el.closest && el.closest('.shot');
  if (li && el.tagName === 'SELECT') return `.shot[data-id="${li.dataset.id}"] select`;
  return null;
};
function renderKeepFocus() {
  setTimeout(() => {
    const sel = focusKey(document.activeElement);
    render();
    const el = sel && $(sel);
    if (!el || el === document.activeElement) return;
    const fold = el.closest('details'); if (fold) fold.open = true; // 접힌 목록으로 옮겨 간 칸이면 펼쳐서 보여 준다
    el.focus(); if (el.select && el.tagName === 'INPUT') el.select();
  }, 0);
}

/* ---------- 이벤트 ---------- */
for (const side of SIDES) {
  const card = $(`.side[data-side="${side}"]`), drop = $('.drop', card), input = $('input[type=file]', drop);
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { if (input.files.length) addFiles(side, input.files); input.value = ''; });
  $('.paste', card).addEventListener('click', () => pasteFromClipboard(side));
  card.addEventListener('pointerdown', () => setActive(side));
  card.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  card.addEventListener('dragleave', e => { if (!card.contains(e.relatedTarget)) drop.classList.remove('over'); });
  card.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files.length) addFiles(side, e.dataTransfer.files); });

  $('.shots', card).addEventListener('click', e => {
    const li = e.target.closest('.shot'); if (!li) return;
    const im = cur[side].images.find(x => x.id === li.dataset.id); if (!im) return;
    if (e.target.closest('.icon-btn')) {
      const was = sourcesOf(side);
      cur[side].images = cur[side].images.filter(x => x !== im); dropImage(im);
      const n = dropStaleEdits(side, was); // 계산에 쓰던 사진을 뺐을 때만 지워진다
      saveCur(); render();
      if (n) toast('사진을 빼서, 그 사진 값을 직접 고친 숫자는 지웠어요.');
      $('.drop', card).focus(); // 지운 사진 자리 대신 올리기 칸으로
    } else if (!im.saved && e.target.closest('.thumb')) openViewer(im, e.target.closest('.thumb'));
  });
  $('.shots', card).addEventListener('change', e => {
    const li = e.target.closest('.shot'); if (!li || e.target.tagName !== 'SELECT') return;
    const im = cur[side].images.find(x => x.id === li.dataset.id); if (!im) return;
    const was = sourcesOf(side);
    im.kind = e.target.value || null;
    const after = kindOf(im);
    dropStaleEdits(side, was);
    // 종류를 손으로 고쳐도 다른 사진은 지우지 않는다 (같은 종류가 둘이면 나중에 넣은 사진이 쓰인다)
    const dup = after !== 'unknown' && cur[side].images.some(x => x !== im && kindOf(x) === after);
    if (dup) toast(`${SIDE_KO[side]}에 ${KIND_KO[after]} 사진이 두 장이에요. 필요 없는 사진은 ✕로 빼 주세요.`, { warn: true, ms: 5000 });
    saveCur(); renderKeepFocus();
  });
  card.addEventListener('focusin', () => setActive(side)); // 키보드로 옮겨 와도 Ctrl+V가 이쪽으로
}
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

// [클립보드에 있는 이미지 넣기] 버튼: PrtSc / Win+Shift+S 로 캡처한 이미지를 바로 가져온다
async function pasteFromClipboard(side) {
  if (!navigator.clipboard || !navigator.clipboard.read) {
    toast('이 브라우저는 버튼으로 클립보드를 읽을 수 없어요. 이 페이지에서 Ctrl+V를 눌러 주세요.');
    return;
  }
  let items;
  try { items = await navigator.clipboard.read(); }
  catch (e) { toast('클립보드를 읽지 못했어요. 브라우저가 권한을 물으면 "허용"을 눌러 주세요. (Ctrl+V도 돼요)'); return; }
  const files = [];
  for (const it of items) {
    const type = it.types.find(t => t.startsWith('image/'));
    if (type) files.push(new File([await it.getType(type)], '클립보드 이미지.png', { type }));
  }
  if (!files.length) { toast('클립보드에 이미지가 없어요. 게임에서 PrtSc나 Win+Shift+S로 캡처한 뒤 다시 눌러 주세요.'); return; }
  await addFiles(side, files);
}

// Ctrl+V 붙여넣기 → 마지막으로 누른 쪽(처음엔 사냥 전)에 추가
document.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  // 숫자 칸에 글자를 붙여넣는 것은 그대로 두고, 이미지뿐이면 숫자 칸에 커서가 있어도 사진으로 받는다
  if (e.target.closest && e.target.closest('input') && (!files.length || e.clipboardData.getData('text'))) return;
  if (!files.length) return;
  e.preventDefault();
  addFiles(activeSide, files);
});

// 결과표에서 숫자 고치기
const MAX_NUM = 9999999999; // 메소·개수·가격 모두 이보다 클 수 없다
$('#result').addEventListener('change', e => {
  const t = e.target;
  if (!t.dataset.key && !t.dataset.price && !t.dataset.eprice) return;
  // 음수나 너무 큰 수는 받지 않고 원래 값으로 되돌린다
  if (/-/.test(t.value)) { toast('0 이상의 숫자만 넣을 수 있어요.', { warn: true }); renderKeepFocus(); return; }
  const v = parseNum(t.value);
  if (v != null && v > MAX_NUM) { toast('숫자가 너무 커요. 다시 확인해 주세요.', { warn: true }); renderKeepFocus(); return; }
  if (t.dataset.key) {
    const ed = cur.edits[t.dataset.side];
    if (v == null) delete ed[t.dataset.key]; else ed[t.dataset.key] = v;
    saveCur();
  } else if (t.dataset.price) {
    if (v == null) delete prices[t.dataset.price]; else prices[t.dataset.price] = v;
    store.set(K.prices, prices);
    if (cur.price) { delete cur.price.i[t.dataset.price]; saveCur(); } // 직접 고친 가격이 불러온 기록의 가격보다 먼저
  } else if (t.dataset.eprice) {
    if (v == null) delete eprices[t.dataset.eprice]; else eprices[t.dataset.eprice] = v;
    store.set(K.eprices, eprices);
    if (cur.price) { delete cur.price.e[t.dataset.eprice]; saveCur(); }
  }
  renderKeepFocus();
});
$('#result').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input.num')) e.target.blur(); });

$('#btnSave').addEventListener('click', () => {
  // 숫자를 고친 직후에는 화면을 조금 뒤에 다시 그리므로, 그려 둔 결과가 아니라 지금 값으로 새로 계산한다
  if (pending.size) { toast('사진을 인식하는 중이에요. 끝난 뒤에 다시 눌러 주세요.', { warn: true }); return; }
  const c = compute(); if (!c.ready) return;
  const row = r => ({ id: r.id, icon: r.it.icon, name: r.it.ko, before: r.b, after: r.a, delta: r.delta, price: r.price, value: r.value });
  const body = {
    meso: { before: c.meso.before, after: c.meso.after, delta: c.meso.delta },
    items: c.items.filter(r => !r.unknown).map(row), // 개수를 모르는 물약은 기록하지 않는다
    etc: c.etc.filter(r => r.delta !== 0).map(row),
    itemValue: c.itemValue, etcValue: c.etcValue, net: c.net
  };
  // 같은 결과를 두 번 저장하지 않는다
  const sig = JSON.stringify(body);
  const same = h => h && JSON.stringify({ meso: h.meso, items: h.items, etc: h.etc, itemValue: h.itemValue, etcValue: h.etcValue, net: h.net }) === sig;
  // 기록을 불러와서 보고 있었다면 새 기록을 만들지 않고 그 기록을 지금 값으로 바꾼다 (이름·저장한 때·목록 자리는 그대로)
  const loaded = loadedRec();
  if (loaded) {
    if (same(loaded)) { toast(`"${loaded.name}" 기록과 같아요. 바뀐 게 없어요.`); return; }
    const old = { ...loaded };
    Object.assign(loaded, body);
    if (!store.set(K.hist, history)) { Object.assign(loaded, old); toast('저장 공간이 가득 찼어요. 오래된 기록을 지워 주세요.'); return; }
    renderHistory();
    toast(`"${loaded.name}" 기록을 갱신했어요.`);
    return;
  }
  if (same(history[0])) { toast('방금 저장한 결과와 같아요. 이미 기록에 있어요.'); return; }
  const rec = { id: uid(), date: Date.now(), name: `기록 ${nextRecNo()}`, ...body };
  history.unshift(rec);
  if (!store.set(K.hist, history)) { history.shift(); toast('저장 공간이 가득 찼어요. 오래된 기록을 지워 주세요.'); return; }
  renderHistory();
  toast('기록을 저장했어요.');
  $('#history').scrollTop = 0; // 새 기록은 맨 위
});

$('#btnReset').addEventListener('click', () => {
  if (!confirm('올린 사진과 고친 숫자를 모두 지우고 새로 시작할까요? (저장한 기록은 남아요)')) return;
  generation++; // 아직 인식 중인 사진은 버린다
  for (const s of SIDES) cur[s].images.forEach(dropImage);
  cur = empty(); results.clear(); pending.clear(); saveCur(); setActive('before'); render(); renderHistory();
  scrollTo({ top: 0, behavior: 'smooth' });
});

$('#history').addEventListener('click', e => {
  const rec = e.target.closest('.rec'); if (!rec) return;
  if (e.target.closest('.edit')) { startRename(rec); return; }
  if (e.target.closest('.del')) {
    if (!confirm('이 기록을 삭제할까요?')) return;
    history = history.filter(h => h.id !== rec.dataset.id); store.set(K.hist, history); renderHistory();
    return;
  }
  // 그 밖의 곳을 누르면 이 기록을 본문에 불러온다
  if (e.target.closest('input') || performance.now() - renamedAt < 300) return;
  const h = history.find(h => h.id === rec.dataset.id); if (h) loadRecord(h);
});
$('#history').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.matches('.rec')) return;
  const h = history.find(h => h.id === e.target.dataset.id); if (h) loadRecord(h);
});

/* ---------- 저장한 기록 불러오기 ---------- */
// 기록에는 사진 없이 숫자만 남아 있다. 그 숫자를 "사진에서 읽은 결과"처럼 만들어 사냥 전·후 칸에 넣으면
// 나머지(합산·계산·그리기)는 사진을 넣었을 때와 똑같이 돌아간다. saved: true = 사진 없이 기록에서 온 항목
function loadRecord(h) {
  // 지금 올려 둔 사진이나 고친 숫자가 있으면 사라지므로 먼저 묻는다 (불러온 기록만 보고 있었다면 묻지 않는다)
  const busy = SIDES.some(s => cur[s].images.some(im => !im.saved) || Object.keys(cur.edits[s]).length);
  if (busy && !confirm(`지금 올려 둔 사진과 고친 숫자를 지우고 "${h.name}" 기록을 불러올까요?`)) return;
  generation++; // 아직 인식 중인 사진은 버린다
  for (const s of SIDES) cur[s].images.forEach(dropImage);
  cur = empty(); results.clear(); pending.clear();
  const items = (h.items || []).filter(r => USE[r.id]), etc = (h.etc || []).filter(r => ETCI[r.id]);
  const put = (side, kind, rows, pre) => {
    const res = { v: VERSION, kind, inventory: true, meso: h.meso ? h.meso[side] : null, warn: {},
      known: rows.filter(r => r[side] > 0).map(r => ({ icon: pre + r.icon, count: r[side] })) };
    const im = { id: uid(), seq: nextSeq(), name: h.name, dataURL: null, kind, saved: true, res };
    cur[side].images.push(im); results.set(im.id, res);
  };
  for (const side of SIDES) {
    if (items.length || !etc.length) put(side, 'use', items, 'u:'); // 메소만 있는 기록도 소비 창으로
    if (etc.length) put(side, 'etc', etc, 'e:');
  }
  // 저장할 때의 개당 가격이 지금 가격과 다르면 그때 가격으로 보여 준다. 이 기록을 보는 동안만이고, 기억해 둔 가격은 바꾸지 않는다
  cur.price = { i: {}, e: {} };
  for (const r of items) if (r.price !== (prices[r.id] != null ? prices[r.id] : defaultPrice(USE[r.id]))) cur.price.i[r.id] = r.price;
  for (const r of etc) if (r.price !== (eprices[r.id] != null ? eprices[r.id] : (ETCI[r.id].sell || 0))) cur.price.e[r.id] = r.price;
  cur.rec = h.id;
  saveCur(); setActive('before'); render(); renderHistory();
  if (histPhone.matches) setHistOpen(false);
  toast(`"${h.name}" 기록을 불러왔어요.`);
  scrollTo({ top: 0, behavior: 'smooth' });
}

// 지난 기록 칸 접기·펴기. 넓은 화면에서는 고른 상태를 기억하고, 휴대폰(좁은 화면)에서는 화면을 가리므로 늘 접힌 채로 시작한다 (index.html 맨 위에서도 같은 기준으로 먼저 접어 둔다)
const histPhone = matchMedia('(max-width: 699.98px)');
const histOpen = () => !document.documentElement.classList.contains('hist-closed');
function setHistOpen(open, remember = true) {
  document.documentElement.classList.toggle('hist-closed', !open);
  $('#btnHistory').setAttribute('aria-expanded', open);
  if (remember && !histPhone.matches) store.set(K.histOpen, open ? 1 : 0);
}
setHistOpen(!histPhone.matches && store.get(K.histOpen, 1) !== 0, false);
$('#btnHistory').addEventListener('click', () => setHistOpen(true));
$('#btnHistClose').addEventListener('click', () => setHistOpen(false));
// 휴대폰에서는 칸 바깥을 누르면 접는다 (그 누름은 아래 화면으로 넘기지 않는다)
document.addEventListener('click', e => {
  if (!histPhone.matches || !histOpen() || e.target.closest('#historyCard, #btnHistory')) return;
  setHistOpen(false); e.preventDefault(); e.stopPropagation();
}, true);
addEventListener('keydown', e => { if (e.key === 'Escape' && histPhone.matches && histOpen()) setHistOpen(false); });

// 스크롤 따라오기: 지난 기록 칸은 화면 가운데 높이에 떠 있다. 스크롤하면 화면과 함께 잠깐 끌려갔다가,
// 용수철에 매달린 것처럼 속도가 붙으며 가운데로 돌아온다 (css의 --drift가 끌려간 거리)
const stillMotion = matchMedia('(prefers-reduced-motion: reduce)'); // 움직임을 줄이도록 설정한 기기에서는 가만히 둔다
const SPRING = 60, DAMP = 10; // 당기는 힘, 속도를 줄이는 힘 (힘을 키우면 빨리, 줄이는 힘을 낮추면 더 출렁이며 돌아온다)
let driftY = 0, driftV = 0, driftRaf = 0, driftT = 0, lastScrollY = scrollY;
const setDrift = y => document.documentElement.style.setProperty('--drift', y.toFixed(1) + 'px');
function driftStep(now) {
  const dt = Math.min(0.033, Math.max(0.001, (now - driftT) / 1000)); driftT = now;
  driftV += (-SPRING * driftY - DAMP * driftV) * dt;
  driftY += driftV * dt;
  if (Math.abs(driftY) < 0.3 && Math.abs(driftV) < 3) { driftY = driftV = 0; driftRaf = 0; } // 다 돌아왔으면 멈춘다
  else driftRaf = requestAnimationFrame(driftStep);
  setDrift(driftY);
}
addEventListener('scroll', () => {
  const d = scrollY - lastScrollY; lastScrollY = scrollY;
  if (!d || stillMotion.matches || histPhone.matches) return;
  // 칸이 화면 밖으로 나가지 않을 만큼만 끌려간다
  const box = histOpen() ? $('#historyCard') : $('#btnHistory');
  const room = Math.max(0, (innerHeight - box.offsetHeight) / 2 - 8);
  driftY = Math.max(-room, Math.min(room, driftY - d));
  if (!driftRaf) { driftT = performance.now(); driftRaf = requestAnimationFrame(driftStep); }
}, { passive: true });
$('#btnClearHistory').addEventListener('click', () => {
  if (!confirm(`저장한 기록 ${history.length}개를 모두 삭제할까요? 되돌릴 수 없어요.`)) return;
  history = []; store.set(K.hist, history); renderHistory();
});

/* ---------- 인식 결과 크게 보기 ---------- */
let viewerOpener = null; // 닫으면 이 버튼으로 포커스를 돌려준다
async function openViewer(im, opener) {
  viewerOpener = opener || null;
  const r = results.get(im.id);
  let bmp;
  try { bmp = await createImageBitmap(im._blob || await (await fetch(im.dataURL)).blob()); }
  catch { toast('이 사진은 크게 볼 수 없어요. 이미지를 읽지 못했어요.', { warn: true }); return; }
  const s = bmp.width > 500 ? 1 : 2;
  const cv = $('#viewerCanvas'); cv.width = bmp.width * s; cv.height = bmp.height * s;
  const g = cv.getContext('2d'); g.imageSmoothingEnabled = false;
  g.drawImage(bmp, 0, 0, cv.width, cv.height);
  if (r) {
    g.lineWidth = 2;
    for (const k of r.known) {
      g.strokeStyle = k.icon.startsWith('e:') ? '#3b82f6' : '#f08a24';
      g.strokeRect(k.box.x * s + 1, k.box.y * s + 1, k.box.w * s - 2, k.box.h * s - 2);
    }
  }
  $('#viewerTitle').textContent = `${KIND_KO[kindOf(im)] || '사진'} · ${shotDesc(im).text}`;
  $('#viewer').hidden = false;
  $('#viewerClose').focus();
}
const closeViewer = () => {
  $('#viewer').hidden = true;
  if (viewerOpener && viewerOpener.isConnected) viewerOpener.focus();
  viewerOpener = null;
};
$('#viewerClose').addEventListener('click', closeViewer);
$('#viewer').addEventListener('click', e => { if (e.target.id === 'viewer') closeViewer(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#viewer').hidden) closeViewer(); });

/* ---------- 시작 ---------- */
applyTheme();
initCursor();
setActive(activeSide);
render();
nameRecords();
renderHistory();
(async () => {
  // 새로고침 전에 넣어 둔 사진: 저장해 둔 인식 결과를 그대로 쓰고, 인식 방식이 바뀌었으면 다시 인식
  // (저장하지 못한 큰 사진은 뺀다)
  for (const s of SIDES) cur[s].images = cur[s].images.filter(im => im.dataURL || im.saved);
  let redone = false;
  for (const s of SIDES) for (const im of cur[s].images) {
    if (im.saved) { results.set(im.id, im.res); continue; } // 기록에서 불러온 값: 사진이 없고 다시 인식할 것도 없다
    // 썸네일은 큰 data: 주소 대신 가벼운 blob: 주소로
    if (!im._blob) try {
      im._blob = await (await fetch(im.dataURL)).blob();
      if (im._url && im._url.startsWith('data:')) im._url = null; // 처음 그릴 때 쓴 data: 주소는 버린다
    } catch {}
    if (im.res && im.res.v === VERSION) results.set(im.id, im.res);
    else { await runAnalysis(im); redone = true; }
  }
  // 다시 인식하는 동안 새 사진을 넣었으면 같은 종류가 둘이 될 수 있다 → 나중 것만 남긴다
  for (const s of SIDES) for (const im of [...cur[s].images]) if (replaceSameKind(s, im)) redone = true;
  if (redone) saveCur(); // 다시 인식한 결과를 저장해 두어 다음 새로고침에는 바로 보이게
  render();
})();
