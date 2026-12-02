// まなび時刻表ウィジェット（Scriptable 用）
// 同期に使っている非公開リポジトリの state.json / pack.json を読んで、
// 「次の電車」と「今日やること」を iPhone のホーム画面・ロック画面に出します。
//
// 使い方：README の「iPhone のウィジェット」を見てください。
// ウィジェットの「Parameter」に入れる文字で中身を選べます。
//   （空）  … 小：次の電車 / 中・大：次の電車＋今日やること
//   bus    … 小：連絡バス / 中・大：連絡バス（両方向）＋今日やること
//   train  … 次の電車だけ
//   study  … 今日やることだけ
// このファイルには個人のデータは入っていません。リポジトリ名とトークンは Scriptable のキーチェーンに保存します。

const APP_URL = 'https://waata-k.github.io/manabi-jikokuhyo/';
const K_REPO = 'manabi-widget-repo', K_TOKEN = 'manabi-widget-token';
const API = 'https://api.github.com';

/* ---------- helpers ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const hm = m => `${pad(Math.floor(m / 60) % 24)}:${pad(((m % 60) + 60) % 60)}`;
const hmToMin = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m ? +m[1] * 60 + +m[2] : null; };
const atMin = (date, min) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, min);

/* ---------- day type (same rules as the app) ---------- */
const HOLIDAYS = new Set(['2026-01-01','2026-01-12','2026-02-11','2026-02-23','2026-03-20','2026-04-29','2026-05-03','2026-05-04','2026-05-05','2026-05-06','2026-07-20','2026-08-11','2026-09-21','2026-09-22','2026-09-23','2026-10-12','2026-11-03','2026-11-23',
  '2027-01-01','2027-01-11','2027-02-11','2027-02-23','2027-03-21','2027-03-22','2027-04-29','2027-05-03','2027-05-04','2027-05-05','2027-07-19','2027-08-11','2027-09-20','2027-09-23','2027-10-11','2027-11-03','2027-11-23']);
let extraHolidays = new Set();
function dayTypeFor(d) {
  const iso = ymd(d), w = d.getDay(), md = iso.slice(5);
  if (w === 0 || w === 6 || HOLIDAYS.has(iso) || extraHolidays.has(iso)) return 'hd';
  if (md >= '12-30' || md <= '01-03') return 'hd';
  return 'wd';
}
// 0:00–2:59 belongs to the previous day's timetable
function serviceNow(now) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let m = now.getHours() * 60 + now.getMinutes();
  if (now.getHours() < 3) { d.setDate(d.getDate() - 1); m += 1440; }
  return { date: d, min: m };
}

