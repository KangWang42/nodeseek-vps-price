// 后端接口测试：真实 HTTP、内存数据库、真实种子。
import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from '../server/server.mjs';
import { follow } from '../server/rss.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const ADMIN = 'test-admin-token', app = create({ admin: ADMIN, log: () => {} });
await new Promise((r) => { app.server.listen(0, '127.0.0.1', r); });
test.after(() => { app.server.close(); app.S.close(); });
const base = `http://127.0.0.1:${app.server.address().port}`;
const call = async (path, body, { ip = '1.1.1.1', admin } = {}) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...(admin ? { authorization: `Bearer ${ADMIN}` } : {}) }, body: body && JSON.stringify(body) }); return { status: r.status, cors: r.headers.get('access-control-allow-origin'), json: await r.json() }; };
const voter = (n) => `voter-000000-${n}`;

test('已整理的 285 条种子均能读取，机型分开统计', async () => {
  assert.equal(app.seeds.rows.filter((r) => r.id.includes('#s')).length, 285); assert.deepEqual(app.seeds.skipped, []);
  for (const [id, pool] of [['bero-49', 'deal'], ['bero-12', 'deal'], ['ppf-lift-s-f', 'bid'], ['ppf-lift-s1', 'bid'], ['ppf-lift-s2', 'deal']]) {
    const { json } = await call(`/api/models/${id}`), c = json.cohorts.find((x) => x.group[pool].premium?.n >= 2); assert.ok(c, id);
    for (const s of c.group[pool].premium.ids) assert.ok(c.samples.some((x) => x.id === s), '中位数能追到样本'); assert.ok(c.samples.every((x) => x.model === id && x.months === c.months));
  }
});

test('人工种子按备注迁移，未写档位和含余额的交易不参与统计', () => {
  const samples = (id) => app.seeds.rows.filter((x) => x.post === id);
  for (const id of ['1021545', '1107855']) assert.equal(samples(id)[0].model, 'lazycat-pavlov-nano-3');
  for (const id of ['727525', '975954']) assert.ok(samples(id).some((x) => x.model === 'bestvm-us-pro-7'));
  assert.equal(samples('1057288')[0].off, 1);
  assert.equal(app.S.get('SELECT count(*) AS n FROM samples WHERE post IN (1040154,687246)').n, 0);
});

test('整页一次请求，跨域可用，零样本没有结论词', async () => {
  const r = await call('/api/tag', { posts: [{ id: 1, t: '溢价150出 bero 12o' }, { id: 2, t: '收PPF LIFT 创始人s+150，收S1+100' }, { id: 3, t: '出几个域名' }, { id: 4, t: '100出 zouter us 特殊款' }, { id: 'x', t: '坏的' }] });
  assert.equal(r.cors, '*'); assert.deepEqual(Object.keys(r.json.posts), ['1', '2', '3', '4']);
  assert.equal(r.json.posts[1].tag.label, '市场价'); assert.equal(r.json.posts[2].cards.length, 2); assert.equal(r.json.posts[3].tag, null); assert.doesNotMatch(r.json.posts[4].tag.label, /好价|市场价|偏贵|低价/);
});

test('RSS 新帖入库；标题删得只剩“已出”的，要两个来源确认才算成交', async () => {
  const xml = (t) => `<rss><item><title><![CDATA[${t}]]></title><link>https://www.nodeseek.com/post-900001-1</link><dc:creator>甲</dc:creator><category>trade</category><pubDate>${new Date().toUTCString()}</pubDate><description>续费 12欧/年</description></item></rss>`;
  const f = follow(app.S, app.C, { log: () => {}, fetcher: async () => new Response(xml('溢价130出 bero 12o')) }); await f.tick(); f.stop();
  assert.equal(f.info.added, 1); const sold = () => app.S.rows('bero-12', 12).find((x) => x.post === '900001')?.sold; assert.equal(sold(), false);
  const see = (ip, admin) => call('/api/tag', { posts: [{ id: 900001, t: '已出' }] }, { ip, admin });
  await see('2.2.2.2'); await see('2.2.2.2'); assert.equal(sold(), false); const r = await see('3.3.3.3'); assert.equal(sold(), true); assert.equal(r.json.posts[900001].tag.label, '已出'); assert.equal(r.json.posts[900001].tag.show, '+¥130');
  assert.ok(app.S.get('SELECT sold_at FROM posts WHERE id=900001').sold_at > 0);
});

