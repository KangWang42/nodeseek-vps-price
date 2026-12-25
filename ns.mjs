// NodeSeek 价签的维护命令。人只改 data/ 里的表格，插件里的 dict.js 和 snapshot.js 由 build 生成。
//   node ns.mjs collect [页数]   采集新标题到 corpus/titles.jsonl
//   node ns.mjs report           看词库缺什么
//   node ns.mjs catalog          看机型目录缺什么、匹配准不准
//   node ns.mjs merge <文件>     收下后端导出的、审核通过的纠错
//   node ns.mjs check            验表格和判例，列出这次改动影响哪些标题
//   node ns.mjs build            check 通过后生成词库、离线行情、安装包和油猴脚本
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { seeds, extra, clock } from './server/seed.mjs';
import { buildCrx } from './crx.mjs';
import { userscript } from './userscript.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const at = (...p) => (p[0] === 'data' && process.env.NSP_DATA ? path.join(process.env.NSP_DATA, ...p.slice(1)) : path.join(ROOT, ...p)); // 测试用 NSP_DATA 换成临时表格
const make = createRequire(import.meta.url)('./extension/core.js');
const CORPUS = at('corpus', 'titles.jsonl'), PAGES = at('corpus', 'pages.json');
const KEEP = 30; // 离线行情里每个“机型＋周期＋成交/挂牌/求购”最多带几条，插件体积不会一直变大

// ---------- 表格 ----------
export function table(name) {
  const [head, ...rows] = fs.readFileSync(at('data', `${name}.tsv`), 'utf8').replace(/^\ufeff/, '').split(/\r?\n/).filter((l) => l.trim());
  const keys = head.split('\t');
  return rows.map((line, i) => Object.assign(Object.fromEntries(keys.map((k, j) => [k, (line.split('\t')[j] || '').trim()])), { [LINE]: `${name}.tsv 第 ${i + 2} 行` }));
}
const LINE = Symbol('line');
const append = (name, rows) => { if (rows.length) fs.appendFileSync(at('data', `${name}.tsv`), rows.map((r) => r.map((c) => String(c ?? '').replace(/\s+/g, ' ')).join('\t')).join('\n') + '\n'); };
const KIND = { VPS: 'vps', 独服: 'dedi', 其他: 'other' }, SIDE = { 求购: 'buy', 出售: 'sell', 出租: 'rent', 其他: 'other' }, USE = { 不是错别字: 'right', 独服: 'dedi', VPS: 'vps', 其他商品: 'other', 券和账号: 'credit', 确实是机器: 'hard', 型号编号: 'code', 不是买卖的字: 'noise', 不是交易帖: 'nosale', 域名买卖: 'domain', 出租: 'rent', 没写出收时算出售: 'sells', 没写出收时算求购: 'buys', 讨论口气: 'talk', 询价: 'ask' };
const name = (map, v) => Object.keys(map).find((k) => map[k] === v);
const plainKey = (w) => w.toLowerCase().replace(/[\s._*-]/g, '');
const MONTHS = { 月: 1, 季: 3, 半年: 6, 年: 12, 两年: 24, 三年: 36 };

