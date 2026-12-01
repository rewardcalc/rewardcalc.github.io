/*
 * 인벤토리 / 퀵슬롯 스크린샷 인식
 *
 * 글자 인식(OCR) 대신 게임 원본 이미지와 픽셀을 직접 비교한다.
 *  - 아이템 아이콘 : 게임 클라이언트 Item.wz 원본 아이콘 (assets/items)
 *  - 개수 숫자     : UI.wz Basic.img/ItemNo 원본 숫자 (assets/digit)
 *  - 메소          : 굴림 11px (안티에일리어싱 없음) 글자 모양
 *  - 메소 위치     : 인벤토리 아래쪽 동전 아이콘 (assets/coin.png)
 * 스크린샷이 확대/축소되지 않은 원본(PNG)이어야 정확하다.
 * 게임 화면이 확대된 채 찍힌 사진은 원래 크기로 되돌린 뒤 느슨하게(LOOSE) 비교한다 (아래 "확대된 캡처").
 */

const TOL = 10;                       // 색 허용 오차
const CELL_BORDER = [0xCE, 0xC9, 0xBE]; // 인벤토리 칸 왼쪽/위쪽 테두리
const CELL_BG = [0xE1, 0xDF, 0xD5];     // 인벤토리 칸 바탕
const CELL = 32;                        // 칸 크기
const GRID_COLS = 5, GRID_ROWS = 6;     // 인벤토리 창에 보이는 칸: 5열 × 6줄
const MIN_VIS = 6;                      // 사진 끝에서 잘린 칸은 이만큼(픽셀)은 보여야 칸으로 친다
// 인식 방식이 바뀌면 올린다 → 저장해 둔 인식 결과를 버리고 다시 인식
export const VERSION = 9;
// 느슨한 비교 (확대된 캡처를 원래 크기로 되돌린 사진): 색이 조금씩 틀어져 있어서
// "모든 점이 오차 안에 드는가" 대신 "평균 색 차이가 가장 작은 것"을 고르고, 차이가 너무 크면 버린다
const LOOSE = {
  near: 40,        // 색 차이가 이 안이면 "가까운 점"
  icon: 26,        // 아이콘·동전: 평균 색 차이 한도
  iconNear: 0.82,  //               가까운 점 비율 하한
  digit: 26,       // 개수 숫자: 평균 색 차이 한도 (맞는 숫자는 대개 20 아래, 한 칸 어긋난 숫자는 34 넘게 나온다)
  digitNear: 0.75, //             가까운 점 비율 하한 ('1'처럼 가는 숫자는 가장자리 오차 영향이 크다)
  qdigit: 30,      // 퀵슬롯 개수 숫자: 어두운 바탕 위에서는 한 픽셀 굵기의 흰 획이 더 많이 흐려져서 한도를 조금 넓힌다
  qdigitNear: 0.6, //                  (인벤토리 칸은 바탕이 밝아 위 한도로 충분하다)
  beside: 80,      // 확실한 퀵슬롯 물약 자리에서 이 거리(원래 픽셀) 안의 후보는 색 차이가 커도 함께 읽어 본다 (퀵슬롯 칸 간격은 35쯤)
  spot: 30,        // 퀵슬롯 물약 자리: 위치를 다시 맞춘 뒤 아이콘 윗부분의 평균 색 차이 한도 (맞는 자리는 20 아래)
  grid: 16,        // 칸 테두리·바탕 색 허용 오차 (원본은 4)
  content: 14,     // 빈 칸인지 볼 때 바탕·테두리 색 허용 오차 (원본은 6)
  dark: 100        // 메소 글자: 세 색이 모두 이보다 어두우면 글자 (메소 칸 테두리도 이만큼 어두워질 수 있어서 글자 자리 안쪽만 본다)
};

// 메소 칸 숫자(굴림 11px) 모양
const GULIM = {
  '0': ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  '1': ['..#', '###', '..#', '..#', '..#', '..#', '..#', '..#'],
  '2': ['.###.', '#...#', '#...#', '...#.', '..#..', '.#...', '#....', '#####'],
  '3': ['.###.', '#...#', '....#', '.###.', '....#', '....#', '#...#', '.###.'],
  '4': ['..##.', '..##.', '.#.#.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#...#', '#....', '####.', '#...#', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '...#.', '...#.', '..#..', '..#..', '..#..'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '#...#', '.####', '....#', '#...#', '.###.'],
  ',': ['.#', '.#', '#.']
};

/* ---------- 이미지 → 픽셀 ---------- */
// 화면(main)과 백그라운드 작업(worker) 어디서든 쓸 수 있는 캔버스
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function bitmapPixels(bmp) {
  const w = bmp.width, h = bmp.height, c = makeCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return { w, h, d: ctx.getImageData(0, 0, w, h).data };
}
async function pixelsFromSource(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`${res.status} ${src}`);
  return bitmapPixels(await createImageBitmap(await res.blob()));
}

function makeTemplate(key, px) {
  const pts = [];
  for (let y = 0; y < px.h; y++) for (let x = 0; x < px.w; x++) {
    const i = (y * px.w + x) * 4;
    if (px.d[i + 3] >= 250) pts.push(x, y, px.d[i], px.d[i + 1], px.d[i + 2]);
  }
  const n = pts.length / 5;
  // 빠른 후보 검사용 기준점: 오른쪽 절반(숫자·단축키 글자가 덜 덮는 곳)에서 고르게 8개
  const right = [];
  for (let k = 0; k < n; k++) if (pts[k * 5] >= px.w / 2) right.push(k);
  const pool = right.length >= 8 ? right : [...Array(n).keys()];
  const anchors = [];
  for (let j = 0; j < 8 && pool.length; j++) anchors.push(pool[Math.floor((j + 0.5) * pool.length / 8)]);
  // 퀵슬롯용: 칸에 잘리는 윗부분과 단축키 글자가 덮는 왼쪽을 뺀 오른쪽 아래 영역
  const q = [];
  for (let k = 0; k < n; k++) if (pts[k * 5] >= px.w * 0.4 && pts[k * 5 + 1] >= 8) q.push(...pts.slice(k * 5, k * 5 + 5));
  const qn = q.length / 5, qa = [];
  for (let j = 0; j < 8 && qn; j++) qa.push(Math.floor((j + 0.5) * qn / 8));
  const quick = { pts: q, n: qn, anchors: qa, primary: pickPrimary(q, qn, () => true) };
  // 오른쪽 위쪽(개수 숫자와 먼 곳)의 눈에 띄는 색
  const primary = pickPrimary(pts, n, (x, y) => x >= px.w * 0.45 && y <= px.h * 0.6);
  // 점들을 고르게 섞은 순서 (앞쪽 몇 개만 봐도 아이콘 전체를 대표하도록)
  const mix = new Int32Array(n);
  let s = n > 1 ? 7919 % n || 1 : 1;
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  while (n > 1 && gcd(s, n) !== 1) s++;
  for (let j = 0; j < n; j++) mix[j] = (j * s) % n;
  // 실제로 그려지는 점들의 범위
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let k = 0; k < n; k++) { const x = pts[k * 5], y = pts[k * 5 + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { key, w: px.w, h: px.h, pts, n, anchors, primary, quick, mix, x0, y0, x1, y1 };
}

// 큰 화면에서 빠르게 찾기 위한 "대표 픽셀" 3개: 채도가 높고 너무 어둡거나 밝지 않은 색, 서로 떨어진 곳
function pickPrimary(P, n, prefer) {
  const c = [];
  for (let k = 0; k < n; k++) {
    const x = P[k * 5], y = P[k * 5 + 1], r = P[k * 5 + 2], g = P[k * 5 + 3], b = P[k * 5 + 4];
    const lum = (r + g + b) / 3;
    if (lum < 35) continue; // 검은 테두리는 어디에나 있어서 후보가 너무 많아진다
    // 채도가 높을수록, 아주 밝은 색(흰색)은 낮게
    c.push({ k, x, y, s: Math.max(r, g, b) - Math.min(r, g, b) + (prefer(x, y) ? 100 : 0) - (lum > 235 ? 200 : 0) });
  }
  c.sort((a, b) => b.s - a.s);
  const out = [];
  for (const e of c) {
    if (out.some(o => Math.abs(P[o * 5] - e.x) + Math.abs(P[o * 5 + 1] - e.y) < 5)) continue;
    out.push(e.k);
    if (out.length === 3) break;
  }
  if (!out.length && n) out.push(0);
  return out;
}

// 대표 픽셀 색과 비슷한 색이 있는 위치만 모아 둔다 (색을 8단계씩 묶어 이웃 칸까지)
const qkey = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
function colorBuckets(img, colors) {
  const map = new Map();
  for (const [r, g, b] of colors) {
    const R = r >> 3, G = g >> 3, B = b >> 3;
    for (let dr = -1; dr <= 1; dr++) for (let dg = -1; dg <= 1; dg++) for (let db = -1; db <= 1; db++) {
      const rr = R + dr, gg = G + dg, bb = B + db;
      if (rr < 0 || gg < 0 || bb < 0 || rr > 31 || gg > 31 || bb > 31) continue;
      const k = (rr << 10) | (gg << 5) | bb;
      if (!map.has(k)) map.set(k, []);
    }
  }
  const { w, h, d } = img, N = w * h;
  // 32단계로 묶은 색마다 바로 찾을 수 있게 표(32768칸)를 만들어 Map 조회를 피한다
  const want = new Uint8Array(32768);
  for (const k of map.keys()) want[k] = 1;
  for (let p = 0; p < N; p++) {
    const k = qkey(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
    if (want[k]) map.get(k).push(p);
  }
  return map;
}

// 템플릿 t(또는 그 일부 src)의 대표 픽셀이 맞는 자리만 후보로 돌려준다 (왼쪽 위 기준 위치 = y*w+x)
function candidates(img, buckets, t, src, tol = TOL) {
  const { w, h, d } = img, P = src.pts, cand = new Set();
  for (const a of src.primary) {
    const r = P[a * 5 + 2], g = P[a * 5 + 3], b = P[a * 5 + 4], R = r >> 3, G = g >> 3, B = b >> 3;
    for (let dr = -1; dr <= 1; dr++) for (let dg = -1; dg <= 1; dg++) for (let db = -1; db <= 1; db++) {
      const list = buckets.get(((R + dr) << 10) | ((G + dg) << 5) | (B + db));
      if (!list) continue;
      for (const p of list) {
        if (!same(d, p * 4, r, g, b, tol)) continue;
        const ox = (p % w) - P[a * 5], oy = ((p / w) | 0) - P[a * 5 + 1];
        if (ox >= 0 && oy >= 0 && ox + t.w <= w && oy + t.h <= h) cand.add(oy * w + ox);
      }
    }
  }
  return cand;
}
// 분석 한 번에 필요한 모든 대표 색을 모아 한 번만 훑는다
function allPrimaryColors(tpl) {
  const cols = [];
  const add = s => s.primary.forEach(k => cols.push(s.pts.slice(k * 5 + 2, k * 5 + 5)));
  // 퀵슬롯 찾기는 소비 아이템만 하므로 기타 아이템의 퀵슬롯용 색은 필요 없다
  for (const t of tpl.icons) { add(t); if (!String(t.key).startsWith('e:')) add(t.quick); }
  for (const t of tpl.digits) add(t);
  add(tpl.coin);
  return cols;
}

/* ---------- 템플릿 준비 ---------- */
// icons: [{ key, url }] — key는 인식 결과에 그대로 돌려준다
// base: 숫자·동전 이미지 경로의 기준 주소 (백그라운드 작업에서도 같은 곳을 가리키도록)
export async function loadTemplates(icons, base = (typeof location !== 'undefined' ? location.href : '')) {
  const load = async url => { try { return await pixelsFromSource(url); } catch (e) { return await pixelsFromSource(url + '?r=1'); } };
  const abs = p => new URL(p, base).href;
  // 아이콘·숫자·동전·커서 140여 개를 48개씩 동시에 불러온다 (실패한 것은 load가 한 번 더 시도)
  const list = [
    ...icons.map(ic => ({ key: ic.key, url: ic.url, group: 'icons' })),
    ...[...'0123456789'].map(d => ({ key: d, url: abs(`assets/digit/${d}.png`), group: 'digits' })),
    { key: 'coin', url: abs('assets/coin.png'), group: 'coin' },
    ...['normal', 'hover0', 'hover1', 'hover2', 'hover3', 'press', 'grab0', 'grab1', 'grab2'].map(c => ({ key: c, url: abs(`assets/cursor/${c}.png`), group: 'cursors' }))
  ];
  const tpl = { icons: [], digits: [], coin: null, cursors: [], missing: 0 }; // missing: 못 받은 아이콘 수
  for (let i = 0; i < list.length; i += 48) {
    // 아이템 아이콘 하나를 못 받으면 그 아이템만 빼고 계속한다 (숫자·동전·커서는 꼭 있어야 한다)
    const batch = await Promise.all(list.slice(i, i + 48).map(async e => {
      try { return { e, t: makeTemplate(e.key, await load(e.url)) }; }
      catch (err) { if (e.group === 'icons') { console.warn('icon skipped', e.url); tpl.missing++; return null; } throw err; }
    }));
    for (const b of batch) if (b) b.e.group === 'coin' ? (tpl.coin = b.t) : tpl[b.e.group].push(b.t);
  }
  tpl.colors = allPrimaryColors(tpl);
  return tpl;
}

/* ---------- 픽셀 비교 ---------- */
function same(d, i, r, g, b, tol = TOL) {
  return Math.abs(d[i] - r) <= tol && Math.abs(d[i + 1] - g) <= tol && Math.abs(d[i + 2] - b) <= tol;
}
// 퀵슬롯 단축키 글자처럼 반투명한 흰색이 덮인 픽셀도 같은 것으로 본다
function sameOrWhitened(d, i, r, g, b) {
  if (same(d, i, r, g, b)) return true;
  const R = d[i], G = d[i + 1], B = d[i + 2];
  if (R < r - TOL || G < g - TOL || B < b - TOL) return false;
  const a = [];
  if (r < 235) a.push((R - r) / (255 - r));
  if (g < 235) a.push((G - g) / (255 - g));
  if (b < 235) a.push((B - b) / (255 - b));
  if (!a.length) return true;
  const lo = Math.min(...a), hi = Math.max(...a);
  return hi - lo < 0.14 && hi < 0.85;
}

// 템플릿이 (ox, oy)에 그려져 있는지: 가려진(mask) 픽셀은 빼고 일치 비율을 계산
function score(img, mask, t, ox, oy, minScore, whiten, tol = TOL) {
  const { w, d } = img;
  const src = whiten ? t.quick : t, pts = src.pts, n = src.n;
  let ok = 0, seen = 0, bad = 0;
  const maxBad = Math.ceil(n * (1 - minScore));
  for (let k = 0; k < n; k++) {
    const x = ox + pts[k * 5], y = oy + pts[k * 5 + 1], p = y * w + x;
    if (mask && mask[p]) continue;
    seen++;
    const m = whiten ? sameOrWhitened(d, p * 4, pts[k * 5 + 2], pts[k * 5 + 3], pts[k * 5 + 4])
                     : same(d, p * 4, pts[k * 5 + 2], pts[k * 5 + 3], pts[k * 5 + 4], tol);
    if (m) ok++; else if (++bad > maxBad) return 0;
  }
  return seen >= n * 0.4 ? ok / seen : 0;
}

/* ---------- 개수 숫자 ---------- */
function findDigits(img, digits, buckets) {
  const { w, h, d } = img, hits = [];
  for (const t of digits) {
    for (const o of candidates(img, buckets, t, t, 8)) {
      const x = o % w, y = (o / w) | 0;
      let k = 0;
      for (; k < t.n; k++) {
        const p = ((y + t.pts[k * 5 + 1]) * w + x + t.pts[k * 5]) * 4;
        if (!same(d, p, t.pts[k * 5 + 2], t.pts[k * 5 + 3], t.pts[k * 5 + 4], 8)) break;
      }
      if (k === t.n) hits.push({ ch: t.key, x, y, w: t.w, h: t.h, t });
    }
  }
  const mask = new Uint8Array(w * h);
  return { runs: digitRuns(hits, mask, w), mask };
}
// 찾은 숫자들을 줄(여러 자리 수)로 묶고, 숫자가 덮은 픽셀을 mask에 표시한다
function digitRuns(hits, mask, w) {
  // 겹치는 후보는 픽셀이 더 많은 숫자를 남긴다
  hits.sort((a, b) => b.t.n - a.t.n);
  const kept = [];
  for (const hcur of hits) if (!kept.some(k => k.y === hcur.y && hcur.x < k.x + k.w - 1 && k.x < hcur.x + hcur.w - 1)) kept.push(hcur);
  // 같은 줄에서 바로 붙어 있는 숫자끼리 묶기
  kept.sort((a, b) => a.y - b.y || a.x - b.x);
  const runs = [];
  for (const g of kept) {
    const r = runs.find(r => r.y === g.y && Math.abs(r.x2 - g.x) <= 1);
    if (r) { r.text += g.ch; r.x2 = g.x + g.w; r.parts.push(g); }
    else runs.push({ x: g.x, y: g.y, x2: g.x + g.w, h: g.h, text: g.ch, parts: [g] });
  }
  for (const g of kept) for (let k = 0; k < g.t.n; k++) mask[(g.y + g.t.pts[k * 5 + 1]) * w + g.x + g.t.pts[k * 5]] = 1;
  return runs.map(r => ({ x: r.x, y: r.y, w: r.x2 - r.x, h: r.h, value: parseInt(r.text, 10) }));
}

/* ---------- 주황색 틀 ---------- */
// 게임이 아이템 칸 둘레에 주황·노란색 틀을 그려 둘 때가 있다(둘레를 따라 빛이 돈다).
// 틀은 칸 테두리와 그 안쪽 2~3픽셀을 덮어서, 칸을 꽉 채우는 아이콘은 가장자리가 가려진다.
// → 틀이 있는 칸은 가장자리 띠를 "안 보이는 곳"(mask)으로 치고 나머지로만 비교한다.
const FRAME_IN = 2; // 칸 안쪽으로 늘 가려진다고 보는 두께 (그 안쪽 3픽셀은 틀 색일 때만)
const isFrameColor = (d, i) => d[i] >= 200 && d[i + 1] >= 130 && d[i + 2] <= 215 && d[i] - d[i + 2] >= 35 && d[i] >= d[i + 1] - 6;
function hasFrame(img, x, y) {
  const { w, h, d } = img, side = [0, 0, 0, 0];
  const hit = (px, py, s) => { if (px >= 0 && py >= 0 && px < w && py < h && isFrameColor(d, (py * w + px) * 4)) side[s]++; };
  for (let k = 0; k < CELL; k++) for (let o = -2; o <= 2; o++) {
    hit(x + k, y + o, 0); hit(x + k, y + CELL - 1 + o, 1); hit(x + o, y + k, 2); hit(x + CELL - 1 + o, y + k, 3);
  }
  // 네 변 가운데 세 변 이상에 틀 색이 이어져 있어야 한다 (노란 아이템이 칸 한쪽에 닿은 것과 구분)
  return side.filter(n => n >= 12).length >= 3;
}
function maskFrame(img, mask, c) {
  const { w, h, d } = img;
  for (let y = c.y - 3; y < c.y + CELL + 3; y++) for (let x = c.x - 3; x < c.x + CELL + 3; x++) {
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const edge = Math.min(x - c.x, c.x + CELL - 1 - x, y - c.y, c.y + CELL - 1 - y); // 칸 가장자리에서 안쪽으로 몇 픽셀
    if (edge < FRAME_IN || (edge < FRAME_IN + 3 && isFrameColor(d, (y * w + x) * 4))) mask[y * w + x] = 1;
  }
}
// 틀이 있는 칸의 개수 숫자: 숫자는 칸 왼쪽 끝에서 시작해서 첫 자리가 틀에 덮일 수 있다 → 틀 자리(ring)는 빼고 다시 맞춰 본다
function framedDigits(img, ring, mask, c, digits) {
  const { w, h, d } = img;
  const x0 = c.x - 2, x1 = c.x + 26, y0 = c.y + 10, y1 = c.y + 24;
  const hits = [];
  for (const t of digits) for (let y = y0; y <= y1; y++) for (let x = Math.max(0, x0); x <= x1; x++) {
    if (y < 0 || x + t.w > w || y + t.h > h) continue;
    let seen = 0, k = 0;
    for (; k < t.n; k++) {
      const p = (y + t.pts[k * 5 + 1]) * w + x + t.pts[k * 5];
      if (ring[p]) continue;
      if (!same(d, p * 4, t.pts[k * 5 + 2], t.pts[k * 5 + 3], t.pts[k * 5 + 4], 8)) break;
      seen++;
    }
    if (k === t.n && seen >= t.n * 0.45) hits.push({ ch: t.key, x, y, w: t.w, h: t.h, t });
  }
  // 틀에 가려진 부분 때문에 두 숫자(3과 8 등)가 모두 맞으면 확실하지 않은 것으로 알린다
  const unsure = hits.some(a => hits.some(b => a !== b && a.x === b.x && a.y === b.y));
  return { runs: digitRuns(hits, mask, w), unsure };
}

/* ---------- 아이템 아이콘 ---------- */
function findIcons(img, mask, icons, whiten, buckets) {
  const { w, d } = img, found = [];
  const minScore = whiten ? 0.88 : 0.9, maxMiss = 2;
  for (const t of icons) {
    const src = whiten ? t.quick : t, P = src.pts;
    // 대표 픽셀이 맞는 자리만 후보로
    for (const o of candidates(img, buckets, t, src)) {
      const x = o % w, y = (o / w) | 0;
      let chk = 0, miss = 0;
      for (const k of src.anchors) {
        const p = (y + P[k * 5 + 1]) * w + x + P[k * 5];
        if (mask[p]) continue;
        chk++;
        const m = whiten ? sameOrWhitened(d, p * 4, P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4])
                         : same(d, p * 4, P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4]);
        if (!m && ++miss > maxMiss) break;
      }
      if (miss > maxMiss || chk < 3) continue;
      const s = score(img, mask, t, x, y, minScore, whiten);
      if (s >= minScore) found.push({ icon: t.key, x, y, w: t.w, h: t.h, score: s });
    }
  }
  // 같은 자리에 여러 후보가 있으면 가장 잘 맞는 것만
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const f of found) if (!kept.some(k => overlap(k, f) > 0.3)) kept.push(f);
  return kept;
}
function overlap(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (ix * iy) / Math.min(a.w * a.h, b.w * b.h);
}

