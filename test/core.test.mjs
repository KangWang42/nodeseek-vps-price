// 识别与统计的测试。单条标题的识别结果写在 data/cases.tsv，由 node ns.mjs check 验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { compile } from '../ns.mjs';
const C = createRequire(import.meta.url)('../extension/core.js')(compile().dict);
const NOW = Date.UTC(2026, 11, 23);
const P = (t, body, fix, ctx) => C.parse(t, body, fix, { now: NOW, ...ctx });
const items = (t) => P(t).items.map((i) => [i.model.id, i.price, i.premium]);
const row = (premium, o = {}) => ({ id: `${Math.random()}#0`, post: String(Math.random()), model: 'm', months: 12, side: 'sell', sold: true, premium, ratio: null, price: null, ts: NOW, ...o });
const J = (t, rows) => C.judge(P(t).items[0], rows);

const HINT = /样本(少|不足)|不比较|仅供|只供|不代表能成交/;
test('多台求购每台分开，溢价各归各的', () => {
  assert.deepEqual(items('【收】PPF LIFT S 创始人+150，收S1+100'), [['ppf-lift-s-f', null, 150], ['ppf-lift-s1', null, 100]]);
  assert.deepEqual(items('【+150收】PPF LIFT S 创始人 / 【+100收】LIFT S1（年付月付均可）'), [['ppf-lift-s-f', null, 150], ['ppf-lift-s1', null, 100]]);
  const p = P('【收】PPFlight LIFT 创始人s或者s1'); assert.equal(p.relation, 'or'); assert.equal(p.items.length, 2);
  assert.deepEqual(items('收bero 49o 69o 89o 合理溢价来').map((x) => x[0]), ['bero-49', 'bero-69', 'bero-89']);
  assert.deepEqual(items('【收】一台 dmit wee 或者 corona，溢价800/1500').map((x) => x[2]), [800, 1500]);
  assert.deepEqual(items('【收】PPFlight GLIDE S1/S2').map((x) => x[0]), ['ppf-glide-s1', 'ppf-glide-s2']);
});

test('多台出售：单台的溢价不挂到整帖，打包价不挂到单台', () => {
  const a = P('懒猫+65出bestvm'); assert.deepEqual(a.items.map((i) => [i.brand, i.premium]), [['lazycat', 65], ['bestvm', null]]); assert.equal(a.bundle, null);
  const b = P('【出】总价100出raksmart4.99cn2+1.81ISP'); assert.equal(b.relation, 'all'); assert.equal(b.bundle.price, 100); assert.ok(b.items.every((i) => i.price == null));
  const v = C.view(b, () => []); assert.equal(v.bundle.each, 50); assert.match(v.tag.label, /2款打包/); assert.equal(v.cards.length, 2);
  const c = P('【出】7元出一个PPF边加料 S，12元出个边角料 M，一起打包15元'); assert.deepEqual(c.items.map((i) => i.price), [7, 12]); assert.equal(c.bundle.price, 15);
  const d = P('[出机]出两台BERO 49o 两台BERO 89o'); assert.deepEqual(d.items.map((i) => [i.model.id, i.qty]), [['bero-49', 2], ['bero-89', 2]]);
  const e = P('出 Bero 2C8G 、DartNode 休斯顿 24.99、OVH KS-LE-3 24T'); assert.equal(e.kind, 'vps'); assert.equal(e.items.length, 3);
});

test('数量和单台、总价口径写明，没写明的不进样本', () => {
  const p = P('100收5台DMIT US LAX PRO Tiny'); assert.equal(p.items[0].qty, 5); assert.equal(p.items[0].scope, 'unknown'); assert.equal(C.samplesOf(p, { id: 1 }).length, 0);
  assert.equal(P('每台100收5台DMIT US LAX PRO Tiny').items[0].scope, 'each');
  assert.match(C.view(p, () => []).tag.label, /求购 5台|标价 5台/);
});

test('顺带提到的商家不算一台', () => {
  for (const t of ['买到大妈了，杀一台vmiss tri basic 216段 总价150', 'dmit补货了，收一台vmiss tri core']) assert.deepEqual(P(t).items.map((i) => i.brand), ['vmiss'], t);
});

test('周期：月付年付分开，按年预付的月价款不当月付', () => {
  const m = (t) => P(t).items[0].months;
  assert.equal(m('出DMIT LAX Pro Tiny 月付11.9'), 1); assert.equal(m('出DMIT LAX Pro Tiny 119.9刀'), 12); assert.equal(m('出DMIT LAX Pro Tiny'), null);
  assert.equal(m('出bero4.9o 剩余359天 280R'), 12); assert.equal(m('出 vmiss tri basic 年付45cad'), 12);
});

test('小数续费价和剩余天数不会读成溢价或剩余价值', () => {
  assert.equal(P('出个 Raksmart cn2+isp(3.99+1.81)').items.every((i) => i.premium == null), true);
  const i = P('PPFlight LIFT S3 三网优化｜剩余26天｜总价60包Push出').items[0]; assert.equal(i.days, 26); assert.ok(i.residual > 30 && i.residual < 40);
  assert.equal(P('剩余价值出 bero 12o').items[0].premium, 0);
});

test('续费价和目录对不上时不硬归到那一款', () => {
  assert.notEqual(P('出 raksmart 双ISP $2.96/月').items[0].model.id, 'raksmart-isp-181'); assert.equal(P('出 raksmart 双ISP $1.81/月').items[0].model.id, 'raksmart-isp-181');
});

test('分级：没有参考价就不写，一两笔成交写原价，3 到 4 笔只给中位，5 笔起才说贵贱', () => {
  const t = '溢价100出 bero 12o';
  assert.equal(J(t, []).label, '溢价'); assert.equal(J(t, []).mid, null);
  const two = J(t, [row(100), row(150)]); assert.equal(two.sure, false); assert.equal(C.midName(two.mid), '成交过'); assert.equal(C.midValue(two.mid), '+¥100 和 +¥150');
  const three = J(t, [row(120), row(150), row(160)]); assert.equal(three.label, '溢价'); assert.equal(three.mid.n, 3); assert.equal(three.sure, false);
  const five = [100, 120, 150, 160, 200].map((x) => row(x));
  assert.equal(J('溢价90出 bero 12o', five).label, '历史低价'); assert.equal(J('溢价150出 bero 12o', five).label, '市场价'); assert.equal(J('溢价400出 bero 12o', five).label, '偏贵');
});

test('挂牌和求购再多也不能下贵贱结论', () => {
  const v = J('溢价10出 bero 12o', Array.from({ length: 9 }, (_, i) => row(100 + i, { sold: false }))); assert.equal(v.tone, 'plain'); assert.equal(v.mid.pool, 'ask'); assert.doesNotMatch(v.reason, HINT);
});

test('只有总价时不和溢价比较', () => {
  const v = J('200出 bero 12o', [100, 120, 150, 160, 200].map((x) => row(x))); assert.equal(v.label, '总价'); assert.equal(v.show, '¥200');
});

test('只有总价的帖子价格不明，不进条数', () => {
  const g = C.group([row(100), row(null, { price: 200 }), row(null, { price: 210, sold: false })]); assert.equal(g.n, 1); assert.equal(g.deal.n, 1); assert.equal(g.ask.n, 0); assert.equal(g.onlyTotal, 2);
});

test('同周期不够时用各周期合计，只作参考', () => {
  const p = P('溢价400出 bero 12o'), wide = [100, 120, 150, 160, 200].map((x, i) => row(x, { months: i % 2 ? 1 : 0 })), v = C.judge(p.items[0], [], C.MIN, wide);
  assert.equal(v.mid.wide, true); assert.equal(v.mid.median, 150); assert.equal(v.sure, false); assert.equal(v.tone, 'plain'); assert.match(v.reason, /各周期合计/);
});