export function compile() {
  const errors = [], bad = (r, text) => errors.push(`${r[LINE]}：${text}`);
  const T = Object.fromEntries(['brands', 'nicknames', 'tokens', 'words', 'infer', 'models', 'rules', 'merges', 'plans'].map((n) => [n, table(n)]));
  const ids = new Set(), owner = new Map();
  const regex = (r, src) => { try { if (new RegExp(src, 'i').test('')) bad(r, `“${src}”会匹配空白，等于匹配所有标题`); } catch { bad(r, `正则写错了：${src}`); } return src; };
  const claim = (r, words, who) => { for (const w of words.split(' ').filter(Boolean)) { const k = plainKey(w); if (owner.has(k) && owner.get(k) !== who) bad(r, `“${w}”已经属于 ${owner.get(k)}`); owner.set(k, who); if (k.length < 2) bad(r, `“${w}”太短，容易误认`); } return words.split(' ').filter(Boolean).join(' '); };
  const brand = (r, id) => { if (!ids.has(id)) bad(r, `没有编号为“${id}”的商家`); return id; };
  for (const r of T.brands) {
    if (!/^[a-z0-9-]+$/.test(r.编号)) bad(r, '编号只能用小写字母、数字和 -');
    if (ids.has(r.编号)) bad(r, `编号 ${r.编号} 重复`);
    ids.add(r.编号);
    if (!r.名称 || !r.别名) bad(r, '名称和别名都要填');
    if (!['S', 'A', 'B', 'C', ''].includes(r.档位)) bad(r, '档位只能是 S、A、B、C 或留空');
    if (!/^(CNY|USD|EUR|GBP|CAD|HKD|JPY|AUD)$/.test(r.默认币种)) bad(r, `不认识的币种 ${r.默认币种}`);
  }
  const words = Object.fromEntries(Object.values(USE).map((k) => [k, []]));
  for (const r of T.words) { if (!USE[r.用途]) bad(r, `不认识的用途“${r.用途}”`); else words[USE[r.用途]].push(regex(r, r.正则)); }
  const known = new Set(T.models.map((r) => r.编号)), model = (r, id) => { if (!known.has(id) && !(/^a:[a-z0-9-]+:/.test(id) && ids.has(id.split(':')[1]))) bad(r, `没有机型“${id}”`); return id; };
  const dict = {
    brands: T.brands.map((r) => [r.编号, r.名称, r.档位, r.默认币种, claim(r, r.别名, r.编号)]),
    discounted: T.brands.filter((r) => r.按折扣分型号 === '是').map((r) => r.编号),
    nicknames: T.nicknames.map((r) => [r.型号名, brand(r, r.商家), claim(r, r.别名, `${r.商家} ${r.型号名}`)]),
    tokens: T.tokens.map((r) => (/^(|((地区|城市|国家|运营商|线路|档位|家宽|系列|限 \S+)( |$))+)$/.test(r.分组) ? /限 /.test(r.分组) && brand(r, r.分组.match(/限 (\S+)/)[1]) : bad(r, `不认识的分组“${r.分组}”`), [r.型号词, r.分组, regex(r, r.正则)])),
    words: Object.fromEntries(Object.entries(words).map(([k, v]) => [k, v.join('|')])),
    infer: T.infer.filter((r) => r.情形 === '没写商家').map((r) => [brand(r, r.商家), regex(r, r.匹配)]),
    resell: T.infer.filter((r) => r.情形 === '转售').map((r) => [brand(r, r.商家), brand(r, r.匹配), r.型号名]),
    models: T.models.map((r) => ({ id: r.编号, brand: brand(r, r.商家), name: r.名称, frag: r.片段 ? regex(r, r.片段) : '', feat: r.特征, not: r.不能有 ? regex(r, r.不能有) : '', config: r.配置, route: r.线路, status: r.状态, note: r.提示, seeds: r.种子名.split(';').filter(Boolean), plans: T.plans.filter((x) => x.机型 === r.编号).map((x) => ({ months: MONTHS[x.周期], cur: x.币种, price: Number(x.价格), promo: x.类型, src: x.依据 })) })),
    rules: T.rules.map((r) => ({ phrase: r.标题包含, ...(r.机型 ? { model: model(r, r.机型) } : { kind: KIND[r.归类] }) })),
    merges: Object.fromEntries(T.merges.map((r) => [model(r, r.原机型), model(r, r.归到)])),
  };
  for (const r of T.plans) { model(r, r.机型); if (!MONTHS[r.周期]) bad(r, `不认识的周期“${r.周期}”`); if (!(Number(r.价格) > 0)) bad(r, '价格要填数字'); }
  // 特征里的每个词都要是认得的词，写错了会永远匹配不上。
  const terms = new Set([...T.tokens.map((r) => r.型号词), ...T.nicknames.map((r) => r.型号名), ...T.infer.map((r) => r.型号名), '价']);
  for (const r of T.models) {
    if (!r.片段 && !r.特征 && !T.plans.some((x) => x.机型 === r.编号)) bad(r, '片段、特征和套餐价至少要有一样，不然认不出来');
    for (const w of r.特征.split(' ').filter(Boolean).flatMap((x) => x.replace('?', '').replace(/~/g, ' ').split('/'))) if (!terms.has(w) && !/^\d+C[\d.]+[GM]$/.test(w) && !new RegExp(`^(?:${words.code.join('|')})$`, 'i').test(w)) bad(r, `特征“${w}”不是 tokens.tsv 或 nicknames.tsv 里的词`);
  }
  for (const r of T.merges) if (dict.merges[r.归到]) bad(r, '归到的机型自己又被归走了，请直接写最终机型');
  for (const r of T.rules) if (!r.标题包含 || (!r.机型 && !KIND[r.归类])) bad(r, '标题包含必填；归类填 VPS、独服、其他，或填机型');
  return { dict, errors };
}