test('只加了状态词、别的字没动的，一个来源就算；改了价格的仍要两个来源', async () => {
  const see = (id, t, ip) => call('/api/tag', { posts: [{ id, t }] }, { ip }), latest = (id) => app.S.get('SELECT latest FROM posts WHERE id=?', id).latest, now = Date.now();
  app.S.put({ id: 900011, title: '【出】溢价120出  bero 12o', ts: now, src: 'rss' }); app.S.put({ id: 900012, title: '【出】溢价120出 bero 12o', ts: now, src: 'rss' });
  assert.equal(latest(900011), '【出】溢价120出 bero 12o'); // 连续空格归成一个，才和页面上读到的对得上
  await see(900011, '【已出】溢价120出 bero 12o', '7.0.0.1'); assert.equal(app.S.rows('bero-12', 12).find((x) => x.post === '900011')?.sold, true);
  await see(900012, '【已出】溢价20出 bero 12o', '7.0.0.1'); assert.equal(latest(900012), '【出】溢价120出 bero 12o');
  for (let i = 0; i < 85; i++) app.S.put({ id: 910000 + i, title: `【出】溢价${100 + i}出 bero 49o`, ts: now, src: 'rss' });
  await see(910000, '【已出】溢价100出 bero 49o', '7.0.0.2'); await call('/api/tag', { posts: Array.from({ length: 84 }, (_, i) => ({ id: 910001 + i, t: `【已出】溢价${101 + i}出 bero 49o` })) }, { ip: '7.0.0.2' });
  assert.equal(Array.from({ length: 85 }, (_, i) => latest(910000 + i)).filter((t) => t.startsWith('【已出】')).length, 80); // 每个来源每天最多 80 条
});

test('库里没有的老帖：两个来源看到同一标题才收', async () => {
  const see = (ip) => call('/api/tag', { posts: [{ id: 890001, t: '【已出】溢价140出 bero 12o', a: '乙' }] }, { ip }), has = () => app.S.rows('bero-12', 12).some((x) => x.post === '890001');
  await see('21.0.0.1'); assert.equal(has(), false); await see('21.0.0.2'); assert.equal(has(), true);
  await call('/api/tag', { share: false, posts: [{ id: 890002, t: '溢价140出 bero 12o' }] }, { ip: '21.0.0.3', admin: true }); assert.equal(app.S.get('SELECT 1 x FROM posts WHERE id=890002'), undefined);
});

test('多台帖可以只改其中一台，撤销会收回纠错', async () => {
  const r = await call('/api/tag', { posts: [{ id: 78, t: '出 bero 49o +200、bero 12o +100', fix: { items: { 1: { model: 'bero-89', premium: 80 } } } }] }); assert.deepEqual(r.json.posts[78].cards.map((c) => [c.model.id, c.premium]), [['bero-49', 200], ['bero-89', 80]]);
  const c = await call('/api/correct', { kind: 'fix', post: 78, value: { items: { 1: { model: 'bero-89' } } }, voter: voter(3) }); assert.equal((await call('/api/correct', { kind: 'withdraw', id: c.json.id, voter: voter(9) })).json.ok, false); assert.equal((await call('/api/correct', { kind: 'withdraw', id: c.json.id, voter: voter(3) })).json.ok, true);
});

test('RSS 出错会退避', async () => { const f = follow(app.S, app.C, { every: 45, log: () => {}, fetcher: async () => new Response('', { status: 403 }) }); await f.tick(); f.stop(); assert.equal(f.info.wait, 90); assert.match(f.info.error, /403/); });

test('投票：一人一票，可改可撤，同一网络有上限', async () => {
  const v = (n, val, ip = '5.5.5.5') => call('/api/vote', { type: 'model', target: 'bero-12', v: val, voter: voter(n) }, { ip });
  assert.deepEqual((await v(1, 1)).json.votes, [1, 0]); assert.deepEqual((await v(1, -1)).json.votes, [0, 1]); assert.deepEqual((await v(1, 0)).json.votes, [0, 0]);
  for (const n of [1, 2, 3]) await v(n, 1); assert.equal((await v(4, 1)).status, 429); assert.deepEqual((await v(4, 1, '6.6.6.6')).json.votes, [4, 0]);
  assert.equal((await call('/api/vote', { type: 'model', target: '没有', v: 1, voter: voter(1) })).status, 400);
  await call('/api/vote', { type: 'seller', target: '甲', v: 1, voter: voter(1) }); assert.deepEqual((await call('/api/tag', { posts: [{ id: 1, t: '出 bero 12o', a: '甲' }] })).json.sellers, { 甲: [1, 0] });
});