/* ---------- train engine (same as the app) ---------- */
function makeEngine(pack, state) {
  const t = pack.transit || {}, strs = t.strings || [], xferSet = (state.settings || {}).xfer || {};
  extraHolidays = new Set((t.holidays || []).filter(x => /^\d{4}-\d\d-\d\d$/.test(x)));
  const legCache = {}, comboCache = {};
  const legRows = (key, day) => {
    const k = key + ':' + day;
    if (legCache[k]) return legCache[k];
    const a = ((t.legs || {})[key] || {})[day] || [], out = [];
    for (let i = 0; i + 4 < a.length; i += 5) out.push({ dep: a[i], arr: a[i + 1], type: strs[a[i + 2]] || '', dest: strs[a[i + 3]] || '' });
    out.sort((p, q) => p.dep - q.dep || p.arr - q.arr);
    return (legCache[k] = out);
  };
  const transferFor = (route, i, arr) => {
    const id = (route.transfers || [])[i];
    const base = (t.transfers || {})[id] || { min: 0 }, o = xferSet[id] || {};
    const wins = (o.windows || base.windows || []).map(w => ({ from: hmToMin(w.from), to: hmToMin(w.to), min: +w.min || 0 })).filter(w => w.from != null && w.to != null);
    const m = ((arr % 1440) + 1440) % 1440;
    for (const w of wins) if (m >= w.from && m < w.to) return w.min;
    return o.min != null ? +o.min : (+base.min || 0);
  };
  const lowerBound = (rows, v) => { let lo = 0, hi = rows.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].dep < v) lo = mid + 1; else hi = mid; } return lo; };
  const routes = {};
  for (const r of (t.routes || [])) if (r && r.id && Array.isArray(r.legs) && r.legs.length) routes[r.id] = r;
  function allCombos(rk, day) {
    const key = rk + '|' + day;
    if (comboCache[key]) return comboCache[key];
    const r = routes[rk];
    if (!r) return [];
    const L = r.legs.map(l => legRows(l.leg, day)), raw = [];
    for (const a of L[0]) {
      const chain = [a];
      let cur = a, ok = true;
      for (let i = 1; i < L.length; i++) {
        const ready = cur.arr + transferFor(r, i - 1, cur.arr);
        let best = null;
        for (let j = lowerBound(L[i], ready); j < L[i].length; j++) {
          const b = L[i][j];
          if (best && b.dep >= best.arr) break;
          if (!best || b.arr < best.arr) best = b;
        }
        if (!best) { ok = false; break; }
        chain.push(best); cur = best;
      }
      if (ok) raw.push({ legs: chain, dep: a.dep, arr: cur.arr });
    }
    const byLast = new Map();
    for (const c of raw) { const k2 = c.legs[c.legs.length - 1], p = byLast.get(k2); if (!p || c.dep > p.dep) byLast.set(k2, c); }
    let list = [...byLast.values()].sort((p, q) => p.dep - q.dep || p.arr - q.arr);
    list = list.filter(c => !list.some(d => d !== c && d.dep >= c.dep && d.arr <= c.arr && (d.dep > c.dep || d.arr < c.arr)));
    return (comboCache[key] = list);
  }
  // next `count` departures from now; each gets a real Date for the countdown
  function next(rk, sn, count) {
    const list = allCombos(rk, dayTypeFor(sn.date));
    const i = list.findIndex(c => c.dep >= sn.min);
    if (i >= 0) return { nextDay: false, res: list.slice(i, i + count).map(c => ({ ...c, at: atMin(sn.date, c.dep) })) };
    const nd = addDays(sn.date, 1);
    return { nextDay: true, res: allCombos(rk, dayTypeFor(nd)).slice(0, count).map(c => ({ ...c, at: atMin(nd, c.dep) })) };
  }
  const groups = [];
  for (const g of (t.groups || [])) { const ids = (g.routes || []).filter(id => routes[id]); if (ids.length) groups.push({ id: g.id || ids[0], label: g.label || '', routes: ids }); }
  if (!groups.length && Object.keys(routes).length) groups.push({ id: 'all', label: '電車', routes: Object.keys(routes) });
  const a = t.autoSwitch;
  const auto = a && groups.some(g => g.id === a.before) && groups.some(g => g.id === a.after) && hmToMin(a.at) != null ? { before: a.before, after: a.after, at: hmToMin(a.at) } : null;
  function groupNow(sn) {
    if (!groups.length) return null;
    const id = auto ? (sn.min >= auto.at ? auto.after : auto.before) : groups[0].id;
    return groups.find(g => g.id === id) || groups[0];
  }
  return { routes, groups, auto, next, groupNow, lines: t.lines || {} };
}