test('价签只写查得到的：没有行情时写续费价；只认出商家的写商家；什么都没有的不占一行', () => {
  const tag = (t, rows = []) => C.view(P(t), () => rows).tag;
  assert.equal(tag('【收】35收 Wawo Hk v6 27.5').renew.show, '¥27.5/年'); assert.equal(tag('【收】35收 Wawo Hk v6 27.5').show, '¥35');
  assert.equal(tag('出 bero 12o').renew.show, '€12/年'); assert.equal(tag('100出一台shandun de9929').renew, undefined); // 2 刀和 3 刀两档，没写就不猜，也不占地方说“未知”
  const known = tag('出一台 bero'); assert.equal(known.name, 'Bero'); assert.equal(known.renew, undefined); assert.equal(known.bare, undefined);
  assert.match(tag('【出】新商家 AuroraX 机器 LAX-DC01的机器 三网优化').name, /AuroraX/);
  const lone = tag('200出一台 2c4g 9929 小鸡 vps'); assert.equal(lone.show, '¥200'); assert.equal(lone.bare, undefined);
  for (const t of ['出一台闲置小鸡 带价来', '【收】HK 大带宽 建站机']) { const x = tag(t); assert.equal(x.bare, true, t); assert.doesNotMatch(JSON.stringify(x), /未知|没认出|没写出价/, t); }
});
test('独服也有价签，但不进行情', () => {
  const p = P('500出 OVH KS-LE-3 GRA 大盘鸡，16TB + 960GB SSD'), v = C.view(p, () => []); assert.equal(v.kind, 'dedi'); assert.equal(v.tag.dedi, true); assert.equal(v.tag.show, '¥500'); assert.equal(v.tag.renew.show, '$26.55/月 起'); assert.deepEqual(C.samplesOf(p, { id: '1' }), []);
});
test('便宜的有明显标记，不够 5 笔成交时只说事实', () => {
  const v = (t, rows) => C.view(P(t), () => rows), few = [row(100), row(110), row(120)];
  const a = v('溢价20出 bero 12o', few); assert.equal(a.cards[0].tone, 'good'); assert.equal(a.tag.say, '比成交中位低 ¥90'); assert.equal(a.cards[0].sure, false);
  assert.equal(v('折价10出 bero 12o', []).tag.say, '低于剩余价值'); assert.equal(v('溢价105出 bero 12o', few).cards[0].cheap, undefined);
  // 差一两块钱、只有一两笔成交可比、行情混着几种周期，都不给绿标
  for (const [t, rows] of [['折价1出 bero 12o', []], ['折价4出 bero 12o', []], ['溢价20出 bero 12o', [row(100), row(110)]]]) { const x = v(t, rows); assert.equal(x.tag.say || '', '', t); assert.notEqual(x.cards[0].tone, 'good', t); }
  const near = Array.from({ length: 8 }, (_, k) => row(50 + k)); assert.equal(v('溢价50出 bero 12o', near).tag.label, '市场价'); assert.equal(v('溢价40出 bero 12o', near).tag.label, '历史低价');
});
test('同一台机器的不同写法归到同一个机型；分不清就不猜', () => {
  const id = (t) => P(t).items[0]?.model?.id;
  for (const t of ['出 datawave sg 10.8月付', '出 datawave sg 108年付', '出 Datawave 新加坡 Standard', '出 datewave sg std BF-A']) assert.equal(id(t), 'datawave-sg-std', t);
  assert.notEqual(id('出 datawave jp'), 'datawave-jp-std'); assert.equal(id('出 VMISS CMIN2 60cad年付'), 'a:vmiss:CMIN2|C$60'); assert.equal(C.known('a:datawave:SG|¥10.8').id, 'datawave-sg-std');
});
test('改机型的候选：先列对得上的，每款只带自己的续费价；手动指定后按那款算', () => {
  const l = C.suggest('100出一台shandun de9929', 'shandun'); assert.deepEqual(new Set(l.slice(0, 2).map((m) => m.id)), new Set(['shandun-de-2', 'shandun-de-3'])); assert.equal(C.span(l.find((m) => m.id === 'shandun-de-3').plans), '$3/月');
  const p = C.parse('100出一台shandun de9929', null, { model: 'shandun-de-3' }); assert.equal(p.items[0].model.id, 'shandun-de-3'); assert.equal(C.view(p, () => []).tag.renew.show, '$3/月');
  assert.equal(C.view(C.parse('300 出个小玩具', null, { kind: 'vps', side: 'sell', model: 'bero-49' }), () => []).tag.renew.show, '€49/年');
  assert.deepEqual(C.readOf('出 raskmart cn2', 'raksmart').typo, [['raskmart', 'raksmart']]);
});
test('只写了地区、线路或系列的说不清是哪款，不进行情也不给参考', () => {
  for (const t of ['溢价350收rfc jp golden', '收鸡+3888 DMIT PRO HKG', '剩余价值收hkcloudx香港的']) { const p = P(t); assert.equal(p.items[0].model.vague, true, t); assert.deepEqual(C.samplesOf(p, { id: '1' }), []); assert.equal(C.view(p, () => [row(100), row(110), row(120)]).tag.mid, null); }
  assert.equal(P('+800 出netcup RS1000 G9.5 iv PRO MNZ 美东').items[0].model.vague, false);
});
test('同类都改：建议词要够具体，价位对不上的不套用', () => {
  assert.equal(C.phraseFor(C.parse('100出一台shandun de9929')), 'shandun de9929'); assert.equal(C.phraseFor(C.parse('出一台 bero')), ''); assert.equal(C.phraseFor(C.parse('200出一台 2c4g 9929 小鸡 vps')), '');
  const id = (t) => C.parse(t, null, null, { rules: [{ phrase: 'shandun de', model: 'shandun-de-3' }] }).items[0].model.id;
  assert.equal(id('50出 shandun de9929'), 'shandun-de-3'); assert.equal(id('50出 shandun de9929 2刀月付'), 'shandun-de-2');
});
test('谐音的“出”认得，指 AI 公司的 ➗ 不受影响', () => {
  for (const t of ['bero 12o 剩余价值➗', '剩余价值÷ bero 12o', '【➗】bero 12o 剩余价值', '➗ bero 12o 剩余价值', 'bero 12o 剩余价值除']) { const p = P(t); assert.equal(p.side, 'sell', t); assert.equal(p.items[0].premium, 0, t); assert.equal(p.items[0].model.id, 'bero-12', t); }
  assert.equal(P('溢价40➗ bero 12o').items[0].premium, 40); assert.equal(P('（已➗）溢价40 bero 12o').state, 'done'); assert.equal(P('（已chu）溢价40+剩余价值 出一台v6vps').state, 'done');
  for (const t of ['A➗最近封号', 'O÷的双倍额度', '收 bero 12o，A➗账号不要', '100÷2 怎么算']) assert.equal(C.clean(t), t.normalize('NFKC'), t);
});
test('错别字：只差一个字母且只像一个词才改，正常英文词不动', () => {
  for (const [a, b] of [['raskmart', 'raksmart'], ['dortnode', 'dartnode'], ['netcpu', 'netcup'], ['maliubu', 'malibu'], ['permium', 'premium']]) assert.equal(C.spell(a), b);
  for (const w of ['cloud', 'reset', 'router', 'server', 'speed', 'nodematch', 'slice', 'example.com']) assert.equal(C.spell(w), w);
  assert.equal(P('出 dortnode 13.99刀').title, '出 dortnode 13.99刀');
});

test('离群、存疑和重复都不计入，中位数能追到样本', () => {
  const rows = [100, 120, 130, 150, 160, 170, 180, 5000].map((x, i) => row(x, { id: `${i}#0`, post: String(i) })), g = C.group(C.flag(rows)); assert.deepEqual(g.deal.premium.out, ['7#0']); assert.equal(g.deal.premium.ids.length, 7);
  const two = [row(100, { author: 'a' }), row(100, { author: 'a', side: 'buy', sold: false })]; C.flag(two); assert.match(two[0].doubt, /又收又出/); assert.equal(C.group(two).deal.premium, null);
  const again = [1, 2, 3].map((n) => row(100, { id: `${n}#0`, post: String(n), title: '收 bero 12o', sold: false, side: 'buy' })); C.flag(again); assert.equal(C.group(again).bid.premium.n, 1);
});

test('不出了、作废、封贴是撤回，不算成交；以出、秒出了、出了N台算成交', () => {
  const is = (want, list) => { for (const t of list) assert.equal(C.stateOf(t), want, t); };
  is('void', ['睡觉了先不出了 Tcscloud的台湾小鸡', '【不出了，再用一段时间】+500出netcup rs1000 g9.5德国', '（沉帖）(卖家委托)溢价1750出dmit malibu 新款', '【作废】剩余价值出', '[不想出了] ByteVirt LA', '【暂停出】绝版CloudCone CC $7.5', '【官网已抢到499】收AKKO SJC 449款', '【已撤回】求购已取消，请勿再报价', '见新帖', '不出 ciallo de首发六折款23.94月付']);
  is('done', ['【已收大妈，不收了】+2600 收Megabox', '以出 RakSmart cn2', '秒出了 ppf lifeS2 总价50', '出了剩余加三十出vmiss cn2 basic', '【收到，感谢】收po0华南1188', '【都出了】+50出 DartNode', '20已 出 rfc HK jinx', '补条交易贴，原价出了2台bero 4.9o']);
  is('open', ['【出】剩余出raksmart cn2+4837 已租内网', '大降价出了，伤心的云国庆特别款', '收个建站鸡，来鸡秒【收到】', '收到 v6vps 0.6刀/月的迁移款 帖子在就是没收到', '自取消费券']); is('pending', ['已经预定 出EVOXT 30.68刀/年付']);
});
test('标题改得看不出还在买卖的，当作撤下；以前标过已出的仍算已出', () => {
  const kept = '溢价100出 bero 12o'; for (const t of ['1', '封贴', '无', '【已退款】bero 12o', '收帖', '出', '6.67币安出500U 分批20U起']) assert.equal(C.stateNow(kept, t), 'void', t);
  for (const t of ['30出', '80出 bero 12o', '200出 中国优化 $4.79/月', kept, '']) assert.equal(C.stateNow(kept, t), 'open', t);
  assert.equal(C.stateNow(kept, '封贴', true), 'done'); assert.equal(C.stateNow(kept, '不出了', true), 'void'); assert.equal(C.stateNow(kept, '【已出】bero 12o'), 'done');
});
test('一二三写的溢价、手续费、年份、套餐折扣不读错', () => {
  const one = (t) => P(t).items[0]; assert.equal(one('溢价五百+剩余价值收 bero 12o').premium, 500); assert.equal(one('剩余价值加三十出 bero 12o').premium, 30); assert.equal(one('溢价一百五收 bero 12o').premium, 150);
  assert.equal(C.view(P('出v6vps正价nano,收手续费7元'), () => []).tag.renew?.show || '', C.view(P('出v6vps正价nano'), () => []).tag.renew?.show || ''); assert.equal(one('【出】288出 2026款 OVH KS-LE-1 BHS 独服').price, 288); assert.equal(one('【出】288出 2026款 OVH KS-LE-1 BHS 独服').model.id, 'ovh-ks-le-1');
  for (const t of ['剩余价值出 bero 12o 年付八折', '剩余价值出 bero 12o 正价八折']) assert.equal(one(t).premium, 0, t); assert.equal(one('bero 12o 年付 8折出').ratio, 0.8);
  const three = P('【出】剩余价值出3台 bero 12o').items[0]; assert.equal(three.scope, 'each'); assert.equal(three.premium, 0);
});
test('写明“181已出”的，成交价以它为准，不用原来的要价', () => {
  for (const [t, price, premium] of [['【181已出】190出 taxi jp 10刀/年', 181, null], ['[25R已出]70出BeroHost 9.9欧/月 4C16G 9950X', 25, null], ['[379已出] VMISS US.LA.TRI 68.68段 45CAD年付', 379, null], ['【+15已收】+40收 bero 12o', null, 15], ['（50已收到）溢价66收个ppflight lift s2', null, 50], ['【总价50已出】牛马云Cloudnium LA 0.54/月', 50, null]]) { const i = P(t).items[0]; assert.equal(i.price ?? null, price, t); assert.equal(i.rough ? null : i.premium ?? null, premium, t); }
  assert.equal(P('[已出]绿云GreenCloud 4T大盘鸡 (JP IIJ) 剩余价值1071出，1000已出').items[0].premium, -71);
});
test('降成打折、从出改成收的，以新标题为准', () => {
  assert.match(C.richer('剩余价值出 bero 12o', '剩余价值9折出 bero 12o'), /9折/); assert.match(C.richer('溢价50收 bero 12o', '【出】出一台 bero 12o'), /出一台/); assert.match(C.richer('【出】bero 12o', '【出租】bero 12o'), /出租/);
});
test('出租帖的价签不写卖价行情', () => { const v = C.view(P('【出租】bero 12o'), () => Array.from({ length: 6 }, (_, k) => ({ ...row(100 + k), id: `r${k}#0`, post: `r${k}` }))); assert.equal(v.tag.mid, null); assert.equal(v.cards[0].mid.n, 6); });
test('标题改成只剩“已出”时保留原来的价格', () => {
  assert.equal(C.richer('溢价100出 bero 12o', '已出'), '溢价100出 bero 12o'); assert.equal(C.richer('溢价100出 bero 12o', '【已出】溢价80出 bero 12o'), '【已出】溢价80出 bero 12o');
  assert.equal(C.richer('7元出一个PPF边加料 S，12元出个边角料 M', '9.9元出一个PPF边角料 M'), '9.9元出一个PPF边角料 M');
  assert.equal(C.richer('1900收ovh 独立服务器 KS-LE-6', '1700慢收ovh 独立服务器 KS-LE-6'), '1700慢收ovh 独立服务器 KS-LE-6'); // 独服改价也以新标题为准
});

