// 数据库和内存索引。帖子是原始记录，样本由帖子和种子算出来，改了词库重启就会全部重算。
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { clock } from './seed.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS merchants(id TEXT PRIMARY KEY, name TEXT, tier TEXT, status TEXT, seen INTEGER DEFAULT 0, example TEXT);
CREATE TABLE IF NOT EXISTS models(id TEXT PRIMARY KEY, merchant TEXT, name TEXT, config TEXT, route TEXT, stock TEXT, note TEXT, status TEXT, first_seen INTEGER);
CREATE TABLE IF NOT EXISTS plans(model TEXT, months INTEGER, cur TEXT, price REAL, promo TEXT, PRIMARY KEY(model, months, price));
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY, title TEXT, latest TEXT, author TEXT, ts INTEGER, body TEXT, sold_at INTEGER DEFAULT 0, src TEXT);
CREATE TABLE IF NOT EXISTS items(post INTEGER, idx INTEGER, model TEXT, months INTEGER, side TEXT, state TEXT, qty INTEGER, relation TEXT, scope TEXT, price REAL, residual REAL, premium REAL, ratio REAL, days INTEGER, PRIMARY KEY(post, idx));
CREATE TABLE IF NOT EXISTS samples(id TEXT PRIMARY KEY, post INTEGER, model TEXT, months INTEGER, side TEXT, sold INTEGER, price REAL, residual REAL, premium REAL, ratio REAL, days INTEGER, est INTEGER, ts INTEGER, sold_at INTEGER, src TEXT);
CREATE INDEX IF NOT EXISTS samples_model ON samples(model, months);
CREATE INDEX IF NOT EXISTS samples_post ON samples(post);
CREATE TABLE IF NOT EXISTS votes(type TEXT, target TEXT, voter TEXT, ip TEXT, v INTEGER, ts INTEGER, PRIMARY KEY(type, target, voter));
CREATE TABLE IF NOT EXISTS corrections(id INTEGER PRIMARY KEY AUTOINCREMENT, post INTEGER, title TEXT, kind TEXT, value TEXT, voter TEXT, ip TEXT, ts INTEGER, status TEXT DEFAULT 'new');
CREATE TABLE IF NOT EXISTS overrides(kind TEXT, key TEXT, value TEXT, ts INTEGER, PRIMARY KEY(kind, key));
CREATE TABLE IF NOT EXISTS sightings(post INTEGER, ip TEXT, title TEXT, ts INTEGER, PRIMARY KEY(post, ip));
CREATE TABLE IF NOT EXISTS bodies(post INTEGER, ip TEXT, body TEXT, ts INTEGER, PRIMARY KEY(post, ip));
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);`;

export function open(file, C, seedRows = []) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=4000;'); db.exec(SCHEMA);
  const q = new Map(), sql = (s) => { if (!q.has(s)) q.set(s, db.prepare(s)); return q.get(s); };
  const all = (s, ...a) => sql(s).all(...a), get = (s, ...a) => sql(s).get(...a), run = (s, ...a) => sql(s).run(...a);
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const meta = (k, v) => { if (v === undefined) return get('SELECT v FROM meta WHERE k=?', k)?.v; run('INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v)); return v; };
  if (!meta('salt')) meta('salt', crypto.randomBytes(16).toString('hex'));
  const salt = meta('salt'), hash = (ip) => crypto.createHash('sha256').update(salt + ip).digest('hex').slice(0, 20); // 只存加盐散列，不存 IP
  // 谁看到了哪一帖：散列里带上帖子编号，只能判断同一帖是不是两个不同的人，不能把一个人看过的帖子连起来。
  const witness = (post, who) => hash(`${post} ${who}`);
  if (meta('witness') !== '1') tx(() => { for (const t of ['sightings', 'bodies']) for (const x of all(`SELECT post, ip FROM ${t}`)) run(`UPDATE ${t} SET ip=? WHERE post=? AND ip=?`, witness(x.post, x.ip), x.post, x.ip); meta('witness', 1); });

  const S = { db, all, get, run, tx, meta, hash, rev: 0, epoch: 0 };
  let ctx = {}, fixes = new Map(); const trades = new Map();
  const cohorts = new Map(), byPost = new Map(), byModel = new Map(); // cohort -> Map(样本编号 -> 样本)；机型 -> 出现过的周期
  // 版本号：一款机型的样本或投票变了，只有用到它的价签和目录行要重算；规则和汇率变了（epoch）才全部重算。
  const vers = new Map(), postVers = new Map(), flagged = new Map(), brands = new Map(), up = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const brandOf = (model) => { if (!brands.has(model)) brands.set(model, C.known(model)?.brand || ''); return brands.get(model); };
  S.changed = (model) => { up(vers, model); up(vers, `b:${brandOf(model)}`); S.rev += 1; };
  S.ver = (k) => vers.get(k) || 0; S.postVer = (id) => postVers.get(Number(id)) || 0;
  S.modelsOf = (brand) => [...byModel.keys()].filter((id) => brandOf(id) === brand);

  function loadCtx() {
    const o = all('SELECT kind, key, value FROM overrides'), of = (k) => o.filter((x) => x.kind === k).map((x) => [x.key, JSON.parse(x.value)]);
    ctx = { rules: of('rule').map(([phrase, v]) => ({ phrase, ...v })), words: of('word').map(([word, v]) => ({ word, ...v })), alias: Object.fromEntries(of('alias').map(([k, v]) => [k, v.to])), rates: JSON.parse(meta('rates') || '{}') };
    fixes = new Map(of('fix')); S.epoch += 1; trades.clear();
  }
  const drop = (post) => { for (const [key, id] of byPost.get(post) || []) { cohorts.get(key)?.delete(id); S.changed(key.slice(0, key.lastIndexOf('@'))); } byPost.delete(post); };
  const add = (row) => { const key = C.cohort(row.model, row.months), post = String(row.post); if (!byModel.has(row.model)) byModel.set(row.model, new Set()); byModel.get(row.model).add(Number(row.months) || 0); if (!cohorts.has(key)) cohorts.set(key, new Map()); cohorts.get(key).set(row.id, row); if (!byPost.has(post)) byPost.set(post, []); byPost.get(post).push([key, row.id]); S.changed(row.model); };

  // body 存的是 RSS 正文原文（raw）和使用者打开帖子时读到的字段。原文每次现算，改进识别后重启就能用上。
  const bodyOf = S.bodyOf = (p) => { if (!p.body) return null; const { raw, ...own } = JSON.parse(p.body); return { ...(raw ? C.parseBody(raw, p.ts || Date.now(), true) : {}), ...own }; };
  const read = (p) => C.parse(p.title, bodyOf(p), fixes.get(String(p.id)), { ...ctx, now: p.ts || Date.now() });
  const seeded = new Set(seedRows.map((r) => r.post));
  seedRows = seedRows.filter((r) => !C.known(r.model)?.vague); // 没写档位的种子不进行情
  function index(p, save = true) {
    const post = String(p.id), parsed = read(p), st = C.stateNow(p.title, p.latest, !!p.sold_at, ctx);
    if (save && !fixes.has(post)) {
      if (st === 'done' && !p.sold_at) { p.sold_at = p.ts || 1; run('UPDATE posts SET sold_at=? WHERE id=?', p.sold_at, p.id); }
      else if (st !== 'done' && p.sold_at) { p.sold_at = 0; run('UPDATE posts SET sold_at=0 WHERE id=?', p.id); }
    }
    if (st === 'void') { parsed.state = 'void'; for (const i of parsed.items) i.state = 'void'; }
    if (p.sold_at || st === 'done') { parsed.state = 'done'; for (const i of parsed.items) i.state = 'done'; }
    if (!seeded.has(post)) drop(post);
    const rows = seeded.has(post) ? [] : C.samplesOf(parsed, { id: post, author: p.author, ts: p.ts, soldAt: p.sold_at }); // 种子里已经人工核过的帖子，以种子为准
    rows.forEach(add);
    if (save) {
      run('DELETE FROM items WHERE post=?', p.id); if (!seeded.has(post)) run('DELETE FROM samples WHERE post=?', p.id);
      if (parsed.kind === 'vps') parsed.items.forEach((i, k) => {
        run('INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', p.id, k, i.model?.id ?? null, i.months || 0, i.side, i.state, i.qty, parsed.relation, i.scope, i.price ?? null, i.residual ?? null, i.premium ?? null, i.ratio ?? null, i.days ?? null);
        // 没见过的机型自动建档，等维护者确认。
        if (i.model?.auto && !i.model.vague) run("INSERT OR IGNORE INTO models VALUES(?,?,?,'','','','','待审核',?)", i.model.id, i.brand, i.model.name, p.ts || Date.now());
      });
      rows.forEach((r) => saveSample(r, 'post'));
    }
    up(postVers, p.id); S.rev += 1;
    return parsed;
  }
  const saveSample = (r, src) => run('INSERT OR REPLACE INTO samples VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', r.id, Number(r.post), r.model, r.months, r.side, r.sold ? 1 : 0, r.price, r.residual, r.premium, r.ratio, r.days, r.est ? 1 : 0, r.ts, r.soldAt, src);

  // 编号落在已知帖子之间的，按前后帖推算日期；比已知最新的还新，就是刚发的；比最早的还早，日期未知。
  const stamp = (id) => S.when(id) || (Number(id) > (get("SELECT max(id) m FROM posts WHERE src!='seen'").m || 0) ? Date.now() : 0);
  const begin = () => {
    loadCtx(); cohorts.clear(); byPost.clear(); byModel.clear(); flagged.clear(); postVers.clear();
    S.when = clock(all("SELECT id, ts FROM posts WHERE ts>0 AND src!='seen'").map((p) => [p.id, p.ts]));
    for (const r of seedRows) { if (!r.dated) r.ts = S.when(r.post); add(r); }
  };
  const saveDict = () => {
    run("DELETE FROM samples WHERE src='seed'"); for (const post of seeded) run('DELETE FROM samples WHERE post=?', Number(post)); run('DELETE FROM plans'); run("DELETE FROM models WHERE status!='待审核'"); run("DELETE FROM merchants WHERE status!='待审核'");
    for (const [id, name, tier] of C.DICT.brands) run("INSERT OR REPLACE INTO merchants(id,name,tier,status) VALUES(?,?,?,'')", id, name, tier);
    for (const m of C.MODELS) { run("INSERT OR REPLACE INTO models VALUES(?,?,?,?,?,?,?,'',0)", m.id, m.brand, m.name, m.config, m.route, m.status, m.note); for (const p of m.plans) run('INSERT OR REPLACE INTO plans VALUES(?,?,?,?,?)', m.id, p.months, p.cur, p.price, p.promo); }
    for (const r of seedRows) saveSample(r, 'seed');
  };
  const again = (p) => { const l = tidy(p.latest), t = l && l !== tidy(p.title) ? C.richer(tidy(p.title), l, ctx) : tidy(p.title); if (t !== p.title || l !== p.latest) { p.title = t; p.latest = l; run('UPDATE posts SET title=?, latest=? WHERE id=?', t, l, p.id); } if (p.src === 'seen') { p.ts = stamp(p.id); run('UPDATE posts SET ts=? WHERE id=?', p.ts, p.id); } index(p); };
  // 之前压着的上报，现在够条件的补记上。
  const settle = () => { for (const s of all('SELECT * FROM sightings')) { const old = get('SELECT * FROM posts WHERE id=?', s.post); if (!old) continue; if (tidy(s.title) === old.latest) run('DELETE FROM sightings WHERE post=? AND ip=?', s.post, s.ip); else saw(old, s.post, s.title, s.ip, s.ip, false, '', s.ts); } };
  // 当场全部重算，导入历史标题和测试用。
  S.reload = (sig = '') => { begin(); tx(() => { saveDict(); for (const p of all('SELECT * FROM posts')) again(p); if (sig) meta('dict', sig); }); if (sig) settle(); };
  let round = 0, version = '';
  // 启动：先用上次算好的样本建索引，不到一秒就能应答；词库变了再从最新的帖子开始一小批一小批重算，期间照常应答。
  S.start = (sig) => {
    begin(); version = sig;
    for (const r of all("SELECT s.*, p.title, p.author FROM samples s JOIN posts p ON p.id=s.post WHERE s.src='post'")) if (!seeded.has(String(r.post))) add({ id: r.id, post: String(r.post), model: r.model, months: r.months, side: r.side, sold: !!r.sold, price: r.price, residual: r.residual, premium: r.premium, ratio: r.ratio, days: r.days, est: r.est, author: r.author || '', ts: r.ts, soldAt: r.sold_at, title: C.clean(r.title), note: '' });
    return meta('dict') === sig ? Promise.resolve(0) : S.rebuild();
  };
  S.rebuild = async (size = 20) => {
    const me = round += 1, ids = all('SELECT id FROM posts ORDER BY id DESC'); tx(saveDict);
    for (let i = 0; i < ids.length; i += size) { tx(() => { for (const { id } of ids.slice(i, i + size)) again(get('SELECT * FROM posts WHERE id=?', id)); }); await new Promise((r) => { setImmediate(r); }); if (S.closed || me !== round) return i; }
    if (version) meta('dict', version); settle(); return ids.length;
  };
  // 维护者确认了一条纠错：单帖和合并只重算受影响的帖子，规则和俗称可能影响任何标题，放到后台重算。
  S.apply = (kind, key) => {
    loadCtx(); if (kind === 'rule' || kind === 'word') return S.rebuild();
    const list = kind === 'fix' ? all('SELECT * FROM posts WHERE id=?', Number(key)) : kind === 'alias' ? all('SELECT * FROM posts WHERE id IN (SELECT post FROM items WHERE model=?)', key) : [];
    tx(() => { for (const p of list) again(p); }); return Promise.resolve(list.length);
  };
  // 只为核对来源留的记录不长存：没凑够两个来源的标题留 14 天，只有一个人读到的正文价格留 60 天。
  S.sweep = (now = Date.now()) => run('DELETE FROM sightings WHERE ts<?', now - 14 * 864e5).changes + run('DELETE FROM bodies WHERE ts<?', now - 60 * 864e5).changes;

  const tidy = (t) => String(t || '').replace(/\s+/g, ' ').trim(); // 页面上连续空格显示成一个，库里也这样存，才对得上
  // 新帖入库；已有的帖子只在标题变了时更新。
  S.put = ({ id, title, author = '', ts = 0, body = null, src = 'rss' }) => {
    title = tidy(title);
    const old = get('SELECT * FROM posts WHERE id=?', Number(id));
    if (old) {
      if (src === 'corpus') { if (!old.ts && ts) run('UPDATE posts SET ts=? WHERE id=?', ts, old.id); return null; } // 历史标题停在发帖时，不能盖掉后来查到的“已出”
      if (!old.ts && ts) run('UPDATE posts SET ts=?, author=?, body=coalesce(?, body) WHERE id=?', ts, author, body, old.id); else if (old.latest === title && (!body || (old.body && old.body.includes('"raw"')))) return null;
      if (body && old.body) body = old.body.includes('"raw"') ? null : body;
      return S.retitle(old, title, body);
    }
    const p = C.parse(title, bodyOf({ body, ts }), null, { ...ctx, now: ts });
    if (p.kind === 'other' || p.side === 'other') { if (p.side !== 'other') S.stranger(p.title); return null; }
    if (p.kind === 'vps' && !p.brands.length) S.stranger(p.title);
    run('INSERT INTO posts VALUES(?,?,?,?,?,?,?,?)', Number(id), title, title, author, ts, body, p.state === 'done' ? ts || Date.now() : 0, src);
    return index(get('SELECT * FROM posts WHERE id=?', Number(id)));
  };
  // 卖家常把标题改成只剩“已出”，价格型号都没了；保留信息更全的那一版，另记成交时间。
  S.retitle = (old, title, body = null) => {
    const keep = C.richer(old.title, title, ctx), sold = C.stateNow(keep, title, !!old.sold_at, ctx) === 'done' ? old.sold_at || Date.now() : 0;
    run('UPDATE posts SET title=?, latest=?, sold_at=?, body=coalesce(?, body) WHERE id=?', keep, title, sold, body, old.id);
    return index(get('SELECT * FROM posts WHERE id=?', old.id));
  };
  // 维护者打开帖子时读到的正文价格，存下来，列表里也能直接算出溢价。
  S.learn = (id, body) => {
    const p = get('SELECT * FROM posts WHERE id=?', Number(id)); if (!p || !body) return false;
    const old = p.body ? JSON.parse(p.body) : {}, next = JSON.stringify({ ...old, ...body }); if (next === JSON.stringify(old)) return false;
    run('UPDATE posts SET body=? WHERE id=?', next, p.id); index({ ...p, body: next }); return true;
  };
  // 使用者打开帖子时读到的价格。一个人读到的只用来给大家显示这一帖；两个来源读到一样的，才写进正文、参与行情。
  // 只存几个数字和日期，不存正文原文。每个来源每天最多 60 帖，每帖最多留 5 个来源。
  const heardToday = new Map(), same = (b) => JSON.stringify(['total', 'premium', 'residual', 'renew', 'fee', 'expiry'].map((k) => b[k] ?? null));
  S.hear = (id, body, who) => {
    const p = get('SELECT id, body FROM posts WHERE id=?', Number(id)), ip = witness(Number(id), who); if (!p) return false;
    const { days, lines, ...b } = body; if (days != null && !b.expiry) b.expiry = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
    if (!Object.keys(b).length) return false;
    const mine = get('SELECT body FROM bodies WHERE post=? AND ip=?', p.id, ip); if (mine && same(JSON.parse(mine.body)) === same(b)) return false;
    const k = `${Math.floor(Date.now() / 864e5)} ${who}`, n = (heardToday.get(k) || 0) + 1; if (heardToday.size > 5000) heardToday.clear(); heardToday.set(k, n); if (n > 60) return false;
    run('INSERT INTO bodies VALUES(?,?,?,?) ON CONFLICT(post, ip) DO UPDATE SET body=excluded.body, ts=excluded.ts', p.id, ip, JSON.stringify(b), Date.now());
    run('DELETE FROM bodies WHERE post=? AND ip NOT IN (SELECT ip FROM bodies WHERE post=? ORDER BY ts DESC LIMIT 5)', p.id, p.id);
    if (all('SELECT body FROM bodies WHERE post=?', p.id).filter((x) => same(JSON.parse(x.body)) === same(b)).length >= 2) { S.learn(p.id, b); run('DELETE FROM bodies WHERE post=?', p.id); }
    up(postVers, p.id); S.rev += 1; return true;
  };
  S.heard = (id) => { const x = get('SELECT body FROM bodies WHERE post=? ORDER BY ts DESC LIMIT 1', Number(id)); return x ? JSON.parse(x.body) : null; };
  // 使用者浏览时看到标题变了。陌生人的上报要两个不同来源才算数，机主自己的一次就够。
  const isTrade = (t) => { // 同一批老帖会被反复浏览到，判断过的标题记住
    if (!trades.has(t)) { if (trades.size > 3000) trades.clear(); const p = C.parse(t, null, null, ctx); trades.set(t, p.kind === 'vps' && (p.side === 'sell' || p.side === 'buy') && p.items.some((i) => i.model)); }
    return trades.get(t);
  };
  // 只改了“出 → 已出”，别的字一个没动，伪造也改不了价格，一个人看到就算；每个来源每天最多 80 条。
  const bare = (t) => C.clean(t).replace(/\s+\d{1,3}$/, '').replace(/已|秒|收到|出|收|售|卖|无|没|掉|了|完|完成|交易中|暂无|[\s\[\]【】()（）「」『』{}|:：,，.。!！~-]/g, '').toLowerCase(), daily = new Map();
  const onlyState = (old, title) => { const a = bare(old.latest); return a.length >= 4 && a === bare(title) && ['done', 'void'].includes(C.stateOf(title)) && ['open', 'pending'].includes(C.stateOf(old.latest)); };
  const quota = (ip) => { const k = `${Math.floor(Date.now() / 864e5)} ${ip}`; if (daily.size > 5000) daily.clear(); const n = (daily.get(k) || 0) + 1; daily.set(k, n); return n <= 80; };
  S.sight = (id, title, who, trusted, author = '') => saw(get('SELECT * FROM posts WHERE id=?', Number(id)), id, title, witness(Number(id), who), who, trusted, author);
  function saw(old, id, title, ip, who, trusted = false, author = '', ts = Date.now()) { // ts：重新核对旧上报时沿用当时的时间，到期照样清掉
    title = tidy(title); if (old && title.replace(/ \d{1,3}$/, '') === old.latest) title = old.latest; // 有的页面会在标题后面带一个角标数字
    if (old && trusted && author && !old.author) { S.run('UPDATE posts SET author=? WHERE id=?', author, old.id); old.author = author; if (old.latest === title) index(old); } // 补上发帖人，才能看出同一人又收又出
    if (old ? old.latest === title : !isTrade(title)) return false;
    run('INSERT INTO sightings VALUES(?,?,?,?) ON CONFLICT(post, ip) DO UPDATE SET title=excluded.title, ts=excluded.ts', Number(id), ip, title, ts);
    if (!trusted && get('SELECT count(*) n FROM sightings WHERE post=? AND title=?', Number(id), title).n < 2 && !(old && onlyState(old, title) && quota(who))) return false;
    // 库里没有的老帖也照样收，日期按编号推算，历史就这样慢慢补全。
    if (old) S.retitle(old, title); else S.put({ id, title, author, ts: stamp(id), src: 'seen' });
    run('DELETE FROM sightings WHERE post=?', Number(id));
    return true;
  }
  // 不认识的商家：从标题里取最像名字的词，攒到“待审核”，由维护者决定要不要收进词库。
  S.stranger = (title) => {
    if (C.parse(title).kind !== 'vps') return;
    const w = (title.toLowerCase().match(/[a-z][a-z0-9.]{3,}|[\u4e00-\u9fff]{1,3}云/g) || []).map((x) => x.replace(/\.$/, '')).find((x) => !/^(?:push|https?|ipv[46]|nvme|ryzen|epyc|intel|xeon|kvm|premium|basic|mini|nano|tiny|euser|year|month|price|root|server|vps|native|isp|gbps|mbps|usd|nodeseek)$/.test(x) && !C.DICT.tokens.some(([, , src]) => new RegExp(src, 'i').test(x)));
    if (w) run("INSERT INTO merchants(id,name,tier,status,seen,example) VALUES(?,?,'','待审核',1,?) ON CONFLICT(id) DO UPDATE SET seen=seen+1 WHERE status='待审核'", w, w, title.slice(0, 120));
  };

  // months 为 null 时取这款的所有周期。这一款没变时直接给上次标好的，拿到的人只读不改。
  S.rows = (model, months) => {
    const v = S.ver(model); let c = flagged.get(model); if (!c || c.v !== v) flagged.set(model, c = { v, by: new Map() });
    if (!c.by.has(months)) c.by.set(months, C.flag((months === null ? S.cycles(model) : [months]).flatMap((m) => [...(cohorts.get(C.cohort(model, m)) || new Map()).values()]).map((x) => ({ ...x, doubt: undefined, dup: undefined }))));
    return c.by.get(months);
  };
  S.cycles = (model) => [...(byModel.get(model) || [])].filter((m) => cohorts.get(C.cohort(model, m))?.size).sort((a, b) => a - b);
  S.modelIds = () => { const n = new Map(); for (const [k, v] of cohorts) if (v.size) { const id = k.slice(0, k.lastIndexOf('@')); n.set(id, (n.get(id) || 0) + v.size); } return n; };
  S.ctx = () => ctx; S.fixes = () => fixes;
  S.votes = (type, target) => { const r = get('SELECT coalesce(sum(v=1),0) up, coalesce(sum(v=-1),0) down FROM votes WHERE type=? AND target=?', type, target); return [r.up, r.down]; };
  S.close = () => { S.closed = true; db.close(); };
  return S;
}