/* ---------- university bus (same rules as the app) ---------- */
function makeBus(pack) {
  const b = pack.bus;
  if (!b || !Array.isArray(b.routes) || !b.routes.length) return null;
  const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  const days = new Map();
  for (const t in (b.calendar || {})) for (const part of String(b.calendar[t]).split('|')) {
    const [ym, ds] = part.split(':'); if (!ym || !ds) continue;
    for (const d of ds.split(',')) if (d.trim()) days.set(ym + '-' + pad(+d), t);
  }
  const classes = b.classes || {}, weekdays = b.weekdays && typeof b.weekdays === 'object' ? b.weekdays : null;
  const routes = b.routes.filter(r => r && r.id).map(r => ({ ...r,
    trips: String(r.trips || '').split(/\s+/).filter(x => /^\d\d:\d\d-\d\d:\d\d\w$/.test(x)).map(x => ({ dep: toMin(x.slice(0, 5)), arr: toMin(x.slice(6, 11)), c: x[11] })) }));
  function dayType(d) {
    const iso = ymd(d);
    if (b.range && (iso < b.range[0] || iso > b.range[1])) return null;
    if (days.has(iso)) return days.get(iso);
    if (weekdays && !HOLIDAYS.has(iso) && !extraHolidays.has(iso)) for (const [t, list] of Object.entries(weekdays)) if (Array.isArray(list) && list.includes(d.getDay())) return t;
    return '0';
  }
  const runs = (c, t) => { const k = classes[c]; return !!(k && Array.isArray(k.runs) && k.runs.includes(t)); };
  const tripsOn = (r, d) => { const t = dayType(d); return t && t !== '0' ? r.trips.filter(x => runs(x.c, t)) : []; };
  // next `count` buses from now (looks ahead up to two weeks when today has none left)
  function next(r, now, count) {
    const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()), m = now.getHours() * 60 + now.getMinutes();
    const tr = tripsOn(r, d0).filter(x => x.dep >= m);
    if (tr.length) return { date: d0, later: false, res: tr.slice(0, count).map(x => ({ ...x, at: atMin(d0, x.dep) })) };
    for (let k = 1; k <= 14; k++) {
      const d = addDays(d0, k);
      if (dayType(d) === null) break;
      const t2 = tripsOn(r, d);
      if (t2.length) return { date: d, later: true, res: t2.slice(0, count).map(x => ({ ...x, at: atMin(d, x.dep) })) };
    }
    return { date: d0, later: false, res: [], out: dayType(d0) === null };
  }
  return { label: b.label || 'バス', routes, classes, next };
}

/* ---------- today's study (same picking as the app's 今日 screen) ---------- */
const stepsOf = u => (Array.isArray(u.steps) ? u.steps : []);
const isNorma = s => (s.kind || 'n') === 'n';
function todayStudy(state, today) {
  const subj = {};
  for (const s of (state.subjects || [])) subj[s.id] = s;
  const rows = [];
  let carry = 0;
  for (const u of (state.units || [])) {
    const st = stepsOf(u), todayIdx = [], lateIdx = [];
    st.forEach((s, i) => {
      if (!isNorma(s) || !s.plan) return;
      if (s.plan === today) todayIdx.push(i);
      else if (s.plan < today && !s.done) lateIdx.push(i);
    });
    const color = (subj[u.subjectId] || {}).color;
    if (todayIdx.length || u.plan === today) {
      let show = todayIdx.length ? [...todayIdx, ...lateIdx] : st.map((s, i) => i).filter(i => isNorma(st[i]) && (!st[i].done || st[i].done === today));
      show = [...new Set(show)].sort((a, b) => a - b);
      if (show.length) for (const i of show) rows.push({ text: st[i].t, done: !!st[i].done, late: st[i].plan < today, color, order: u.order || 0 });
      else rows.push({ text: u.name, done: u.status === 'done', late: false, color, order: u.order || 0 });
    } else if (u.status !== 'done' && (lateIdx.length || (u.plan && u.plan < today))) carry++;
  }
  for (const t of (state.tasks || [])) {
    if (t.date === today) rows.push({ text: t.text, done: !!t.done, late: false, color: null, order: t.order || 0 });
    else if (t.date && t.date < today && !t.done) carry++;
  }
  rows.sort((a, b) => (a.done - b.done) || (a.order - b.order));
  // the next day that has planned steps (shown when there is room)
  let nd = null;
  const later = [];
  for (const u of (state.units || [])) {
    if (u.status === 'done') continue;
    stepsOf(u).forEach(s => { if (isNorma(s) && !s.done && s.plan > today) later.push({ d: s.plan, text: s.t, color: (subj[u.subjectId] || {}).color, order: u.order || 0 }); });
  }
  if (later.length) {
    const d = later.map(x => x.d).sort()[0];
    nd = { date: d, rows: later.filter(x => x.d === d).sort((a, b) => a.order - b.order) };
  }
  return { rows, done: rows.filter(r => r.done).length, total: rows.length, carry, next: nd };
}