test('手动纠正优先，正文补上续费到期后能算溢价', () => {
  const p = P('100出个小鸡 bero', null, { model: 'bero-12' }); assert.equal(p.items[0].model.id, 'bero-12');
  const b = C.parseBody('续费价格：39.9 USD / 年\n到期时间：2027-06-23\n总价：¥950', NOW), i = P('出一台 DMIT LAX Pro WEE', b).items[0]; assert.equal(i.days, 182); assert.ok(i.premium > 800);
});

test('讨论帖不打价签，写法随意的买卖帖照常', () => {
  for (const x of ['为什么这么多人收绿云的？', '【NQ】bero十周年庆的机器已经超售成麻瓜了🤣', 'ppf这电信都没过白就拉出来卖，老板这么缺钱吗？', '今天dmit会出圣诞活动吗？', '甲骨文东京一般挂脚本多久能开出啊？']) assert.equal(C.view(P(x), () => []).tag, null, x);
  for (const x of ['剩余收 isvoro 香港 lite 9.9/月', '160push出dartnode lax 19刀', '收台ppf s1 +100能收到吗', '{出}zouter jp', '准备出一个vmiss JP.TKY.STD.Basic', '（出完了）摆摊出shlii大大怪香港']) assert.notEqual(C.view(P(x), () => []).tag, null, x);
});

test('Push 费不算总价，包 push 的总价照算', () => {
  const one = (t) => { const i = P(t).items[0]; return [i.price, i.premium, i.ratio]; };
  assert.deepEqual(one('剩余价值9折 包5CAD PUSH 出一个VMISS CMIN2 54CAD年付'), [null, null, 0.9]);
  assert.equal(one('65包push出v6vps 0.48刀年付')[0], 65); assert.equal(one('已出 20元 push 出bero 12o')[0], 20); assert.equal(one('剩余价值+Push费出bero 12o')[1], 0);
});

test('正文补溢价：标题的总价优先，对不上的正文溢价不用', () => {
  const p = (t, body) => C.parse(t, body, null, { now: NOW }).items[0];
  const a = p('【已出】VMR总价310元，L2年付45刀，春季特惠款', { residual: 106 }); assert.equal(a.premium, 204); assert.equal(a.price, 310);
  assert.equal(p('299出台EBSSystems美东Verizon家宽', { residual: 31, premium: 299 }).premium, 268);
  const b = C.parseBody('出panstarLAXPreNano到期时间2027/12/2301:25【VPS剩余价值详情】金额:55.92USD·年付汇率:1USD=7', NOW, true); assert.equal(b.expiry, '2027-12-23'); assert.deepEqual(b.renew, { amount: 55.92, cur: 'USD', months: 12 });
  assert.equal(C.parseBody('溢价30001T版本价格可谈', NOW, true).premium, undefined); assert.equal(C.parseBody('剩余价值9折出', NOW, true).residual, undefined);
});

test('月付机只有总价时估算溢价，并标“约”', () => {
  const i = P('总价188出VMISS TRI.Basic 绝版老价$4.50 CAD/月').items[0]; assert.equal(i.rough, true); assert.ok(i.premium > 165 && i.premium < 188);
  assert.match(C.view(P('总价188出VMISS TRI.Basic 绝版老价$4.50 CAD/月'), () => []).tag.show, /^约\+¥/); assert.equal(P('总价160出一台VMR L2 45刀年付').items[0].premium, null);
});

test('高于成交中位 30% 不算市场价', () => {
  const rows = [100, 120, 150, 160, 220].map((x) => row(x)); assert.equal(J('溢价190出 bero 12o', rows).label, '市场价');
  const v = J('溢价200出 bero 12o', rows); assert.equal(v.label, '偏贵'); assert.match(v.reason, /比中位高 33%/);
});

test('撤回的不算成交，也不进样本；估算的溢价不进中位', () => {
  for (const x of ['溢价150出 bero 12o 不出了', '（不收了）溢价150收 bero 12o', '(取消) 溢价150出 bero 12o']) { const p = P(x); assert.equal(p.state, 'void', x); assert.equal(C.samplesOf(p, { id: 1 }).length, 0); }
  assert.equal(P('已收 bero 12o 不收了').state, 'done'); assert.equal(P('溢价150出 bero 12o，不收鸡腿').state, 'open');
  assert.equal(C.samplesOf(P('总价188出VMISS TRI.Basic 绝版老价$4.50 CAD/月'), { id: 1 })[0].premium, null);
});

test('原价、改邮箱、单出、剩余折扣', () => {
  const one = (t) => { const i = P(t).items[0]; return [i.price, i.premium, i.ratio]; };
  assert.equal(one('原价275出 dmit tiny')[0], 275); assert.equal(one('出 搬瓦工 minibox，原价930收的')[0], null); assert.equal(one('300 改邮箱出bero 4.9o')[0], 300);
  assert.equal(one('【出】总价打包950 push出 RS 1000 G9.5 iv PRO 德国2台 单出500')[0], 500);
  assert.deepEqual(one('【出】剩余88折 总价88 bero 12o'), [88, -12, 0.88]); assert.deepEqual(one('剩余价值折价25%出 bero 12o'), [null, null, 0.75]); assert.equal(one('剩余价值 10.0 折 总价 100 出 bero 12o')[1], 0);
  assert.equal(one('【已出】OVH KS-B 160GB SSD + 32GB 内存 ¥140 PUSH')[1], null);
});

test('没写档位的机型不进样本、不给参考价，价格照常显示', () => {
  const rows = Array.from({ length: 8 }, () => row(200)), un = C.MODELS.filter((m) => /未写/.test(m.name)); assert.ok(un.length >= 9 && un.every((m) => m.vague));
  const p = P('溢价100出 ppf lift'), v = C.view(p, () => rows); assert.match(v.cards[0].model.name, /未写档位/);
  assert.equal(C.samplesOf(p, { id: 1 }).length, 0); assert.equal(v.tag.mid, null); assert.equal(v.tag.show, '+¥100'); assert.equal(v.tag.label, '溢价'); assert.match(v.cards[0].reason, /没写档位|没写清/);
  const b = C.view(P('溢价100收 vmr l3'), () => rows); assert.equal(b.tag.mid, null); assert.match(b.cards[0].reason, /没写档位|没写清/);
});

test('参考价分近期中位、上次成交和全部平均；近期不够 5 笔就放宽天数', () => {
  const now = Date.now(), mk = (list) => list.map(([d, v], k) => ({ id: `${k}#0`, post: String(k), side: 'sell', sold: true, premium: v, ratio: null, ts: d == null ? 0 : now - d * 864e5, title: `t${k}` }));
  const s = C.group(mk([[1, 100], [2, 110], [3, 120], [4, 130], [5, 140], [40, 200], [50, 210]])).deal.premium;
  assert.equal(s.recent.days, 30); assert.equal(s.recent.n, 5); assert.equal(s.recent.mean, 120); assert.equal(s.month, 5); assert.equal(s.recent.median, 120); assert.equal(s.last.v, 100); assert.equal(s.mean, 144.29);
  assert.equal(C.group(mk([[1, 100], [2, 110], [40, 120], [41, 130], [42, 140]])).deal.premium.recent.days, 60);
  const none = C.group(mk([[null, 100], [null, 110], [90, 120], [91, 130], [92, 140]])).deal.premium; assert.equal(none.recent, null); assert.equal(none.last.v, 120); // 日期不详的不当“上次”
});
test('贵贱按近期行情说：老成交偏高时，不拿老价格当市场价', () => {
  const now = Date.now(), rows = [100, 105, 110, 110, 120, 300, 300, 310, 320].map((v, k) => ({ id: `${k}#0`, post: String(k), model: 'bero-12', months: 12, side: 'sell', sold: true, premium: v, ratio: null, ts: now - (k < 5 ? k + 1 : k + 30) * 864e5, title: `t${k}` }));
  const v = C.view(C.parse('溢价200出 bero 12o'), () => rows, {}); assert.equal(v.tag.label, '偏贵'); assert.equal(v.tag.mid.days, 30); assert.equal(v.tag.mid.median, 110); assert.deepEqual(C.refOn(v.tag.mid), ['近30天成交', '+¥110']);
});
test('只有总价时，用成交中位倒推对应的剩余天数', () => {
  const now = Date.now(), rows = [130, 132, 132, 134, 140].map((v, k) => ({ id: `${k}#0`, post: String(k), side: 'sell', sold: true, premium: v, ratio: null, ts: now - k * 864e5 - 1e6, title: `t${k}` })), hint = (t) => C.view(C.parse(t), () => rows, {}).tag.hint;
  assert.match(hint('170 收个vmiss la TRI basic 45年付 想要个线路机'), /还剩约 6\d 天/); assert.match(hint('100收vmiss la TRI basic 45年付'), /先问清剩余时间/); assert.match(hint('总价500出vmiss la TRI basic 45年付'), /刚续费的也只值约 ¥34\d/);
});
test('已出的价签带上总价和用时；走势线平滑、不越界，样本少就不画', () => {
  const now = Date.now(), v = C.view(C.parse('【已出】溢价50出 bero 12o'), () => [], { ts: now - 2.5 * 864e5, soldAt: now }); assert.ok(v.tag.facts.includes('3 天内出掉'));
  const p = Array.from({ length: 12 }, (_, k) => ({ t: now - k * 864e5, v: 100 + (k % 3) * 10 })), line = C.trend(p); assert.ok(line.length > 40); assert.ok(line.every((x) => x.v >= 100 && x.v <= 120)); assert.deepEqual(C.trend(p.slice(0, 4)), []);
});