test('纠错先进队列，审核后才生效', async () => {
  const tag = async () => (await call('/api/tag', { posts: [{ id: 77, t: '100出一台神秘小鸡 bero' }] })).json.posts[77].cards[0].model.id;
  const before = await tag(), c = await call('/api/correct', { kind: 'fix', post: 77, title: 'x', value: { model: 'bero-12' }, voter: voter(1) }); assert.equal(await tag(), before);
  assert.equal((await call('/api/admin/queue')).status, 401); assert.equal((await call('/api/admin/decide', { id: c.json.id, accept: true })).status, 401);
  const q = await call('/api/admin/queue', null, { admin: true }); assert.ok(q.json.corrections.some((x) => x.id === c.json.id));
  await call('/api/admin/decide', { id: c.json.id, accept: true }, { admin: true }); assert.equal(await tag(), 'bero-12');
  assert.equal((await call('/api/correct', { kind: 'word', value: { word: '测试外号', brand: 'nope' } })).status, 400);
});

test('坏请求不会让服务出错，也有限流', async () => {
  const raw = await fetch(`${base}/api/tag`, { method: 'POST', body: '{坏' }); assert.equal(raw.status, 400); assert.equal((await call('/api/tag', {})).status, 400); assert.equal((await call('/api/models/%E6%B2%A1%E6%9C%89')).status, 404); assert.equal((await call('/api/nope')).status, 404);
  assert.equal((await call('/api/tag', { posts: [{ id: 5, t: '出 bero 12o', fix: { model: '__proto__', total: 'x', kind: 5 } }] })).status, 200);
  const codes = await Promise.all(Array.from({ length: 100 }, () => call('/api/tag', { posts: [] }, { ip: '9.9.9.9' }).then((r) => r.status))); assert.ok(codes.includes(429)); assert.ok(codes.includes(200));
});

test('机型库：按商家、行情多少分页，商家汇总和机型对得上', async () => {
  const get = async (q) => (await call(`/api/models?${q}`)).json, all = await get('limit=300'), ready = await get('part=ready&limit=300&sort=deal');
  assert.equal(ready.models.length, Math.min(300, ready.ready)); assert.equal(all.total, ready.ready + ready.few); assert.ok(ready.models.every((m) => [...m.cycles, m.all].some((c) => c && (c.deal || c.ask || c.bid))));
  for (let i = 1; i < ready.models.length; i += 1) assert.ok(ready.models[i - 1].sold >= ready.models[i].sold);
  const one = await get('part=ready&from=1&limit=1&sort=deal'); assert.equal(one.models[0].id, ready.models[1].id);
  const { merchants } = (await call('/api/merchants')).json, m = merchants[0], own = await get(`brand=${m.id}&limit=300`);
  assert.ok(own.models.every((x) => x.brand === m.id)); assert.equal(own.models.reduce((a, x) => a + x.n, 0), m.samples); assert.equal(m.deal + m.ask + m.bid, m.samples); assert.equal(all.brands.find((b) => b.id === m.id).n, m.samples);
  assert.equal((await get('q=%E5%A4%A7%E5%A6%88')).models.every((x) => x.brand === 'dmit'), true); assert.deepEqual((await get('q=zzzz%E6%B2%A1%E6%9C%89')).models, []);
});

test('维护者打开过的帖子，正文溢价存下来，列表直接显示；别人带来的正文不入库', async () => {
  const t = '总价310出 VMR L2 年付45刀', id = 900101, list = () => call('/api/tag', { posts: [{ id, t }], share: false }, { ip: '7.7.7.7' }).then((r) => r.json.posts[id].cards[0].premium);
  app.S.put({ id, title: t, ts: Date.now() }); assert.equal(await list(), null);
  await call('/api/tag', { posts: [{ id, t, body: { residual: 5 } }] }, { ip: '8.8.8.8' }); assert.equal(await list(), null);
  await call('/api/tag', { posts: [{ id, t, body: { residual: 106, premium: '坏', lines: ['x'] } }] }, { admin: true }); assert.equal(await list(), 204);
  assert.deepEqual(JSON.parse(app.S.get('SELECT body FROM posts WHERE id=?', id).body), { residual: 106 });
});