/* ---------- 느슨한 비교 ---------- */
// 템플릿 t를 (ox, oy)에 놓았을 때 보이는(mask 아닌) 점들의 평균 색 차이(mean)와 가까운 점 비율(near)
// 평균이 maxMean을 넘을 게 확실해지면 바로 그만둔다(null)
function fitAt(img, mask, t, ox, oy, maxMean) {
  const { w, d } = img, P = t.pts, n = t.n, cap = maxMean * n;
  let sum = 0, seen = 0, near = 0;
  for (let k = 0; k < n; k++) {
    const p = (oy + P[k * 5 + 1]) * w + ox + P[k * 5];
    if (mask && mask[p]) continue;
    const i = p * 4;
    const e = Math.max(Math.abs(d[i] - P[k * 5 + 2]), Math.abs(d[i + 1] - P[k * 5 + 3]), Math.abs(d[i + 2] - P[k * 5 + 4]));
    sum += e; seen++;
    if (e <= LOOSE.near) near++;
    if (sum > cap) return null;
  }
  return seen ? { mean: sum / seen, near: near / seen, seen } : null;
}
// 아이콘 전체에 고르게 퍼진 16점 가운데 가까운 점이 충분한 자리만 자세히 본다
function nearEnough(img, mask, t, ox, oy) {
  const { w, d } = img, P = t.pts, mix = t.mix;
  let ok = 0, seen = 0;
  for (let j = 0; j < t.n && seen < 16; j++) {
    const k = mix[j], p = (oy + P[k * 5 + 1]) * w + ox + P[k * 5];
    if (mask[p]) continue;
    seen++;
    if (same(d, p * 4, P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4], LOOSE.near)) ok++;
  }
  return seen >= 6 && ok >= seen * 0.7;
}
// 칸마다 가장 잘 맞는 아이콘 하나 (칸 안쪽에서 아이콘이 놓일 수 있는 자리를 모두 대 본다)
function cellIcons(img, mask, grid, icons) {
  const { w, h } = img, found = [];
  for (const c of grid) {
    let best = null;
    for (const t of icons) {
      for (let oy = c.y - 4; oy <= c.y + CELL + 4 - t.h; oy++) for (let ox = c.x - 4; ox <= c.x + CELL + 4 - t.w; ox++) {
        if (ox < 0 || oy < 0 || ox + t.w > w || oy + t.h > h || !nearEnough(img, mask, t, ox, oy)) continue;
        const f = fitAt(img, mask, t, ox, oy, best ? best.mean : LOOSE.icon);
        if (!f || f.near < LOOSE.iconNear || f.seen < t.n * 0.4 || (best && f.mean >= best.mean)) continue;
        best = { icon: t.key, x: ox, y: oy, w: t.w, h: t.h, mean: f.mean };
      }
    }
    if (best) found.push({ icon: best.icon, x: best.x, y: best.y, w: best.w, h: best.h, score: 1 - best.mean / 255 });
  }
  return found;
}
// 칸마다 개수 숫자 읽기: 가장 잘 맞는 숫자가 있는 줄에서, 잘 맞는 숫자부터 겹치지 않게 고른다
function cellDigits(img, grid, digits) {
  const { w, h } = img, hits = [];
  for (const c of grid) hits.push(...digitsIn(img, digits, c.x - 2, c.x + 26, c.y + 10, c.y + 24));
  const mask = new Uint8Array(w * h);
  return { runs: digitRuns(hits, mask, w), mask };
}
// 왼쪽 위 모서리가 (x0..x1, y0..y1) 안에 있는 개수 숫자들: 가장 잘 맞는 숫자가 있는 줄에서, 잘 맞는 숫자부터 겹치지 않게
// skip: 비교에서 뺄 자리(주황색 틀 등). 주면 그 자리를 뺀 나머지로 맞춰 보고, 남은 점이 절반 가까이는 되어야 한다
function digitsIn(img, digits, x0, x1, y0, y1, maxMean = LOOSE.digit, minNear = LOOSE.digitNear, skip = null) {
  const { w, h } = img, cand = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) for (const t of digits) {
    if (x < 0 || y < 0 || x + t.w > w || y + t.h > h) continue;
    const f = fitAt(img, skip, t, x, y, maxMean);
    if (f && f.near >= minNear && f.seen >= t.n * 0.45) cand.push({ ch: t.key, x, y, w: t.w, h: t.h, t, mean: f.mean });
  }
  if (!cand.length) return [];
  cand.sort((a, b) => a.mean - b.mean);
  const row = cand[0].y, kept = [];
  for (const g of cand) if (g.y === row && !kept.some(k => g.x < k.x + k.w - 1 && k.x < g.x + g.w - 1)) kept.push(g);
  return kept;
}