/* ---------- GitHub (private repo, read only) ---------- */
const fm = FileManager.local();
const cachePath = name => fm.joinPath(fm.documentsDirectory(), 'manabi-widget-' + name);
function readCache(name) { try { const p = cachePath(name); return fm.fileExists(p) ? JSON.parse(fm.readString(p)) : null; } catch (e) { return null; } }
async function ghFile(repo, token, name) {
  const cached = readCache(name);
  const req = new Request(`${API}/repos/${repo}/contents/${name}`);
  req.headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (cached && cached.etag) req.headers['If-None-Match'] = cached.etag;
  req.timeoutInterval = 15;
  let text;
  try { text = await req.loadString(); } catch (e) {
    if (cached) return { json: JSON.parse(cached.text), offline: true };
    throw new Error('つながりません');
  }
  const res = req.response || {}, code = res.statusCode;
  if (code === 304 && cached) return { json: JSON.parse(cached.text) };
  if (code === 200) {
    const h = res.headers || {}, ek = Object.keys(h).find(k => k.toLowerCase() === 'etag'), etag = ek ? h[ek] : null;
    fm.writeString(cachePath(name), JSON.stringify({ etag, text }));
    return { json: JSON.parse(text) };
  }
  if (cached) return { json: JSON.parse(cached.text), offline: true, status: code };
  throw new Error(code === 401 ? 'トークンが無効です' : code === 404 ? 'リポジトリが見つかりません' : 'エラー ' + code);
}

/* ---------- setup (run once inside Scriptable) ---------- */
async function setup() {
  const a = new Alert();
  a.title = 'まなび時刻表ウィジェット';
  a.message = '同期に使っている非公開リポジトリと、アプリに入れたのと同じトークンを入れてください。トークンはこの iPhone の Scriptable の中だけに保存します。';
  a.addTextField('ユーザー名/リポジトリ名', Keychain.contains(K_REPO) ? Keychain.get(K_REPO) : '');
  a.addSecureTextField('トークン（github_pat_…）', '');
  a.addAction('保存');
  a.addCancelAction('やめる');
  if (await a.presentAlert() === -1) return false;
  const repo = a.textFieldValue(0).trim(), token = a.textFieldValue(1).trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { await note('リポジトリ名は「ユーザー名/リポジトリ名」の形で入れてください。'); return false; }
  Keychain.set(K_REPO, repo);
  if (token) Keychain.set(K_TOKEN, token);
  return true;
}
async function note(msg) { const a = new Alert(); a.title = 'まなび時刻表'; a.message = msg; a.addAction('OK'); await a.presentAlert(); }

/* ---------- drawing ---------- */
const C = {
  bg: Color.dynamic(new Color('#ffffff'), new Color('#1c1c1e')),
  fg: Color.dynamic(new Color('#1b1d22'), new Color('#f2f2f4')),
  muted: Color.dynamic(new Color('#6b7079'), new Color('#9a9ea8')),
  late: Color.dynamic(new Color('#c2410c'), new Color('#f08a4b')),
  accent: Color.dynamic(new Color('#2a78d6'), new Color('#3987e5')),
  bus: Color.dynamic(new Color('#4f7fc9'), new Color('#6f9fe8'))
};
const SLOT_L = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
const SLOT_D = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'];
const slot = n => n == null ? C.muted : Color.dynamic(new Color(SLOT_L[Math.max(0, Math.min(7, n | 0))]), new Color(SLOT_D[Math.max(0, Math.min(7, n | 0))]));
const lineColor = (lines, id) => { const l = lines[id] || {}; const c = l.color || '#888888'; return Color.dynamic(new Color(c), new Color(l.dark || c)); };

// widget sizes in points by screen width (Apple's published sizes); used to fill the space without overflowing
const SIZES = [[440, 170, 364, 382], [430, 170, 364, 382], [428, 170, 364, 382], [414, 169, 360, 379], [402, 158, 338, 354], [393, 158, 338, 354], [390, 158, 338, 354], [375, 155, 329, 345], [360, 155, 329, 345], [320, 141, 292, 311]];
function widgetSize(family) {
  let w = 390, h = 844;
  try { const z = Device.screenSize(); w = Math.min(z.width, z.height); h = Math.max(z.width, z.height); } catch (e) { /* not available */ }
  let row = SIZES.find(r => w >= r[0]) || SIZES[SIZES.length - 1];
  if (w === 375 && h < 700) row = [375, 148, 321, 324];   // iPhone SE / 8
  const [, sm, mw, lh] = row;
  return family === 'small' ? { w: sm, h: sm } : family === 'large' ? { w: mw, h: lh } : { w: mw, h: sm };
}
const LH = 1.3;   // line height / font size (Japanese text is a little taller than Latin)
// rough width of a string in points: CJK ≈ 1 em, ASCII ≈ 0.55 em
const textEm = s => [...String(s)].reduce((a, ch) => a + (/[\u0000-\u00ff]/.test(ch) ? 0.55 : 1), 0);
const linesFor = (s, size, width, max) => Math.max(1, Math.min(max, Math.ceil(textEm(s) * size / Math.max(40, width))));

