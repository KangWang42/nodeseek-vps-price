// NodeSeek 价签后端。node server/server.mjs
//   server.mjs import <titles.jsonl>  导入历史标题
//   server.mjs export                 导出审核通过的纠错
//   server.mjs backup <目录>          在线备份
//   环境变量：NSP_DB 数据库路径，NSP_PORT 端口（默认 47840，只监听本机），NSP_ADMIN 维护口令，NSP_RSS=off 不抓 RSS
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { open } from './db.mjs';
import { seeds, extra } from './seed.mjs';
import { follow } from './rss.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadCore() {
  const box = {}; new Function('self', fs.readFileSync(path.join(ROOT, 'extension', 'dict.js'), 'utf8'))(box);
  const src = fs.readFileSync(path.join(ROOT, 'extension', 'core.js'), 'utf8');
  return { C: createRequire(import.meta.url)('../extension/core.js')(box.NSP_DICT), sig: crypto.createHash('sha256').update(JSON.stringify(box.NSP_DICT) + src).digest('hex') };
}

const tsv = (f) => { const [head, ...rows] = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l.trim()); const keys = head.split('\t'); return rows.map((l) => Object.fromEntries(keys.map((k, i) => [k, (l.split('\t')[i] || '').trim()]))); };

export function create({ file = ':memory:', admin = '', seedFile = path.join(ROOT, 'data', 'samples-all.json'), log = console.log } = {}) {
  const { C, sig } = loadCore(), seed = seeds(seedFile, C.MODELS);
  const more = path.join(path.dirname(seedFile), 'samples.tsv'); if (fs.existsSync(more)) seed.rows.push(...extra(seed.rows, tsv(more), C.MODELS));
  const S = open(file, C, seed.rows);
  if (seed.skipped.length) log(`种子有 ${seed.skipped.length} 条对不上机型：${seed.skipped.slice(0, 5).join('；')}`);
  S.reload(sig);

  // ---------- 限流：每个来源一个桶 ----------
  const buckets = new Map();
  const allow = (ip, kind, max, seconds) => { const k = `${kind} ${ip}`, now = Date.now(), b = buckets.get(k) || { n: max, t: now }; b.n = Math.min(max, b.n + (now - b.t) / 1000 * (max / seconds)); b.t = now; const ok = b.n >= 1; if (ok) b.n -= 1; buckets.set(k, b); if (buckets.size > 20000) buckets.clear(); return ok; };
  const trusted = (req) => { const t = String(req.headers.authorization || '').replace(/^Bearer /, ''); return !!admin && t.length === admin.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(admin)); };
  const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max), isId = (v) => /^\d{1,12}$/.test(String(v));
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

  // 使用者在本机改过的帖子会把纠正一起带来，这里只认几个固定字段。
  function cleanFix(f) {
    if (!f || typeof f !== 'object') return null;
    const out = {}, n = (v) => (v === null || (Number.isFinite(v) && Math.abs(v) < 1e6) ? v : undefined), money = (m) => (m === null ? null : m && Number.isFinite(m.amount) && m.amount >= 0 && m.amount < 1e6 && C.RATES[m.cur] ? { amount: m.amount, cur: m.cur, ...(m.months ? { months: Number(m.months) || 1 } : {}) } : undefined);
    if (['vps', 'dedi', 'other'].includes(f.kind)) out.kind = f.kind; if (['sell', 'buy', 'rent', 'other'].includes(f.side)) out.side = f.side; if (['open', 'pending', 'done'].includes(f.state)) out.state = f.state;
    if (C.known(f.model || '')) out.model = f.model; if (C.CYCLE[f.months] || f.months === 0) out.months = f.months;
    if (f.total !== undefined) out.total = money(f.total); if (f.premium !== undefined) out.premium = n(f.premium); if (f.renew !== undefined) out.renew = money(f.renew);
    if (f.expiry === null || /^\d{4}-\d\d-\d\d$/.test(f.expiry || '')) out.expiry = f.expiry;
    if (f.items && typeof f.items === 'object') { const items = {}; for (const [k, x] of Object.entries(f.items).slice(0, 12)) if (/^\d{1,2}$/.test(k) && x) { const y = { ...(C.known(x.model || '') ? { model: x.model } : {}), ...(x.total !== undefined ? { total: money(x.total) } : {}), ...(x.premium !== undefined ? { premium: n(x.premium) } : {}) }; for (const q of Object.keys(y)) if (y[q] === undefined) delete y[q]; if (Object.keys(y).length) items[k] = y; } if (Object.keys(items).length) out.items = items; }
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return Object.keys(out).length ? out : null;
  }

  // 正文只收几个数字和日期，超出常理的丢掉。
  function cleanBody(b) {
    if (!b || typeof b !== 'object') return null;
    const out = {}, n = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined), money = (m) => (m && Number.isFinite(m.amount) && m.amount >= 0 && m.amount < 1e5 && C.RATES[m.cur] ? { amount: m.amount, cur: m.cur, ...(C.CYCLE[m.months] ? { months: m.months } : {}) } : undefined);
    Object.assign(out, { residual: n(b.residual, 0, 1e5), premium: n(b.premium, -1e4, 1e5), days: n(b.days, 0, 4000), total: money(b.total), renew: C.CYCLE[b.renew?.months] ? money(b.renew) : undefined, fee: money(b.fee), expiry: /^20\d\d-\d\d-\d\d$/.test(b.expiry || '') ? b.expiry : undefined, lines: Array.isArray(b.lines) ? b.lines.filter((x) => typeof x === 'string').slice(0, 60).map((x) => x.slice(0, 160)) : undefined });
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return Object.keys(out).length ? out : null;
  }

  const cache = new Map(), guides = new Map(); let cacheRev = -1, byBrand = null;
  // 一家里有行情的机型和各自的参考价，用到哪家才算哪家。
  const near = (brand) => {
    if (!byBrand) { byBrand = new Map(); for (const id of S.modelIds().keys()) { const b = C.known(id)?.brand; if (b) byBrand.set(b, [...(byBrand.get(b) || []), id]); } }
    if (!guides.has(brand)) guides.set(brand, C.guide(byBrand.get(brand) || [], (id) => S.rows(id, null)));
    return guides.get(brand);
  };
  function tag(x) {
    if (cacheRev !== S.rev || cache.size > 5000) { cache.clear(); guides.clear(); byBrand = null; cacheRev = S.rev; }
    const id = String(x.id), fix = cleanFix(x.fix), body = cleanBody(x.body), key = JSON.stringify([id, x.t, fix, body]);
    if (cache.has(key)) return cache.get(key);
    const known = S.get('SELECT * FROM posts WHERE id=?', Number(id)), now = known?.ts || Date.now();
    // 标题被改成只剩“已出”时，用后端存着的完整标题来识别，状态以现在的为准。
    const title = known && !fix ? C.richer(known.title, x.t, S.ctx()) : x.t, saved = known && { ...S.heard(known.id), ...S.bodyOf(known) };
    const p = C.parse(title, body || (saved && Object.keys(saved).length) ? { ...saved, ...body } : null, fix || S.fixes().get(id), { ...S.ctx(), now });
    if (title !== x.t) { const st = C.parse(x.t).state; if (st !== 'open') { p.state = st; for (const i of p.items) i.state = st; } }
    const v = C.view(p, S.rows, { id, near, ts: known?.ts || 0, soldAt: p.state === 'done' ? known?.sold_at || 0 : 0 });
    for (const c of v.cards) { delete c.group; if (c.model) { c.votes = S.votes('model', c.model.id); c.cycles = S.cycles(c.model.id); } }
    cache.set(key, v);
    return v;
  }

  // 性价比：同类里每花一元买到多少配置，只看硬件和流量，不含线路。换成在有数据的机型里排第几成。
  const power = (m, months) => {
    const cfg = m.config || '', plan = m.plans.filter((p) => !months || p.months === months).sort((a, b) => b.months - a.months)[0]; if (!plan) return null;
    const cpu = (cfg.match(/(\d+)C/) || [])[1], ram = (cfg.match(/C\s*\/?\s*(\d+(?:\.\d+)?)G/) || [])[1]; if (!cpu || !ram) return null;
    const disk = (cfg.match(/(\d+)GB(?!\s*流量)/) || [])[1] || 0, year = plan.price * ({ ...C.RATES, ...S.ctx().rates })[plan.cur] * 12 / plan.months;
    return (Number(cpu) + Number(ram) + disk / 20) / year;
  };
  const ranks = () => C.MODELS.map((m) => power(m)).filter(Boolean).sort((a, b) => a - b);
  // post：正在看的那一帖，不拿它自己和自己比，和价签的算法一致。
  function detail(id, post = '') {
    const m = C.known(id); if (!m) fail(404, '没有这个机型');
    const pw = m.plans ? power(m) : null, list = pw && ranks();
    return { id, name: m.name, brand: m.brand, merchant: C.BRAND[m.brand].name, config: m.config || '', route: m.route || '', stock: m.status || '未知', note: m.note || '', auto: !!m.auto, plans: (m.plans || []).map((p) => ({ ...p, cycle: C.cycleName(p.months) })),
      score: pw ? Math.round(list.filter((x) => x <= pw).length / list.length * 100) : null, votes: S.votes('model', id),
      cohorts: C.cohorts(S.cycles(id), (months) => S.rows(id, months), post) };
  }

  const brandVotes = () => { const m = {}; for (const r of S.all("SELECT target, sum(v=1) up, sum(v=-1) down FROM votes WHERE type='model' GROUP BY target")) { const b = C.known(r.target)?.brand; if (b) { m[b] = m[b] || [0, 0]; m[b][0] += r.up; m[b][1] += r.down; } } return m; };
  let listRev = -1, listCache = null;
  function catalog() {
    if (listRev === S.rev && listCache) return listCache;
    const n = S.modelIds();
    listCache = [...new Set([...C.MODELS.map((m) => m.id), ...n.keys()])].map((id) => { const m = C.known(id); if (!m || m.vague) return null;
      return C.entry({ ...m, id }, S.cycles(id), (months) => S.rows(id, months)); }).filter(Boolean);
    listRev = S.rev; return listCache;
  }

  const PRICED = '(premium IS NOT NULL OR ratio IS NOT NULL)'; // 价格不明的不算样本
  const routes = {
    'GET /api/health': () => ({ ok: true, posts: S.get('SELECT count(*) n FROM posts').n, samples: S.get(`SELECT count(*) n FROM samples WHERE ${PRICED}`).n, sold: S.get(`SELECT count(*) n FROM samples WHERE sold=1 AND ${PRICED}`).n, models: S.modelIds().size, rss: api.rss && { ok: api.rss.info.ok, error: api.rss.info.error, added: api.rss.info.added, every: api.rss.info.wait } }),
    // 列表页一次把整页标题发来，一次拿回全部标签。
    'POST /api/tag': (b, req, ip) => {
      const list = Array.isArray(b.posts) ? b.posts.slice(0, 150) : fail(400, '缺少 posts'), ok = list.filter((x) => x && isId(x.id) && typeof x.t === 'string').map((x) => ({ ...x, t: text(x.t, 300) }));
      let changed = 0;
      if (b.share !== false) for (const x of ok) if (S.sight(x.id, x.t, S.hash(ip), trusted(req), text(x.a, 40))) changed += 1;
      // 新版插件说明过会保存（keep）才存；旧版发来的正文价格只用来算这一次。
      if (b.share !== false && b.keep === true && !trusted(req)) for (const x of ok) { const y = cleanBody(x.body); if (y) S.hear(x.id, y, S.hash(ip)); }
      if (b.share !== false && trusted(req)) for (const x of ok) { const y = cleanBody(x.body); if (y) { delete y.lines; if (Object.keys(y).length) S.learn(x.id, y); } }
      const sellers = {}; for (const a of new Set(ok.map((x) => text(x.a, 40)).filter(Boolean))) { const v = S.votes('seller', a); if (v[0] || v[1]) sellers[a] = v; }
      return { rev: S.rev, changed, rates: { ...C.RATES, ...S.ctx().rates }, posts: Object.fromEntries(ok.map((x) => [x.id, tag(x)])), sellers };
    },
    'GET /api/models': (_, __, ___, u) => C.browse(catalog(), { q: text(u.get('q'), 60), brand: u.get('brand') || '', part: u.get('part') || '', sort: u.get('sort') || 'n', from: Math.max(0, Number(u.get('from')) || 0), limit: Math.min(300, Number(u.get('limit')) || 100) }),
    'GET /api/merchants': () => { const v = brandVotes(); return { merchants: C.shops(catalog()).map((x) => ({ ...x, votes: v[x.id] || [0, 0] })) }; },
    'POST /api/vote': (b, req, ip) => {
      const target = text(b.target, 120), voter = text(b.voter, 40), v = Number(b.v), h = S.hash(ip);
      if (!['model', 'seller'].includes(b.type) || !target || !/^[\w-]{12,40}$/.test(voter) || ![1, 0, -1].includes(v)) fail(400, '投票内容不完整');
      if (b.type === 'model' && !C.known(target)) fail(400, '没有这个机型');
      if (v === 0) S.run('DELETE FROM votes WHERE type=? AND target=? AND voter=?', b.type, target, voter);
      else {
        // 同一个网络下最多三票，防止一个人换编号刷票。
        if (S.get('SELECT count(*) n FROM votes WHERE type=? AND target=? AND ip=? AND voter!=?', b.type, target, h, voter).n >= 3) fail(429, '这个网络对它投过的票太多了');
        S.run('INSERT INTO votes VALUES(?,?,?,?,?,?) ON CONFLICT(type,target,voter) DO UPDATE SET v=excluded.v, ts=excluded.ts', b.type, target, voter, h, v, Date.now());
      }
      S.rev += 1;
      return { votes: S.votes(b.type, target) };
    },
    // 纠错不直接生效，进审核队列。
    'POST /api/correct': (b, req, ip) => {
      // 使用者点了“撤销”：还没审核的那条一并收回。
      if (b.kind === 'withdraw') return { ok: S.run("UPDATE corrections SET status='withdrawn' WHERE id=? AND voter=? AND status='new'", Number(b.id) || 0, text(b.voter, 40)).changes > 0 };
      const kind = ['fix', 'rule', 'alias', 'word', 'model'].includes(b.kind) ? b.kind : fail(400, '不认识的纠错类型'), title = text(b.title, 300);
      const value = kind === 'fix' ? cleanFix(b.value) : kind === 'rule' ? { phrase: text(b.value?.phrase, 40), ...cleanFix(b.value) } : kind === 'alias' ? { from: text(b.value?.from, 120), to: text(b.value?.to, 120) } : kind === 'model' ? { name: text(b.value?.name, 60) } : { word: text(b.value?.word, 30), brand: text(b.value?.brand, 40) };
      if (!value || (kind === 'fix' && !isId(b.post)) || (kind === 'rule' && value.phrase.length < 2) || (kind === 'alias' && !(C.known(value.from) && C.known(value.to))) || (kind === 'model' && value.name.length < 3) || (kind === 'word' && !(value.word.length > 1 && C.BRAND[value.brand]))) fail(400, '纠错内容不完整');
      const id = Number(S.run('INSERT INTO corrections(post,title,kind,value,voter,ip,ts) VALUES(?,?,?,?,?,?,?)', isId(b.post) ? Number(b.post) : null, title, kind, JSON.stringify(value), text(b.voter, 40), S.hash(ip), Date.now()).lastInsertRowid);
      if (trusted(req)) decide(id, true);
      return { id, status: trusted(req) ? '已生效' : '已提交，等维护者确认' };
    },
    'GET /api/admin/queue': (_, req) => { if (!trusted(req)) fail(401, '需要维护口令'); return { corrections: S.all("SELECT id, post, title, kind, value, ts FROM corrections WHERE status='new' ORDER BY id LIMIT 200").map((x) => ({ ...x, value: JSON.parse(x.value) })), merchants: S.all("SELECT name, seen, example FROM merchants WHERE status='待审核' AND seen>1 ORDER BY seen DESC LIMIT 50"), models: S.get("SELECT count(*) n FROM models WHERE status='待审核'").n }; },
    'POST /api/admin/decide': (b, req) => { if (!trusted(req)) fail(401, '需要维护口令'); return { ok: decide(Number(b.id), !!b.accept) }; },
  };
  function decide(id, accept) {
    const c = S.get("SELECT * FROM corrections WHERE id=? AND status='new'", id); if (!c) return false;
    S.run('UPDATE corrections SET status=? WHERE id=?', accept ? 'accepted' : 'rejected', id);
    if (!accept) return true;
    const v = JSON.parse(c.value), put = (kind, key, value) => S.run('INSERT INTO overrides VALUES(?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET value=excluded.value, ts=excluded.ts', kind, key, JSON.stringify(value), Date.now());
    if (c.kind === 'fix') put('fix', String(c.post), v); else if (c.kind === 'rule') { const { phrase, ...rest } = v; put('rule', phrase, rest); } else if (c.kind === 'alias') put('alias', v.from, { to: v.to }); else if (c.kind === 'model') put('model', v.name, { post: c.post }); else put('word', v.word, { brand: v.brand });
    S.reload();
    return true;
  }

  const LIMIT = { '/api/tag': [90, 60], '/api/vote': [30, 3600], '/api/correct': [40, 3600], '/api/admin/queue': [30, 60], '/api/admin/decide': [120, 60] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || ''); // 只监听本机，这个头由 Nginx 传来
    const send = (code, data, extra = {}) => { const s = JSON.stringify(data); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '86400', 'x-content-type-options': 'nosniff', 'cache-control': req.method === 'GET' && code === 200 && !url.pathname.includes('admin') ? 'public, max-age=30' : 'no-store', ...extra }); res.end(s); };
    if (req.method === 'OPTIONS') { send(204, ''); return; }
    try {
      const [max, sec] = LIMIT[url.pathname] || [120, 60];
      if (!allow(S.hash(ip), url.pathname, max, sec)) fail(429, '请求太频繁，稍后再试');
      const m = req.method === 'GET' && url.pathname.match(/^\/api\/models\/(.+)$/);
      if (m) { send(200, detail(decodeURIComponent(m[1]), url.searchParams.get('post') || '')); return; }
      const fn = routes[`${req.method} ${url.pathname}`] || fail(404, '没有这个接口');
      let body = {};
      if (req.method === 'POST') { const parts = []; let size = 0; for await (const c of req) { size += c.length; if (size > 128 * 1024) fail(413, '内容太大'); parts.push(c); } try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch { fail(400, '不是有效的 JSON'); } if (!body || typeof body !== 'object') fail(400, '不是有效的 JSON'); }
      send(200, fn(body, req, ip, url.searchParams));
    } catch (e) { if (!e.code || typeof e.code !== 'number') log(e.stack || e); send(typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : '服务出错' }); }
  });
  const api = { server, S, C, tag, detail, rss: null, seeds: seed };
  return api;
}