/* ---------- 퀵슬롯 (느슨한 비교) ---------- */
// 색을 16단계씩 묶어, 묶음마다 그 색이 있는 위치를 모아 둔다 → 비슷한 색이 있는 자리만 바로 찾는다
function looseBuckets(img) {
  const { w, h, d } = img, N = w * h, start = new Int32Array(4097);
  const key = p => ((d[p] >> 4) << 8) | ((d[p + 1] >> 4) << 4) | (d[p + 2] >> 4);
  for (let p = 0; p < N; p++) start[key(p * 4) + 1]++;
  for (let k = 0; k < 4096; k++) start[k + 1] += start[k];
  const pos = new Int32Array(N), fill = start.slice(0, 4096);
  for (let p = 0; p < N; p++) pos[fill[key(p * 4)]++] = p;
  return { start, pos };
}
// 확대된 캡처를 되돌린 사진에서 인벤토리 창 밖의 퀵슬롯 물약을 찾는다. 색이 정확하지 않으므로 단계마다 걸러 낸다:
//  1) 대표 픽셀 하나라도 색이 비슷한 자리  2) 숫자가 덮지 않는 윗부분에서 고르게 고른 12점 가운데 8점 이상 비슷
//  3) 윗부분 점의 75% 이상 비슷하고 평균 색 차이가 한도 안 (rough면 12점 가운데 6점, 60%)  → 통과한 후보를 자리별로 묶고(한 자리를 한두 칸씩 옮긴 후보가 줄줄이 나온다)
//  4) 자리마다 잘 맞는 아이콘 몇 개만: 옆의 개수 숫자를 읽고 그 자리를 뺀 다음  5) 전체 점의 평균 색 차이가 가장 작고 한도 안인 것이 그 자리의 물약
// (개수 숫자는 아이콘 아래쪽 11줄을 왼쪽부터 덮는다. 세 자리 수면 아이콘 폭을 거의 다 덮어서, 전체 점으로 먼저 거르면 놓친다.
//  반대로 윗부분만으로는 병 모양이 같은 물약끼리 헷갈릴 수 있어서, 마지막 판정은 전체 점으로 한다)
// 게임 화면의 엉뚱한 곳을 물약으로 잡으면 계산이 틀어지므로, 개수 숫자가 함께 읽힌 것만 쓴다 (숫자가 안 붙는 것은 버린다)
// skip(box): 이 자리는 보지 않는다. rough: 3)에서 비슷한 점 비율만 보고 자리를 돌려준다 (그 둘레를 정밀하게 되돌릴 때 쓴다)
const quickTop = t => { // 숫자가 덮지 않는 윗부분의 점만 모은 템플릿 (30점이 안 되면 전체 점)
  if (t.quick.top) return t.quick.top;
  const P = t.quick.pts, pts = [];
  for (let k = 0; k < t.quick.n; k++) if (P[k * 5 + 1] <= t.h - 13) pts.push(P[k * 5], P[k * 5 + 1], P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4]);
  return t.quick.top = pts.length >= 30 * 5 ? { pts, n: pts.length / 5 } : { pts: P, n: t.quick.n };
};
// 퀵슬롯 칸의 단축키 글자(End, Pup 같은 반투명한 흰 글자)가 덮은 점인지: 세 색 모두 템플릿보다 어둡지 않고, 하나 이상은 뚜렷이 밝다
// 가는 물약(전사·명사수의 물약 등)은 점이 적어서, 글자에 덮인 점을 틀린 점으로 세면 물약을 놓친다 → 그런 점은 비교에서 뺀다
function whitened(R, G, B, r, g, b) {
  return R >= r - 12 && G >= g - 12 && B >= b - 12 && (R > r + LOOSE.near || G > g + LOOSE.near || B > b + LOOSE.near);
}
// fitAt과 같되 글자에 덮인 점도 건너뛴다. seen: 실제로 비교한 점 수
function fitUnderLabel(img, mask, t, ox, oy, maxMean) {
  const { w, d } = img, P = t.pts, n = t.n;
  let sum = 0, seen = 0, near = 0;
  for (let k = 0; k < n; k++) {
    const p = (oy + P[k * 5 + 1]) * w + ox + P[k * 5];
    if (mask && mask[p]) continue;
    const i = p * 4, r = P[k * 5 + 2], g = P[k * 5 + 3], b = P[k * 5 + 4];
    if (whitened(d[i], d[i + 1], d[i + 2], r, g, b)) continue;
    const e = Math.max(Math.abs(d[i] - r), Math.abs(d[i + 1] - g), Math.abs(d[i + 2] - b));
    sum += e; seen++;
    if (e <= LOOSE.near) near++;
  }
  return seen && sum / seen <= maxMean ? { mean: sum / seen, near: near / seen, seen } : null;
}
function findQuickLoose(img, icons, digits, skip, rough = false) {
  const { w, h, d } = img, T = LOOSE.near, bk = looseBuckets(img), stage = [];
  const seen = new Uint8Array(w * h), need = rough ? 0.6 : 0.75; // 윗부분 점 가운데 비슷해야 하는 비율
  for (const t of icons) {
    const q = t.quick, P = q.pts;
    if (q.n < 40) continue;
    const cand = [];
    for (const a of q.primary) {
      const r = P[a * 5 + 2], g = P[a * 5 + 3], b = P[a * 5 + 4];
      for (let R = Math.max(0, r - T) >> 4; R <= Math.min(255, r + T) >> 4; R++) for (let G = Math.max(0, g - T) >> 4; G <= Math.min(255, g + T) >> 4; G++) for (let B = Math.max(0, b - T) >> 4; B <= Math.min(255, b + T) >> 4; B++) {
        const k = (R << 8) | (G << 4) | B;
        for (let i = bk.start[k]; i < bk.start[k + 1]; i++) {
          const p = bk.pos[i];
          if (!same(d, p * 4, r, g, b, T)) continue;
          const ox = (p % w) - P[a * 5], oy = ((p / w) | 0) - P[a * 5 + 1];
          if (ox < 0 || oy < 0 || ox + t.w > w || oy + t.h > h) continue;
          const o = oy * w + ox;
          if (!seen[o]) { seen[o] = 1; cand.push(o); }
        }
      }
    }
    const top = quickTop(t), Q = top.pts, m = top.n;
    for (const o of cand) {
      seen[o] = 0; // 다음 아이콘을 위해 지운다
      const ox = o % w, oy = (o / w) | 0;
      const near = k => { const p = ((oy + Q[k * 5 + 1]) * w + ox + Q[k * 5]) * 4; return same(d, p, Q[k * 5 + 2], Q[k * 5 + 3], Q[k * 5 + 4], T); };
      const under = k => { const p = ((oy + Q[k * 5 + 1]) * w + ox + Q[k * 5]) * 4; return whitened(d[p], d[p + 1], d[p + 2], Q[k * 5 + 2], Q[k * 5 + 3], Q[k * 5 + 4]); };
      const box = { x: ox, y: oy, w: t.w, h: t.h };
      let ok = 0;
      if (rough) {
        for (let j = 0; j < 12; j++) if (near(((j + 0.5) * m / 12) | 0)) ok++;
        if (ok < 6) continue;
        ok = 0;
        for (let j = 0; j < m; j++) { if (near(j)) ok++; else if (j - ok > m * (1 - need)) break; }
        if (ok < m * need || skip(box)) continue;
        stage.push({ t, ...box, mean: 1 - ok / m });
        continue;
      }
      // 글자에 덮인 점은 맞은 것도 틀린 것도 아니다. 다만 덮이지 않은 점이 절반은 남아야 한다
      let lab = 0;
      for (let j = 0; j < 12; j++) { const k = ((j + 0.5) * m / 12) | 0; if (near(k)) ok++; else if (under(k)) lab++; }
      if (ok < 5 || ok + lab < 8) continue;
      ok = 0; lab = 0;
      for (let j = 0; j < m; j++) { if (near(j)) ok++; else if (under(j)) lab++; else if (j - ok - lab > m * (1 - need)) break; }
      if (m - lab < m * 0.5 || ok < (m - lab) * need || skip(box)) continue;
      const f = fitUnderLabel(img, null, top, ox, oy, LOOSE.icon);
      if (f && f.near >= LOOSE.iconNear && f.seen >= m * 0.5) stage.push({ t, ...box, mean: f.mean });
    }
  }
  // 잘 맞는 순으로 자리별로 묶는다. 자리마다 아이콘 종류가 다른 후보를 3개까지 남긴다
  stage.sort((a, b) => a.mean - b.mean);
  const groups = [];
  for (const c of stage) {
    const g = groups.find(g => overlap(g[0], c) > 0.3);
    if (!g) groups.push([c]);
    else if (g.length < 3 && !g.some(k => k.t === c.t)) g.push(c);
  }
  if (rough) return groups.map(([c]) => ({ icon: c.t.key, t: c.t, x: c.x, y: c.y, w: c.w, h: c.h, mean: c.mean }));
  const found = [], mask = new Uint8Array(w * h);
  for (const g of groups) {
    let best = null;
    for (const c of g) {
      const { t } = c, q = t.quick;
      // 개수 숫자: 아이콘 왼쪽 아래에서 시작한다
      const hits = digitsIn(img, digits, c.x - 8, c.x + 30, c.y + 6, c.y + t.h, LOOSE.qdigit, LOOSE.qdigitNear);
      const run = digitRuns(hits, mask, w).filter(r => r.x >= c.x - 8 && r.x <= c.x + 8)
        .sort((a, b) => Math.abs(a.x - c.x) - Math.abs(b.x - c.x))[0];
      const fit = run && fitUnderLabel(img, mask, q, c.x, c.y, best ? best.mean : LOOSE.icon);
      for (const hit of hits) for (let k = 0; k < hit.t.n; k++) mask[(hit.y + hit.t.pts[k * 5 + 1]) * w + hit.x + hit.t.pts[k * 5]] = 0; // 다음 후보를 위해 지운다
      if (!fit || fit.near < LOOSE.iconNear || fit.seen < q.n * 0.4 || (best && fit.mean >= best.mean)) continue;
      best = { icon: t.key, x: c.x, y: c.y, w: c.w, h: c.h, mean: fit.mean, count: run.value };
    }
    if (best) found.push(best);
  }
  return found;
}

/* ---------- 인벤토리 칸 격자 ---------- */
// 칸 왼쪽 위 모서리(테두리 3픽셀 + 바탕 1픽셀)를 모두 찾은 뒤, 서로 붙어 있는 가장 큰 무리(= 인벤토리 창)만 쓴다.
// 화면 전체 캡처에 다른 창의 비슷한 칸이 함께 찍혀 있어도 섞이지 않는다.
// gt: 칸 테두리·바탕 색 허용 오차, snap: 칸 간격에 맞는 모서리만 쓴다 (느슨한 비교)
function findGrid(img, gt = 4, snap = false) {
  const { w, h, d } = img, W4 = w * 4;
  const [br, bgg, bb] = CELL_BORDER, [gr, gg, gb] = CELL_BG;
  const isB = p => Math.abs(d[p] - br) <= gt && Math.abs(d[p + 1] - bgg) <= gt && Math.abs(d[p + 2] - bb) <= gt;
  const isG = p => Math.abs(d[p] - gr) <= gt && Math.abs(d[p + 1] - gg) <= gt && Math.abs(d[p + 2] - gb) <= gt;
  let hx = [], hy = [];
  scan: for (let y = 0; y < h - 1; y++) for (let x = 0, p = y * W4; x < w - 1; x++, p += 4) {
    if (Math.abs(d[p] - br) > gt) continue; // 빨강 값만으로 먼저 거른다
    if (isB(p) && isB(p + 4) && isB(p + W4) && isG(p + W4 + 4)) { hx.push(x); hy.push(y); }
    if (hx.length > 2000) break scan;
  }
  // 허용 오차가 넓으면 비슷한 색의 다른 곳(스크롤바, 아이콘 테두리)도 모서리로 잡힌다.
  // 진짜 칸 모서리끼리는 칸 간격(36×34)으로 나눈 나머지가 같다 → 가장 흔한 나머지를 가진 모서리만 남긴다
  if (snap && hx.length) {
    const cnt = new Map();
    for (let i = 0; i < hx.length; i++) { const k = (hx[i] % PITCH_X) * PITCH_Y + hy[i] % PITCH_Y; cnt.set(k, (cnt.get(k) || 0) + 1); }
    let bk = -1, bn = 0;
    for (const [k, n] of cnt) if (n > bn) { bn = n; bk = k; }
    const keep = hx.map((x, i) => (x % PITCH_X) * PITCH_Y + hy[i] % PITCH_Y === bk);
    hx = hx.filter((_, i) => keep[i]); hy = hy.filter((_, i) => keep[i]);
  }
  const N = hx.length;
  if (N < 2) return null;
  // 칸 간격: 같은 줄(열)에 있는 모서리끼리 가장 흔한 거리
  const pitch = (A, B, lo, hi) => {
    const cnt = {};
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (B[i] !== B[j]) continue;
      const dd = A[j] - A[i];
      if (dd >= lo && dd <= hi) cnt[dd] = (cnt[dd] || 0) + 1;
    }
    const k = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
    return k ? +k : 0;
  };
  const sx = pitch(hx, hy, 30, 45) || 36, sy = pitch(hy, hx, 28, 42) || 34;
  // 가까이(칸 2개 반 이내) 있는 모서리끼리 한 무리로 묶고 가장 큰 무리를 고른다
  const group = new Int32Array(N).fill(-1);
  let best = [];
  for (let s = 0; s < N; s++) {
    if (group[s] >= 0) continue;
    const members = [s], stack = [s]; group[s] = s;
    while (stack.length) {
      const i = stack.pop();
      for (let j = 0; j < N; j++) {
        if (group[j] >= 0 || Math.abs(hx[j] - hx[i]) > sx * 2.5 || Math.abs(hy[j] - hy[i]) > sy * 2.5) continue;
        group[j] = s; members.push(j); stack.push(j);
      }
    }
    if (members.length > best.length) best = members;
  }
  // 무리 안에서 빠진 줄(가려진 칸)을 칸 간격으로 채운다
  const fill = (vals, step) => {
    const v = [...new Set(vals)].sort((a, b) => a - b), out = [v[0]];
    for (let i = 1; i < v.length; i++) {
      if (v[i] - out[out.length - 1] < step * 0.5) continue; // 같은 줄로 본다
      while (v[i] - out[out.length - 1] > step * 1.5) out.push(out[out.length - 1] + step);
      out.push(v[i]);
    }
    return out;
  };
  const X = fill(best.map(i => hx[i]), sx), Y = fill(best.map(i => hy[i]), sy);
  // 사진 왼쪽·위쪽 끝에서 잘린 줄·열: 칸 테두리 선이 사진 밖에 있어서 모서리가 하나도 안 잡힌다.
  // → 칸 간격만큼 바깥에 한 줄(열)이 더 있다고 보고, 보이는 부분에 이웃 테두리 선이 이어져 있으면 칸으로 친다.
  //   (오른쪽·아래쪽에서 잘린 칸은 모서리가 보여서 이미 X·Y에 들어 있다)
  const lineOk = (ax, ay, dx, dy) => {
    let n = 0, b = 0;
    // 왼쪽 테두리 선의 아래쪽은 개수 숫자가 덮으므로(숫자는 칸 왼쪽 끝에서 시작) 그 위쪽만 본다
    for (let k = 0; k < (dy ? 19 : CELL); k++) {
      const xx = ax + dx * k, yy = ay + dy * k;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      n++; if (isB((yy * w + xx) * 4)) b++;
    }
    return n >= MIN_VIS && b >= n * 0.7;
  };
  const xc = X[0] - sx, yc = Y[0] - sy;
  const rowsIn = Y.filter(y => y >= 0 && y < h), colsIn = X.filter(x => x >= 0 && x < w);
  const addCol = X.length < GRID_COLS && xc < 0 && xc + CELL >= MIN_VIS && rowsIn.filter(y => lineOk(xc, y, 1, 0)).length >= Math.max(1, rowsIn.length / 2);
  const addRow = Y.length < GRID_ROWS && yc < 0 && yc + CELL >= MIN_VIS && colsIn.filter(x => lineOk(x, yc, 0, 1)).length >= Math.max(1, colsIn.length / 2);
  if (addCol) X.unshift(xc);
  if (addRow) Y.unshift(yc);
  const visW = x => Math.min(x + CELL, w) - Math.max(x, 0), visH = y => Math.min(y + CELL, h) - Math.max(y, 0);
  const cells = []; let covered = 0;
  const pad = { l: 0, t: 0, r: 0, b: 0 };
  for (const y of Y) for (const x of X) {
    if (x < 0 || y < 0 || x + CELL > w || y + CELL > h) {
      // 사진 끝에서 잘린 칸: 조금이라도 쓸 만큼 보이면 칸으로 치고, 사진 밖으로 나간 만큼을 적어 둔다
      if (visW(x) < MIN_VIS || visH(y) < MIN_VIS) continue;
      cells.push({ x, y, w: CELL, h: CELL, clipped: true, ...(hasFrame(img, x, y) ? { framed: true } : {}) });
      pad.l = Math.max(pad.l, -x); pad.t = Math.max(pad.t, -y); pad.r = Math.max(pad.r, x + CELL - w); pad.b = Math.max(pad.b, y + CELL - h);
      continue;
    }
    let bgN = 0, border = 0;
    for (let yy = y; yy < y + CELL; yy += 2) for (let xx = x; xx < x + CELL; xx += 2) if (isG((yy * w + xx) * 4)) bgN++;
    for (let k = 0; k < CELL; k++) { if (isB(((y + k) * w + x) * 4)) border++; if (isB((y * w + x + k) * 4)) border++; }
    // 주황색 틀이 둘린 칸은 바탕이 덜 보여도 칸으로 친다
    const framed = hasFrame(img, x, y);
    if (bgN >= 25 || framed) cells.push(framed ? { x, y, w: CELL, h: CELL, framed } : { x, y, w: CELL, h: CELL });
    else if (border < 6) covered++; // 칸 바탕도 테두리도 안 보임 = 다른 창 등에 가려짐
  }
  if (!cells.length) return null;
  cells.covered = covered;
  // 보이는 열·줄 수 (인벤토리는 5열 × 6줄: 모자라면 창이 일부만 찍힌 것)
  cells.cols = X.filter(x => visW(x) >= MIN_VIS).length; cells.rows = Y.filter(y => visH(y) >= MIN_VIS).length;
  if (pad.l || pad.t || pad.r || pad.b) cells.pad = pad;
  return cells;
}
// 잘린 칸이 사진 안에 다 들어오도록 둘레에 여백을 붙인 사진. 여백은 칸 바탕색으로 채우고 "안 보이는 곳"(ring)으로 표시한다.
function padImage(img, pad) {
  const w = img.w + pad.l + pad.r, h = img.h + pad.t + pad.b;
  const d = new Uint8ClampedArray(w * h * 4), ring = new Uint8Array(w * h).fill(1);
  for (let p = 0; p < w * h; p++) { d[p * 4] = CELL_BG[0]; d[p * 4 + 1] = CELL_BG[1]; d[p * 4 + 2] = CELL_BG[2]; d[p * 4 + 3] = 255; }
  for (let y = 0; y < img.h; y++) {
    const to = ((y + pad.t) * w + pad.l) * 4;
    d.set(img.d.subarray(y * img.w * 4, (y + 1) * img.w * 4), to);
    ring.fill(0, (y + pad.t) * w + pad.l, (y + pad.t) * w + pad.l + img.w);
  }
  return { img: { w, h, d }, ring };
}