test('求购出价：标题没写就读正文的一句价钱，都没有就只写参考价', () => {
  const B = (t) => { const b = C.parseBody(t, Date.now(), true); return b.premium != null ? `+${b.premium}` : b.total ? `${b.total.amount}${b.total.cur}` : ''; };
  for (const [t, want] of [['+60', '+60'], ['60收', '60CNY'], ['溢价60收', '+60'], ['预算100左右', '100CNY'], ['带价来，200以内收', '200CNY'], ['口令+邮箱', ''], ['rtoutlook原油', ''], ['1核1024M10GB500M网络', ''], ['续费45刀 2027-12-20收到的', ''], ['99年付收', '']]) assert.equal(B(t), want, t);
  const tag = (t, b) => C.view(C.parse(t, b && C.parseBody(b, Date.now(), true)), () => [], {}).tag, a = tag('继续收v6vps 0.6刀款', '+60'); assert.equal(a.show, '+¥60');
  assert.equal(tag('继续收v6vps 0.6刀款').say, ''); assert.equal(tag('继续收v6vps 0.6刀款', '60收').show, '¥60'); assert.equal(tag('溢价80收v6vps 0.6刀款', '+60').show, '+¥80');
});

test('一帖几款：价签里每款各写各的价', () => {
  const tag = (t) => C.view(C.parse(t), () => [], {}).tag, a = tag('收PPF LIFT S创+150，S1+100');
  assert.deepEqual(a.items.map((i) => [i.name, i.show]), [['LIFT S 创始人', '+¥150'], ['LIFT S1', '+¥100']]); assert.equal(tag('收PPF LIFT S创、S1').say, undefined);
  assert.deepEqual(tag('【出】摆摊出机：Orangevps SG原生 & zouter JP plus 首发月付28').items.map((i) => i.name.split(' ')[0]), ['OrangeVPS', 'Zouter']); // 几家的机器放一起，写上商家
});

test('低于剩余价值叫折价，高于才叫溢价，只有总价就写总价', () => {
  const P = (t) => { const p = C.parse(t); return p.premium; }, tag = (t) => C.view(C.parse(t), () => [], {}).tag;
  for (const t of ['折价20出bero 49o', '亏20出bero 49o', '亏本20出bero 49o', '低于剩余价值20出bero 49o', '剩余价值-20出bero 49o', '剩余价值减20出bero 49o', '溢价-20出bero 49o', '【出】-20出bero 49o', '倒贴20出bero 49o']) assert.equal(P(t), -20, t);
  const g = (t) => { const x = tag(t); return [x.label, x.word, x.show]; };
  assert.deepEqual(g('折价20出bero 49o'), ['折价', '折价', '-¥20']); assert.deepEqual(g('溢价20出bero 49o'), ['溢价', '溢价', '+¥20']); assert.deepEqual(g('剩余价值出bero 49o'), ['溢价', '', '不加价']);
  assert.deepEqual(g('总价300出bero 49o'), ['总价', '总价', '¥300']); assert.deepEqual(g('总价300出bero 49o 剩余价值350'), ['折价', '折价', '-¥50']); assert.equal(tag('折价50收bero 49o').word, '折价'); assert.equal(tag('【折价出】bero 49o').say, '折价出');
  assert.equal(P('bero 49o - 299出'), null); assert.equal(P('溢价20-30出bero 49o') < 0, false);
  assert.equal(C.plus(0), '不加价'); assert.equal(C.plus(-20), '折价 -¥20'); assert.equal(C.plus(200), '溢价 +¥200');
});

test('月续、年续写的是续费价；几月续费、今年续费不是周期', () => {
  for (const [t, want] of [['出懒猫云 全球家宽超大杯0.1折 月续费0.7元', '0.7 CNY 1'], ['30元出 Prepaid-Host 6C10G200G，月续6.39欧', '6.39 EUR 1'], ['出RackNerd 1C1G，年续 $10.60', '10.6 USD 12'], ['出 bero 12o 12月续费30刀', ''], ['出 bero 12o 今年续费30刀', '']]) { const r = P(t).items[0].renew; assert.equal(r ? `${r.amount} ${r.cur} ${r.months}` : '', want, t); }
});
test('没写“付”或用斜杠写的续费价照样识别，不再标续费未知', () => {
  const b = C.parseBody('收华纳云246半年HK剩余价值收+20tg@AS_4134', NOW, true);
  assert.equal(b.premium, 20);
  const p = P('收华纳云 246半年HK', b), v = C.view(p, () => [], { id: '1151993' });
  assert.deepEqual(p.renew, { amount: 246, cur: 'CNY', months: 6 });
  assert.equal(p.months, 6);
  assert.equal(v.tag.renew.name, '续费');
  assert.equal(v.tag.renew.show, '¥246/半年');
  assert.equal(v.tag.show, '+¥20');
  assert.deepEqual(P('【出】剩余价值出Kuroit 21英镑3年').renew, { amount: 21, cur: 'GBP', months: 36 });
  assert.deepEqual(P('【出机】 RakSmart cn2 3.99/月').renew, { amount: 3.99, cur: 'USD', months: 1 });
  assert.deepEqual(P('溢价400出华纳云 香港轻量 236/年').renew, { amount: 236, cur: 'CNY', months: 12 });
  assert.deepEqual(P('+50 收HHost US 39🔪年').renew, { amount: 39, cur: 'USD', months: 12 });
  assert.deepEqual(P('出 VMISS HK-STD 10.8CAD月').renew, { amount: 10.8, cur: 'CAD', months: 1 });
});

test('VPS.ss 剩余价值模板：实付卖家、卖家折价和带点续费均正确识别', () => {
  const raw = '【VPS 剩余价值详情】\n续费金额: 6.00 USD · 月付\n汇率: 1 USD = 6.707 CNY\n交易日期: 2026-12-24\n到期日期: 2027-01-23\n剩余天数: 30 天 / 30 天 (100.0%)\n剩余价值: ¥ 40.24 ≈ 6.00 USD\n实付卖家: ¥ 40.00\n卖家折价: -¥ 0.24\n买家总支出: ¥ 40.00\n综合日均: ¥1.333 / 天\n── by VPS.ss';
  for (const flat of [false, true]) {
    const b = C.parseBody(flat ? raw.replace(/\n/g, '') : raw, NOW, flat);
    assert.deepEqual(b.renew, { amount: 6, cur: 'USD', months: 1 }, `flat=${flat}`);
    assert.deepEqual(b.total, { amount: 40, cur: 'CNY' }, `flat=${flat}`);
    assert.equal(b.residual, 40.24, `flat=${flat}`);
    assert.equal(b.premium, -0.24, `flat=${flat}`);
    const p = P('【出】PPFlight LIFT S3 6$款', b);
    assert.equal(p.price, 40);
    assert.equal(p.premium, -0.24);
  }
});

test('LowEndRack 3.99/5.99/7.99 大盘鸡拆成三款并自动带出月付续费周期', () => {
  const p = P('【收】lowendrack 3.99 5.99 7.99 大盘鸡 带价来'), v = C.view(p, () => [], { id: '1' });
  assert.equal(p.relation, 'or');
  assert.deepEqual(p.items.map((i) => [i.model.id, i.months]), [['lowendrack-storage-399', 1], ['lowendrack-storage-599', 1], ['lowendrack-storage-799', 1]]);
  assert.deepEqual(v.tag.items.map((x) => x.ref), ['续费 $3.99/月', '续费 $5.99/月', '续费 $7.99/月']);
});

test('两位年份到期日（如 27.10.26到期）能算出剩余价值和溢价，不误认 IP', () => {
  const p = P('［已出］800出bero 89o 27.10.26到期');
  assert.equal(p.expiry, '2027-10-26');
  assert.ok(p.days > 250 && p.residual > 500 && p.premium > 150 && p.premium < 300);
  assert.equal(P('出搬瓦工 27年1月17到期').expiry, '2027-01-17');
  assert.equal(P('出小鸡 192.27.10.26 到期未定').expiry, null);
});

test('无溢价参考时回退到总价参考，并支持 1-2 条挂牌/求购参考，不下贵贱结论且不混跨周期总价', () => {
  const mk = (list) => list.map(([price, o], k) => ({ id: `${k}#0`, post: String(k + 1), model: 'vpstaxi-jp-mini', months: 12, side: 'sell', sold: true, premium: null, ratio: null, price, ts: NOW - k * 864e5, title: `t${k}`, ...o }));
  // 1) 同周期 5 笔总价成交：显示成交总价中位，绝不下贵贱结论
  const deals = mk([[170, {}], [180, {}], [185, {}], [190, {}], [200, {}]]);
  const v = C.view(P('总价210出一个TAXI JP 10刀年付'), () => deals, { id: '999' });
  assert.equal(v.cards[0].sure, false);
  assert.equal(v.cards[0].tone, 'plain');
  assert.equal(v.tag.mid.key, 'price');
  assert.equal(v.tag.mid.pool, 'deal');
  assert.equal(v.tag.mid.median, 185);
  assert.match(C.midName(v.tag.mid), /成交总价中位/);
  assert.match(C.refOn(v.tag.mid, v.tag.basis)[0], /成交总价/);
  assert.match(v.cards[0].reason, /含剩余价值/);

  // 2) 有 1-2 笔真实总价成交 vs 1 条未成交溢价挂牌：优先真实总价成交
  const mix = [row(50, { sold: false }), ...mk([[180, {}], [200, {}]])];
  const vm = C.judge(P('总价210出一个TAXI JP 10刀年付').items[0], mix);
  assert.equal(vm.mid.key, 'price');
  assert.equal(vm.mid.pool, 'deal');
  assert.equal(C.midName(vm.mid), '成交过总价');
  assert.equal(C.midValue(vm.mid), '¥180 和 ¥200');

  // 3) 无成交但有 1-2 条挂牌：展示“挂牌过”/“挂牌过总价”
  const ask1 = C.judge(P('溢价100出 bero 12o').items[0], [row(80, { sold: false })]);
  assert.equal(ask1.mid.pool, 'ask');
  assert.equal(C.midName(ask1.mid), '挂牌过');
  assert.equal(C.refOn(ask1.mid)[0], '1条挂牌');
  assert.doesNotMatch(ask1.reason, HINT);

  const askPrice1 = C.judge(P('总价210出一个TAXI JP 10刀年付').items[0], mk([[190, { sold: false }]]));
  assert.equal(askPrice1.mid.key, 'price');
  assert.equal(askPrice1.mid.pool, 'ask');
  assert.equal(C.midName(askPrice1.mid), '挂牌过总价');
  assert.doesNotMatch(askPrice1.reason, HINT);

  // 4) 不同付款周期的总价不混算（月付帖子不拿年付总价当参考）
  const monthlyItem = P('总价30出 VMISS LAX TRI.Basic 月付').items[0];
  const yearlyDeals = mk([[170, { months: 12 }], [180, { months: 12 }], [190, { months: 12 }]]);
  assert.equal(C.judge(monthlyItem, [], C.MIN, yearlyDeals).mid, null);
});