// short form of a step for narrow columns: "基礎チャート 1章2節 行列の積 例題007〜011＋PRACTICE（p.17〜22）" → "1章2節 例題007〜011＋P"
function shortStep(t) {
  let s = String(t).replace(/^(基礎チャート|青チャート|チャート式)\s+/, '').replace(/\s*[（(]\s*〜?p\.[^）)]*[）)]/g, '').trim();
  const m = s.match(/^(\d+章(?:\s*\d+節)?)\s.*?(例題\s*\d+(?:\s*〜\s*\d+)?)(\s*＋\s*PRACTICE)?/);
  if (m) s = `${m[1]} ${m[2].replace(/\s/g, '')}${m[3] ? '＋P' : ''}`;
  return s;
}

function txt(st, s, font, color, lines = 1) { const t = st.addText(s); t.font = font; t.textColor = color; t.lineLimit = lines; return t; }
function header(st, label, right) {
  const h = st.addStack(); h.centerAlignContent();
  txt(h, label, Font.boldSystemFont(12), C.accent);
  h.addSpacer();
  if (right) txt(h, right, Font.mediumSystemFont(11), C.muted);
}
function countdown(st, at, size) {
  const d = st.addDate(at); d.applyRelativeStyle(); d.font = Font.mediumSystemFont(size); d.textColor = C.muted; d.lineLimit = 1;
  return d;
}

function drawTrains(st, eng, sn, opts) {
  const g = eng.groupNow(sn);
  if (!g) { txt(st, '時刻表データがありません', Font.systemFont(12), C.muted, 2); return { at: null, h: 40 }; }
  let h = 19;
  header(st, '次の電車・' + g.label, opts.compact ? null : (eng.auto ? `${hm(eng.auto.at)}で切替` : null));
  st.addSpacer(4);
  let soonest = null;
  const routes = g.routes.slice(0, opts.maxRoutes);
  routes.forEach((rk, k) => {
    const r = eng.routes[rk], out = eng.next(rk, sn, opts.perRoute);
    const row = st.addStack(); row.layoutVertically();
    const head = row.addStack(); head.centerAlignContent(); head.spacing = 3;
    for (const l of r.legs) { const bar = head.addStack(); bar.size = new Size(3, 10); bar.cornerRadius = 1.5; bar.backgroundColor = lineColor(eng.lines, l.line); }
    txt(head, ' ' + (r.label || rk) + (out.nextDay ? '（翌日）' : ''), Font.mediumSystemFont(opts.compact ? 10 : 11), C.muted);
    h += (opts.compact ? 10 : 11) * LH + (k < routes.length - 1 ? opts.gap : 0);
    if (!out.res.length) { txt(row, 'ありません', Font.systemFont(12), C.muted); h += 12 * LH; return; }
    out.res.forEach((c, i) => {
      const line = row.addStack(); line.centerAlignContent();
      const big = i === 0;
      txt(line, `${hm(c.dep)}→${hm(c.arr)}`, big ? Font.boldMonospacedSystemFont(opts.compact ? 15 : 17) : Font.regularMonospacedSystemFont(12), big ? C.fg : C.muted);
      if (big && !out.nextDay && !opts.compact) { line.addSpacer(6); countdown(line, c.at, 11); }
      line.addSpacer();
      h += i === 0 ? (opts.compact ? 15 : 17) * 1.2 : 12 * 1.2;
    });
    if (out.res[0] && (!soonest || out.res[0].at < soonest)) soonest = out.res[0].at;
    if (k < routes.length - 1) st.addSpacer(opts.gap);
  });
  return { at: soonest, h };
}