/* ---------- 가려진 곳 찾기 ---------- */
// 칸 안에 바탕이 아닌 픽셀이 어느 정도 있으면 = 무언가 들어 있음
function cellHasContent(img, mask, c, tol = 6) {
  const { w, d } = img; let n = 0;
  for (let y = c.y + 1; y < c.y + CELL; y++) for (let x = c.x + 1; x < c.x + CELL; x++) {
    const p = y * w + x;
    if (mask[p] || same(d, p * 4, ...CELL_BG, tol) || same(d, p * 4, ...CELL_BORDER, tol)) continue;
    if (++n >= 40) return true;
  }
  return false;
}

// 게임 마우스 커서 (게임이 직접 그리는 커서라 캡처에 찍힌다). 사각형 r과 겹치는 위치만 본다.
function findCursor(img, cursors, r, tol = TOL) {
  const { w, h, d } = img;
  for (const t of cursors) {
    const P = t.pts, A = t.primary;
    const ya = Math.max(0, r.y0 - t.h + 1), yb = Math.min(h - t.h, r.y1);
    const xa = Math.max(0, r.x0 - t.w + 1), xb = Math.min(w - t.w, r.x1);
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      let ok = true;
      for (const k of A) if (!same(d, ((y + P[k * 5 + 1]) * w + x + P[k * 5]) * 4, P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4], tol)) { ok = false; break; }
      if (ok && score(img, null, t, x, y, 0.85, false, tol) >= 0.85) return { t, x, y };
    }
  }
  return null;
}

// 템플릿 t를 (ox, oy)에 놓았을 때, "보이는 부분은 그대로 맞고 나머지는 무언가에 덮였는지" 판단한다.
//  - hide(커서 자리)에 덮인 경우: 보이는 점이 거의 다 맞아야 한다
//  - 창·설명 상자 같은 사각형에 덮인 경우: 안 맞는 점들이 템플릿 가장자리에서 들어온 한 덩어리여야 한다
//    (비슷하게 생긴 다른 아이템은 안 맞는 점이 아이콘 곳곳에 흩어져 있어서 걸러진다)
const OKBUF = new Uint8Array(4096);
function occludedAt(img, mask, hide, t, ox, oy, tol, minVisible) {
  const { w, d } = img, P = t.pts, n = t.n;
  let ok = 0, bad = 0, hid = 0, skip = 0, bx0 = 1e9, by0 = 1e9, bx1 = -1, by1 = -1;
  const maxBad = n * (1 - minVisible);
  for (let k = 0; k < n; k++) {
    const px = P[k * 5], py = P[k * 5 + 1], p = (oy + py) * w + ox + px;
    OKBUF[k] = 2;
    if (mask[p]) { skip++; continue; }
    if (hide && hide[p]) { hid++; continue; }
    if (same(d, p * 4, P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4], tol)) { ok++; OKBUF[k] = 1; continue; }
    OKBUF[k] = 0;
    if (++bad > maxBad) return false;
    if (px < bx0) bx0 = px; if (px > bx1) bx1 = px; if (py < by0) by0 = py; if (py > by1) by1 = py;
  }
  const seen = ok + bad;
  if (skip > n * 0.2 || ok < n * minVisible) return false;
  if (hid >= Math.max(3, n * 0.05) && bad <= seen * 0.08) return true; // 커서에 덮임
  if (bad < Math.max(3, seen * 0.08)) return false;                    // 다 보임 = 가려진 게 아님
  const edge = bx0 <= t.x0 + 1 || by0 <= t.y0 + 1 || bx1 >= t.x1 - 1 || by1 >= t.y1 - 1;
  if (!edge) return false;
  let inOk = 0, inAll = 0;
  for (let k = 0; k < n; k++) {
    if (OKBUF[k] === 2) continue;
    const px = P[k * 5], py = P[k * 5 + 1];
    if (px < bx0 || px > bx1 || py < by0 || py > by1) continue;
    inAll++; if (OKBUF[k] === 1) inOk++;
  }
  return inOk <= inAll * 0.05;
}

// 칸 안에 아는 아이콘이 일부만 보이는지
function partialIconIn(img, mask, hide, c, icons, tol = TOL) {
  const { w, h, d } = img;
  for (const t of icons) {
    const P = t.pts, n = t.n, mix = t.mix;
    for (let oy = c.y - 4; oy <= c.y + 8; oy++) for (let ox = c.x - 4; ox <= c.x + 8; ox++) {
      if (ox < 0 || oy < 0 || ox + t.w > w || oy + t.h > h) continue;
      // 아이콘 전체에 고르게 퍼진 16점 중 3점 이상 맞는 자리만 자세히 본다
      let q = 0, qs = 0;
      for (let j = 0; j < n && qs < 16; j++) {
        const k = mix[j], p = (oy + P[k * 5 + 1]) * w + ox + P[k * 5];
        if (mask[p] || (hide && hide[p])) continue;
        qs++;
        if (same(d, p * 4, P[k * 5 + 2], P[k * 5 + 3], P[k * 5 + 4], tol)) q++;
      }
      if (q < 3) continue;
      if (occludedAt(img, mask, hide, t, ox, oy, tol, 0.35)) return true;
    }
  }
  return false;
}

// 칸의 개수 숫자 줄(dy: 칸 위에서 숫자까지 거리)에 일부만 보이는 숫자가 있는지
function partialDigitIn(img, mask, hide, c, digits, dy, tol = 8) {
  const { w, h } = img;
  const ys = dy == null ? [14, 26] : [dy, dy];
  for (let y0 = c.y + ys[0]; y0 <= c.y + ys[1]; y0++) for (let x0 = c.x - 1; x0 <= c.x + 24; x0++) {
    for (const t of digits) {
      if (x0 < 0 || y0 < 0 || x0 + t.w > w || y0 + t.h > h) continue;
      if (occludedAt(img, mask, hide, t, x0, y0, tol, 0.4)) return true;
    }
  }
  return false;
}

// 화면 쪽에 알려 줄 "가려진 곳" 목록
function findWarnings(ctx, tpl) {
  const { img, mask, grid, known, coin, meso, kind, digitDy, cellRuns, unsure, loose } = ctx, warn = {};
  if (!grid) return warn;
  const { w } = img;
  if (!coin) warn.meso = 'hidden';                 // 동전·메소 칸이 안 보임
  else if (meso == null) warn.meso = 'unreadable';   // 메소 숫자를 못 읽음
  if (grid.covered) warn.covered = grid.covered;     // 칸 전체가 가려짐
  // 인벤토리 창이 일부만 찍힘 (5열 × 6줄이 다 보이지 않음): 안 찍힌 칸의 아이템은 셀 수 없다
  if ((grid.cols && grid.cols < GRID_COLS) || (grid.rows && grid.rows < GRID_ROWS)) warn.cut = true;

  // 인벤토리(+메소 칸) 위에 게임 커서가 있으면 그 자리는 "가려진 곳"으로 따로 표시
  const gx0 = Math.min(...grid.map(c => c.x)), gy0 = Math.min(...grid.map(c => c.y));
  const gx1 = Math.max(...grid.map(c => c.x + CELL)), gy1 = Math.max(...grid.map(c => c.y + CELL));
  const mesoBox = coin ? { x0: coin.x + 14, y0: coin.y - 4, x1: coin.x + 175, y1: coin.y + 18 } : null;
  const cur = tpl.cursors ? findCursor(img, tpl.cursors, { x0: gx0, y0: gy0, x1: gx1, y1: Math.max(gy1, mesoBox ? mesoBox.y1 : 0) }, loose ? LOOSE.near : TOL) : null;
  let hide = null;
  if (cur) {
    hide = new Uint8Array(img.w * img.h);
    for (let k = 0; k < cur.t.n; k++) hide[(cur.y + cur.t.pts[k * 5 + 1]) * w + cur.x + cur.t.pts[k * 5]] = 1;
  }
  const cursorOver = (x0, y0, x1, y1) => {
    if (!cur) return false;
    const P = cur.t.pts;
    for (let k = 0; k < cur.t.n; k++) {
      const x = cur.x + P[k * 5], y = cur.y + P[k * 5 + 1];
      if (x >= x0 && x < x1 && y >= y0 && y < y1) return true;
    }
    return false;
  };

  const taken = new Set(known.map(k => k.box));
  const content = grid.filter(c => taken.has(c) || cellHasContent(img, mask, c, loose ? LOOSE.content : 6));
  const suspects = content.filter(c => !taken.has(c));
  // 사진 끝에서 잘린 칸에 무언가 들어 있음: 읽기는 했어도 잘린 부분 때문에 틀릴 수 있다
  const clippedN = content.filter(c => c.clipped).length;
  if (clippedN) warn.clipped = clippedN;
  // 아는 아이템인데 아이콘 일부가 가려져서 못 알아본 칸 (기타 창이면 기타 아이템만, 소비 창이면 소비 아이템만 비교)
  const pool = tpl.icons.filter(t => String(t.key).startsWith('e:') === (kind === 'etc'));
  const hiddenItems = suspects.filter(c => partialIconIn(img, mask, hide, c, pool, loose ? LOOSE.near : TOL)).length;
  if (hiddenItems) warn.items = hiddenItems;
  // 개수 숫자가 일부 가려진 칸
  // 커서는 읽은 숫자 바로 앞·뒤의 "숫자 하나 들어갈 자리"를 절반 넘게 덮을 때만 문제다
  // (숫자가 조금이라도 보이면 아래 partialDigitIn이 찾는다)
  const dh = tpl.digits[0].h, dw = Math.max(...tpl.digits.map(t => t.w));
  const slotHidden = (x0, y0) => {
    let n = 0;
    for (let y = y0; y < y0 + dh; y++) for (let x = x0; x < x0 + dw; x++) if (hide[y * w + x]) n++;
    return n >= dw * dh * 0.5;
  };
  const cursorOnDigits = c => {
    if (!cur || digitDy == null) return false;
    const r = cellRuns.get(c), y0 = c.y + digitDy;
    if (!r) return slotHidden(c.x + 1, y0);
    return (r.x - c.x >= dw && slotHidden(r.x - dw, y0)) || slotHidden(r.x + r.w, y0);
  };
  // unsure: 주황색 틀에 앞자리가 가려져 확실히 읽지 못한 칸
  const hiddenCounts = content.filter(c => cursorOnDigits(c) || partialDigitIn(img, mask, hide, c, tpl.digits, digitDy, loose ? LOOSE.near : 8)).length + (unsure || 0);
  if (hiddenCounts) warn.counts = hiddenCounts;
  // 메소 숫자 위에 커서
  if (mesoBox && cursorOver(mesoBox.x0, mesoBox.y0, mesoBox.x1, mesoBox.y1)) warn.meso = 'unreadable';
  // 커서 때문에 생긴 문제면 문구에서 커서를 콕 집어 말한다
  if (cur && (warn.items || warn.counts || warn.meso === 'unreadable')) warn.cursor = true;
  return warn;
}