test('KFCHost JP T1 4.31刀与酷网云五折 C/D 归入统一目录机型并带出月付续费', () => {
  for (const t of ['【出】20出 KFCHost JP T1 4.31刀 2500G流量 500Mbps口 ns邮箱push', '【20出】ns原邮出PO0对端KFCHOST Tier1 2C1G 500M@2500G，月付4.31刀，今天刚抽的']) {
    const p = P(t);
    assert.equal(p.items[0].model.id, 'kfc-jp-t1-431', t);
    assert.equal(p.items[0].months, 1, t);
    assert.equal(C.view(p, () => []).tag.renew.show, '$4.31/月', t);
  }
  for (const t of ['90出酷网云五折C', '【总价90出】酷网云 HK.EN1.C 五折款 月付 3.5刀']) {
    const p = P(t);
    assert.equal(p.items[0].model.id, 'kuwang-en1-c-5', t);
    assert.equal(p.items[0].months, 1, t);
    assert.equal(C.view(p, () => []).tag.renew.show, '$3.5/月', t);
  }
  assert.equal(P('溢价150收酷网云5折D').items[0].model.id, 'kuwang-en1-d-5');
});

test('商家名紧贴数字（如 V6VPS4.8年付）正常识别续费价和机型，4.79刀不误归 4.8 款', () => {
  const p = P('【85出】V6VPS4.8年付，包PUSH');
  assert.equal(p.items[0].model.id, 'v6vps-mini-48');
  assert.equal(p.items[0].months, 12);
  assert.deepEqual(p.items[0].renew, { amount: 4.8, cur: 'USD', months: 12 });
  assert.equal(p.items[0].price, 85);
  assert.equal(P('130出 v6vps hk 4.79刀').items[0].model.id, 'v6vps-hk-v4');
  assert.equal(P('120出包PUSH V6VPS hk 8折款的4.79月').items[0].model.id, 'v6vps-hk-v4');
  assert.deepEqual(P('出v6vps优化0.6刀和4.79刀').items.map((i) => i.model.id), ['v6vps-mini-60', 'v6vps-hk-v4']);
});

test('成类解析修复：词缀粘数字、每月/斜杠/欧式逗号续费、+溢价接年付、剩余价值变体、上游与转售不误拆', () => {
  assert.deepEqual(P('35出Akile HKL9.9月付').items[0].renew, { amount: 9.9, cur: 'CNY', months: 1 });
  assert.deepEqual(P('出个懒猫绿绿的日本kddi家宽，五折每月7.5r').items[0].renew, { amount: 7.5, cur: 'CNY', months: 1 });
  assert.deepEqual(P('15出 wap.ac US VPS Netflix解锁 每月2🔪').items[0].renew, { amount: 2, cur: 'USD', months: 1 });
  assert.equal(P('[收】 isvoro uspro 每月20以内的').items[0].renew, null);
  assert.deepEqual(P('(出)+50出Newnb/nobrand 沪港300GIB款,带CM前置,23/m,220.8/y').items[0].renew, { amount: 23, cur: 'CNY', months: 1 });
  assert.deepEqual(P('想出一个 VPS 2000 ARM G11 MNZ 续费 9,67 € 一个月').items[0].renew, { amount: 9.67, cur: 'EUR', months: 1 });
  assert.equal(P('出 netcup 德国纽伦堡 RS 1000 G12 Pro 硬盘翻倍 剩余价值+500 年付 10.35EUR/月').items[0].premium, 500);
  assert.equal(P('【剩余价值20￥出】Taipei101 SklineJP 3.2$/月').items[0].price, 20);
  assert.equal(P('[已出] 剩余价值 VMRACK L2.VPS.1C1G.Base 年付 26刀').items[0].premium, 0);
  assert.equal(P('【收】原价原油收个面包云breadcloud US 12刀/年').items[0].premium, 0);
  assert.equal(P('剩余价值折价出 Bestvm 德国Pro 9929 预售287年付').items[0].premium, null);
  assert.equal(P('【出】15出大大怪shlii狗妈奶爸HK-Nano').items.length, 1);
  assert.equal(P('【出】15出大大怪shlii狗妈奶爸HK-Nano').items[0].price, 15);
  assert.deepEqual(P('【出】收到bero了，溢价50出月付4刀 bagevm jps').items.map((i) => i.brand), ['bage']);
  assert.deepEqual(P('剩余价值378出zgo 58刀年付 上游是netlab').items.map((i) => i.brand), ['zgo']);
  assert.deepEqual(P('45出懒猫DE9929月付4.5 小杯700g5折').items[0].renew, { amount: 4.5, cur: 'CNY', months: 1 });
  assert.equal(P('【出】一口价222元（剩余价值的8.9折） 出 年付Ciallo DE 9929。折合每月19元').items[0].renew, null);
});

test('无币种裸整数套餐价与档位号统一识别（mk广港268、boil 297、白丝299、datawave 108 等），不误吃售价/流量', () => {
  const m = (t) => P(t).items[0].model;
  assert.equal(m('（已出）总价1500出mk广港268').id, 'mkcloud-gzhk-268');
  assert.equal(m('【包 Push 出】 MK 沪日IX 6T G口 474').id, 'a:mkcloud:沪日|¥474');
  assert.equal(m('（已出）总价1500出mk广港268').vague, false);
  assert.equal(m('【出】降价+850出Boil 297 600M').id, 'boil-hkt-297');
  assert.equal(m('收一个白丝4837，299那款').id, 'cloudsilk-4837');
  assert.equal(m('【收】128收 Datawave JP BF-A 1T 108').id, 'datawave-jp-std');
  assert.equal(m('【出】原油出 resiUX 128 预售').id, 'resiux-chi');
  assert.equal(m('【出】剩余➕100出resiux 118 现货').id, 'resiux-tx');
  assert.equal(m('+100收 akko 英国299').id, 'akko-uk-299');
  assert.equal(m('【出】总价 ¥140.00 · 溢价 ¥39.99 · Datawave · TW Standard BF-A · 1C · 0.5G · 10G · 2000M · 1T').id, 'datawave-tw-std');
  assert.equal(m('150总价收TAXI LA ISP').id, 'a:vpstaxi:LAX|家宽');
});

test('2.8.0 样本库扩充：新商家、补全续费与热门机型正确归类', () => {
  const one = (t) => { const p = P(t); return [p.items[0]?.model?.id, C.view(p, () => []).tag?.renew?.show || '']; };
  assert.deepEqual(one('（已出）总价1500出mk广港268'), ['mkcloud-gzhk-268', '¥268/月']);
  assert.deepEqual(one('总价 200 出 DDPS JP 日本原生IP CDN77 年付 4335'), ['ddps-jp-4335', 'J¥4335/年']);
  assert.deepEqual(one('+100收Hostdzire SG 7o年付'), ['hostdzire-sg-7', '€7/年']);
  assert.deepEqual(one('【收】55r收vpshostingservice LA 年付$7款'), ['vpshostingservice-la-7', '$7/年']);
  assert.deepEqual(one('[出] +30 SSNAI cloud 家宽 1 号线-plus 月付 18.99 USD'), ['ssnai-us-plus', '$18.99/月']);
  assert.deepEqual(one('微溢价收个DMIT-LAX.AS3.EB.TINY'), ['dmit-lax-eb-tiny', '$10.9/月']);
  assert.deepEqual(one('【收】溢价300收 DMIT TYO.AS3.T1.WEE'), ['dmit-tyo-wee', '$36.9/年']);
  assert.deepEqual(one('溢价300出Dmit的日本Pro 21.9刀款'), ['dmit-tyo-tiny', '$21.9/月']);
  assert.deepEqual(one('+10 收个bero4.9'), ['bero-2c8g-xmas', '€36.75/年']);
  assert.deepEqual(one('【收】+300收EBS 4.99刀/月 美家宽'), ['ebs-verizon', '$4.99/月']);
  assert.deepEqual(one('溢价2500+剩余价值收个改邮搬瓦工667有人出吗'), ['bwg-the-plan-v2', '$119/年']);
  assert.deepEqual(one('【已出】Radonet Softbank Shared Package 45刀半年款 PUSH出'), ['radonet-jp-sb-45', '$45/半年']);
});

test('没写清哪款时列出同一家对得上的几款，各写各的行情，不合在一起', () => {
  const rows = { 'bero-12': [row(100), row(120), row(150)], 'bero-49': [row(200), row(210), row(220)] }, near = (b) => (b === 'bero' ? C.guide(Object.keys(rows), (id) => rows[id] || []) : []);
  const V = (t) => C.view(P(t), (id) => rows[id] || [], { near }), v = V('出一台 bero');
  assert.equal(v.cards[0].kinN, 2); assert.deepEqual(v.cards[0].kin.map((k) => [k.id, k.pool, k.n]).sort(), [['bero-12', 'deal', 3], ['bero-49', 'deal', 3]]);
  assert.equal(v.tag.mid, null); assert.equal(v.tag.renew, undefined); assert.equal(v.tag.kin.n, 2); assert.equal(v.tag.kin.list.length, 0); assert.equal(v.tag.kin.span, '+¥120 至 +¥210'); // 几款都够三笔：只说几款和区间
  rows['bero-49'].length = 2; const w = V('出一台 bero'); assert.equal(w.tag.kin.n, 1); assert.deepEqual(w.tag.kin.list.length, 1); // 只有一款够三笔：写出名字，两笔的不拿来参照
  assert.equal(v.tag.say || '', ''); // 候选只供对照，不下贵贱结论
  assert.equal(V('溢价100出 bero 12o').cards[0].kinN, 0); // 自己有行情就不列候选
});