test('RSS 正文原文入库，溢价当场算出；重导历史标题不会抹掉已出', () => {
  const now = Date.now(); app.S.put({ id: 900102, title: '总价310出 VMR L2 年付45刀', ts: now, body: JSON.stringify({ raw: '配置2C2G剩余价值:106元溢价204元' }) });
  assert.equal(app.S.get('SELECT premium FROM samples WHERE post=900102').premium, 204);
  app.S.put({ id: 900103, title: '【已出】溢价130出 bero 12o', ts: now }); app.S.put({ id: 900103, title: '溢价130出 bero 12o', ts: now, src: 'corpus' }); assert.ok(app.S.get('SELECT sold_at FROM posts WHERE id=900103').sold_at > 0);
});

test('看到很老的帖子，日期记未知，不当成今天发的；撤回不算成交', () => {
  app.S.sight(4492, '【已出】溢价50出 bero 12o', '1.1.1.1', true); assert.equal(app.S.get('SELECT ts FROM posts WHERE id=4492').ts, 0);
  app.S.put({ id: 900104, title: '溢价130出 bero 12o', ts: Date.now() }); app.S.sight(900104, '溢价130出 bero 12o 不出了', '1.1.1.1', true);
  assert.equal(app.S.get('SELECT sold_at FROM posts WHERE id=900104').sold_at, 0); assert.equal(app.S.get('SELECT count(*) n FROM samples WHERE post=900104').n, 0);
});

test('打开帖子读到的正文价格：一个来源只用来显示，两个一致才进行情；没说明过的旧版、关掉共享的不存', async () => {
  const id = 930001, T = '出一台 bero 12o', now = Date.now(); app.S.put({ id, title: T, ts: now, src: 'rss' });
  const body = { total: { amount: 260, cur: 'CNY' }, days: 200, lines: ['正文原文'] }, send = (ip, more = {}, b = body) => call('/api/tag', { posts: [{ id, t: T, body: b }], keep: true, ...more }, { ip });
  const price = async () => (await call('/api/tag', { posts: [{ id, t: T }] }, { ip: '31.9.9.9' })).json.posts[id].cards[0].price, stored = () => app.S.all('SELECT body FROM bodies WHERE post=?', id), sample = () => app.S.rows('bero-12', null).find((x) => x.post === String(id));
  await send('31.0.0.1', { keep: undefined }); await send('31.0.0.1', { share: false }); assert.equal(stored().length, 0); assert.equal(await price(), null);
  await send('31.0.0.1'); await send('31.0.0.1'); assert.equal(stored().length, 1); assert.doesNotMatch(stored()[0].body, /正文原文|lines|days/); assert.match(stored()[0].body, /expiry/);
  assert.equal(await price(), 260); assert.equal(sample(), undefined);
  await send('31.0.0.2', {}, { total: { amount: 9999, cur: 'CNY' } }); assert.equal(sample(), undefined);
  await send('31.0.0.3'); assert.equal(stored().length, 0); assert.equal(sample().price, 260); assert.equal(await price(), 260);
  await call('/api/tag', { posts: [{ id: 930002, t: T, body }], keep: true }, { ip: '31.0.0.4' }); assert.equal(app.S.all('SELECT 1 FROM bodies WHERE post=930002').length, 0); // 库里没有的帖子不存
});

test('已无/已🈚️单源状态变更生效、正文报价在列表显示、重算补齐历史 sold_at', async () => {
  const id = 940001, now = Date.now();
  app.S.put({ id, title: '出 taxi lax v6only', ts: now, body: JSON.stringify({ raw: '玩不来¥65出' }), src: 'rss' });
  const r1 = await call('/api/tag', { posts: [{ id, t: '【已🈚️】 taxi lax v6only' }] }, { ip: '41.0.0.1' });
  const v = r1.json.posts[id];
  assert.equal(v.state, 'done');
  assert.equal(v.tag.label, '已出');
  assert.equal(v.tag.show, '¥65');
  assert.equal(v.cards[0].model.id, 'vpstaxi-lax-v6');
  assert.equal(v.tag.renew.show, '$6/年');
  assert.ok(app.S.get('SELECT sold_at FROM posts WHERE id=?', id).sold_at > 0);
  // 模拟旧版已存下 latest 但 sold_at=0 的历史记录：reload 后自动补齐
  app.S.run('UPDATE posts SET sold_at=0 WHERE id=?', id);
  app.S.reload('');
  assert.ok(app.S.get('SELECT sold_at FROM posts WHERE id=?', id).sold_at > 0);
  assert.equal(app.S.rows('vpstaxi-lax-v6', 12).find((x) => x.post === String(id))?.sold, true);
});