/* ---------- 선택된 탭 ---------- */
// 인벤토리 창 위쪽 탭 줄(첫 칸보다 7~27px 위)에서 붉게 칠해진 탭 = 지금 보고 있는 탭
// 탭은 왼쪽부터 장비·소비·설치·기타·캐시·꾸미기, 첫 칸 왼쪽 6px 앞에서 시작해 33px 간격
// 칸이 5열 모두 보일 때만 믿는다: 첫 열이 잘리거나 가려지면 탭 위치가 한 칸씩 밀리기 때문
const TABS = ['equip', 'use', 'setup', 'etc', 'cash', 'deco'];
function activeTab(img, gb) {
  const { w, h, d } = img;
  const y0 = gb.y0 - 27, y1 = gb.y0 - 7;
  if (y0 < 0 || gb.x1 - gb.x0 < 36 * 4 + CELL - 2) return null; // 5열 = 칸 간격 36px × 4 + 칸 32px
  const red = TABS.map((_, k) => {
    let n = 0;
    const xa = gb.x0 - 6 + 33 * k + 4, xb = xa + 25;
    for (let y = y0; y < y1 && y < h; y++) for (let x = Math.max(0, xa); x < xb && x < w; x++) {
      const i = (y * w + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 150 && r - g > 50 && r - b > 30) n++;
    }
    return n;
  });
  const best = red.indexOf(Math.max(...red));
  const second = Math.max(...red.filter((_, k) => k !== best));
  return red[best] >= 60 && red[best] >= second * 3 ? TABS[best] : null;
}

/* ---------- 메소 ---------- */
// near가 있으면 인벤토리 칸 바로 아래에 있는 동전만, 없으면 가장 아래쪽 동전
// hidden: 사진 끝에서 잘려 안 보이는 곳 (동전이 조금 잘려도 보이는 부분으로 찾는다)
function findCoin(img, coin, buckets, near, hidden = null) {
  const { w } = img;
  let best = null;
  for (const o of candidates(img, buckets, coin, coin)) {
    const x = o % w, y = (o / w) | 0;
    if (near && (x < near.x0 - 30 || x > near.x1 || y < near.y1 - 4 || y > near.y1 + 70)) continue;
    if (score(img, hidden, coin, x, y, 0.95, false) >= 0.95 && (!best || y > best.y)) best = { x, y };
  }
  return best;
}
// 느슨한 비교: 인벤토리 칸 바로 아래에서 가장 잘 맞는 자리
function findCoinLoose(img, coin, near, hidden = null) {
  if (!near) return null;
  let best = null;
  for (let y = Math.max(0, near.y1 - 4); y <= Math.min(img.h - coin.h, near.y1 + 70); y++)
    for (let x = Math.max(0, near.x0 - 30); x <= Math.min(img.w - coin.w, near.x1); x++) {
      const f = fitAt(img, hidden, coin, x, y, best ? best.mean : LOOSE.icon);
      if (f && f.near >= LOOSE.iconNear && f.seen >= coin.n * 0.5 && (!best || f.mean < best.mean)) best = { x, y, mean: f.mean };
    }
  return best && { x: best.x, y: best.y };
}
const GLYPHS = Object.entries(GULIM).map(([ch, rows]) => ({ ch, w: rows[0].length, h: rows.length, rows }));
// right: 사진에서 실제로 보이는 오른쪽 끝. 메소 숫자는 오른쪽 정렬이라(끝자리가 동전에서 157px) 거기까지 안 보이면
//        뒷자리가 잘린 것이므로 읽지 않는다 (36,237이 3,623으로 읽히는 일을 막는다)
const MESO_END = 157;
// darkMax: 세 색이 모두 이보다 어두우면 글자
// tight: 메소 칸 테두리 안쪽(글자가 놓이는 자리)만 본다 (느슨한 비교: 테두리가 글자만큼 어두워질 수 있다)
function readMeso(img, coin, right = img.w, darkMax = 60, tight = false) {
  const { w, h, d } = img;
  if (right <= coin.x + MESO_END) return null;
  const y0 = Math.max(0, tight ? coin.y + 1 : coin.y - 4), y1 = Math.min(h, tight ? coin.y + 14 : coin.y + 18);
  const x0 = coin.x + (tight ? 18 : 16), x1 = Math.min(w, coin.x + (tight ? MESO_END + 2 : 175));
  const dark = (x, y) => { const i = (y * w + x) * 4; return d[i] < darkMax && d[i + 1] < darkMax && d[i + 2] < darkMax; };
  // 검은 픽셀 덩어리(8방향 연결)마다 한 글자 — 쉼표가 숫자에 바짝 붙어 있어도 나눠진다
  const seen = new Set(), comps = [];
  for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) {
    const key = y * w + x;
    if (seen.has(key) || !dark(x, y)) continue;
    const stack = [[x, y]], c = { x0: x, x1: x, y0: y, y1: y };
    seen.add(key);
    while (stack.length) {
      const [cx, cy] = stack.pop();
      c.x0 = Math.min(c.x0, cx); c.x1 = Math.max(c.x1, cx); c.y0 = Math.min(c.y0, cy); c.y1 = Math.max(c.y1, cy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy, k = ny * w + nx;
        if (nx < x0 || nx >= x1 || ny < y0 || ny >= y1 || seen.has(k) || !dark(nx, ny)) continue;
        seen.add(k); stack.push([nx, ny]);
      }
    }
    comps.push(c);
  }
  if (!comps.length) return null;
  comps.sort((a, b) => a.x0 - b.x0);
  let out = '';
  for (const c of comps) {
    const gw = c.x1 - c.x0 + 1, gh = c.y1 - c.y0 + 1;
    const g = GLYPHS.find(g => g.w === gw && g.h === gh && g.rows.every((row, ry) => [...row].every((ch, rx) => (ch === '#') === dark(c.x0 + rx, c.y0 + ry))));
    if (!g) return null;
    if (g.ch !== ',') out += g.ch;
  }
  return out ? parseInt(out, 10) : null;
}

/* ---------- 전체 분석 ---------- */
// return { kind:'use'|'etc'|'quick'|'unknown', inventory, meso, known:[{icon,count,box}], quick, warn }
// 아이콘 key가 'e:'로 시작하면 기타 아이템, 그 밖은 소비 아이템
// withWarn=false면 가려진 곳 검사는 건너뛰고, 나중에 addWarnings(result, tpl)로 할 수 있다
// loose: 확대된 캡처를 원래 크기로 되돌린 사진 → 느슨하게 비교한다 (인벤토리 창만 읽는다)
export function analyze(img, tpl, withWarn = true, loose = false) {
  const T = {}, now = () => performance.now(); let t = now();
  const lap = k => { const n = now(); T[k] = Math.round(n - t); t = n; };
  const W0 = img.w, H0 = img.h;
  let grid = findGrid(img, loose ? LOOSE.grid : 4, loose), clip = null, unsure = 0;
  // 사진 끝에서 잘린 칸이 있으면: 둘레에 여백을 붙여 잘린 칸도 사진 안에 들어오게 하고, 여백은 "안 보이는 곳"으로 친다.
  // 아래 분석은 여백을 붙인 사진으로 하고, 돌려주는 위치만 원래 사진 기준으로 되돌린다.
  if (grid && grid.pad) {
    const { l, t: top } = grid.pad, padded = padImage(img, grid.pad);
    const moved = grid.map(c => ({ ...c, x: c.x + l, y: c.y + top }));
    moved.covered = grid.covered; moved.cols = grid.cols; moved.rows = grid.rows;
    grid = moved; img = padded.img; clip = { ring: padded.ring, dx: l, dy: top };
  }
  lap('grid');
  const buckets = loose ? null : colorBuckets(img, tpl.colors); lap('buckets');
  const { runs, mask } = loose ? cellDigits(img, grid || [], tpl.digits) : findDigits(img, tpl.digits, buckets); lap('digits');
  // 주황색 틀이 둘린 칸: 틀 자리는 비교에서 빼고, 틀 때문에 놓친 개수 숫자를 다시 찾는다
  // 사진 끝에서 잘린 칸도 같은 방식: 잘려 나간 자리를 빼고 숫자를 다시 찾는다
  if (grid && grid.some(c => c.framed || c.clipped)) {
    const ring = clip ? clip.ring : new Uint8Array(img.w * img.h), widest = rs => Math.max(0, ...rs.map(r => r.w)); unsure = 0;
    for (const c of grid) if (c.framed || c.clipped) {
      if (c.framed) maskFrame(img, ring, c);
      // 틀을 빼고 읽은 숫자가 더 길 때만(= 앞자리가 틀에 덮였던 것) 바꾼다
      const old = runs.filter(r => r.x >= c.x - 2 && r.x <= c.x + 26 && r.y >= c.y + 10 && r.y <= c.y + 24);
      const again = loose
        ? { runs: digitRuns(digitsIn(img, tpl.digits, c.x - 2, c.x + 26, c.y + 10, c.y + 24, LOOSE.digit, LOOSE.digitNear, ring), mask, img.w), unsure: false }
        : framedDigits(img, ring, mask, c, tpl.digits);
      if (widest(again.runs) > widest(old)) { for (const r of old) runs.splice(runs.indexOf(r), 1); runs.push(...again.runs); if (again.unsure) unsure++; }
    }
    for (let p = 0; p < ring.length; p++) if (ring[p]) mask[p] = 1;
  }
  lap('frames');
  const isInventory = !!(grid && grid.length >= 4);
  let gb = null;
  if (isInventory) gb = {
    x0: Math.min(...grid.map(c => c.x)), y0: Math.min(...grid.map(c => c.y)),
    x1: Math.max(...grid.map(c => c.x + CELL)), y1: Math.max(...grid.map(c => c.y + CELL))
  };
  const coin = loose ? findCoinLoose(img, tpl.coin, gb, clip && clip.ring) : findCoin(img, tpl.coin, buckets, gb, clip && clip.ring); lap('coin');
  // 칸이 없는 사진(퀵슬롯)에는 소비 아이템만 놓인다 → 기타 아이템은 찾지 않는다 (엉뚱한 곳이 기타 아이템으로 잡히지 않도록)
  const icons = loose ? (isInventory ? cellIcons(img, mask, grid, tpl.icons) : [])
    : findIcons(img, mask, isInventory ? tpl.icons : tpl.icons.filter(t => !String(t.key).startsWith('e:')), !isInventory, buckets);
  lap('icons');
  const meso = coin ? readMeso(img, coin, clip ? clip.dx + W0 : img.w, loose ? LOOSE.dark : 60, loose) : null;

  const usedRuns = new Set(), dys = {}, cellRuns = new Map();
  const runFor = (box, cell) => {
    let best = null, bd = 1e9;
    runs.forEach((r, i) => {
      if (usedRuns.has(i)) return;
      let okPos;
      if (cell) okPos = r.x >= cell.x - 2 && r.x <= cell.x + 10 && r.y >= cell.y + 10 && r.y <= cell.y + 24;
      else okPos = r.x >= box.x - 8 && r.x <= box.x + 8 && r.y >= box.y + 6 && r.y <= box.y + box.h;
      if (!okPos) return;
      const dist = Math.abs(r.x - box.x) + Math.abs(r.y + r.h - (box.y + box.h));
      if (dist < bd) { bd = dist; best = i; }
    });
    if (best == null) return null;
    usedRuns.add(best);
    if (cell) { const dy = runs[best].y - cell.y; dys[dy] = (dys[dy] || 0) + 1; cellRuns.set(cell, runs[best]); }
    return runs[best].value;
  };
  const cellOf = b => grid && grid.find(c => b.x + b.w / 2 >= c.x && b.x + b.w / 2 < c.x + CELL && b.y + b.h / 2 >= c.y && b.y + b.h / 2 < c.y + CELL);

  // 인벤토리 사진이면 칸 안에 있는 아이콘만 인벤토리 아이템으로 센다
  const inCells = isInventory ? icons.filter(f => cellOf(f)) : icons;
  const known = inCells.map(f => {
    const cell = cellOf(f);
    const n = runFor(f, cell);
    return { icon: f.icon, count: n == null ? 1 : n, box: cell || f };
  });

  // 화면 전체 캡처처럼 인벤토리 밖에 퀵슬롯이 함께 찍힌 경우: 퀵슬롯 아이콘은 따로 모은다
  let quick = [];
  if (isInventory) {
    const gx0 = gb.x0 - 4, gy0 = gb.y0 - 4, gx1 = gb.x1 + 4, gy1 = gb.y1 + 60; // 아래 메소 칸까지
    const inside = b => b.x + b.w / 2 >= gx0 && b.x + b.w / 2 <= gx1 && b.y + b.h / 2 >= gy0 && b.y + b.h / 2 <= gy1;
    if ((gx1 - gx0) * (gy1 - gy0) < img.w * img.h * 0.6) {
      const useIcons = tpl.icons.filter(t => !String(t.key).startsWith('e:'));
      quick = loose
        ? findQuickLoose(img, useIcons, tpl.digits, inside).map(f => ({ icon: f.icon, count: f.count, box: { x: f.x, y: f.y, w: f.w, h: f.h } }))
        : findIcons(img, mask, useIcons, true, buckets)
          .filter(f => !inside(f))
          .map(f => { const n = runFor(f, null); return { icon: f.icon, count: n == null ? 1 : n, box: f }; });
    }
  }

  const nEtc = known.filter(k => String(k.icon).startsWith('e:')).length;
  const nUse = known.length - nEtc;
  let kind;
  // 인벤토리 창은 들어 있는 아이템으로 소비/기타를 정한다. 아는 아이템이 하나도 없을 때만 위쪽의 선택된 탭(붉은색)을 본다
  // → 텅 빈 소비·기타 창도 구분하고, 장비 탭처럼 다른 탭이 찍힌 사진은 '모름'(tab에 어느 탭인지 남긴다)
  const tab = isInventory ? activeTab(img, gb) : null;
  const byTab = tab === 'use' || tab === 'etc' ? tab : null;
  if (isInventory) kind = nEtc > nUse ? 'etc' : nUse > nEtc ? 'use' : nUse ? (byTab || 'use') : (byTab || 'unknown');
  else kind = nUse ? 'quick' : 'unknown';
  lap('quick');

  const dyKeys = Object.keys(dys);
  const digitDy = dyKeys.length ? +dyKeys.sort((a, b) => dys[b] - dys[a])[0] : null;
  // 여백을 붙여 분석했으면 위치를 원래 사진 기준으로 되돌려서 돌려준다 (ctx는 여백을 붙인 사진 기준 그대로)
  const back = b => clip ? { ...b, x: b.x - clip.dx, y: b.y - clip.dy } : b;
  const out = list => clip ? list.map(k => ({ ...k, box: back(k.box) })) : list;
  const result = { kind, tab, inventory: isInventory, meso, known: out(known), quick: out(quick), coin: coin && back(coin), grid: isInventory ? (clip ? grid.map(back) : grid) : null, warn: {}, w: W0, h: H0, timings: T };
  if (loose) result.loose = true;
  // 가려진 곳 검사에 필요한 것들 (화면 쪽으로는 보내지 않는다)
  Object.defineProperty(result, 'ctx', { value: { img, mask, grid: isInventory ? grid : null, known, coin, meso, kind, digitDy, cellRuns, unsure, loose }, enumerable: false });
  if (withWarn) addWarnings(result, tpl);
  return result;
}
function addWarnings(result, tpl) {
  const t0 = performance.now();
  result.warn = findWarnings(result.ctx, tpl);
  result.timings.warn = Math.round(performance.now() - t0);
  return result;
}