test('DMIT 的 AS3 与 AN5 是两款，没写代际就不猜', () => {
  const id = (t) => P(t).items[0].model?.id, a = id('溢价200收DMIT LAX AS3 EB POCKET'), b = id('溢价1000收DMIT LAX AN5 EB POCKET'), c = id('+300收 dmit eb pocket');
  assert.ok(a && b && c); assert.equal(new Set([a, b, c]).size, 3); assert.match(P('+300收 dmit eb pocket').items[0].model.name, /未写/);
});

test('正文表格里的交易日期不当成到期日期；写明的到期日换算成剩余天数', () => {
  const now = Date.UTC(2026, 11, 24, 4), B = (t, flat = true) => C.parseBody(t, now, flat);
  assert.equal(B('VPS剩余价值续费价格$25.00/年付（约¥167.78）交易日期2026-12-24到期日期2027-09-07剩余天数257/365天').expiry, '2027-09-07');
  assert.equal(B('交易日期2026-12-24到期时间2027-01-24').expiry, '2027-01-24');
  assert.equal(B('27年4月12号到期，200push出').expiry, '2027-04-12'); assert.equal(B('12/29到期').expiry, '2026-12-29'); assert.equal(B('3月1号到期').expiry, '2027-03-01');
});

test('并排写的两款都要认出来，不同币种的同一个价不拆成两款', () => {
  const ids = (t) => P(t).items.map((i) => i.model?.id);
  assert.deepEqual(ids('溢价800 收DMIT LAX AN5 PRO POCKET 年付144刀 和AN5 EB POCKET年付144刀'), ['dmit-lax-an5-pro-pocket', 'dmit-lax-an5-eb-pocket']);
  assert.deepEqual(ids('【收】PPFlight GLOBAL S/ S1 +230'), ['ppf-global-s-f', 'ppf-global-s1']); assert.equal(ids('+300收 Hostbrr 2C6G月付6.5刀/5欧').length, 1);
  assert.equal(P('【收】溢价3-400收bero 49o').premium, P('溢价3、400收bero 49o').premium); assert.equal(P('【出了】溢价50出bero 49o').state, 'done');
});

test('续费价不当成总价；减价、到期和成交的几种新写法', () => {
  const p = (t) => { const x = P(t); return [x.price, x.premium]; };
  assert.deepEqual(p('[出] 剩余价值出 ISVORO de 9929 年付149r 秒杀款'), [null, 0]); assert.deepEqual(p('出Vps.Town A5m 4H16G 年付390RMB'), [null, null]);
  assert.equal(p('【收】大大怪韩国动态家宽 NAT，月续费 10 元以内')[0], null); assert.equal(p('继续减4块出 ppf s3 lift季付')[0], null); assert.equal(p('出bero 12o 年付 300元出')[0], 300);
  assert.equal(p('150溢价 收一个bero 49o')[1], 150); assert.equal(P('卖完啦 出bero 49o').state, 'done'); assert.equal(P('（已转某某）出台bero 49o').state, 'done'); assert.equal(P('【不出了】bero 49o').state, 'void');
  const now = Date.UTC(2026, 11, 24, 4), B = (t) => C.parseBody(t, now, true);
  assert.equal(B('带免费区1227到期').expiry, '2026-12-27'); assert.equal(B('到期日12.29').expiry, '2026-12-29'); assert.equal(B('还有8天到期').days, 8);
  assert.notEqual(P('350收懒猫云 狗妈 HK 0.1折 超大杯').items[0].model.id, P('350收懒猫云 狗妈 HK 0.1折 大杯').items[0].model.id);
  assert.equal(P("收鸡+3888 DMIT PRO HKG维多利亚").items[0].model.id, "dmit-hkg-victoria");
});

test('真实页面上读错过的写法', () => {
  const fee = (t) => { const v = C.view(P(t), () => []); return [v.cards[0].renewal?.show, v.tag.renew?.show]; };
  assert.deepEqual(fee('【出】a400互联洛杉矶9929 1T流量款/续费128 CNY，改邮'), ['¥128，没写周期', '¥128，没写周期']); assert.equal(fee('出 dmit eb wee 续费39.9刀')[0], '$39.9/年');
  const all = (t) => P(t).items.map((i) => [i.price, i.premium]);
  assert.deepEqual(P('【随缘收】白丝9929，239年付款sjc 带价来').renew, { amount: 239, cur: 'CNY', months: 12 }); assert.equal(P('溢价1,200出bero 49o').premium, 1200);
  assert.deepEqual(all('降价, 溢价20出 raksmart 4.99 月付精品CN2--平替dmit'), [[null, 20]]); assert.equal(P('我还出 netcup 老1o').side, 'sell'); assert.equal(P('买一个Dmit11刀的pro').side, 'buy');
  assert.deepEqual(all('总价20出 bestvm uspro五折 11.5 。+40出懒猫 韩国 3折月4.5r'), [[20, null], [null, 40]]); assert.notEqual(C.view(P('[已出]+1700出ovh ks-le-6 1.92*2TB gra机房'), () => []).cards[0].renewal?.show, '€1.92，没写周期');
});

test('已无/已🈚️/无/没了/出完/出了等已售状态与正文非空白前导报价正确识别，不误伤正常标题', () => {
  for (const t of ['已无 taxi lax v6only', '【已🈚️】 taxi lax v6only', '【无】明盘¥900出 OVH KS-LE-3', '「无」vps.taxi LA 3刀/月', '【没了】100元出 bero 12o', '【出完】原邮出 KFCHOST JP T1 4.31刀', '【全出完】bero49o周年庆', '【交易完成】 70 出个 DMIT LAX.AS3.Pro.TINY', '出了lowendrack ATT 9.9刀/月', '没了，包push出 bero 12o']) {
    assert.equal(C.stateOf(t), 'done', t);
  }
  for (const t of ['【快讯】NS邮箱现已无法注册V6VPS', '【健在】Claude Pro 已无感续费', 'isif已无优化线路？', '【收】老款malibu，无pp无工单', '没机用了，收台 V6VPS 0.6刀 +60']) {
    assert.equal(C.stateOf(t), 'open', t);
  }
  const B = (t, flat = true) => C.parseBody(t, NOW, flat);
  assert.deepEqual(B('玩不来¥65出').total, { amount: 65, cur: 'CNY' });
  assert.deepEqual(B('玩不来¥65出', false).total, { amount: 65, cur: 'CNY' });
  assert.deepEqual(B('今晚出的人好多，才想起来自己抢过一台111出一台，ns原邮push').total, { amount: 111, cur: 'CNY' });
  assert.deepEqual(B('剩余47.71CAD，折合人民币225出吧').total, { amount: 225, cur: 'CNY' });
  assert.deepEqual(B('账号内还有128CNY余额，一共180出了').total, { amount: 180, cur: 'CNY' });
  assert.deepEqual(B('续费149元/月。转让报价135元。').total, { amount: 135, cur: 'CNY' });
  assert.deepEqual(B('前三个月减5刀,剩余价值140出').total, { amount: 140, cur: 'CNY' });
  assert.equal(B('年付6刀出').total, undefined);
  assert.equal(B('DS1-SEEDNET-300MDYN这个，100出账单').total, undefined);
  assert.equal(B('看到别人有剩余出54的，可以出push和中介费').total, undefined);
  assert.equal(B('从这210收的https://www.nodeseek.com').total, undefined);
});

test('VPS.Taxi LAX 仅V6 6刀各写法统一归类，纯总价机型在机型库可统计并标注总价', () => {
  for (const t of ['出 taxi lax v6only', '【已🈚️】 taxi lax v6only', '已无 taxi lax v6only', '80出 taxi laipv6 年付6刀', '【已收】60收个taxi v6only mini', '总价75出Vps.Taxi LA IPv6 Only Mini年付6刀', '65收刚刚的6刀 v6 taxi', '（已出）80出Vps.Taxi LA IPv6 Only Mini年付']) {
    const p = P(t);
    assert.equal(p.items[0]?.model?.id, 'vpstaxi-lax-v6', t);
    assert.equal(p.items[0]?.months, 12, t);
  }
  const p = P('【已🈚️】 taxi lax v6only', C.parseBody('玩不来¥65出', NOW, true));
  assert.equal(p.state, 'done'); assert.equal(p.price, 65); assert.equal(p.model.id, 'vpstaxi-lax-v6');
  const rows = [65, 75, 80, 80].map((price, k) => ({ id: `${k}#0`, post: String(k + 1), model: 'vpstaxi-lax-v6', months: 12, side: 'sell', sold: true, price, premium: null, ratio: null, ts: NOW - k * 864e5, title: `t${k}` }));
  const e = C.entry(C.known('vpstaxi-lax-v6'), [12], () => rows);
  assert.equal(e.ready, true); assert.equal(e.n, 4); assert.equal(e.sold, 4);
  assert.equal(e.cycles[0].key, 'price'); assert.equal(e.cycles[0].deal.median, 77.5);
});

test('总价与出/收之间带慢/速/急/秒/口令/左右/原邮/一口价等修饰词时正常识别总价', () => {
  for (const [t, want] of [
    ['摸完，158慢出dartnode 13.99刀 LAX-GOLD-3', 158],
    ['60慢出V6VPS 香港4.8刀年付', 60],
    ['280 速出个 bero 圣诞 2H8G80G', 280],
    ['70口令收 ServerHost 年付7刀小鸡', 70],
    ['450左右收 bero 49o 十周年', 450],
    ['700原油出 solidvps 闪购75刀', 700],
    ['【出】50人民币出Bytevirt NAT-512-KVM', 50],
    ['特价 150 一口价 出 ZgoCloud 洛杉矶三网年付', 150],
  ]) {
    assert.equal(P(t).price, want, t);
  }
  assert.equal(P('300 鸡腿出个 DMIT TINY').price, null);
  assert.equal(P('出懒猫云全球家宽1折 1区 续费7元/月，12个家宽出口').price, null);
  assert.equal(P('【继续出】VMISS TRI 月付 4.5/ 余额70 CAD 原油出').price, null);
  assert.equal(P('降价出dartnode 24.99刀，275收的260出，ns邮箱转移').price, 260);
  assert.deepEqual(C.parseBody('玩不来，158慢出', NOW, true).total, { amount: 158, cur: 'CNY' });
});