test('价签缓存：来了新帖只重算同款的，占用封顶，最久没用的先丢', async () => {
  const T = [{ id: 950001, t: '溢价150出 bero 12o' }, { id: 950002, t: '溢价30出 DMIT LAX EB.CORONA 49.9刀/年' }], get = async () => (await call('/api/tag', { share: false, posts: T }, { ip: '51.0.0.1' })).json.posts;
  await get(); let s = app.stats(); const first = await get(); assert.equal(app.stats().hit - s.hit, 2);
  app.S.put({ id: 950003, title: '【已出】溢价199出 bero 12o', ts: Date.now(), src: 'rss' }); s = app.stats(); const next = await get(), now = app.stats();
  assert.equal(now.hit - s.hit, 1); assert.equal(now.miss - s.miss, 1); assert.deepEqual(next[950002], first[950002]); assert.equal(next[950001].cards[0].n, first[950001].cards[0].n + 1);
  assert.deepEqual(next[950001], JSON.parse(JSON.stringify(app.tag(T[0])))); // 缓存里的和现算的一样
  const small = create({ log: () => {}, cap: 40000 }); await new Promise((r) => { small.server.listen(0, '127.0.0.1', r); });
  for (let i = 0; i < 6; i++) await fetch(`http://127.0.0.1:${small.server.address().port}/api/tag`, { method: 'POST', body: JSON.stringify({ share: false, posts: Array.from({ length: 20 }, (_, k) => ({ id: 960000 + i * 20 + k, t: `溢价${100 + i * 20 + k}出 bero 12o` })) }) });
  const full = small.stats(); assert.ok(full.n > 2 && full.n < 60, `留了 ${full.n} 条`); small.server.close(); small.S.close();
});