/* ---------- 확대된 캡처 ---------- */
// 윈도우 배율이나 게임 창 크기 조절 때문에 게임 화면이 늘어난 채 찍힌 사진은 칸 간격(가로 36, 세로 34px)이 그만큼 커져 있고,
// 늘리면서 픽셀 사이를 메워 색이 번져 있다. → 배율과 위치를 소수점까지 구한 뒤, "원본을 어떤 방식(커널)으로 늘리면 이 사진이 되는가"를
// 최소제곱으로 거꾸로 풀어 원본 크기 사진을 되찾는다. 늘리는 방식은 후보마다 풀어 보고, 되찾은 칸 테두리·바탕이 게임 색과 가장 가까운 것을 고른다.
// 색이 완전히 돌아오지는 않을 수 있으므로 그 사진은 느슨하게(LOOSE) 비교한다.
const PITCH_X = 36, PITCH_Y = 34;    // 칸 간격 (칸 32px + 칸 사이 4px / 2px)
const CELL_GAP = [0xF5, 0xF6, 0xF7]; // 칸 사이의 창 바탕
const UPSCALE_ERR = 12;              // 칸 모양에 맞춘 뒤 남은 평균 색 차이가 이보다 크면 칸이 아닌 것으로 본다

// 칸 바탕색 띠가 시작되는 자리가 몇 번 나오는지 (H: 열마다, V: 줄마다)
function bgEdges(img) {
  const { w, h, d } = img, M = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) M[p] = same(d, p * 4, CELL_BG[0], CELL_BG[1], CELL_BG[2], 6) ? 1 : 0;
  const H = new Int32Array(w), V = new Int32Array(h);
  for (let y = 0; y < h; y++) for (let x = 2, p = y * w + 2; x < w - 2; x++, p++) if (M[p] && M[p + 1] && M[p + 2] && !M[p - 1] && !M[p - 2]) H[x]++;
  for (let y = 2; y < h - 2; y++) for (let x = 0, p = y * w; x < w; x++, p++) if (M[p] && M[p + w] && M[p + 2 * w] && !M[p - w] && !M[p - 2 * w]) V[y]++;
  return { H, V };
}
// 많이 나오는 자리(봉우리)들. 바로 붙어 있는 것은 하나로 친다
function edgePeaks(A) {
  let mx = 0;
  for (const v of A) if (v > mx) mx = v;
  if (mx < 8) return [];
  const out = [];
  for (let i = 0; i < A.length; i++) {
    if (A[i] < mx * 0.3) continue;
    const last = out[out.length - 1];
    if (last && i - last.i <= 3) { if (A[i] > last.v) { last.i = i; last.v = A[i]; } }
    else out.push({ i, v: A[i] });
  }
  return out.map(p => p.i);
}
// 봉우리 사이 간격 가운데 가장 흔한 것 = 사진에서의 칸 간격 (원래 간격의 0.97~4.2배만 본다)
function edgePitch(pk, native) {
  const gaps = [];
  for (let a = 0; a < pk.length; a++) for (let b = a + 1; b < pk.length; b++) {
    const g = pk[b] - pk[a];
    if (g >= native * 0.97 && g <= native * 4.2) gaps.push(g);
  }
  let best = 0, bn = 0;
  for (const g of gaps) {
    const n = gaps.filter(x => Math.abs(x - g) <= 2).length;
    if (n > bn || (n === bn && g < best)) { bn = n; best = g; }
  }
  if (!bn) return 0;
  const near = gaps.filter(x => Math.abs(x - best) <= 2);
  return near.reduce((a, x) => a + x, 0) / near.length;
}
// 봉우리 가운데 다른 봉우리와 칸 간격의 정수배만큼 떨어진 것 (= 칸 테두리 바로 안쪽)
const onLattice = (pk, g) => pk.filter(p => pk.some(q => {
  const r = Math.abs(q - p) / g;
  return q !== p && r > 0.5 && Math.abs(r - Math.round(r)) < 0.08;
}));
// 한 방향의 색 단면에 "테두리 1px + 바탕 31px + 칸 사이" 모양을 대 본 평균 색 차이 (점마다 cap에서 자른다).
// 원래 좌표 u(어느 칸 테두리 픽셀의 가운데 = 0)는 사진 좌표 a + s·u. 원래 픽셀 사이는 직선으로 이어진다고 본다.
function axisError(prof, xs, pitch, s, a, cap = 255) {
  const at = (n, c) => { const m = ((n % pitch) + pitch) % pitch; return m === 0 ? CELL_BORDER[c] : m < CELL ? CELL_BG[c] : CELL_GAP[c]; };
  let e = 0;
  for (const x of xs) {
    const u = (x - a) / s, k = Math.floor(u), f = u - k;
    for (let c = 0; c < 3; c++) e += Math.min(cap, Math.abs(prof[x * 3 + c] - (at(k, c) * (1 - f) + at(k + 1, c) * f)));
  }
  return e / (xs.length * 3);
}
// 배율 s와 위치 a를 소수점까지 맞춘다. xs: 맞춰 볼 사진 좌표들 (칸 테두리 근처만: 아이콘·숫자가 덜 덮는 곳)
function fitAxis(prof, xs, pitch, s0, a0) {
  const err = (s, a) => axisError(prof, xs, pitch, s, a);
  let best = { s: s0, a: a0, e: Infinity };
  const search = (s1, ds, ns, a1, da, na) => {
    for (let i = -ns; i <= ns; i++) for (let j = -na; j <= na; j++) {
      const s = s1 * (1 + i * ds), a = a1 + j * da, e = err(s, a);
      if (e < best.e) best = { s, a, e };
    }
  };
  search(s0, 0.002, 10, a0, 0.1, 20);        // 배율 ±2%, 위치 ±2px
  search(best.s, 0.0002, 10, best.a, 0.01, 10); // 더 촘촘하게
  return best;
}
const medianOf = v => { v.sort(); return v[v.length >> 1]; };
// 확대된 캡처(또는 칸 간격은 원래대로인데 색이 틀어진 사진)면 { sx, ax, sy, ay, box }
// 사진 좌표 = a + s·(원래 좌표). box: 원래 크기 사진으로 옮길 범위(원래 좌표, 인벤토리 창과 메소 칸)
function findUpscale(img) {
  const { w, h, d } = img, { H, V } = bgEdges(img);
  const px = edgePeaks(H), py = edgePeaks(V);
  const gx = edgePitch(px, PITCH_X), gy = edgePitch(py, PITCH_Y);
  if (!gx && !gy) return null;
  let sx0 = gx / PITCH_X || gy / PITCH_Y, sy0 = gy / PITCH_Y || sx0;
  // 칸 줄이 하나 걸러 잡히면(칸 사이가 좁은 세로 방향에서 생긴다) 간격이 2·3배로 나온다 → 작은 쪽 배율에 맞춘다
  for (const m of [2, 3]) {
    if (Math.abs(sy0 / sx0 / m - 1) < 0.05) sy0 /= m;
    if (Math.abs(sx0 / sy0 / m - 1) < 0.05) sx0 /= m;
  }
  if (Math.abs(sx0 / sy0 - 1) > 0.05) return null; // 가로·세로 배율이 크게 다르면 인벤토리 칸이 아니다
  const lx = onLattice(px, sx0 * PITCH_X), ly = onLattice(py, sy0 * PITCH_Y);
  if (!lx.length || !ly.length) return null;
  const x0 = lx[0], xN = lx[lx.length - 1], y0 = ly[0], yN = ly[ly.length - 1];
  // 가로 단면: 칸 위쪽(개수 숫자보다 위) 줄들의 열마다 중앙값 / 세로 단면: 칸 안쪽 열들의 줄마다 중앙값
  const rows = [], cols = [];
  for (const y of ly) for (let k = Math.round(sy0); k < 19 * sy0; k++) if (y + k < h) rows.push(y + k);
  for (const x of lx) for (let k = Math.round(sx0); k < 30 * sx0; k++) if (x + k < w) cols.push(x + k);
  const xa = Math.max(0, Math.floor(x0 - 6 * sx0)), xb = Math.min(w - 1, Math.floor(xN + (CELL + 2) * sx0));
  const ya = Math.max(0, Math.floor(y0 - 4 * sy0)), yb = Math.min(h - 1, Math.floor(yN + (CELL + 0.5) * sy0));
  const profX = new Float32Array(w * 3), profY = new Float32Array(h * 3);
  const vx = new Uint8Array(rows.length), vy = new Uint8Array(cols.length);
  for (let x = xa; x <= xb; x++) for (let c = 0; c < 3; c++) { rows.forEach((y, i) => { vx[i] = d[(y * w + x) * 4 + c]; }); profX[x * 3 + c] = medianOf(vx); }
  for (let y = ya; y <= yb; y++) for (let c = 0; c < 3; c++) { cols.forEach((x, i) => { vy[i] = d[(y * w + x) * 4 + c]; }); profY[y * 3 + c] = medianOf(vy); }
  // 테두리 위치 어림: 칸 간격 한 주기를 0.25px씩 훑어 단면 전체가 가장 잘 맞는 곳 (흐린 사진은 봉우리가 테두리 대신
  // 아이콘이 끝나는 자리에 잡히기도 해서 봉우리 위치는 믿지 않는다). 첫 봉우리 근처에서 찾는다
  const phase = (prof, lo, hi, pitch, s, v0) => {
    const all = [];
    for (let v = lo; v <= hi; v++) all.push(v);
    let best = v0, be = Infinity;
    for (let a = v0 - pitch * s / 2; a < v0 + pitch * s / 2; a += 0.25) {
      const e = axisError(prof, all, pitch, s, a, 40);
      if (e < be) { be = e; best = a; }
    }
    return best;
  };
  const ax0 = phase(profX, xa, xb, PITCH_X, sx0, x0 - sx0 / 2 - 0.5), ay0 = phase(profY, ya, yb, PITCH_Y, sy0, y0 - sy0 / 2 - 0.5);
  // 테두리 근처만 맞춰 본다
  const nearBorder = (v, a, s, pitch, lo, hi) => { let m = ((v - a) / s) % pitch; if (m < 0) m += pitch; if (m >= pitch / 2) m -= pitch; return m >= lo && m <= hi; };
  const xs = [], ys = [];
  for (let x = xa; x <= xb; x++) if (nearBorder(x, ax0, sx0, PITCH_X, -4, 4)) xs.push(x);
  for (let y = ya; y <= yb; y++) if (nearBorder(y, ay0, sy0, PITCH_Y, -2, 4)) ys.push(y);
  if (xs.length < 10 || ys.length < 10) return null;
  const fx = fitAxis(profX, xs, PITCH_X, sx0, ax0), fy = fitAxis(profY, ys, PITCH_Y, sy0, ay0);
  if (fx.e > UPSCALE_ERR || fy.e > UPSCALE_ERR) return null;
  // 칸 줄이 하나 걸러 잡혔을 수 있어서(첫 줄·마지막 줄이 빠질 수 있다) 칸 두 줄만큼 더 넉넉하게
  const box = {
    i0: -16 - 2 * PITCH_X, i1: Math.ceil((xN - fx.a) / fx.s) + CELL + 40 + 2 * PITCH_X,
    j0: -60 - 2 * PITCH_Y, j1: Math.ceil((yN - fy.a) / fy.s) + CELL + 60 + 2 * PITCH_Y
  };
  return { sx: fx.s, ax: fx.a, sy: fy.s, ay: fy.a, err: Math.max(fx.e, fy.e), box };
}
// 늘리는 방식(커널) 후보: k(t) = 원래 픽셀에서 t만큼 떨어진 곳에 주는 무게, R = 무게가 닿는 거리
const sincPi = x => x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
const cubicK = (t, a) => { t = Math.abs(t); return t < 1 ? (a + 2) * t ** 3 - (a + 3) * t ** 2 + 1 : t < 2 ? a * t ** 3 - 5 * a * t ** 2 + 8 * a * t - 4 * a : 0; };
const KERNELS = [
  { name: 'nearest', R: 0.5, k: t => (Math.abs(t) < 0.4 ? 1 : 0) }, // 경계 근처 사진 픽셀은 어느 원래 픽셀인지 애매해서 쓰지 않는다
  { name: 'linear', R: 1, k: t => Math.max(0, 1 - Math.abs(t)) },
  { name: 'cubic', R: 2, k: t => cubicK(t, -0.5) },
  { name: 'cubic75', R: 2, k: t => cubicK(t, -0.75) },
  { name: 'lanczos2', R: 2, k: t => (Math.abs(t) < 2 ? sincPi(t) * sincPi(t / 2) : 0) },
  { name: 'lanczos3', R: 3, k: t => (Math.abs(t) < 3 ? sincPi(t) * sincPi(t / 3) : 0) }
];
// 한 방향의 "늘리기" 행렬: 사진 좌표 X(Xa..Xb)마다 원래 픽셀 j(j0..j1)에 주는 무게 [[j - j0, 무게], ...]
function stretchRows(Xa, Xb, j0, j1, a, s, K) {
  const rows = [];
  for (let X = Xa; X <= Xb; X++) {
    const u = (X - a) / s, r = [];
    let sum = 0, out = false;
    for (let j = Math.ceil(u - K.R); j <= Math.floor(u + K.R); j++) {
      const wt = K.k(u - j);
      if (!wt) continue;
      sum += wt;
      if (j >= j0 && j <= j1) r.push([j - j0, wt]); else out = true;
    }
    for (const e of r) e[1] /= sum;
    rows.push(out ? [] : r); // 범위 밖 원래 픽셀에도 닿는 사진 픽셀은 쓰지 않는다
  }
  return rows;
}
// AᵀA + λ (띠 행렬, 반 폭 b)를 촐레스키 분해한다. L[i*(b+1)+k] = (i, i-k) 원소
function bandFactor(A, n, b) {
  const L = new Float64Array(n * (b + 1));
  for (const r of A) for (const [i, wi] of r) for (const [j, wj] of r) if (j <= i && i - j <= b) L[i * (b + 1) + i - j] += wi * wj;
  let tr = 0;
  for (let i = 0; i < n; i++) tr += L[i * (b + 1)];
  const lam = 1e-4 * tr / n; // 사진에 거의 안 찍힌 가장자리 픽셀 때문에 풀리지 않는 일을 막는다
  for (let i = 0; i < n; i++) L[i * (b + 1)] += lam;
  for (let i = 0; i < n; i++) for (let k = Math.min(b, i); k >= 0; k--) {
    const j = i - k;
    let v = L[i * (b + 1) + k];
    for (let m = 1; m <= b - k && j - m >= 0; m++) v -= L[i * (b + 1) + k + m] * L[j * (b + 1) + m];
    L[i * (b + 1) + k] = k ? v / L[j * (b + 1)] : Math.sqrt(Math.max(v, 1e-12));
  }
  return L;
}
function bandSolve(L, n, b, x) { // L·Lᵀ·y = x 를 풀어 x 자리에 y를 넣는다
  for (let i = 0; i < n; i++) { let v = x[i]; for (let k = 1; k <= b && k <= i; k++) v -= L[i * (b + 1) + k] * x[i - k]; x[i] = v / L[i * (b + 1)]; }
  for (let i = n - 1; i >= 0; i--) { let v = x[i]; for (let k = 1; k <= b && i + k < n; k++) v -= L[(i + k) * (b + 1) + k] * x[i + k]; x[i] = v / L[i * (b + 1)]; }
}
// 커널 K로 늘렸다고 보고 원래 좌표 범위 box의 원본을 되찾는다. 가로·세로를 따로 푼다: 사진 ≈ Ay·N·Axᵀ
function unstretch(img, f, box, K) {
  const { w, h, d } = img, P = Math.ceil(K.R) + 2; // 바깥 여유 (가장자리는 덜 정확해서 버린다)
  const ni0 = box.i0 - P, ni1 = box.i1 + P, nj0 = box.j0 - P, nj1 = box.j1 + P;
  // 무게가 모두 범위 안 원래 픽셀에 닿는 사진 픽셀만 쓴다
  const Xa = Math.max(0, Math.ceil(f.ax + f.sx * (ni0 + K.R))), Xb = Math.min(w - 1, Math.floor(f.ax + f.sx * (ni1 - K.R)));
  const Ya = Math.max(0, Math.ceil(f.ay + f.sy * (nj0 + K.R))), Yb = Math.min(h - 1, Math.floor(f.ay + f.sy * (nj1 - K.R)));
  if (Xb - Xa < 8 || Yb - Ya < 8) return null;
  const Ax = stretchRows(Xa, Xb, ni0, ni1, f.ax, f.sx, K), Ay = stretchRows(Ya, Yb, nj0, nj1, f.ay, f.sy, K);
  const nx = ni1 - ni0 + 1, ny = nj1 - nj0 + 1, mx = Xb - Xa + 1, my = Yb - Ya + 1, b = Math.ceil(2 * K.R) + 1;
  const Lx = bandFactor(Ax, nx, b), Ly = bandFactor(Ay, ny, b);
  const N = new Float32Array(nx * ny * 3), T = new Float64Array(my * nx), row = new Float64Array(nx), col = new Float64Array(ny);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < my; y++) { // 줄마다: (AxᵀAx)⁻¹ Axᵀ · 사진 줄
      row.fill(0);
      const base = ((Ya + y) * w + Xa) * 4 + c;
      for (let x = 0; x < mx; x++) { const v = d[base + x * 4]; for (const [j, wt] of Ax[x]) row[j] += v * wt; }
      bandSolve(Lx, nx, b, row);
      T.set(row, y * nx);
    }
    for (let i = 0; i < nx; i++) { // 열마다: (AyᵀAy)⁻¹ Ayᵀ
      col.fill(0);
      for (let y = 0; y < my; y++) { const v = T[y * nx + i]; for (const [j, wt] of Ay[y]) col[j] += v * wt; }
      bandSolve(Ly, ny, b, col);
      for (let j = 0; j < ny; j++) N[(j * nx + i) * 3 + c] = col[j];
    }
  }
  const W = box.i1 - box.i0 + 1, H = box.j1 - box.j0 + 1, out = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const s = ((j + P) * nx + i + P) * 3, o = (j * W + i) * 4;
    out[o] = N[s]; out[o + 1] = N[s + 1]; out[o + 2] = N[s + 2]; out[o + 3] = 255;
  }
  return { w: W, h: H, d: out };
}
// 되찾은 사진(원래 좌표 box 범위)에서 region 안 칸 테두리 근처가 게임 색(테두리·바탕·칸 사이)과 얼마나 다른지.
// 아이콘·숫자가 덮은 곳은 차이가 크게 나므로 40에서 자른다
function borderError(px, box, region) {
  const { w, d } = px;
  let sum = 0, n = 0;
  for (let j = region.j0; j <= region.j1; j++) for (let i = region.i0; i <= region.i1; i++) {
    const mx = ((i % PITCH_X) + PITCH_X) % PITCH_X, my = ((j % PITCH_Y) + PITCH_Y) % PITCH_Y;
    if (!(mx <= 3 || mx >= CELL || my <= 3 || my >= CELL)) continue; // 테두리 근처만
    const want = mx >= CELL || my >= CELL ? CELL_GAP : mx === 0 || my === 0 ? CELL_BORDER : CELL_BG;
    const p = ((j - box.j0) * w + i - box.i0) * 4;
    sum += Math.min(40, Math.max(Math.abs(d[p] - want[0]), Math.abs(d[p + 1] - want[1]), Math.abs(d[p + 2] - want[2])));
    n++;
  }
  return n ? sum / n : Infinity;
}
// 원래 좌표로 옮길 범위: findUpscale이 정한 범위 가운데 사진 안에 들어오는 곳
const nativeBox = (img, f) => ({
  i0: Math.max(f.box.i0, Math.ceil(-f.ax / f.sx)), i1: Math.min(f.box.i1, Math.floor((img.w - 1 - f.ax) / f.sx)),
  j0: Math.max(f.box.j0, Math.ceil(-f.ay / f.sy)), j1: Math.min(f.box.j1, Math.floor((img.h - 1 - f.ay) / f.sy))
});
// 확대된 캡처를 원본 크기로 되돌린다. 후보: 커널마다 거꾸로 풀기 + 바이큐빅으로 뽑기(늘린 뒤 선명하게 만드는 처리가 더해진 사진은 이쪽이 낫다)
// 칸 세 줄 남짓(probe)만 후보마다 되돌려 보고, 칸 테두리 근처가 게임 색과 가장 가까운 후보로 전체를 되돌린다
function restore(img, f) {
  const box = nativeBox(img, f);
  if (box.i1 - box.i0 < CELL || box.j1 - box.j0 < CELL) return null;
  const probe = { i0: Math.max(box.i0, 0), i1: Math.min(box.i1, 5 * PITCH_X), j0: Math.max(box.j0, 0), j1: Math.min(box.j1, 3 * PITCH_Y) };
  const sampled = resampleNative(img, f);
  let best = sampled && { K: null, err: borderError(sampled, box, probe) };
  for (const K of KERNELS) {
    const r = unstretch(img, f, probe, K);
    const err = r ? borderError(r, probe, probe) : Infinity;
    if (!best || err < best.err) best = { K, err };
  }
  if (!best) return null;
  const out = best.K ? unstretch(img, f, box, best.K) : sampled;
  return out && { w: out.w, h: out.h, d: out.d, kernel: best.K ? best.K.name : 'sample', K: best.K };
}
// 원래 픽셀 (i, j)의 가운데 = 사진 좌표 (ax + sx·i, ay + sy·j). 그 자리 색을 바이큐빅(Catmull-Rom)으로 뽑는다
// (배율이 1에 가까울 때 쓴다: 그때는 거꾸로 풀 필요가 없고, 늘리는 방식이 상자(nearest)면 빠지는 픽셀이 생길 수 있다)
function resampleNative(img, f) {
  const { w, h, d } = img, { i0, i1, j0, j1 } = nativeBox(img, f);
  const W = i1 - i0 + 1, H = j1 - j0 + 1;
  if (W < CELL || H < CELL) return null;
  const taps = (u, n) => {
    const k = Math.floor(u), t = u - k, t2 = t * t, t3 = t2 * t;
    const wt = [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2];
    return wt.map((v, m) => [Math.min(n - 1, Math.max(0, k - 1 + m)), v]);
  };
  const tx = [];
  for (let i = 0; i < W; i++) tx.push(taps(f.ax + f.sx * (i0 + i), w));
  const out = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) {
    const ty = taps(f.ay + f.sy * (j0 + j), h);
    for (let i = 0; i < W; i++) {
      let r = 0, g = 0, b = 0;
      for (const [yy, wy] of ty) for (const [xx, wx] of tx[i]) {
        const p = (yy * w + xx) * 4, k = wx * wy;
        r += d[p] * k; g += d[p + 1] * k; b += d[p + 2] * k;
      }
      const o = (j * W + i) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return { w: W, h: H, d: out };
}
// 원본 크기로 읽지 못한 사진: 확대된 캡처면 원래 크기로 되돌려서 느슨하게 읽는다
// 칸 간격이 원래와 같은 사진(배율 ≈ 1: JPG처럼 색만 틀어진 사진, 앞서 되돌려 저장해 둔 사진)도 같은 방법으로 읽는다
// (배율 1이면 되돌린 사진은 원래 사진과 거의 같고, 인벤토리 창 부분만 남는다)
function analyzeScaled(px, tpl) {
  const f = findUpscale(px);
  if (!f) return null;
  const s = (f.sx + f.sy) / 2;
  if (s < 0.97) return null; // 줄어든 사진은 정보가 사라져서 되돌릴 수 없다
  let img = s >= 1.03 ? restore(px, f) : resampleNative(px, f);
  if (!img) return null;
  let result = null;
  // 화면 전체 캡처라면 인벤토리 창 밖에 퀵슬롯이 있을 수 있다 → 퀵슬롯 둘레까지 붙인 사진으로 읽어 본다
  const wide = withQuick(px, f, img, tpl);
  if (wide) {
    const r = analyze(wide, tpl, false, true);
    if (r.inventory && r.quick.length) { result = r; img = wide; }
  }
  result ||= analyze(img, tpl, false, true);
  if (!result.inventory) return null;
  if (s >= 1.03) { result.scale = Math.round(s * 1000) / 1000; result.kernel = img.kernel; }
  return { px: img, result };
}
// 사진 전체를 원래 크기로 값싸게 줄인다 (이웃 4점을 섞어 뽑기). 퀵슬롯 물약이 어디쯤 있는지 볼 때만 쓴다
function sampleNativeFast(img, f) {
  const { w, h, d } = img, { i0, i1, j0, j1 } = nativeBox(img, { ...f, box: { i0: -1e7, i1: 1e7, j0: -1e7, j1: 1e7 } });
  const W = i1 - i0 + 1, H = j1 - j0 + 1;
  if (W < CELL || H < CELL) return null;
  const XA = new Int32Array(W), XB = new Int32Array(W), FX = new Float32Array(W);
  for (let i = 0; i < W; i++) { const u = Math.min(w - 1, Math.max(0, f.ax + f.sx * (i0 + i))), k = Math.floor(u); XA[i] = k * 4; XB[i] = Math.min(w - 1, k + 1) * 4; FX[i] = u - k; }
  const out = new Uint8ClampedArray(W * H * 4);
  for (let j = 0, o = 0; j < H; j++) {
    const v = Math.min(h - 1, Math.max(0, f.ay + f.sy * (j0 + j))), k = Math.floor(v), fy = v - k, r0 = k * w * 4, r1 = Math.min(h - 1, k + 1) * w * 4;
    for (let i = 0; i < W; i++, o += 4) {
      const a = XA[i], b = XB[i], fx = FX[i], g00 = (1 - fx) * (1 - fy), g10 = fx * (1 - fy), g01 = (1 - fx) * fy, g11 = fx * fy;
      out[o] = d[r0 + a] * g00 + d[r0 + b] * g10 + d[r1 + a] * g01 + d[r1 + b] * g11;
      out[o + 1] = d[r0 + a + 1] * g00 + d[r0 + b + 1] * g10 + d[r1 + a + 1] * g01 + d[r1 + b + 1] * g11;
      out[o + 2] = d[r0 + a + 2] * g00 + d[r0 + b + 2] * g10 + d[r1 + a + 2] * g01 + d[r1 + b + 2] * g11;
      out[o + 3] = 255;
    }
  }
  return { w: W, h: H, d: out };
}
// 퀵슬롯 물약 자리를 원래 픽셀의 몇 분의 일까지 다시 맞춘다. 배율과 위치(f)는 인벤토리 칸으로 잰 것이라
// 인벤토리에서 멀어질수록 조금씩 어긋나는데(화면 끝에서 원래 픽셀의 1/3쯤), 그대로 되돌리면 한 픽셀 굵기인 개수 숫자가 뭉개진다.
// 아이콘 윗부분(숫자가 덮지 않는 곳)의 점들을 사진에서 바로 뽑아(이웃 4점 섞기) 템플릿과 가장 가까워지는 어긋남 (di, dj)를 찾는다
function alignSpot(img, f, t, i, j) {
  const { w, h, d } = img, top = quickTop(t), Q = top.pts, m = top.n;
  const err = (di, dj) => {
    let sum = 0;
    for (let k = 0; k < m; k++) {
      const u = f.ax + f.sx * (i + Q[k * 5] + di), v = f.ay + f.sy * (j + Q[k * 5 + 1] + dj);
      if (u < 0 || v < 0 || u > w - 1 || v > h - 1) { sum += 255; continue; }
      const x = Math.min(w - 2, Math.floor(u)), y = Math.min(h - 2, Math.floor(v)), fx = u - x, fy = v - y, p = (y * w + x) * 4, r = p + w * 4;
      let e = 0;
      for (let c = 0; c < 3; c++) {
        const val = (d[p + c] * (1 - fx) + d[p + 4 + c] * fx) * (1 - fy) + (d[r + c] * (1 - fx) + d[r + 4 + c] * fx) * fy;
        e = Math.max(e, Math.abs(val - Q[k * 5 + 2 + c]));
      }
      sum += e;
    }
    return sum / m;
  };
  let best = { di: 0, dj: 0, e: err(0, 0) };
  for (const step of [0.5, 0.25, 0.125]) { // 점점 촘촘하게: 지금 가장 좋은 자리의 둘레 8곳
    for (let again = true; again;) {
      again = false;
      for (const [a, b] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const di = best.di + a * step, dj = best.dj + b * step;
        if (Math.abs(di) > 1.5 || Math.abs(dj) > 1.5) continue;
        const e = err(di, dj);
        if (e < best.e - 1e-6) { best = { di, dj, e }; again = true; }
      }
    }
  }
  return best;
}
// 인벤토리 창 밖(퀵슬롯)까지 담은 "되돌린 사진"을 만든다.
//  1) 사진 전체를 값싸게 원래 크기로 줄여 퀵슬롯 물약처럼 보이는 자리를 찾고
//  2) 자리마다 위치를 다시 맞춘 뒤(alignSpot) 그 둘레만 인벤토리와 같은 방법(inv.K로 거꾸로 풀기, 없으면 바이큐빅으로 뽑기)으로 정밀하게 되돌려서
//  3) 인벤토리와 함께 한 장에 붙인다 (나머지는 단색). 붙일 자리가 없으면 null
function withQuick(px, f, inv, tpl) {
  const whole = { ...f, box: { i0: -1e7, i1: 1e7, j0: -1e7, j1: 1e7 } };
  const wb = nativeBox(px, whole), ib = nativeBox(px, f);
  if ((ib.i1 - ib.i0) * (ib.j1 - ib.j0) > (wb.i1 - wb.i0) * (wb.j1 - wb.j0) * 0.6) return null; // 인벤토리 창만 찍힌 사진
  const base = sampleNativeFast(px, f);
  if (!base) return null;
  const useIcons = tpl.icons.filter(t => !String(t.key).startsWith('e:'));
  // 물약 자리 둘레(개수 숫자가 놓이는 왼쪽·아래까지)를 원래 좌표로
  const around = b => ({
    i0: Math.max(wb.i0, wb.i0 + b.x - 14), i1: Math.min(wb.i1, wb.i0 + b.x + b.w + 38),
    j0: Math.max(wb.j0, wb.j0 + b.y - 12), j1: Math.min(wb.j1, wb.j0 + b.y + b.h + 16)
  });
  // 둘레가 모두 인벤토리 쪽 되돌린 범위 안이면 따로 붙일 필요가 없다 (인벤토리 칸의 물약들도 여기서 걸러진다)
  const covered = b => { const p = around(b); return p.i0 >= ib.i0 && p.i1 <= ib.i1 && p.j0 >= ib.j0 && p.j1 <= ib.j1; };
  // 느슨하게 찾은 자리마다 위치를 다시 맞춰 보고, 그러고도 색 차이가 큰 자리는 버린다. 잘 맞는 순으로 24곳까지
  const cands = findQuickLoose(base, useIcons, tpl.digits, covered, true).slice(0, 200)
    .map(sp => ({ sp, a: alignSpot(px, f, sp.t, wb.i0 + sp.x, wb.j0 + sp.y) })).sort((x, y) => x.a.e - y.a.e);
  const sure = cands.filter(e => e.a.e <= LOOSE.spot).slice(0, 24);
  // 퀵슬롯 칸의 단축키 글자(End, Pup 등)가 아이콘 윗부분을 덮으면 색 차이가 커져서 위에서 떨어진다 (가는 물약일수록).
  // 확실한 자리에서 퀵슬롯 두 칸 거리 안에 있는 후보는 같은 퀵슬롯의 물약일 가능성이 높으니 함께 붙여서 읽어 본다.
  // 위치는 덮인 점 때문에 잘못 맞춰졌을 수 있어서, 가장 가까운 확실한 자리의 어긋남을 따른다 (어긋남은 화면 위에서 천천히 변한다)
  const far = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const beside = cands.filter(e => e.a.e > LOOSE.spot).map(e => {
    const near = sure.filter(s => far(s.sp, e.sp) <= LOOSE.beside).sort((p, q) => far(p.sp, e.sp) - far(q.sp, e.sp))[0];
    return near && { sp: e.sp, a: near.a };
  }).filter(Boolean).slice(0, 12);
  const parts = [...sure, ...beside]
    .map(({ sp, a }) => ({ box: around(sp), f: { ...f, ax: f.ax + f.sx * a.di, ay: f.ay + f.sy * a.dj } }));
  if (!parts.length) return null;
  const B = {
    i0: Math.min(ib.i0, ...parts.map(p => p.box.i0)), i1: Math.max(ib.i1, ...parts.map(p => p.box.i1)),
    j0: Math.min(ib.j0, ...parts.map(p => p.box.j0)), j1: Math.max(ib.j1, ...parts.map(p => p.box.j1))
  };
  const W = B.i1 - B.i0 + 1, H = B.j1 - B.j0 + 1, d = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) { d[p * 4] = 0x20; d[p * 4 + 1] = 0x25; d[p * 4 + 2] = 0x2c; d[p * 4 + 3] = 255; }
  const paste = (src, sx, sy, sw, sh, i0, j0) => { // src의 (sx, sy)부터 sw×sh를 원래 좌표 (i0, j0)에
    for (let y = 0; y < sh; y++) d.set(src.d.subarray(((sy + y) * src.w + sx) * 4, ((sy + y) * src.w + sx + sw) * 4), ((j0 - B.j0 + y) * W + i0 - B.i0) * 4);
  };
  for (const { box: p, f: f2 } of parts) {
    const fine = inv.K ? unstretch(px, f2, p, inv.K) : resampleNative(px, { ...f2, box: p });
    // 위치를 옮긴 탓에 사진 끝에서 범위가 한 칸 달라졌으면(크기가 다르면) 값싸게 줄인 것을 쓴다
    if (fine && fine.w === p.i1 - p.i0 + 1 && fine.h === p.j1 - p.j0 + 1) paste(fine, 0, 0, fine.w, fine.h, p.i0, p.j0);
    else paste(base, p.i0 - wb.i0, p.j0 - wb.j0, p.i1 - p.i0 + 1, p.j1 - p.j0 + 1, p.i0, p.j0);
  }
  paste(inv, 0, 0, inv.w, inv.h, ib.i0, ib.j0); // 인벤토리가 맨 위
  return { w: W, h: H, d, kernel: inv.kernel };
}
function canvasOf(px) {
  const c = makeCanvas(px.w, px.h);
  c.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(px.d, px.w, px.h), 0, 0);
  return c;
}
const pngOf = c => c.convertToBlob ? c.convertToBlob({ type: 'image/png' }) : new Promise(res => c.toBlob(res, 'image/png'));