test('价格单位：几千、外币溢价、无溢价和块钱按写法换算', () => {
  for (const [t, total, premium] of [
    ['【收】溢价3.8K收 9.9o的ovh-le-b BHS机房的大满贯', null, 3800], ['总价 1.5K 出 OVH SYS-LE-2 IE 区 BHS 机房', 1500, null], ['【收】1.1k 收 OVH KS-LE-3 混合硬盘中奖', 1100, undefined],
    ['溢价 1000 收LowEndRack服务器265K', null, 1000], ['【出】+10出serverhost 18.99 i9-14900k 2c2g小钢炮', null, 10], ['【收】700+剩余价值收CCS I7-6700K 洛杉矶90刀', null, 700],
    ['收digitalfyre-sg-16c16g，+100u', null, 671], ['【出】无溢价出datawave JP STD 1T ¥13/月', null, 0], ['【无溢价40出】Raksmart CN2 NS邮箱push', 40, 0],
  ]) { const p = P(t); if (total !== undefined) assert.equal(p.price, total, t); if (premium !== undefined) assert.equal(p.premium, premium, t); }
  const usd = P('[出] 溢价10刀 ByteVirt LA PERFORMANCE 7950X3D', null, null, { rates: { USD: 7 } }); assert.equal(usd.premium, 70); // 用当天汇率
  const p = P('-10块钱出 RackNerd 黑五闪购款 1C1G 圣何塞 San Jose（$15.98/年，明年11月19日到期'); assert.equal(p.premium, -10); assert.ok(p.price > 80 && p.price < p.residual);
});

test('加号后面不是钱的不算溢价', () => {
  for (const t of ['【出】OVH KS-LE-3 | GRA | 2× SSD 480 GB + 2× SATA 12000 GB 24T 硬盘中奖', '【已出】Raksmart 3.99CN2 + 2.32ISP 已开内网，未送中', '【收】收raksmart一号至少2个4837+1个国际bgp 10t的', '【已出】剩余价值七五折+3折push费用 出zgo 三网各自优化', '出Raksmart 3.99刀CN2+1.81刀ISP，已组内网']) assert.ok(P(t).items.every((i) => i.premium == null), t);
  assert.equal(P('【出】剩余价值+3美元push费 出 PPF LITE S2').premium, 0); assert.equal(P('【已出】剩余价值七五折+3折push费用 出zgo 三网各自优化').ratio, 0.75);
});

test('“折价 N 出”按占续费价的比例分清是让掉还是成交价', () => {
  assert.equal(P('折价20出bero 49o').premium, -20);
  const a = P('[打折出]RakSmart US CN2 4.99刀/月 -月付- 12月26日到期-折价25元出', null, null, { now: Date.UTC(2026, 11, 1) }); assert.equal(a.price, 25); assert.ok(a.premium > -5 && a.premium < 0);
  assert.equal(P('折价200出 mkcloud 沪日专线iplc 包push月抛 原价买的358/月').price, 200);
  const b = P('折价 50R 190出 Fxtransit 家的US NOVA - Nano 36$/Y'); assert.equal(b.price, 190); assert.equal(b.premium, -50);
});

test('一号几机是整组的价，不进单台样本；一号一机仍是单台', () => {
  for (const [t, n] of [['[收]++7600收1号5机MEGABOX-PRO', 5], ['【溢价6000】收1号5鸡Corona', 5], ['【已出】85出牛马云Cloudnium绝版价格0.54一号四鸡', 4], ['450出hkcloudx 一号两机', 2], ['已出 66出海创一号8机', 8]]) {
    const p = P(t), i = p.items[0]; assert.equal(i.qty, n, t); assert.equal(i.scope, 'all', t); assert.equal(C.samplesOf(p, { id: 1 }).length, 0, t);
  }
  assert.equal(C.view(P('[收]++7600收1号5机MEGABOX-PRO'), () => []).tag.label.includes('求购'), true);
  const one = P('750改邮出 DMIT LAX.AS3.Pro.TINY 老价年付$119.9（2027-09-24到期，一号一机，三网CN2GIA+全美原生解锁）'); assert.equal(one.items[0].qty, 1); assert.equal(C.samplesOf(one, { id: 1 }).length, 1);
  assert.equal(P('出两台 bero 49o 12月1号2台一起').items[0].scope === 'all', false);
  const pack = P('溢价2000+剩余价值出一号两机WEE和MALIBU'); assert.equal(pack.bundle.premium, 2000); assert.equal(C.samplesOf(pack, { id: 1 }).length, 0);
});

test('没写币种的续费价按目录里这个价的币种读，写了的以写的为准', () => {
  const now = Date.UTC(2026, 11, 7), p = P('485 出 Boil HKT 300Mbps（实际 400Mbps） 季付 297 2027 年 3 月 14 日到期', null, null, { now });
  assert.deepEqual(p.renew, { amount: 297, cur: 'CNY', months: 3 }); assert.ok(p.premium > 100 && p.premium < 250, String(p.premium));
  assert.equal(P('700折价出 Boil 香港 iCable 家宽 1000Mbps 半年付 $111').renew.cur, 'USD'); assert.equal(P('剩余出 Boil HKBN 5T@1000Mbps 38$/m').renew.cur, 'USD');
  assert.deepEqual(P('完成 溢价5000收v.ps悉尼 95欧元5年付').renew, { amount: 95, cur: 'EUR', months: 60 });
  assert.deepEqual(P('60出 WAWO Hk-Kvm-ipv4 HK-Simple-0.5G ¥36.25 年 原油').renew, { amount: 36.25, cur: 'CNY', months: 12 });
  // 正文没写币种：目录里有这个价就用那款的币种，否则按人民币
  const body = C.parseBody('续费：4.5/月\n到期：2027-01-10', NOW, true); assert.equal(P('出 vmiss tri basic', body).renew.cur, 'CAD');
  assert.equal(P('出 vmiss tri basic', C.parseBody('续费：31/月', NOW, true)).items[0].renew?.cur ?? 'CNY', 'CNY');
});

test('出租车是 VPS.Taxi 的外号，真的出租帖仍是出租', () => {
  for (const t of ['【出鸡】原价push出一个出租车Taxi LAX优化 年付 30刀/年', '出台出租车3刀一个月 洛杉矶 1 号 三网优化', '出 出租车 日本 10刀年付']) { const p = P(t); assert.equal(p.side, 'sell', t); assert.deepEqual(p.brands, ['vpstaxi'], t); }
  assert.equal(P('收个出租车 lax 年付30刀').side, 'buy'); assert.equal(P('收出租车').brands[0], 'vpstaxi');
  for (const t of ['[出租] ACCK 香港', '出租netcup 1o 一个月10元', '【出租】PO0对端KFCHOST Tier1 2C1G 500M', '整租 bero 49o', 'Malibu、Heptasky ix发车/美东RS1000 出租', '70出租root两台阿里云国际', '【出租】taxi lax 一个月20']) assert.equal(P(t).side, 'rent', t);
  assert.equal(P('【出鸡】原价push出一个出租车Taxi LAX优化 年付 30刀/年').title.includes('出租车'), true); // 存下来的标题不改写
});

const ids = (t) => P(t).items.map((i) => i.model && i.model.id);
test('备选续费方案和未拆开的多份报价不进单档行情', () => {
  for (const t of [
    '溢价200收hostdzire jp 4 vCPU 6 GiB 100 GB 25T 34刀年付或99刀三年付',
    '【已收】+80 收v6vps，年付6刀或月付0.6 迁移机',
    '[已收到] 溢价80收 V6VPS 迁移机 月付0.6刀/年付6刀',
    '[已收到] +80 收v6vps 0.6刀一个月或年付 转移款',
    '随缘50总包收个v6vps4.8年付，加15收0.6,0.48。',
    '剩余+100 +Push费 收一台GGY大盘鸡，199/999的都行',
    '溢价80收 Zouter JP Standard 16.8月付/28月付',
    '【已出】VMISS出HK.BGP.DC2.Basic 剩余48天35元和LA.CN2.Basic 剩余20天15元',
  ]) assert.deepEqual(C.samplesOf(P(t)), [], t);
  const one = P('【已收】溢价80收V6VPS 月付0.6刀');
  assert.equal(C.samplesOf(one)[0].premium, 80);
  assert.equal(C.samplesOf(one)[0].sold, true);
  assert.equal(P('出 PPFlight Glide S1 月付5刀可转45刀年付 50包Push').months, 1);
  assert.equal(C.samplesOf(P('【已收】 【+10收】剩余价值+10收一个 ppflight lite s2 要第一次 push 的'))[0].premium, 10);
});

test('多款出租的价签不显示分开出售，也不贡献成交样本', () => {
  const p = P('Malibu、Heptasky ix发车/美东RS1000 出租');
  assert.equal(p.side, 'rent');
  assert.equal(C.view(p, () => []).tag.label, '出租 2款');
  assert.deepEqual(C.samplesOf(p), []);
});

test('月均报价与实际账期分开，季度总价不能进入月付', () => {
  const q = P('【已出】总 100 出 hhost LA China Optimized 三网精品 $3.9/m 季付');
  assert.deepEqual(C.samplesOf(q).map((s) => [s.months, s.price, s.sold]), [[3, 100, true]]);
  assert.equal(C.renewal(q.items[0]).show, '$11.7/季');
  assert.equal(P('【收】溢价50收 hhost美西三网优化 $3.9/月').months, 1);
  assert.equal(P('出 netcup 德国纽伦堡 RS 1000 G12 Pro 硬盘翻倍 剩余价值+500 年付 10.35EUR/月').months, 12);
});

test('同款按续费分档，转让价、溢价和下一句不定档', () => {
  for (const [title, id] of [
    ['出 BestVM US Pro 月付5元', 'bestvm-us-pro-5'],
    ['总价11.5出 BestVM US Pro 月付7元', 'bestvm-us-pro-7'],
    ['总价25出bestVM美国Pro月付11.5', 'bestvm-us-pro-115'],
    ['出 懒猫 Pavlov Nano 1折 月付2元', 'lazycat-pavlov-nano-1'],
    ['出 懒猫 Pavlov Nano 月付6元', 'lazycat-pavlov-nano-3'],
    ['出 懒猫 Pavlov Nano 5折循环10r每月', 'lazycat-pavlov-nano-5'],
    ['收 Zouter JP Standard 28月付', 'zouter-jp-std-28'],
    ['收 Zouter JP Plus 首发月付28', 'zouter-jp-plus-2c6g'],
    ['溢价70收 zouter JP 首发2T 流量 216段', 'zouter-jp-std'],
    ['出 wawo 香港 IPv6 only，¥50 包 Push，续费 ¥17.5/年', 'wawo-hk-v6-175'],
    ['溢价130收 hostdzire JP 99刀三年付 LW', 'hostdzire-jp-4c6g-34'],
  ]) assert.equal(P(title).model?.id, id, title);
  for (const t of ['出 BestVM US Pro。另出11.5/月', '出懒猫 Pavlov Nano。另出3折月付6元', '总价11.5出 BestVM US Pro', '出 wawo HK ipv6 only 总价17.5', '出 Zouter hk standard 溢价19.8', '收 Hostdzire JP 4C6G 溢价34刀']) {
    const p = P(t);
    assert.equal(p.renew, null, t);
    assert.deepEqual(C.samplesOf(p), [], t);
  }
});