// both directions of the university bus, `perRoute` departures each
function drawBus(st, bus, now, opts) {
  if (!bus) { txt(st, 'バスの時刻表がありません', Font.systemFont(12), C.muted, 2); return { at: null, h: 40 }; }
  header(st, bus.label.replace(/（.*?）/g, ''), null);
  st.addSpacer(4);
  let soonest = null, h = 19;
  const today = ymd(now), tomorrow = ymd(addDays(now, 1));
  bus.routes.slice(0, 2).forEach((r, k) => {
    const out = bus.next(r, now, opts.perRoute);
    const row = st.addStack(); row.layoutVertically();
    const head = row.addStack(); head.centerAlignContent(); head.spacing = 3;
    const bar = head.addStack(); bar.size = new Size(3, 10); bar.cornerRadius = 1.5; bar.backgroundColor = C.bus;
    const when = !out.res.length ? '' : ymd(out.date) === today ? '' : ymd(out.date) === tomorrow ? '（明日）' : `（${mdw(ymd(out.date)).replace(/（.）/, '')}〜）`;
    txt(head, ' ' + String(r.short || r.label || r.id).replace(/\s*→\s*/, '→') + when, Font.mediumSystemFont(opts.compact ? 10 : 11), C.muted);
    h += (opts.compact ? 10 : 11) * LH + (k === 0 ? opts.gap : 0);
    if (!out.res.length) { txt(row, out.out ? '時刻表の期間外' : '当分ありません', Font.systemFont(12), C.muted); h += 12 * LH; return; }
    out.res.forEach((c, i) => {
      const line = row.addStack(); line.centerAlignContent();
      const big = i === 0, cls = bus.classes[c.c], extra = cls && /臨時/.test(cls.label || '') ? ' 臨' : '';
      txt(line, `${hm(c.dep)}→${hm(c.arr)}${extra}`, big ? Font.boldMonospacedSystemFont(opts.compact ? 15 : 17) : Font.regularMonospacedSystemFont(12), big ? C.fg : C.muted);
      if (big && !out.later && !opts.compact) { line.addSpacer(6); countdown(line, c.at, 11); }
      line.addSpacer();
      h += big ? (opts.compact ? 15 : 17) * 1.2 : 12 * 1.2;
    });
    if (out.res[0] && (!soonest || out.res[0].at < soonest)) soonest = out.res[0].at;
    if (k === 0) st.addSpacer(opts.gap);
  });
  return { at: soonest, h };
}

const WDJ = '日月火水木金土';
const mdw = s => { const [y, m, d] = s.split('-').map(Number); return `${m}/${d}（${WDJ[new Date(y, m - 1, d).getDay()]}）`; };
// draws as many rows as fit in `height` points of a column `width` points wide
function studyRow(st, r, size, lines, mark) {
  const row = st.addStack(); row.topAlignContent(); row.spacing = 5;
  const col = row.addStack(); col.layoutVertically(); col.addSpacer(size * 0.45);
  if (mark) txt(col, '✓', Font.boldSystemFont(size - 2), C.muted);
  else { const dot = col.addStack(); dot.size = new Size(6, 6); dot.cornerRadius = 3; dot.backgroundColor = slot(r.color); }
  txt(row, r.text, Font.systemFont(size), mark ? C.muted : r.late ? C.late : C.fg, lines);
  st.addSpacer(3);
}
function drawStudy(st, study, o) {
  const size = o.size, maxL = o.wrap ? 2 : 1, textW = o.width - 11;
  const rowH = n => n * size * LH + 3;
  header(st, '今日やること', study.total ? `${study.done}/${study.total}` : null);
  st.addSpacer(4);
  let room = o.height - 19;
  const open = study.rows.filter(r => !r.done), done = study.rows.filter(r => r.done);
  if (!study.total) { txt(st, '今日の予定はありません', Font.systemFont(size), C.muted, 1); room -= rowH(1); }
  else if (!open.length) { txt(st, '今日の分は全部おわりました', Font.mediumSystemFont(size), C.accent, 1); room -= rowH(1); }
  if (o.short) for (const list of [open, done]) list.forEach((r, i) => { list[i] = { ...r, text: shortStep(r.text) }; });
  const need = open.reduce((a, r) => a + rowH(linesFor(r.text, size, textW, maxL)), 0);
  const footH = 10 * LH;
  if (study.carry || need > room) room -= footH;
  const show = [];
  for (const r of open) {
    let n = linesFor(r.text, size, textW, maxL);
    if (rowH(n) > room && n > 1 && rowH(1) <= room) n = 1;   // last row: one line is better than nothing
    if (rowH(n) > room) break;
    show.push([r, n]); room -= rowH(n);
  }
  for (const [r, n] of show) studyRow(st, r, size, n);
  if (o.extras) {
    for (const r of done) { if (rowH(1) > room) break; studyRow(st, r, size, 1, true); room -= rowH(1); }
    if (study.next && room >= 3 + (size - 1) * LH + rowH(1) * (size - 1) / size) {
      st.addSpacer(3);
      txt(st, '次の予定 ' + mdw(study.next.date), Font.semiboldSystemFont(size - 1), C.muted);
      room -= 3 + (size - 1) * LH;
      for (const r0 of study.next.rows) { const r = o.short ? { ...r0, text: shortStep(r0.text) } : r0; const hh = (size - 1) * LH + 3; if (hh > room) break; studyRow(st, { ...r, late: false }, size - 1, 1); room -= hh; }
    }
  }
  const rest = open.length - show.length;
  const foot = [rest > 0 ? `ほか${rest}件` : '', study.carry ? `持ち越し${study.carry}件` : ''].filter(Boolean).join(' ・ ');
  if (foot) txt(st, foot, Font.mediumSystemFont(10), study.carry ? C.late : C.muted);
}