async function rates(S, C, log) {
  try { const r = await (await fetch('https://open.er-api.com/v6/latest/CNY', { signal: AbortSignal.timeout(10000) })).json(), out = Object.fromEntries(Object.keys(C.RATES).map((c) => [c, 1 / r.rates[c]])); if (!Object.values(out).every((v) => v > 0)) throw new Error('汇率不完整'); S.meta('rates', JSON.stringify(out)); S.ctx().rates = out; } catch (e) { log(`汇率没取到：${e.message}，沿用上次的`); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'backup') { // node server/server.mjs backup 目录：在线快照，留最近 14 份
    const { DatabaseSync } = await import('node:sqlite'), dir = process.argv[3], out = path.join(dir, `ns-price-${new Date().toISOString().slice(0, 10)}.db`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.rmSync(out, { force: true });
    const db = new DatabaseSync(process.env.NSP_DB, { readOnly: true }); db.exec(`VACUUM INTO '${out.replaceAll("'", "''")}'`); db.close();
    const copy = new DatabaseSync(out, { readOnly: true }), ok = copy.prepare('PRAGMA integrity_check').get().integrity_check, n = copy.prepare('SELECT count(*) n FROM posts').get().n; copy.close(); if (ok !== 'ok') throw new Error(`备份损坏：${ok}`);
    const old = fs.readdirSync(dir).filter((f) => /^ns-price-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -14); for (const f of old) fs.rmSync(path.join(dir, f));
    console.log(`已备份 ${n} 帖到 ${out}`); process.exit(0);
  }
  const app = create({ file: process.env.NSP_DB || path.join(ROOT, 'ns-price.db'), admin: process.env.NSP_ADMIN || '' }), port = Number(process.env.NSP_PORT || 47840);
  if (process.argv[2] === 'import') { // node server/server.mjs import titles.jsonl
    let n = 0; app.S.tx(() => { for (const l of fs.readFileSync(process.argv[3], 'utf8').split('\n')) if (l) { const x = JSON.parse(l); if (app.S.put({ id: x.id, title: x.t, ts: Date.parse(x.d), src: 'corpus' })) n += 1; } });
    app.S.reload(); // 导入后补算种子的日期
    console.log(`导入 ${n} 帖，样本共 ${[...app.S.modelIds().values()].reduce((a, b) => a + b, 0)} 条`); app.S.close();
  } else if (process.argv[2] === 'export') { // 审核通过的纠错，交给 node ns.mjs merge 写回 data/
    const o = app.S.all('SELECT kind, key, value FROM overrides').map((x) => ({ ...x, value: JSON.parse(x.value) })), of = (k) => o.filter((x) => x.kind === k), title = (id) => app.S.get('SELECT title FROM posts WHERE id=?', Number(id))?.title || app.S.get('SELECT title FROM corrections WHERE post=? ORDER BY id DESC', Number(id))?.title;
    console.log(JSON.stringify({ app: 'ns-price', contribution: { words: of('word').map((x) => ({ word: x.key, ...x.value })), rules: of('rule').map((x) => ({ phrase: x.key, ...x.value })), merges: of('alias').map((x) => ({ from: x.key, to: x.value.to })), models: of('model').map((x) => ({ name: x.key, ...x.value })), fixes: of('fix').map((x) => ({ title: title(x.key), kind: x.value.kind, side: x.value.side, model: x.value.model, total: x.value.total === undefined ? undefined : x.value.total && x.value.total.amount, premium: x.value.premium })).filter((x) => x.title) } }, null, 1)); app.S.close();
  } else {
    app.server.listen(port, '127.0.0.1', () => console.log(`已启动 127.0.0.1:${port}`));
    rates(app.S, app.C, console.log); setInterval(() => rates(app.S, app.C, console.log), 12 * 36e5).unref();
    if (process.env.NSP_RSS !== 'off') { app.rss = follow(app.S, app.C); app.rss.start(); }
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { app.rss?.stop(); app.server.close(); app.S.close(); process.exit(0); });
  }
}