test('溢价样本全部排除后，目录改用可用的成交总价', () => {
  const list = [row(300, { dup: true }), row(200, { doubt: true }), row(null, { price: 65 })];
  assert.equal(C.usePrice(C.group(list)), true);
  assert.equal(C.usePrice(C.group([...list, row(20)])), false);
});
test('同一家写了几份报价：每台各归各的机型和价格，拆不清的不进样本', () => {
  assert.deepEqual(ids('【已收】shandun DE 9929🐔 3$ 40收，2$+110'), ['shandun-de-3', 'shandun-de-2']);
  assert.deepEqual(ids('40打包出shandun 2刀德国和2.01刀香港10m不限流'), ['shandun-de-2', 'shandun-hk-std']);
  assert.deepEqual(ids('出套机 hkcloudx Intel 200M 29刀年付 和 miniv6 7.2刀年付'), ['hkcloudx-intel', 'hkcloudx-mini']);
  const two = P('[收]+300 收 bero 老10o v6 only +400收 20o'); assert.deepEqual(two.items.map((i) => i.premium), [300, 400]);
  const done = P('[出] v6vps 4.8刀年付(已出)，1.6刀月付(15包push)'); assert.deepEqual(done.items.map((i) => i.state), ['done', 'open']); assert.equal(done.items[1].price, 15);
  // 同一台的两种付法、新旧价、一次性费用和过户费，都不是第二台
  for (const t of ['溢价60收v6vps 月付0.6刀或年付6刀', '【出】Bero 2c8g 4.9欧/月 或 49欧/年', '【出】搬瓦工 The DC6 Plan（$49.41/$53年付）', '【不出了】Hkcloudx-MiniV6-1000G 0.6刀/m，包push费，1刀', '【出】150出月付￥27，nobrand(NNB),沪港CM，比￥23款多200G。']) assert.equal(P(t).items.length, 1, t);
});

test('并排写了几个地区，每个地区各算一款', () => {
  assert.deepEqual(ids('[收] Datawave sg 或者 jp 标准版 12.00/月'), ['datawave-sg-std', 'datawave-jp-std']);
  assert.deepEqual(ids('【出】Cloudnium 牛马云 一号双机 洛杉矶 西雅图 0.79刀'), ['cloudnium-lax-79', 'cloudnium-sea-79']);
  assert.equal(P('【出】隧道 沪日 datawave jp').items.length, 1);
});

test('账户余额不是机器的价：余额占一成以上的不折算溢价、不进样本；只卖余额的不是机器', () => {
  const p = P('出DMIT Pro Tiny 月付11.9+余额68刀，总价70刀出'); assert.equal(p.items[0].mixed, true); assert.equal(p.premium, null); assert.equal(C.samplesOf(p, { id: 1 }).length, 0);
  assert.equal(P('【出】7折出 vmiss 余额 91.76 CAD，总价 300元').kind, 'other'); assert.equal(P('[出] Raksmart 100出 CN2+4837 已组内网 余额还有11刀').kind, 'vps');
});

test('以前的买价、电话区号、线路号和求购上限都不当成报价', () => {
  assert.equal(P('20出 | AlphaVPS SEA 月付2.49o | 剩余 27天 约 16 元 | 买的时候+25').price, 20);
  assert.equal(P('45出Datawave HK原生IP 15/月 原油交付，可用于反重力扫码验证自动改+86短信接收验证').premium, null);
  assert.equal(P('30出个raksmart cn2+3837组合账单').price, 30);
  assert.equal(P('降价1200出dartnode年付99刀双路e5').price, 1200); assert.equal(P('降价10块钱出个 taix taxi sg 年付30刀').price, null);
  const cap = P('溢价收cc9.5刀以内的小机'); assert.equal(cap.items[0].model.auto, true); assert.equal(cap.renew, null);
  assert.equal(P('出 shandun de9929，还剩一个月，3刀/月款').days, 30);
});

test('询价和估价只读价签：认得出是哪款才给参考，不算买卖，也不进样本', () => {
  const p = P('LAX.AS3.Pro.TINY 现在什么价'); assert.equal(p.side, 'other'); assert.equal(p.ask, true); assert.equal(p.items[0].model.id, 'dmit-lax-pro-tiny'); assert.equal(C.samplesOf(p, { id: 1 }).length, 0);
  assert.equal(P('求推荐香港服务器带宽最好5m以上').ask, undefined);
});

test('溢价只说到元；参考价口径和本帖不同时写全名字', () => {
  for (const v of [0, 0.1, -0.9, 0.99]) assert.equal(C.brief('premium', v), '不加价'); assert.equal(C.brief('premium', 55.4), '+¥55'); assert.equal(C.plus(-20.6), '折价 -¥21'); assert.equal(C.yuan(4.5), '¥4.5');
  assert.equal(C.view(P('[出]剩余价值+0.1元出 shandun DE 9929 3刀/月 剩余20天'), () => []).tag.show, '不加价');
  const deal = { pool: 'deal', key: 'premium', median: 132, n: 9, days: 14 }; assert.deepEqual(C.refOn(deal, 'premium'), ['近14天成交', '+¥132']); assert.deepEqual(C.refOn(deal, 'price'), ['近14天成交溢价', '+¥132']);
  assert.deepEqual(C.refOn({ ...deal, median: 0 }, 'price'), ['近14天成交', '不加价']); assert.deepEqual(C.refOn({ ...deal, key: 'price', days: 0 }, 'price'), ['成交总价中位', '¥132']);
  assert.deepEqual(C.refOn({ ...deal, n: 2, lo: 100, hi: 200 }), ['2笔成交', '+¥100 和 +¥200']);
  // 已成交的帖子不拿挂牌价作参照
  const done = C.view(P('【已出】溢价50出 bero 12o'), () => [row(80, { sold: false }), row(90, { sold: false }), row(95, { sold: false })]); assert.equal(done.tag.mid, null);
});

test('列表价签写明近 30 天成交笔数、平均、中位、区间和本帖差距，三组不混算', () => {
  const now = Date.now(), mk = (list, more = {}) => list.map(([d, v], k) => ({ id: `${more.p || 'd'}${k}#0`, post: `${more.p || 'd'}${k}`, model: 'bero-12', months: 12, side: 'sell', sold: true, premium: v, ratio: null, price: null, ts: now - d * 864e5, title: `${more.p || 'd'}${k}`, ...more }));
  const deals = mk([[1, 100], [3, 110], [5, 120], [8, 130], [20, 160]]), asks = mk([[1, 900], [2, 900], [3, 900]], { p: 'a', sold: false }), bids = mk([[1, 10], [2, 10]], { p: 'b', sold: false, side: 'buy' });
  const see = (t, rows) => C.view(C.parse(t), () => rows, {}).tag, a = see('溢价150出 bero 12o', [...deals, ...asks, ...bids]);
  assert.equal(a.deal.head, '近30天成交 5 笔'); assert.deepEqual(a.deal.cells, [['平均', '+¥124'], ['中位', '+¥120'], ['区间', '+¥100 ~ +¥160']]); assert.equal(a.deal.gap, '本帖比中位高 ¥30（25%）'); assert.equal(a.deal.note, '');
  assert.deepEqual(a.others.map((o) => [o.pool, o.head, o.name, o.show]), [['ask', '挂牌 3 条', '中位', '+¥900'], ['bid', '求购 2 条', '', '+¥10']]);
  // 30 天内不够 5 笔：先写 30 天有几笔，数值按更长的时间算
  const b = see('溢价150出 bero 12o', mk([[1, 100], [40, 110], [41, 120], [42, 130], [43, 140]])).deal; assert.deepEqual([b.head, b.scope, b.cells[0][1], b.n], ['近30天成交 1 笔', '近60天 5 笔', '+¥120', 5]);
  assert.equal(see('折价20出 bero 12o', deals).deal.gap, '本帖比中位低 ¥140'); // 低过零就不写百分比
  const c = see('溢价150出 bero 12o', mk([[1, 100], [2, 110], [3, 120]])).deal; assert.deepEqual([c.cells[0], c.gap, c.note], [['平均', '+¥110'], '本帖比中位高 ¥40（36%）', '']);
  const d = see('溢价150出 bero 12o', mk([[1, 100], [2, 110]])).deal; assert.deepEqual([d.cells, d.gap, d.note], [[['平均', '+¥105'], ['中位', '+¥105'], ['区间', '+¥100 ~ +¥110']], '本帖比中位高 ¥45（43%）', '']);
  const one = see('溢价150出 bero 12o', mk([[1, 100]])).deal; assert.deepEqual([one.head, one.cells, one.gap, one.note], ['近30天成交 1 笔', [['价格', '+¥100']], '本帖比这笔高 ¥50（50%）', '']);
  for (const n of [0, 1, 2, 3, 4, 5]) assert.doesNotMatch(JSON.stringify(C.view(C.parse('溢价150出 bero 12o'), () => deals.slice(0, n), {})), HINT); // 不写提示话
  // 没有成交时不拿挂牌顶替；只写总价的帖子不和溢价比
  const e = see('溢价150出 bero 12o', asks); assert.equal(e.deal.head, '暂无同款成交'); assert.deepEqual(e.deal.cells, []); assert.equal(e.others[0].pool, 'ask');
  const f = see('总价300出 bero 12o', deals).deal; assert.equal(f.cells[0][0], '溢价平均'); assert.equal(f.gap, '');
  assert.equal(see('出租 bero 12o', deals)?.deal, undefined); assert.equal(see('溢价150出 bero 12o 不出了', deals).deal, undefined);
});