// ---------- 语料 ----------
const corpus = () => (fs.existsSync(CORPUS) ? fs.readFileSync(CORPUS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const isSale = (p) => p.kind === 'vps' && (p.side === 'sell' || p.side === 'buy');
const live = () => { const box = { self: {} }; try { vm.runInNewContext(fs.readFileSync(at('extension', 'dict.js'), 'utf8'), box); return JSON.parse(JSON.stringify(box.self.NSP_DICT)); } catch { return null; } };

async function collect(limit = 60) {
  const out = new Map(corpus().map((x) => [x.id, x])), done = new Set(fs.existsSync(PAGES) ? JSON.parse(fs.readFileSync(PAGES, 'utf8')) : []), had = out.size;
  const text = (s) => s.replace(/<br\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
  const page = async (before) => { const res = await fetch(`https://t.me/s/nodeseekc${before ? `?before=${before}` : ''}`, { signal: AbortSignal.timeout(15000) }); if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); };
  const read = (html) => {
    let n = 0;
    for (const m of html.split('data-post="').slice(1)) {
      const id = (m.match(/nodeseek\.com\/post-(\d+)/) || [])[1], t = (m.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/) || [])[1], d = (m.match(/datetime="([^"]+)"/) || [])[1];
      if (id && t && d) { out.set(id, { id, d, t: text(t) }); n += 1; }
    }
    return n;
  };
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const write = (f, s) => { fs.writeFileSync(`${f}.new`, s); fs.renameSync(`${f}.new`, f); };
  const save = () => { write(CORPUS, [...out.values()].sort((a, b) => b.id - a.id).map((x) => JSON.stringify(x)).join('\n') + '\n'); write(PAGES, JSON.stringify([...done])); };
  const first = await page(), nums = [...first.matchAll(/data-post="nodeseekc\/(\d+)"/g)].map((m) => +m[1]);
  if (!read(first) || !nums.length) throw new Error('频道页面里没有读到帖子，页面结构可能变了');
  const todo = [], top = Math.floor(Math.max(...nums) / 20) * 20;
  for (let b = top; todo.length < limit && b > 0; b -= 20) if (!done.has(b)) todo.push(b);
  fs.mkdirSync(path.dirname(CORPUS), { recursive: true });
  // 两路慢读，每 100 页存一次，随时可以中断再跑。连着 10 页是空的说明到了频道开头。
  let failed = 0, empty = 0, count = 0;
  const lane = async () => {
    while (todo.length && failed < 8 && empty < 10) {
      const b = todo.shift(); await wait(500);
      try { if (read(await page(b))) { done.add(b); empty = 0; failed = 0; } else empty += 1; } catch (e) { failed += 1; todo.push(b); await wait(Math.min(120000, 5000 * 2 ** failed)); }
      count += 1; if (count % 100 === 0) { save(); console.log(`${count} 页，共 ${out.size} 条，读到 ${b}`); }
    }
  };
  await Promise.all([lane(), lane()]); save();
  console.log(`新增 ${out.size - had} 条，共 ${out.size} 条${failed ? '；网络不稳提前停了，重跑会接着读' : empty >= 10 ? '；已到频道开头' : ''}`);
}

// ---------- 判例 ----------
const CASE_DAY = Date.UTC(2026, 11, 25); // 判例按这一天算。带到期日的标题，剩余价值每天都在变
function verify(C, r) {
  const p = C.parse(r.标题, null, null, { now: CASE_DAY }), wrong = [];
  const cmp = (label, want, got) => { if (want !== '' && String(want) !== String(got)) wrong.push(`${label}应为 ${want}，识别成 ${got}`); };
  cmp('类型', r.类型, name(KIND, p.kind)); cmp('买卖', r.买卖, name(SIDE, p.side)); cmp('商家', r.商家, p.brands[0] || '无');
  cmp('机型', r.机型, p.model ? p.model.id : '无'); cmp('总价', r.总价, p.total ? p.total.amount : '无'); cmp('溢价', r.溢价, (p.items[0]?.rough ? null : p.premium) ?? '无'); // 估算的不算写明
  return wrong;
}

function check({ quiet = false } = {}) {
  const { dict, errors } = compile();
  if (errors.length) { console.log(errors.join('\n')); console.log(`\n表格有 ${errors.length} 处要改。`); return null; }
  const C = make(dict), cases = table('cases'), failed = cases.map((r) => [r, verify(C, r)]).filter(([, w]) => w.length);
  for (const [r, w] of failed) console.log(`✗ ${r.标题}\n   ${w.join('；')}`);
  console.log(`判例 ${cases.length - failed.length}/${cases.length} 通过`);
  const old = live(), now = Date.now();
  if (old && !quiet) {
    const O = make(old), diff = [], sig = (p) => (isSale(p) ? [name(SIDE, p.side), p.multi ? '多台' : p.model ? p.model.name : '未知机型', p.price != null ? `¥${p.price}` : '', p.premium != null ? `溢价${p.premium}` : ''].filter(Boolean).join(' ') : '不标价签');
    for (const x of corpus()) { const a = sig(O.parse(x.t, null, null, { now })), b = sig(C.parse(x.t, null, null, { now })); if (a !== b) diff.push([x.t, a, b]); }
    console.log(`和当前插件相比，${diff.length} 条历史标题的结果有变化`);
    for (const [t, a, b] of diff.slice(0, 60)) console.log(`  ${t.replace(/\s+/g, ' ').slice(0, 70)}\n     ${a}  →  ${b}`);
    if (diff.length > 60) console.log(`  其余 ${diff.length - 60} 条省略`);
  }
  return failed.length ? null : { dict, C };
}

// ---------- 缺口 ----------
function report() {
  const { dict, errors } = compile();
  if (errors.length) { console.log(errors.join('\n')); return false; }
  const C = make(dict), rows = corpus(), seen = new Map(), skip = new Set(table('ignore').map((r) => r.词.toLowerCase())), hit = new Set();
  let sale = 0, unknown = 0, vague = 0; const vagueBy = new Map(), unknownRows = [];
  const count = (map, k, t) => { const v = map.get(k) || { n: 0, t }; v.n += 1; map.set(k, v); };
  for (const x of rows) {
    const p = C.parse(x.t);
    p.brands.forEach((b) => hit.add(b));
    if (!isSale(p)) continue;
    sale += 1;
    if (!p.brands.length) {
      unknown += 1; unknownRows.push(p.title);
      const tokens = new Set((p.title.toLowerCase().match(/[a-z][a-z0-9.]{2,}|[\u4e00-\u9fff]{1,3}云/g) || []).map((w) => w.replace(/\.$/, '')));
      for (const w of tokens) if (!skip.has(w) && !dict.tokens.some(([, , src]) => new RegExp(src, 'i').test(w))) count(seen, w, p.title);
    } else if (!p.multi && p.model && p.model.vague) { vague += 1; count(vagueBy, C.BRAND[p.brands[0]].name, p.title); }
  }
  const show = (map, min, n) => [...map].filter(([, v]) => v.n >= min).sort((a, b) => b[1].n - a[1].n).slice(0, n).forEach(([k, v]) => console.log(`  ${String(v.n).padStart(3)}  ${k}   例：${v.t.slice(0, 60)}`));
  const pc = (n) => `${(n / (sale || 1) * 100).toFixed(1)}%`;
  console.log(`语料 ${rows.length} 条，其中 VPS 买卖 ${sale} 条。没认出商家 ${unknown}（${pc(unknown)}），只认出商家没认出型号 ${vague}（${pc(vague)}）。`);
  console.log('\n可能是新商家或新外号（是商家加进 brands.tsv，不是就加进 ignore.tsv）：'); show(seen, 2, 30);
  console.log('\n型号最常认不出的商家（看标题里缺哪个型号词，加进 tokens.tsv）：'); show(vagueBy, 5, 12);
  console.log(`\n语料里从没出现过的商家：${dict.brands.filter((b) => !hit.has(b[0])).map((b) => b[1]).join('、') || '无'}`);
  const inbox = table('inbox'); if (inbox.length) console.log(`\ninbox.tsv 还有 ${inbox.length} 条别人的纠正没有解决。`);
  return true;
}

// ---------- 机型目录 ----------
// 目录缺什么、认得准不准。推荐补录的按帖数排，核对后把机型写进 models.tsv、价格写进 plans.tsv。
function catalog(limit = 40) {
  const { dict, errors } = compile(); if (errors.length) { console.log(errors.join('\n')); return false; }
  const C = make(dict), isPrice = (k) => /^(HK\$|C\$|A\$|J¥|[$¥€£])\d/.test(k), ids = new Map(), miss = new Map(), bad = new Map();
  let n = 0, listed = 0, right = 0, unsure = 0, wrong = 0;
  for (const { t } of corpus()) {
    const p = C.parse(t); if (p.kind === 'other' || p.side === 'other' || p.side === 'rent') continue;
    for (const i of p.items) {
      if (!i.model) continue;
      n += 1; ids.set(i.model.id, (ids.get(i.model.id) || 0) + 1); if (!i.model.auto) { listed += 1; continue; }
      if (i.renew) { const k = `${C.BRAND[i.brand].name} ${C.span([{ ...i.renew, price: i.renew.amount }])}`, v = miss.get(k) || { n: 0, t, names: new Set() }; v.n += 1; v.names.add(i.model.name); miss.set(k, v); }
    }
    // 盲测：能凭价格确定机型的标题，遮掉价格再认一次。认成别款算错，不下结论不算错。
    if (p.items.length !== 1 || !p.items[0].model) continue;
    const b = p.items[0].brand, keys = C.keysOf(t, b).split(':')[2].split('|'), full = keys.some(isPrice) && C.match(b, keys).one; if (!full) continue;
    const blind = C.match(b, keys.filter((k) => !isPrice(k))).one;
    if (!blind) unsure += 1; else if (blind === full) right += 1; else { wrong += 1; const k = `${full.name} 认成了 ${blind.name}`; bad.set(k, [...(bad.get(k) || []), t]); }
  }
  const once = [...ids.values()].filter((x) => x === 1).length, pc = (a, b) => `${(a / (b || 1) * 100).toFixed(1)}%`;
  console.log(`${n} 台里有 ${listed} 台归到目录里的官方机型（${pc(listed, n)}）；共 ${ids.size} 种写法，${once} 种只出现过一次。`);
  console.log(`盲测：遮掉价格后认对 ${right}，不下结论 ${unsure}，认错 ${wrong}（${pc(wrong, right + wrong)}）。`);
  for (const [k, v] of [...bad].sort((a, b) => b[1].length - a[1].length).slice(0, 8)) console.log(`  ${v.length}  ${k}   例：${v[0].slice(0, 50)}`);
  console.log('\n同一个续费价出现 3 帖以上、目录里还没有的（核对后补进 models.tsv 和 plans.tsv）：');
  for (const [k, v] of [...miss].filter(([, v]) => v.n >= 3).sort((a, b) => b[1].n - a[1].n).slice(0, limit)) console.log(`  ${String(v.n).padStart(3)}  ${k}   写法：${[...v.names].slice(0, 3).join('、')}`);
  return true;
}

// ---------- 收纠错 ----------
function merge(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (j.app !== 'ns-price' || !j.contribution) throw new Error('这不是 server.mjs export 得到的文件');
  const g = j.contribution, text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max), list = (v) => (Array.isArray(v) ? v : []);
  let { dict, errors } = compile(); if (errors.length) throw new Error('先把表格现有的错误改好');
  const C = make(dict), log = [], ids = new Set(dict.brands.map((b) => b[0]));
  const owner = new Map([...dict.brands.flatMap((b) => b[4].split(' ').map((w) => [plainKey(w), b[0]])), ...dict.nicknames.flatMap((n) => n[2].split(' ').map((w) => [plainKey(w), n[1]]))]);
  const goodModel = (id) => dict.models.some((m) => m.id === id) || (/^a:/.test(id) && ids.has(id.split(':')[1]));
  // 俗称：直接并进 brands.tsv 对应行；冲突的只列出来。
  const extra = new Map();
  for (const w of list(g.words)) {
    const word = text(w.word, 30).replace(/ /g, '_'), k = plainKey(word), had = owner.get(k);
    if (k.length < 2 || !ids.has(w.brand)) log.push(`跳过俗称“${word}”：太短或商家不存在`);
    else if (had && had !== w.brand) log.push(`冲突：对方认为“${word}”是 ${C.BRAND[w.brand].name}，词库里是 ${C.BRAND[had].name}`);
    else if (!had) { extra.set(w.brand, [...(extra.get(w.brand) || []), word]); owner.set(k, w.brand); log.push(`俗称“${word}”归到 ${C.BRAND[w.brand].name}`); }
  }
  if (extra.size) {
    const f = at('data', 'brands.tsv'), lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    fs.writeFileSync(f, lines.map((l) => { const c = l.split('\t'), add = extra.get(c[0]); if (add) c[5] = `${c[5].trim()} ${add.join(' ')}`; return c.join('\t'); }).join('\n'));
  }
  const rules = list(g.rules).filter((r) => text(r.phrase, 40).length > 1 && (r.model ? goodModel(r.model) : name(KIND, r.kind)) && !dict.rules.some((x) => x.phrase === text(r.phrase, 40)));
  append('rules', rules.map((r) => [text(r.phrase, 40), r.model ? '' : name(KIND, r.kind), r.model || ''])); if (rules.length) log.push(`规则 ${rules.length} 条`);
  const merges = list(g.merges).filter((m) => goodModel(m.from) && goodModel(m.to) && m.from !== m.to && !dict.merges[m.from] && !dict.merges[m.to]);
  append('merges', merges.map((m) => [m.from, m.to])); if (merges.length) log.push(`机型合并 ${merges.length} 条`);
  // 单帖纠正变成判例：已经识别对的进 cases，还不对的进 inbox 等人处理。
  ({ dict, errors } = compile()); if (errors.length) { console.log(errors.join('\n')); throw new Error('合并后表格有错，请按上面的行号处理'); }
  const N = make(dict), had = new Set([...table('cases'), ...table('inbox')].map((r) => r.标题)), ok = [], todo = [], cell = (v) => (v === null ? '无' : v ?? '');
  for (const f of list(g.fixes)) {
    const t = N.clean(text(f.title, 200)); if (!t || had.has(t)) continue; had.add(t);
    const r = { 标题: t, 类型: name(KIND, f.kind) || '', 买卖: name(SIDE, f.side) || '', 商家: '', 机型: f.model && goodModel(f.model) ? f.model : '', 总价: Number.isFinite(f.total) || f.total === null ? cell(f.total) : '', 溢价: Number.isFinite(f.premium) || f.premium === null ? cell(f.premium) : '', 来源: '使用者纠正' };
    if (![r.类型, r.买卖, r.机型, r.总价, r.溢价].some((v) => v !== '')) continue;
    (verify(N, r).length ? todo : ok).push(Object.values(r));
  }
  append('cases', ok); append('inbox', todo);
  const fresh = list(g.models).map((m) => text(m.name, 60)).filter(Boolean); if (fresh.length) log.push(`有人提到词库里没有的机型，请核对后加进 models.tsv：${fresh.join('、')}`);
  console.log([...log, `纠正：${ok.length} 条已能识别，记为判例；${todo.length} 条放进 inbox.tsv 待处理`].join('\n')); console.log('接着运行 node ns.mjs check 看影响。');
}