/* ---------- 필요한 부분만 잘라 두기 ---------- */
// 인벤토리 창(제목·탭·메소 칸 포함)과 퀵슬롯이 들어가는 사각형
function regionOf(r, W, H) {
  const boxes = [];
  if (r.grid) {
    const x0 = Math.min(...r.grid.map(c => c.x)), y0 = Math.min(...r.grid.map(c => c.y));
    const x1 = Math.max(...r.grid.map(c => c.x + CELL)), y1 = Math.max(...r.grid.map(c => c.y + CELL));
    boxes.push({ x0: x0 - 12, y0: y0 - 52, x1: x1 + 32, y1: y1 + 50 });
  } else {
    for (const k of r.known) boxes.push({ x0: k.box.x - 14, y0: k.box.y - 16, x1: k.box.x + k.box.w + 14, y1: k.box.y + k.box.h + 14 });
  }
  if (r.coin) boxes.push({ x0: r.coin.x - 6, y0: r.coin.y - 8, x1: r.coin.x + 200, y1: r.coin.y + 22 });
  for (const k of r.quick || []) boxes.push({ x0: k.box.x - 14, y0: k.box.y - 16, x1: k.box.x + k.box.w + 14, y1: k.box.y + k.box.h + 14 });
  if (!boxes.length) return null;
  const x = Math.max(0, Math.min(...boxes.map(b => b.x0))), y = Math.max(0, Math.min(...boxes.map(b => b.y0)));
  const x1 = Math.min(W, Math.max(...boxes.map(b => b.x1))), y1 = Math.min(H, Math.max(...boxes.map(b => b.y1)));
  const parts = boxes.map(b => ({ x: Math.max(0, b.x0), y: Math.max(0, b.y0), x1: Math.min(W, b.x1), y1: Math.min(H, b.y1) }));
  return { x, y, w: x1 - x, h: y1 - y, parts };
}
const summary = r => JSON.stringify([r.kind, r.meso, r.known.map(k => k.icon + ':' + k.count).sort(), (r.quick || []).map(k => k.icon + ':' + k.count).sort()]);