test('重启先用上次算好的样本应答，词库变了在后台重算，结果和当场全部重算一致', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsp-')), file = path.join(dir, 't.db'), now = Date.now(), open = (more) => create({ file, log: () => {}, ...more }), pick = (S) => ['bero-12', 'bero-49', 'dmit-lax-eb-corona'].map((m) => S.rows(m, null).map(({ title, est, note, ...x }) => ({ ...x, est: !!est })).sort((a, b) => (a.id < b.id ? -1 : 1)));
  let a = open(); for (let i = 0; i < 60; i++) a.S.put({ id: 970000 + i, title: `${i % 3 ? '【出】' : '【已出】'}溢价${100 + i}出 ${i % 2 ? 'bero 12o' : 'bero 49o'}`, author: `u${i}`, ts: now - i * 36e5, src: 'rss' }); a.S.reload(); const want = pick(a.S); a.S.close();
  let b = open({ lazy: true }); assert.deepEqual(pick(b.S), want); assert.equal(await b.ready, 0); // 词库没变：直接可用，不重算
  b.S.run("UPDATE samples SET premium=1 WHERE post=970001"); b.S.meta('dict', '旧词库'); b.S.close();
  b = open({ lazy: true }); assert.equal(b.S.rows('bero-12', null).find((x) => x.post === '970001').premium, 1); // 还没轮到重算的先用旧结果
  assert.ok(await b.ready >= 60); assert.deepEqual(pick(b.S), want); assert.notEqual(b.S.meta('dict'), '旧词库'); b.S.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('通过一条纠错只重算受影响的帖子；俗称在后台重算，不堵住接口', async () => {
  const now = Date.now(); app.S.put({ id: 980001, title: '溢价88出一台 小绿盒 小鸡 12o', ts: now, src: 'rss' }); app.S.put({ id: 980002, title: '溢价77出 bero 12o', ts: now, src: 'rss' });
  const model = (id) => app.S.get('SELECT model FROM items WHERE post=?', id)?.model, send = async (kind, value, post) => { const c = await call('/api/correct', { kind, value, post, title: 'x', voter: voter(1) }); await call('/api/admin/decide', { id: c.json.id, accept: true }, { admin: true }); };
  await send('fix', { model: 'bero-49' }, 980002); assert.equal(model(980002), 'bero-49'); assert.equal(app.S.rows('bero-49', null).some((x) => x.post === '980002'), true); assert.equal(app.S.rows('bero-12', null).some((x) => x.post === '980002'), false);
  await send('word', { word: '小绿盒', brand: 'bero' }); assert.equal((await call('/api/health')).status, 200);
  for (let i = 0; i < 200 && model(980001) !== 'bero-12'; i++) await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(model(980001), 'bero-12');
});

test('来源散列按帖子分开，连不起一个人看过哪些帖；到期的来源记录会清掉', async () => {
  const see = (id) => call('/api/tag', { posts: [{ id, t: `【已出】溢价${id % 100}出 bero 12o` }] }, { ip: '61.0.0.1' }); await see(985001); await see(985002);
  const rows = app.S.all('SELECT post, ip FROM sightings WHERE post IN (985001, 985002)'); assert.equal(rows.length, 2); assert.notEqual(rows[0].ip, rows[1].ip);
  app.S.run('UPDATE sightings SET ts=? WHERE post=985001', Date.now() - 15 * 864e5); assert.ok(app.S.sweep() >= 1); assert.equal(app.S.all('SELECT 1 FROM sightings WHERE post IN (985001, 985002)').length, 1);
});

test('重新核对旧上报不刷新它的时间，到期照样清掉', async () => {
  app.S.put({ id: 986001, title: '溢价33出 bero 12o', ts: Date.now(), src: 'rss' }); await call('/api/tag', { posts: [{ id: 986001, t: '溢价33出 bero 49o' }] }, { ip: '62.0.0.1' });
  const at = Date.now() - 13 * 864e5, ts = () => app.S.get('SELECT ts FROM sightings WHERE post=986001')?.ts; app.S.run('UPDATE sightings SET ts=? WHERE post=986001', at);
  app.S.reload('换过的词库'); assert.equal(ts(), at); app.S.sweep(Date.now() + 2 * 864e5); assert.equal(ts(), undefined);
});

test('识别改进后，留哪一版标题也重新判断', () => {
  app.S.put({ id: 988001, title: '1900收ovh 独立服务器 KS-LE-6', ts: Date.now(), src: 'rss' }); app.S.run('UPDATE posts SET latest=? WHERE id=988001', '1700慢收ovh 独立服务器 KS-LE-6');
  app.S.reload('又换过的词库'); assert.equal(app.S.get('SELECT title FROM posts WHERE id=988001').title, '1700慢收ovh 独立服务器 KS-LE-6');
});

test('标题改成“封贴”的不再算在售；已出以后再封贴的，仍算成交', () => {
  const now = Date.now(), pool = (id) => app.S.rows('bero-12', null).find((x) => x.post === String(id)), edit = (id, t) => app.S.retitle(app.S.get('SELECT * FROM posts WHERE id=?', id), t);
  for (const id of [989001, 989002]) app.S.put({ id, title: `溢价${id - 988900}出 bero 12o`, ts: now, src: 'rss' }); assert.equal(pool(989001).sold, false); edit(989001, '封贴'); assert.equal(pool(989001), undefined);
  edit(989002, '【已出】bero 12o'); assert.equal(pool(989002).sold, true); const at = app.S.get('SELECT sold_at FROM posts WHERE id=989002').sold_at; edit(989002, '封贴'); assert.equal(pool(989002).sold, true); assert.equal(app.S.get('SELECT sold_at FROM posts WHERE id=989002').sold_at, at);
  edit(989002, '不出了'); assert.equal(pool(989002), undefined); assert.equal(app.S.get('SELECT sold_at FROM posts WHERE id=989002').sold_at, 0);
});

test('一条标题算不出来或共享没存下来，别的价签照常返回', async () => {
  const { view } = app.C, { sight } = app.S, posts = [{ id: 987001, t: '溢价31出 bero 12o' }, { id: 987002, t: '溢价32出 bero 12o' }];
  app.C.view = (p, ...a) => { if (/31/.test(p.title)) throw new Error('算不出来'); return view(p, ...a); };
  const a = await call('/api/tag', { share: false, posts }, { ip: '63.0.0.1' }); app.C.view = view; assert.equal(a.status, 200); assert.deepEqual(a.json.posts[987001], { cards: [] }); assert.equal(a.json.posts[987002].cards[0].premium, 32);
  app.S.sight = () => { throw new Error('磁盘满了'); };
  const b = await call('/api/tag', { posts: posts.map((x) => ({ ...x, id: x.id + 10 })) }, { ip: '63.0.0.1' }); app.S.sight = sight; assert.equal(b.status, 200); assert.equal(b.json.changed, 0); assert.equal(b.json.posts[987012].cards[0].premium, 32);
});