function buildWidget(family, mode, data, now) {
  const w = new ListWidget();
  w.url = APP_URL;
  const sn = serviceNow(now);
  let soonest = null;
  const acc = family && family.startsWith('accessory');
  if (!acc) { w.backgroundColor = C.bg; w.setPadding(12, 14, 12, 14); }

  if (data.error) {
    txt(w, 'まなび時刻表', Font.boldSystemFont(12), C.accent);
    txt(w, data.error, Font.systemFont(12), C.muted, 4);
    return { w, soonest };
  }
  const eng = makeEngine(data.pack, data.state);
  // also redraw when the auto switch (e.g. 行き → 帰り at 14:00) happens
  const switchAt = eng.auto && sn.min < eng.auto.at ? atMin(sn.date, eng.auto.at) : null;
  const pick = d => (soonest = d && switchAt && switchAt < d ? switchAt : (d || switchAt));
  const study = todayStudy(data.state, ymd(now));

  if (acc) {
    const g = eng.groupNow(sn);
    const rk = g && g.routes[0], out = rk ? eng.next(rk, sn, 2) : { res: [] }, c = out.res[0];
    if (family === 'accessoryInline') {
      txt(w, c ? `${g.label} ${hm(c.dep)}発 ${eng.routes[rk].label}` : `今日やること ${study.done}/${study.total}`, Font.systemFont(12), Color.white());
    } else if (family === 'accessoryCircular') {
      w.addAccessoryWidgetBackground = true;
      txt(w, g ? g.label : '', Font.systemFont(10), Color.white()).centerAlignText();
      txt(w, c ? hm(c.dep) : '—', Font.boldSystemFont(14), Color.white()).centerAlignText();
    } else if (mode === 'study') {
      txt(w, `今日やること ${study.done}/${study.total}`, Font.boldSystemFont(13), Color.white());
      study.rows.filter(r => !r.done).slice(0, 2).forEach(r => txt(w, r.text, Font.systemFont(12), Color.white()));
    } else if (c) {
      txt(w, `${g.label}・${eng.routes[rk].label}`, Font.semiboldSystemFont(12), Color.white());
      const l = w.addStack(); l.centerAlignContent();
      txt(l, `${hm(c.dep)}→${hm(c.arr)} `, Font.boldMonospacedSystemFont(16), Color.white());
      if (!out.nextDay) { const d = l.addDate(c.at); d.applyRelativeStyle(); d.font = Font.systemFont(12); d.textColor = Color.white(); }
      const c2 = out.res[1];
      txt(w, c2 ? `次 ${hm(c2.dep)}→${hm(c2.arr)}` : (study.total ? `今日やること ${study.done}/${study.total}` : ''), Font.systemFont(11), Color.white());
    } else txt(w, '電車の時刻表がありません', Font.systemFont(12), Color.white());
    pick(c ? c.at : null);
    return { w, soonest };
  }

  const Z = widgetSize(family), padV = 24, padH = 28;
  const H = Z.h - padV - (data.offline ? 12 : 0) - 2, W = Z.w - padH;   // 2pt slack
  const bus = mode === 'bus' ? makeBus(data.pack) : null;
  const left = (st, o) => mode === 'bus' ? drawBus(st, bus, now, o) : drawTrains(st, eng, sn, o);
  if (family === 'small') {
    if (mode === 'study') drawStudy(w, study, { height: H, width: W, size: 11, wrap: true, short: true });
    else pick(left(w, { maxRoutes: 2, perRoute: 1, gap: 6, compact: true }).at);
    w.addSpacer();
  } else if (family === 'medium') {
    if (mode === 'train') { pick(drawTrains(w, eng, sn, { maxRoutes: 2, perRoute: 2, gap: 6 }).at); w.addSpacer(); }
    else if (mode === 'study') { drawStudy(w, study, { height: H, width: W, size: 12, wrap: true, extras: true }); w.addSpacer(); }
    else {
      const LW = 132, GAP = 12;
      const row = w.addStack(); row.topAlignContent();
      const L = row.addStack(); L.layoutVertically(); L.size = new Size(LW, 0);
      pick(left(L, { maxRoutes: 2, perRoute: 2, gap: 5, compact: true }).at);
      row.addSpacer(GAP);
      const R = row.addStack(); R.layoutVertically();
      drawStudy(R, study, { height: H, width: W - LW - GAP, size: 11, wrap: true, extras: true, short: true });
      w.addSpacer();
    }
  } else {
    let used = 0;
    if (mode !== 'study') { const r = left(w, { maxRoutes: 3, perRoute: 3, gap: 8 }); pick(r.at); used = r.h + 12; w.addSpacer(12); }
    if (mode !== 'train') drawStudy(w, study, { height: H - used, width: W, size: 12, wrap: true, extras: true });
    w.addSpacer();
  }
  if (data.offline) { const s = txt(w, data.status === 401 ? '前回のデータ（トークンを確認してください）' : 'オフライン：前回のデータ', Font.systemFont(9), data.status === 401 ? C.late : C.muted); s.rightAlignText(); }
  return { w, soonest };
}