// inbox 里已经识别正确的条目转为判例。
function settle(C) {
  const f = at('data', 'inbox.tsv'), lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => l.trim()), rows = table('inbox'), ok = rows.map((r) => !verify(C, r).length);
  if (!ok.some(Boolean)) return;
  append('cases', rows.filter((_, i) => ok[i]).map((r) => Object.values(r)));
  fs.writeFileSync(f, [lines[0], ...lines.slice(1).filter((_, i) => !ok[i])].join('\n') + '\n');
  console.log(`inbox 里 ${ok.filter(Boolean).length} 条已能识别，转为判例`);
}

// ---------- 生成 ----------
async function build() {
  const res = check(); if (!res) { console.log('没有生成：先把上面的问题改好。'); return false; }
  const { dict, C } = res; settle(C);
  const wrap = (key, note, body) => `// 由 node ns.mjs build 生成，不要手改。${note}\nself.${key} = ${body};\n`;
  // 离线行情：种子加语料，和后端同一套规则算出来。连不上服务器时插件用它。
  const list = corpus(), when = clock(list.map((x) => [Number(x.id), Date.parse(x.d)])), seed = seeds(at('data', 'samples-all.json'), dict.models), all = [...seed.rows, ...extra(seed.rows, table('samples'), dict.models)];
  for (const r of all) r.ts = when(r.post);
  const have = new Set(all.map((r) => r.post)), groups = new Map();
  for (const x of list) if (!have.has(x.id)) { const ts = Date.parse(x.d); all.push(...C.samplesOf(C.parse(x.t, null, null, { now: ts }), { id: x.id, ts })); }
  for (const r of all) {
    if (C.known(r.model)?.vague) continue; // 与后端相同，未能确定档位的人工样本不进入离线行情
    const k = `${C.cohort(r.model, r.months)} ${r.sold ? 'deal' : r.side}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const rows = [...groups.values()].flatMap((g) => g.sort((a, b) => b.ts - a.ts).slice(0, KEEP)).map((r) => [r.id, r.model, r.months, r.side === 'buy' ? 1 : 0, r.sold ? 1 : 0, r.price, r.residual, r.premium, r.ratio, r.days, Math.floor(r.ts / 864e5), (r.title || '').replace(/\s+/g, ' ').slice(0, 80), (r.note || '').slice(0, 60), r.off ? 1 : 0]);
  if (!list.length) { console.log('没有生成：corpus/ 里没有语料，先运行 collect。'); return false; }
  fs.writeFileSync(at('extension', 'dict.js'), wrap('NSP_DICT', '内容来自 data/。', JSON.stringify(dict, null, 1)));
  fs.writeFileSync(at('extension', 'snapshot.js'), wrap('NSP_SNAPSHOT', '[样本, 机型, 周期(月), 求购, 已出, 总价, 剩余价值, 溢价, 折扣率, 剩余天数, 日期(天), 标题, 备注, 不计入]', `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]`));
  console.log(`离线行情 ${rows.length} 条，其中成交 ${rows.filter((r) => r[4]).length} 笔`);
  pack();
  // 维护者的工作区里有同步脚本时，升了版本号就自动推送；加 --local 只在本地生成。
  const sync = path.resolve(ROOT, '..', 'ns_price_sync.mjs');
  if (!process.argv.includes('--local') && fs.existsSync(sync)) execFileSync(process.execPath, [sync, '--auto'], { stdio: 'inherit' });
  return true;
}
function stampBuild() {
  const dir = at('extension'), mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const h = crypto.createHash('sha256');
  const walk = (d, rel = '') => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (r !== 'build.json') { h.update(r); h.update(fs.readFileSync(p)); }
    }
  };
  walk(dir);
  const info = { version: mf.version, build: h.digest('hex').slice(0, 12) };
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify(info) + '\n');
  return info;
}
function pack() {
  const info = stampBuild(), v = info.version, out = at('dist', `ns-price-${v}.zip`);
  fs.mkdirSync(at('dist'), { recursive: true }); fs.rmSync(out, { force: true });
  const files = fs.readdirSync(at('extension'));
  if (process.platform === 'win32') execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', out, '-C', at('extension'), ...files]); else execFileSync('zip', ['-qr', out, ...files], { cwd: at('extension') });
  console.log(`安装包 ${path.relative(ROOT, out)}，${Math.round(fs.statSync(out).size / 1024)} KB（build ${info.build}）`);
  const us = userscript(ROOT); fs.writeFileSync(at('userscript', 'ns-price.user.js'), us);
  console.log(`油猴脚本 userscript/ns-price.user.js，${Math.round(Buffer.byteLength(us) / 1024)} KB`);
  const keyPath = process.env.NSP_KEY || path.resolve(ROOT, '..', '..', '.local-secrets', 'ns-price', 'extension.pem');
  const crx = buildCrx(out, v, at('dist'), keyPath);
  if (crx) console.log(`签名包 ${path.relative(ROOT, crx.crxPath)}，${Math.round(crx.size / 1024)} KB（ID ${crx.id}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2), run = { collect: () => collect(arg ? +arg : undefined), report, catalog: () => catalog(arg ? +arg : undefined), check: () => !!check(), merge: () => { if (!arg) throw new Error('写上要合并的文件'); merge(arg); }, build, pack: () => { pack(); return true; } };
  if (!run[cmd]) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 7).map((l) => l.slice(3)).join('\n')); process.exitCode = 2; }
  else try { if ((await run[cmd]()) === false) process.exitCode = 1; } catch (e) { console.error(e.message); process.exitCode = 1; }
}