// 사진 한 장을 분석하고, 화면 전체 캡처라면 필요한 부분만 잘라낸 PNG도 돌려준다.
// 잘라낸 사진을 다시 분석해서 결과가 똑같을 때만 잘라낸 것을 쓴다.
// 확대된 캡처를 원래 크기로 되돌려 읽었으면 되돌린 사진(을 잘라낸 것)을 돌려준다 → 크게 보기의 테두리 위치가 맞는다
// 가려진 곳 검사는 마지막에 쓰는 사진 한 장에만 한다.
// opts.loose: 앞서 확대된 캡처로 읽어서 되돌려 둔 사진 → 다시 읽을 때도 느슨하게 읽는다
export async function processBlob(blob, tpl, opts = {}) {
  const bmp = await createImageBitmap(blob);
  const px0 = bitmapPixels(bmp);
  let px = px0, src = bmp, result = analyze(px0, tpl, false);
  // 인벤토리 칸을 못 찾았거나 아는 아이템이 하나도 없으면 확대된 캡처인지 본다 (칸 바탕색 격자가 없으면 금방 끝난다).
  // 느슨하게 읽어서 아이템을 더 많이 찾았거나, 원본 크기로는 인벤토리조차 못 찾았을 때만 그 결과를 쓴다
  if (!result.inventory || !result.known.length || opts.loose) {
    const alt = analyzeScaled(px0, tpl);
    if (alt && (opts.loose || alt.result.known.length > result.known.length || (!result.inventory && !result.known.length))) {
      result = alt.result; px = alt.px;
      if (px !== px0) src = canvasOf(px);
    }
  }
  let crop = null, out = null;
  const reg = regionOf(result, px.w, px.h);
  if (reg && reg.w > 0 && reg.h > 0 && reg.w * reg.h < px.w * px.h * 0.7) {
    const c = makeCanvas(reg.w, reg.h), ctx = c.getContext('2d', { willReadFrequently: true });
    // 인벤토리·퀵슬롯 부분만 옮기고 그 사이 배경은 단색으로 → PNG가 훨씬 작아진다
    ctx.fillStyle = '#20252c'; ctx.fillRect(0, 0, reg.w, reg.h);
    for (const p of reg.parts) ctx.drawImage(src, p.x, p.y, p.x1 - p.x, p.y1 - p.y, p.x - reg.x, p.y - reg.y, p.x1 - p.x, p.y1 - p.y);
    const r2 = analyze({ w: reg.w, h: reg.h, d: ctx.getImageData(0, 0, reg.w, reg.h).data }, tpl, true, !!result.loose);
    if (summary(r2) === summary(result)) {
      out = r2;
      crop = await pngOf(c);
    }
  }
  if (!out) out = addWarnings(result, tpl);
  if (result.scale) { out.scale = result.scale; out.kernel = result.kernel; }
  if (px !== px0 && !crop) crop = await pngOf(src);
  bmp.close && bmp.close();
  // 화면 쪽으로 보낼 결과에서 큰 데이터는 뺀다
  const { grid, ...rest } = out;
  return { result: rest, crop, original: { w: px.w, h: px.h } };
}