/* ---------- main ---------- */
async function loadData() {
  if (!Keychain.contains(K_REPO) || !Keychain.contains(K_TOKEN)) return { error: 'Scriptable でこのスクリプトを一度開いて、リポジトリとトークンを入れてください。' };
  const repo = Keychain.get(K_REPO), token = Keychain.get(K_TOKEN);
  try {
    const [s, p] = await Promise.all([ghFile(repo, token, 'state.json'), ghFile(repo, token, 'pack.json')]);
    return { state: s.json || {}, pack: p.json || {}, offline: !!(s.offline || p.offline), status: s.status || p.status || null };
  } catch (e) { return { error: e.message || String(e) }; }
}

async function main() {
  if (config.runsInApp && (!Keychain.contains(K_REPO) || !Keychain.contains(K_TOKEN))) { if (!await setup()) return; }
  const mode = String(args.widgetParameter || '').trim().toLowerCase();
  const now = new Date();
  const data = await loadData();
  if (config.runsInWidget) {
    const { w, soonest } = buildWidget(config.widgetFamily || 'medium', mode, data, now);
    // refresh after the next train leaves (iOS may still wait longer); at most every 15 minutes otherwise
    let next = new Date(now.getTime() + 15 * 60000);
    if (soonest && soonest > now && soonest < next) next = new Date(soonest.getTime() + 30000);
    w.refreshAfterDate = next;
    Script.setWidget(w);
  } else {
    const a = new Alert();
    a.title = 'まなび時刻表ウィジェット';
    a.message = data.error ? data.error : 'データを読み込めました。見た目を確かめるか、設定をやり直せます。';
    ['小', '中', '大'].forEach(x => a.addAction('プレビュー（' + x + '）'));
    a.addAction('リポジトリ・トークンを入れ直す');
    a.addCancelAction('閉じる');
    const i = await a.presentAlert();
    if (i >= 0 && i <= 2) {
      const fam = ['small', 'medium', 'large'][i];
      const { w } = buildWidget(fam, mode, data, now);
      await (fam === 'small' ? w.presentSmall() : fam === 'medium' ? w.presentMedium() : w.presentLarge());
    } else if (i === 3) { if (await setup()) await note('保存しました。ウィジェットは数分以内に新しい設定で表示されます。'); }
  }
  Script.complete();
}

await main();
