// 识别、归类和估价的算法。商家、俗称、型号词等知识全部来自词库 dict.js（由 data/ 生成），不写在这里。
// 插件、管理页、维护命令和测试共用这一份，不碰页面。
(function (root, make) {
  if (typeof module === 'object') module.exports = make;
  else root.NSP = make(root.NSP_DICT);
})(typeof self === 'undefined' ? this : self, function (DICT) {
  'use strict';

  const rx = (src) => new RegExp(src || '(?!)', 'i'); // 没有内容的类别不匹配任何标题
  // 名称带“未写”的是认出了系列、没写档位：各档价格差很多，只展示本帖价，不进样本，也不给参考价。
  const MODELS = DICT.models.map((m) => ({ ...m, vague: m.name.includes('未写'), untiered: m.name.includes('未写'), frag: m.frag ? new RegExp(m.frag, 'gi') : null, not: m.not ? rx(m.not) : null }));

  const BRAND = Object.fromEntries(DICT.brands.map(([id, name, tier, cur, words]) => [id, { id, name, tier, cur, words: words.split(' ').map((w) => w.replace(/_/g, ' ').replace('*', '')) }]));

  // 全部别名编成一条正则，一次扫完标题；命中后去掉分隔符查表。
  const key = (w) => w.toLowerCase().replace(/[\s._*-]/g, '');
  const REGION = '(?:hkl?|jp|sg|tw|kr|us|uk|de|nl|lax?|sjc|tyo|att)(?![a-z])', REGION_AT = rx(`^${REGION}`);
  function compile(extra = []) {
    const table = new Map(), parts = [], short = [], han = [];
    const add = (word, hit) => {
      const w = word.toLowerCase(), latin = /^[a-z0-9]/.test(w), free = w.endsWith('*'), k = key(w), long = /^[a-z]/.test(w) && k.length >= 4;
      if (!k) return;
      table.set(k, hit);
      const body = w.replace(/\*$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[_\s]+/g, '[\\s._-]*');
      (long ? parts : latin ? short : han).push([k.length, body, /[a-z]\*?$/.test(w) && !free ? (long ? `(?:(?![a-z])|(?=${REGION}))` : '(?![a-z])') : '']);
    };
    for (const [id, , , , words] of DICT.brands) for (const w of words.split(' ')) add(w, { brand: id });
    for (const [name, brand, words] of DICT.nicknames) for (const w of words.split(' ')) add(w, { brand, product: name });
    for (const x of extra) add(x.word.trim(), { brand: x.brand });
    // 长的在前；相邻而结尾要求相同的合成一组，结尾只写一次，正则引擎才能按前缀合并，快四倍。
    const join = (list) => {
      const runs = [];
      for (const [, body, tail] of list.sort((x, y) => y[0] - x[0] || x[2].length - y[2].length)) { const last = runs[runs.length - 1]; if (last && last.tail === tail) last.words.push(body); else runs.push({ tail, words: [body] }); }
      return runs.map((r) => `(?:${r.words.join('|')})${r.tail}`).join('|');
    };
    const long = join(parts);
    return { table, re: new RegExp(`(?<![a-z])(?:${long})|(?<![a-z0-9])(?:${join(short)})|${join(han)}`, 'gi'), head: new RegExp(`^(?:${long})`, 'i') };
  }
  let base = null, own = { sig: '', dict: null };
  function dictOf(extra) {
    if (!extra || !extra.length) return base || (base = compile());
    const sig = JSON.stringify(extra);
    if (own.sig !== sig) own = { sig, dict: compile(extra) };
    return own.dict;
  }
  // ---------- 错别字 ----------
  // 只差一个字母（多打、少打、打错或前后颠倒）的长词，且只像词库里的一个词，就按那个词认：vimss → vmiss。
  // 五个字母以下的词太容易撞上别的意思，不改；words.tsv 里“不是错别字”的词也不改。
  const near = (a, b) => {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0; while (i < a.length && a[i] === b[i]) i += 1;
    let x = a.length, y = b.length; while (x > i && y > i && a[x - 1] === b[y - 1]) { x -= 1; y -= 1; }
    return (x - i <= 1 && y - i <= 1) || (x - i === 2 && y - i === 2 && a[i] === b[i + 1] && a[i + 1] === b[i]);
  };
  const RIGHT = rx(`^(?:${DICT.words.right || '(?!)'})$`), spelt = new Map();
  let lexicon = null;
  function spellOne(w) {
    if (!lexicon) { const { table } = dictOf(); lexicon = [...table].filter(([k]) => /^[a-z]{5,}$/.test(k)).map(([k, v]) => [k, `${v.brand} ${v.product || ''}`]).concat(TOKENS.filter(([k, , only]) => !only && /^[a-z]{5,}$/i.test(k)).map(([k]) => [k.toLowerCase(), k])); }
    if (lexicon.some(([k]) => w === k || (w.startsWith(k) && k.length >= 5)) || RIGHT.test(w) || TOKENS.some(([, re]) => re.test(w)) || VPS.test(w) || OTHER.test(w)) return w;
    const hits = lexicon.filter(([k]) => near(w, k));
    return new Set(hits.map((x) => x[1])).size === 1 ? hits[0][0] : w;
  }
  const spell = (t) => t.replace(/(?<![a-z0-9.@/_-])[a-z]{5,}(?![a-z0-9@_]|\.[a-z])/gi, (raw) => {
    const w = raw.toLowerCase(); let fix = spelt.get(w);
    if (fix === undefined) { if (spelt.size > 5000) spelt.clear(); spelt.set(w, fix = spellOne(w)); }
    return fix === w ? raw : fix;
  });

  // 商家名或常见地区/档位/虚拟化词直接粘着价格/续费数字时拆开一个空格
  // （如 V6VPS4.8年付、Akile HKL9.9月付、basic4.5月付、4.5/月or45/年），不误伤 IPv6/G9.5/L2/S1/RS1000 等型号词。
  const GLUE_PRE = /(?<![a-zA-Z])(HKL|IX|ISP|HK|JP|SG|TW|KR|US|DE|UK|FR|NL|LAX|LA|SJC|TYO|Basic|Std|Pro|Mini|Micro|Nano|Lite|Core|Elite|Plus|LXC|Ixc|KVM|VPS|or)(?=(?!9929|4837|10099)\d+(?:\.\d+)?\s*(?:三年|两年|半年|季|月|年|刀|🔪|💲|美金|美元|欧|元|块|r(?![a-z])|u(?![a-z])|o(?![a-z0-9])|cad|hkd|gbp|\/|\$|€|¥|￥))/gi;
  // 商家名后面直接跟大写的地区代码也拆开：zouterJP、vmissHK。
  const CAMEL = /([a-z]{3})(HK|JP|SG|TW|KR|US|UK|DE|LAX?|SJC)(?![A-Za-z])/g;
  // “20rvmiss”：金额后面直接跟着商家名，先断开。
  const unglue = (t, extra) => (/\d[oru][a-z]{3}/i.test(t) ? t.replace(/(?<=\d)[oru](?=[a-z]{3})/gi, (c, at) => (dictOf(extra).head.test(t.slice(at + 1)) ? `${c} ` : c)) : t);
  function gapBrand(t, extra) {
    t = t.replace(/([一二三四五六七八九])([一二三四五六七八九])(?=\s*折)/g, (_, a, b) => `${HANZ.indexOf(a) + 1}${HANZ.indexOf(b) + 1}`).replace(/出租车(?![位牌库])/g, ' taxi ').replace(CAMEL, '$1 $2').replace(/(?<![a-z])(hk|jp|sg|tw|kr|us|de|uk|lax|la|sjc)(?=(?:ip)?v6|lite)/gi, '$1 ').replace(/([a-z]{3,})(?=(?:ip)?v[46]\s*only)/gi, '$1 ').replace(/(?<![a-z])(?:lift|fts?)(?=[sml]\d)/gi, 'lift ').replace(/\bglob(?:le|el|a)\b/gi, 'global');
    t = unglue(t, extra);
    const { marks } = scan(t, extra);
    let out = t;
    if (marks.length) {
      let buf = '', at = 0;
      for (const m of marks) {
        if (m.at < at) continue;
        const rest = t.slice(m.end);
        buf += t.slice(at, m.at) + (/^[a-z]/i.test(t.slice(m.at)) && /[a-z\d]$/i.test(t.slice(at, m.at)) ? ' ' : '') + t.slice(m.at, m.end) + (/[a-z]$/i.test(t.slice(m.at, m.end)) && (/^\d/.test(rest) || REGION_AT.test(rest)) ? ' ' : '');
        at = m.end;
      }
      out = buf + t.slice(at);
    }
    return out.replace(GLUE_PRE, '$1 ');
  }

  let scanned = {}; // 整理标题和正式识别常常扫同一段文字
  function scan(t, extra) {
    const dict = dictOf(extra), { table, re } = dict, words = [];
    if (scanned.t === t && scanned.dict === dict) return scanned.out;
    let marks = [], products = [];
    for (const m of t.matchAll(re)) {
      const hit = table.get(key(m[0]));
      if (!hit) continue;
      // “买到大妈了，出一台 vmiss”“上游是 netlab”：提到的商家只是理由或上游，不是要卖的。
      if (/(?:超过|类似|想要类似|好过|买到|抢到|收到|入手|上车|换成|换了|能通|可以用|可用|不要|上游(?:是|为)?|回程|去程|(?<![一-龥])被|能被)(?:了|个|台|一台)?\s*$/.test(t.slice(0, m.index)) || /^\s*(?:(?:hk|jp|sg|tw|us|la|lax|de|uk)\s*)?(?:母鸡|机房|上游|补货|上新|开门|放货|宕机|炸了|(?:已经?|刚|即将)上线)/i.test(t.slice(m.index + m[0].length))) { if (t.replace(m[0], '').search(re) >= 0) { re.lastIndex = 0; continue; } re.lastIndex = 0; }
      const at = m.index, end = at + m[0].length;
      marks.push({ brand: hit.brand, at, end }); words.push(m[0]);
      if (hit.product) products.push({ brand: hit.brand, name: hit.product, at, end });
    }
    // 转售：甲家把乙家的线路当产品线卖，不算两家。
    for (const [brand, inner, label] of DICT.resell) if (marks.some((x) => x.brand === brand) && marks.some((x) => x.brand === inner)) { const x = marks.find((y) => y.brand === inner); products.push({ brand, name: label, at: x.at, end: x.end, resell: true }); marks = marks.filter((y) => y.brand !== inner); }
    const brands = new Set(marks.map((x) => x.brand));
    if (!brands.size) { const hit = INFER.find(([, re]) => re.test(t)); if (hit) brands.add(hit[0]); }
    const out = { brands: [...brands], products: products.filter((x, i) => products.findIndex((y) => y.name === x.name) === i), words, marks };
    scanned = { t, dict, out }; return out;
  }
  const INFER = DICT.infer.map(([brand, src]) => [brand, rx(src)]);
  const TIERS = ['S', 'A', 'B', 'C', ''];

  const DEDI = rx(DICT.words.dedi), VPS = rx(DICT.words.vps), OTHER = rx(DICT.words.other), CREDIT = rx(DICT.words.credit), HARD = rx(DICT.words.hard);
  const DOMAIN = rx(DICT.words.domain), NOSALE = rx(DICT.words.nosale), TALK = rx(DICT.words.talk), RENT = rx(DICT.words.rent), ASK = rx(DICT.words.ask), SELLS = rx(DICT.words.sells), BUYS = rx(DICT.words.buys), NOISE = new RegExp(DICT.words.noise, 'gi');
  const RATES = { CNY: 1, USD: 6.71, EUR: 7.18, GBP: 8.58, CAD: 4.68, HKD: 0.857, JPY: 0.0415, AUD: 4.36 };
  const CUR = [['USD', 'us\\$|\\$|刀|🔪|💲|美元|美金|usdt?|u(?![a-z])'], ['CNY', '¥|￥|元|块钱?|人民币|rmb|cny|r(?![a-z])'], ['CAD', 'ca?\\$|cad|加币|加元|加刀'], ['EUR', '€|欧元?|eur|o(?![a-z0-9])'], ['GBP', '£|英镑|镑|gbp'], ['HKD', 'hk\\$|hkd|港币|港元'], ['JPY', 'jpy|日元'], ['AUD', 'aud|澳元']];
  const CUR_RE = CUR.map((c) => c[1]).join('|'), FOREIGN = CUR.filter((c) => c[0] !== 'CNY').map((c) => c[1]).join('|');
  // 能写在数字前面的币种。“刀”“块”“o”只跟在数字后面，“7.9刀 300出”的 300 不是刀。
  const PRE_RE = 'us\\$|hk\\$|ca?\\$|\\$|💲|¥|￥|€|£|rmb|cny|usdt?|cad|eur|gbp|hkd|jpy|aud|人民币|美元|美金|英镑|港币|加币';
  const curOf = (s) => (s ? (CUR.find(([, re]) => new RegExp(`^(?:${re})$`, 'i').test(s.trim())) || [])[0] : null);
  // 模板里只插常量，按书写位置缓存，正则只编译一次。
  const cached = (flags) => { const seen = new Map(); return (parts, ...vals) => { let re = seen.get(parts); if (!re) seen.set(parts, re = new RegExp(String.raw({ raw: parts }, ...vals), flags)); return re; }; };
  const RX = cached(''), RXI = cached('i'), RXG = cached('gi');
  const NUM = '(?:\\d{1,3}(?:,\\d{3}(?!\\d))+|\\d{1,6})(?:\\.\\d+)?';
  const PERIOD = '(?<!黑)五年|三年|两年|半年|[1235]\\s*年|[23]\\s*y|季度?|月|年|months?|years?|yr|mo|m|y';
  const monthsOf = (s) => (/五年|5\s*年/.test(s) ? 60 : /三年|3\s*[年y]/.test(s) ? 36 : /两年|2\s*[年y]/.test(s) ? 24 : /半年/.test(s) ? 6 : /季/.test(s) ? 3 : /月|^m/i.test(s) ? 1 : 12);
  const num = (s) => parseFloat(String(s).replace(/,/g, ''));

  // 谐音的“出”：➗、÷、除、岀、chu。论坛里“A➗”“O÷”多半指 AI 公司，所以只认跟在价格后面、写在“已”后面，或单独在标题开头和括号里的。
  const HOMO = [[/((?:价值?|溢|折|元|块|刀|[rR]|\d)\s*)(?:[➗÷岀]|chu\b)(?!\s*\d)/gu, '$1出'], [/((?:价值|溢价|原价|平价|折价)\s*\d*\s*)除(?![了以去外夕非])/g, '$1出'], [/已\s*(?:[➗÷岀]|chu\b)/gu, '已出'], [/([\[【(]\s*)(?:[➗÷岀除]|chu)(?=\s*[\]】)])/gu, '$1出'], [/^\s*[➗÷岀](?=\s*[^\s\d])/u, '出']];
  const homo = (t) => HOMO.reduce((x, [re, to]) => x.replace(re, to), t);
  // “剩余加三十出”“溢价五百”“溢价一百五收”
  const HAN = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }, UNITS = { 十: 10, 百: 100, 千: 1000 }, TENS = /(溢价|剩余(?:价值)?\s*[加+])\s*([一二两三四五六七八九]?)([十百千])([一二三四五六七八九]?)十?(?=\s*(?:[收出+]|剩余|块|元))/g;
  function clean(text) {
    return homo(String(text || '').normalize('NFKC')).replace(/無/g, '无').replace(/平替\s*[a-z.\d]+/gi, ' ').replace(/(?<![\d.])\d+\.\d+\s*[*x×]\s*\d+\s*T(?:B(?![a-z]))?/gi, ' ').replace(/^我还出(?!现|来|去)/, '再出').replace(/^([^\w\u4e00-\u9fff]*)以(?=(?:经|全部)?\s*[出收](?!来|手))/, '$1已').replace(/^买(?=一?[个台])/, '收').replace(/➕/g, '+').replace(/\++/g, '+').replace(TENS, (_, a, x, u, y) => `${a}${(HAN[x] || 1) * UNITS[u] + (HAN[y] || 0) * UNITS[u] / 10}`).replace(/加(?=\d+\s*(?:[收出]|[-~到]\s*\d))/g, '+').replace(/益(?=\s*\d+\s*[收出])/g, '溢').replace(/^([^\d\w+]*)(\d{2,4})\s*溢价\s*(?=[出收])/, '$1溢价$2').replace(/溢价\s*(\d)\s*[-~到、]\s*(?=\d00(?!\d))/g, '溢价$100-').replace(/〇/g, '0').replace(/[\u200b-\u200f\ufeff\ufe0e\ufe0f]/g, '').replace(/[ \t]+/g, ' ').trim();
  }

  function sideOf(t) {
    if (RENT.test(t)) return 'rent';
    if (NOSALE.test(t)) return 'other';
    const tag = t.match(/[\[【(]\s*([^\]】)人问]{0,8}?)(收|求购|出|售|转让)[^\]】)]{0,4}[\]】)]/);
    if (tag) return /收|求购/.test(tag[2]) ? 'buy' : 'sell';
    const s = t.replace(NOISE, '  ');
    const buy = s.search(/收|求购|求一/), sell = s.search(/出|转让|甩|售|卖|换绑/);
    if (buy < 0 && sell < 0) return 'other';
    return sell < 0 || (buy >= 0 && buy < sell) ? 'buy' : 'sell';
  }

  // 交易版块里也有吐槽、提问和测评。写了【出】【收】这类标记的算买卖；没写的，要有“出一台”“200收”这样的写法，又不是讨论口气。
  const TAGGED = /^\s*出\s*🐔|^\s*[\[【(「『{]\s*(?:慢|高价|长期|预)?[收出]|[\[【(「『]\s*[^\]】)」』]{0,8}(?:收|出|售|转让|卖|租|完成|秒)[^\]】)」』]{0,8}[\]】)」』]/, FORM = /(?:^|[\s,，。.;；:：|｜~\-+\]】)」』!！/、]|已|以|秒|预|再|代|慢|急|想|求|继续|随缘|跟风|长期|大量|高价|友|摊|折|价|值|元|块|刀|油|邮|直接|诚心|不|停|[\dru¥￥$]|余|余价值|日常|批量|左右|就|率|无了|帮|费用?|转移|push|邮箱|尝试|^试|再来|乱|完|台|深夜|睡前)\s*(?:出售|转让|出|收|售|卖)(?!问题|现|来|去|口)|(?<![能会要才去轮我么少]\s*|到)[出收]\s*一?(?:个|台|下)|求购|(?:块钱|rmb|%|三十|五十|一百)\s*[出收]/i, PRICED = /溢价?\s*[+约¥￥]*\s*\d|总价|明盘|明牌|一口价|包\s*push|\+\s*\d{2,}/i;
  const EXTRA = RXG`(?:\\+|附?带|附赠?|含|送|还有|连)?\\s*(?:剩余|账户|账号)?\\s*(?:${PRE_RE})?\\s*(?<![\\d.])${NUM}\\s*(?:${CUR_RE})?\\s*的?\\s*(?:账户|账号)?\\s*余额|(?:\\+|附?带|附赠?|含|送|加|连|还有)?\\s*(?:账户|账号|剩余)?的?\\s*余额\\s*[:：]?\\s*(?:大?约|大概)?\\s*(?:${PRE_RE})?\\s*${NUM}(?![\\d.])\\s*(?:${CUR_RE})?(?!\\s*(?:不?包\\s*push\\s*)?[出收折])`;
  // “收 netcup 2o，可以用 bero12o / netcup1o 换”：拿来换的是自己手里的，不是要收的。
  const SWAP = /(?<=收.*)(?:(?:或者?|也|[,，。;；\s])\s*)+我?\s*(?:也?可以?)?\s*(?:用|拿)(?!来)[^，,。;；]{2,60}?换(?!行|机|ip|绑|油|邮|号).*$/i;
  // 认商家和型号之前先整理标题：“PO0对端”说的是搭配的线路，“带 5 刀余额”是附赠，都不是在卖的机器。
  const UNWANTED = /(?<!要)不要(?!的|求|钱|脸|忘|再|让|错|担|浪|参|被|想|问|说|去|用|来|买|了)\s*[^\s,，。;；、()（）\[\]】]{1,12}/g;
  const PAST = /(?:收|买|入手)(?:来|的时候|时)(?:的?价格?)?\s*[:：]?\s*(?:溢价|\+)?\s*\d+(?:\.\d+)?(?![\d.]|\s*(?:折|台|个|天|年|月|刀|欧|\$))\s*(?:元|块|r(?![a-z]))?/gi;
  // 这几条正则都长，标题里没有关键的那个字就不跑。
  const drop = (t, sign, re) => (t.includes(sign) ? t.replace(re, ' ') : t);
  const prep = (said, extra) => gapBrand(drop(drop(drop(drop(spell(said), '对端', /[a-z\d]+\s*对端/gi).replace(/skyline\s*线路/gi, ' ').replace(PAST, ' '), '余额', EXTRA), '换', SWAP), '不要', UNWANTED), extra);
  // 账户余额折成人民币：没写币种的按这家的默认币种。
  const creditOf = (said, home, rates) => { const m = said.includes('余额') && [...said.matchAll(EXTRA)][0]; if (!m) return 0; const v = m[0].match(new RegExp(`(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?`, 'i')), cur = curOf(v[3]) || curOf(v[1]) || home; return round(num(v[2]) * (rates[cur] || 1)); };
  const NEWS = /^\s*[\[【(（]\s*(?:快讯|超售|警告|提醒|避雷|公告)/;
  const isTalk = (t) => NEWS.test(t) || !TAGGED.test(t) && (TALK.test(t) || !(FORM.test(t) || PRICED.test(t)));

  // ---------- 现在是什么状态 ----------
  // done 已成交；void 撤回，不算成交也不算在售；pending 交易中。“先不出了”里的“出了”不是已出，所以先去掉这类话，再找成交的字。
  const LEAD = '^[^\\w\\u4e00-\\u9fff]*', INTO = '[\\[【(「『]\\s*', OUT = '\\s*[\\]】)」』]', GAP = '(?=$|[\\s\\[\\]【】()「」『』,，。!！/\\-—~a-zA-Z\\d])', REFUSE = /(?:暂时?|现|先|索性)?\s*不[再想]?[出收卖换售][了咯啦]/g, REFUSED = new RegExp(REFUSE.source);
  const SOLD = new RegExp(['已经?(?!超售|开售|停售|预售)[^\\s]{0,2}(?:出|秒|(?<!超)售|收|送|卖)', `(?:${LEAD}|\\d\\s*)已\\s+[出收无]`, `已经?\\s*无${GAP}`, '已经?\\s*(?:无|没)了', '卖完(?:啦|了)', '(?:月|年|刀|元|[\\d.]|\\s)无了\\s*$', '[收租]到了', '出[掉完]了', '全部出完', '[刚秒]出了', '价出了\\s*(?:\\d+|[一两二三])\\s*台', '秒了', '\\bsold\\b',
    `${INTO}(?:(?:交易)?已?完成|已?无了?|暂无|已?没了?|全?出完了?|[都全]?出了|已租)${OUT}`, `${LEAD}(?:已完成|已转(?!售|让)|(?:已租|[都全]?出完了?)${GAP}|收到(?=$|[\\s,，、!！\\]】)」』])(?!.*没收到)|[都全]?出了(?:${GAP}|(?=剩余|[溢折总原]价|明盘))|[没无]了(?:${GAP}|(?=[出收])))`].join('|'), 'i');
  const CLOSED = new RegExp([`(?:${LEAD}|${INTO})(?:已经?)?(?:算[了咯]|作废|失效|封贴|沉[帖贴]|停[止收租]?|先?暂停[出收]?|取消|撤回|关闭|归档|结束|完结|抢到|退款|[结收][帖贴]|收摊|换个?[帖贴]|见新[帖贴]|[暂先]?不[再想]?[出收卖])(?:了|${GAP})`, `${INTO}[^\\]】)」』]{0,6}已(?:抢到|购|买)`, '停了?收', '收摊了', '沉贴' + OUT, '自用了', '取消' + OUT].join('|'));
  const stateOf = (text) => { const t = clean(text), s = t.replace(REFUSE, ' '); return SOLD.test(s) ? 'done' : s !== t || CLOSED.test(t) ? 'void' : /交易中|已定|已经?预定|已约/.test(t) ? 'pending' : 'open'; };
  // 标题改过以后，这笔买卖现在怎样。改得看不出还在出或收的（封贴、见新帖、只剩一个点、换成卖别的），当作撤下；以前标过已出的，仍算已出。
  function stateNow(kept, latest, sold = false, ctx = {}) {
    const st = stateOf(latest || kept), now = clean(latest); if (!latest || st === 'done' || st === 'pending' || (st === 'open' && now === clean(kept))) return st;
    const t = prep(now, ctx.words);
    if (st === 'open' && sideOf(t) !== 'other' && (/\d/.test(t) || t.replace(/[^\w\u4e00-\u9fff]/g, '').length > 3) && !(OTHER.test(t) && !scan(t, ctx.words).brands.length)) return st;
    return sold && !REFUSED.test(now) ? 'done' : 'void';
  }

  // 没写币种时先看目录：这家正好有一款是这个价，就用那款的币种（Boil 默认美元，HKT 297 却是人民币）；没有才用这家的默认币种。
  const curFor = (brand, v, months, home) => { const hit = new Set((LISTED[brand] || []).flatMap((m) => m.plans || []).filter((p) => (!months || p.months === months) && Math.abs(p.price - v) <= p.price * 0.005).map((p) => p.cur)); return hit.size && !hit.has(home) ? [...hit][0] : home; };
  // “年付14刀以内”是求购的上限，不是哪一款的续费价。
  const LIMIT = RXG`(?:(?<=[^\\d.])|^)${NUM}\\s*(?:${CUR_RE})?\\s*的?\\s*(?:/?\\s*(?:年|月|季))?\\s*(?:以[下内]|之内)`, under = (t) => (/[以之][下内]/.test(t) ? t.replace(LIMIT, ' ') : t);
  const renewFor = (t, brand) => renewOf(t, BRAND[brand] ? BRAND[brand].cur : 'CNY', brand);
  // home 传 null 表示不知道是哪家：没写币种的先按人民币记，并标上 bare，等知道商家再定。
  const LONG = '(?<!黑)五年|三年|两年|(?<![\\w.#])(?:[235]年|(?<![a-z]\\s*)[235]\\s+年)';
  const PER_WORD = /[年月季]|(?:^|[^a-z])(?:months?|years?|yr|mo|[my])(?![a-z])/i;
  function renewOf(t, home = 'CNY', brand = '') {
    if (!PER_WORD.test(t)) return null;
    const bare = (v, months) => (home ? { amount: v, cur: curFor(brand, v, months, home), months } : { amount: v, cur: 'CNY', months, bare: true });
    // 欧洲常见逗号小数（如 9,67 € / 月）：只在紧跟欧元符号时转小数点。
    t = under(t).replace(/(?<!\d)(\d{1,4}),(\d{2})(?=\s*(?:€|eur|欧))/gi, '$1.$2');
    const amount = `(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?`;
    let m = t.match(RXI`(?<![a-zA-Z\\d./+\\-])(?:(${NUM})\\s*(${CUR_RE})|(${PRE_RE})\\s*(${NUM}))\\s*/?\\s*(?<![\\d.])([235])\\s*年(?:\\s*付)?(?![\\d\\-/.月前后内])`);
    if (m) return { amount: num(m[1] || m[4]), cur: curOf(m[2] || m[3]), months: 12 * m[5] };
    m = t.match(RXI`${amount}\\s*(?:/|每|一个?|\\s)\\s*(${PERIOD})(?![a-z]|\\s*付\\s*(?:(?:${PRE_RE})\\s*${NUM}|${NUM}\\s*(?:${CUR_RE}))(?![\\d.]|\\s*[出收]))`);
    if (m && (m[1] || m[3])) return { amount: num(m[2]), cur: curOf(m[3]) || curOf(m[1]), months: monthsOf(m[4]) };
    m = t.match(RXI`(?:(${LONG}|半年|季|月|年)\\s*付|(?<![\\d个上下本这今明去]\\s*)([月年])\\s*续费?|(?<!折合\\s*)每\\s*(三年|两年|半年|季|月|年))\\s*[:：]?\\s*(?:仅|只要|循环|价格)?\\s*${amount}`);
    if (m && (m[4] || m[6])) return { amount: num(m[5]), cur: curOf(m[6]) || curOf(m[4]), months: monthsOf(m[1] || m[2] || m[3]) };
    m = t.match(RXI`(?<![a-zA-Z\\d./]|\\d\\s*g\\s*-)${amount}\\s*(三年|两年|半年|季|月|年)\\s*付`);
    if (m && (m[1] || m[3] || !(/^(?:4837|9929|10099)$/.test(m[2]) || (m[4] === '年' && /^[1-5]$/.test(m[2]))))) return m[1] || m[3] ? { amount: num(m[2]), cur: curOf(m[3]) || curOf(m[1]), months: monthsOf(m[4]) } : bare(num(m[2]), monthsOf(m[4]));
    m = t.match(RXI`(${'(?<!黑)五年|(?<!\\d)5\\s*年|三年|3\\s*年|两年|2\\s*年'})\\s*付?\\s*${amount}`);
    if (m && (m[2] || m[4])) return { amount: num(m[3]), cur: curOf(m[4]) || curOf(m[2]), months: monthsOf(m[1]) };
    m = t.match(RX`(?:(${LONG}|半年|季|月|年)\\s*付|(?<!折合\\s*)每\\s*(半年|季|月|年))\\s*(?:款|循环|价格|续费)?\\s*[:：]?\\s*(${NUM})(?!\\d|\\.\\d|\\s*(?:[tTgGcC折台%段以]))`);
    if (m) return bare(num(m[3]), monthsOf(m[1] || m[2]));
    // 没写“付”但带币种（39刀年、21英镑3年、10.8CAD月、24刀一年），或裸数字接半年/季度（246半年HK），或斜杠接周期（3.99/月、236/年、23/m、220.8/y）。
    m = t.match(RXI`(?<![a-zA-Z\\d./+\\-])(?:(${NUM})\\s*(${CUR_RE})|(?<![\\d英美加港日澳欧])(${PRE_RE})\\s*(${NUM}))\\s*(?:一个?|每)?\\s*((?<!黑)五年|三年|两年|5\\s*年|3\\s*年|2\\s*年|半年|季|月|年)(?![\\d号日个]|前|后|底|初|中|内|以|到)`);
    if (m) return { amount: num(m[1] || m[4]), cur: curOf(m[2] || m[3]), months: monthsOf(m[5]) };
    m = t.match(RXI`(?<![a-zA-Z\\d./+\\-])(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?\\s*(半年|季度)(?![\\d号日个])`);
    if (m) return m[1] || m[3] ? { amount: num(m[2]), cur: curOf(m[3]) || curOf(m[1]), months: monthsOf(m[4]) } : bare(num(m[2]), monthsOf(m[4]));
    m = t.match(RXI`(?<![a-zA-Z\\d./+\\-])(${NUM})\\s*/\\s*(三年|两年|半年|季度?|月|年|mo|yr|m|y)(?![\\da-zA-Z])`);
    if (m) return bare(num(m[1]), monthsOf(m[2]));
    return null;
  }

  const inCur = (r, brand) => (r && r.bare ? { amount: r.amount, cur: curFor(brand, r.amount, r.months, 'CNY'), months: r.months } : r);

  const DAY = 864e5;
  function dateOf(t, now) {
    const at = (y, mo, d) => {
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
      return new Date(Date.UTC(y, mo - 1, d)).toISOString().slice(0, 10);
    };
    let m = t.match(/(20\d\d)\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
    if (m) return at(+m[1], +m[2], +m[3]);
    m = t.match(/(?<![\d.])(2[5-9]|3[0-5])\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?![\d.])/);
    if (m) return at(2000 + +m[1], +m[2], +m[3]);
    m = t.match(/(?<!\d)(\d{1,2})[/.](\d{1,2})[/.](20\d\d)(?!\d)/); // 16/03/2027：日在前
    if (m) return at(+m[3], +m[2], +m[1]) || at(+m[3], +m[1], +m[2]);
    const n = new Date(now);
    m = t.match(/(明年|今年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
    if (!m) { const s = t.match(/(?<![\d/.-])(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[日号]?\s*(?:[到过]期)/) || t.match(/(?<!\d)(0[1-9]|1[0-2])([0-3]\d)\s*[到过]期/) || t.match(/[到过]期(?:日期?|时间)?\s*[:：为是]?\s*(1[0-2]|0?[1-9])\s*[/.-]\s*([0-3]?\d)(?![\d./-])/); if (s) m = [s[0], '', s[1], s[2]]; } // 12/29到期、1.15到期
    if (!m) return null;
    let y = n.getUTCFullYear() + (m[1] === '明年' ? 1 : 0);
    if (!m[1] && Date.UTC(y, m[2] - 1, +m[3]) < now - DAY) y += 1;
    return at(y, +m[2], +m[3]);
  }

  // 总价、溢价和剩余价值是三件事，分开取。
  // 报价与“出/收”之间常见的交易修饰词（如 158慢出、280速出、70口令收、450左右收、700原油出）。
  const TRADE_MOD = '(?:左右|以内|上下|直接|折价|慢|急|速|快|秒|预|再|试|帮|随缘|跟风|诚心|高价|佛系|口令|明盘|一口价|单价|(?:ns|带?原|改)\\s*(?:邮箱?|油)|ns(?=\\s*push)|(?:不?包|带)?\\s*push)';
  const HANZ = '一二三四五六七八九';
  // 线路号不是钱：“9929 折价出”“+4837”。
  const LINE_NO = /(?<![\d.¥￥$€])(?:as\s*)?(?:4837|9929|10099)(?![\d.]|\s*(?:元|块|rmb))/gi;
  // “+6k”“总价 1.5k”是几千。只认写在价格位置上的，14900K、4K 不受影响。
  const KILO = [/(溢价?|总价|售价|一口价|明盘|预算|出价|打包价?|[+¥￥])(\s*[:：约+]*\s*[¥￥]?\s*)(\d{1,2}(?:\.\d{1,2})?)\s*k(?![a-z\d])/gi, /(?<![\w.])()()(\d{1,2}(?:\.\d{1,2})?)\s*k(?=\s*(?:左右|以内|(?:包\s*)?push\s*)?[出收](?!口|国))/gi];
  const kilo = (t) => KILO.reduce((x, re) => x.replace(re, (_, a, b, v) => a + b + Math.round(num(v) * 1000)), t);
  // “[出] 170 DartNode”：开头的买卖字后面直接写两三位数，再接商家名或型号，是总价。“66 云”“2 台”“10 刀”不是。
  const HEAD_PRICE = /^([^\da-z]{0,8}[出收][\s\]】)」:：]*)(\d{2,3})\s+(?=[\[【]?(?:[a-z]{3,}|[一-龥]{2}))(?!云|年|月|元|块|刀|美|欧|加|港|台|个|段|天|折|左右|以[内上下]|cny|rmb|usd|cad|eur|hkd|gbp|push|包|收|出|直接|慢|急|改|原|ns|明盘|总价|溢)/i;
  const tidy = (t) => (/\d\s*k/i.test(t) ? kilo(t) : t).replace(/残余?价?值|余值|剩余?值/g, '剩余价值').replace(/^(\D{0,6}\d{2,4}\s*)[\[【(「]\s*已?([出收])[^\]】)」]{0,2}[\]】)」]/, '$1$2 ').replace(/^([^\da-z]{0,8}\d{2,4})\s*[,，]\s*(?=(?:不?包|带)\s*push)/i, '$1 ').replace(HEAD_PRICE, '$1 总价$2 ').replace(/(?<![\d.])(\d{2,5})\s*(?:元|块|r)?\s*溢价(?=\s*\+\s*剩余)/gi, '溢价$1');
  const SAME = RXG`(${NUM}\\s*(?:${FOREIGN})(?:\\s*/?\\s*(?:${PERIOD}))?)\\s*[≈≒=]\\s*(?:¥|￥)?\\s*${NUM}\\s*(?:元|块|cny|rmb|r(?![a-z]))?`;
  const PAID = /(?:(溢价|\+)\s*|(?<![\d.\-/a-z+]\s*))¥?\s*(?<![\d.\-/a-z])(\d{2,5}(?=\s*已)|\d{1,5}(?:\.\d+)?(?=\s*(?:元|块|r)))\s*(?:元|块钱?|r)?\s*已[出收](?!来|现|口|货)/i;
  function moneyOf(t, rates = RATES) {
    t = tidy(t).replace(/\+86(?!\d)(?=\s*(?:短信|手机|号|接码|验证))/g, ' '); if (/[≈≒=]/.test(t)) t = t.replace(SAME, '$1 ');
    t = t.replace(LINE_NO, '线路').replace(/骨折价?\s*(?=\d)/g, '总价');
    // “【181已出】190出”“【+30已收】”：写在“已出”前面的才是成交价，别处的是原来的要价。
    const paid = /已[出收]/.test(t) && t.match(PAID);
    if (paid) { const { loose, either, ratio, ...m } = moneyOf(t.replace(paid[0], ' '), rates), v = num(paid[2]); return paid[1] || (m.premium > 0 && v <= m.premium) ? { ...m, premium: v, total: undefined } : { ...m, premium: undefined, total: { amount: v, cur: 'CNY' } }; }
    if (/push/i.test(t)) t = t.replace(RXG`push\\s*费用?\\s*\\+\\s*(?=${NUM}\\s*(?:元|块|r))`, ' 总价');
    // 过户费不是机器的价格：“包5CAD PUSH”“+5刀push费”“push费10”。“65包push出”的 65 才是总价。
    if (/push/i.test(t)) t = t.replace(RXG`(?:不?包|含|带|另?加|\\+)\\s*(?:${CUR_RE})?\\s*${NUM}\\s*(?:${CUR_RE})?\\s*的?\\s*push(?:\\s*费用?)?`, ' 包push ').replace(RXG`push\\s*费用?\\s*[:：]?\\s*(?:${CUR_RE})?\\s*${NUM}(?:\\s*(?:${CUR_RE}))?(?![\\d.]|\\s*[出收])`, ' push ').replace(/[+加]\s*push(?:\s*费用?)?/gi, ' ').replace(/(剩余(?:价值)?)\s*不?包\s*push/gi, '$1');
    t = t.replace(/(\d)\s*改[邮油]箱?\s*(?=[出收])/g, '$1').replace(/原价\s*(?=\d+(?:\.\d+)?\s*(?:元|r|块)?\s*[出收](?!的|售?\s*\d))/gi, ' ');
    // “年付149r”“月续费10元以内”是续费；“减4块”是让利，都不是总价
    t = t.replace(RXG`(?:(?:半年|季|月|年)付|(?:月|年)?续费|(?<![\\d个上下本这/]\\s*)月)\\s*(?:[都均全]?[是为])?\\s*[:：]?\\s*${NUM}\\s*(?:元|块|cny|r(?:mb)?(?![a-z]))(?!\\s*(?:的?价?\\s*[出收]|总价))`, ' ').replace(RXG`(?:(?:半年|季|月|年)\\s*付|续费)\\s*[:：]?\\s*${NUM}(?=\\s*(?:(?:不?包|带)\\s*push\\s*费|(?:ns|带?原|改)\\s*(?:邮箱?|油)|ns\\s*push))`, ' ').replace(/(?:(?:继续|再)减|(?<!大)降价?)\s*\d{1,2}(?:\.\d+)?\s*(?:元|块钱?|r)?(?=\s*[出收])/gi, ' ').replace(/降价?(?:到|至)?\s*(\d{2,5})(?=\s*(?:元|块钱?|r)?\s*[出收])/gi, ' 总价$1 ');
    t = t.replace(/(\d\.\d\d)\s*\+\s*(?=\d\.\d\d(?!\d))/g, '$1 、'); // “3.99+1.81”是两台的月费，不是溢价
    const out = {}, off = t.match(/折价\s*(\d{1,2})\s*%/), cut = t.match(/剩余(?:价值)?\s*[:：]?\s*(10(?:\.0)?|[1-9]\d?(?:\.\d)?|[一二三四五六七八九])\s*折/);
    // “剩余88折”“折价25%”：按剩余价值打的折。
    const cutTo = off ? 1 - off[1] / 100 : cut ? (HANZ.indexOf(cut[1]) + 1 || (num(cut[1]) > 10 ? num(cut[1]) / 10 : num(cut[1]))) / 10 : null;
    const pick = (re) => { const m = t.match(re); return m ? num(m[1]) : null; };
    const n = `(${NUM})`;
    const flat = /(?:无|不|没有?|零|(?<!\d)0)\s*溢价/.test(t); if (flat) t = t.replace(/(?:无|不|没有?|零|(?<!\d)0)\s*溢价/g, ' ￭ ');
    // 溢价写的是外币：“溢价50刀”“+100u收”，按汇率换成人民币。后面跟着周期的是续费价，不是溢价。
    const fx = t.match(RXI`溢价?\\s*[:：约+]*\\s*(?:(${FOREIGN})\\s*${n}|${n}\\s*(${FOREIGN})(?!\\s*\\d))(?![\\d.]|\\s*(?:/|每|一?(?:年|月|季)|款|的))`) || t.includes('+') && t.match(RXI`(?:^|[\\s,，。;；、\\]】)）])\\+(?:(${FOREIGN})${n}|${n}\\s*(${FOREIGN}))(?=\\s*(?:$|[,，。;；!！\\]】)）]|[出收]))`);
    if (fx) { const cur = curOf(fx[1] || fx[4]); out.premium = round(num(fx[2] || fx[3]) * (rates[cur] || RATES[cur])); t = t.replace(fx[0], ' ￭ '); }
    out.premium ??= pick(RXI`(?:溢价|溢)\\s*(?:最高|最多|上限|封顶|不超过|可到)?\\s*[:：约+]*\\s*¥?\\s*${n}(?!\\d|\\.\\d|\\s*(?:折|%)|x{2}|\\s*(?:${FOREIGN})\\s*(?:/|每|一?(?:年|月|季)))`) ?? pick(RXI`(?:^|[^\\da-zA-Z+])\\+\\s*¥?${n}(?!\\d|\\.\\d|\\s*(?:[tTgG][bB]?\\b|内存|台|天|[个瓶杯根份顿听罐条折]|[x×*]\\s*[a-z\\d]|(?:双\\s*)?(?:isp|cn2|ntt|gtt)|个?月(?!付)|年(?!付)|刀|\\$|cad|(?:${CUR_RE})?\\s*/(?!\\s*\\d)))`) ?? pick(RX`(?:^|[^\\d.])${n}\\s*\\+\\s*剩余`) ?? pick(RX`(?:收|出)\\s*\\+\\s*${n}(?!\\d|\\.\\d|\\s*[tTgG])`) ?? pick(/[a-zA-Z\d](?<!cn2|gia|cmi|cmin2|ntt|gtt|bgp|isp)\+(\d{2,4})(?![\d.]|\s*(?:[tTgGmMcC]|台|天|个?月(?!付)|年(?!付)|刀|\$|折))/);
    // 比剩余价值便宜的写法：“亏20出”“低于剩余价值20”“溢价-20”“-20出”，都是折价。
    const below = t.match(RX`(?:亏本?|倒贴|贴钱|低于剩余(?:价值)?|剩余(?:价值)?\\s*(?:减|少)|溢价?\\s*[-−])\\s*¥?\\s*${NUM}(?!\\d|\\.\\d|\\s*[折%天])`) || t.match(RX`(?:^|[\\]】)）])\\s*[-−]\\s*${NUM}\\s*(?:元|块钱?|r)?\\s*(?:包\\s*push\\s*)?[出收]`);
    if (below) { out.premium = -num(below[0].match(new RegExp(NUM))[0]); t = t.replace(below[0], ' '); }
    if (out.premium == null && /折价\s*\d/.test(t)) { const d = pick(RX`折价\\s*${n}(?!\\d|\\.\\d|\\s*[折%])`); if (d) { out.premium = -d; out.either = /折价\s*[\d.]+\s*(?:元|块钱?|r)?\s*(?:包\s*push\s*)?[出收卖]/i.test(t); } }
    if (out.premium == null) { const d = pick(RX`剩余(?:价值)?\\s*-\\s*${n}`); if (d) out.premium = -d; }
    out.residual = pick(RX`剩余\\s*(?:价值)?\\s*[:：约为]*\\s*¥?\\s*${n}(?!\\d|\\.\\d|\\s*(?:天|月|个月|年|折|[tTgG]))`);
    if (out.residual == null && out.premium == null) out.residual = pick(RXI`^[^\\da-z]{0,6}${n}\\s*(?:元|块|r)?\\s*剩余(?:价值)?\\s*(?:直接)?[出收]`);
    const noPeriod = `(?!(?:\\s*[-~到]\\s*${NUM})?\\s*(?:${CUR_RE})?\\s*(?:/|每)?\\s*(?:${PERIOD})(?![a-z]))(?![\\d.])`;
    let m = t.match(RXI`(?:单出|每台)\\s*[:：]?\\s*(${PRE_RE})?\\s*${n}\\s*(${CUR_RE})?${noPeriod}`) || t.match(RXI`(?:总价(?:打包)?|总计?|售价|一口价|出价|预算|明盘|打包价?)\\s*[:：]?\\s*(${PRE_RE})?\\s*${n}\\s*(${CUR_RE})?${noPeriod}`)
      || t.match(RXI`()${n}\\s*(${CUR_RE})?\\s*(?:总价|明盘|市场价)`);
    if (!m) {
      out.loose = true;
      const rest = t.replace(RXG`(?:(?:月|季|年)\\s*付|续费)\\s*[:：]?\\s*[¥￥]\\s*${NUM}|${NUM}\\s*(?:r|元|块)\\s*续费`, ' ￭ ').replace(RXG`(?:溢价|溢|剩余价值|剩余|原价|折价|余额|\\+)\\s*(?:最高|最多|上限|封顶|不超过|可到)?\\s*[:：约]*\\s*¥?\\s*${NUM}(?:\\s*[/~-]\\s*${NUM})?(?:\\s*(?:${CUR_RE}))?`, ' ￭ ');
      m = (/(?:剩余(?:价值)?|原价)\s*(?:直接)?[出收]/.test(t) ? rest.replace(/(?<=[a-z]\s?)\d{2,4}(?=\s*(?:不?包|带)\s*push)/gi, ' ') : rest).match(RXI`(?:^|[^\\da-zA-Z.\\-])(${PRE_RE})?\\s*${n}\\s*(${CUR_RE})?\\s*(?:${TRADE_MOD}\\s*){0,2}(?:(?:不?包|带)?\\s*push|转让|卖(?![家完点掉的不得])|出(?!口|国|站|现|租|账|来|去|的|头)|收(?!到|货|据|录|费|藏|的))`)
        || rest.match(RXI`(?:^|[^\\da-zA-Z.])()${n}\\s*(元|块|r)?\\s*打包\\s*(?:包?\\s*push\\s*)?[出收卖]`)
        || rest.match(RXI`(?:^|[^\\da-zA-Z.])(¥|￥)\\s*${n}()${noPeriod}`)
        || rest.match(RXI`(?:^|[^\\da-zA-Z.])()${n}\\s*(元|rmb|cny|块钱?|r(?![a-z]))(?!线路|\\s*/\\s*[tg]b?(?![a-z])|\\s*(?:的\\s*)?(?:那?款|套餐|家宽|月付|年付))${noPeriod}`);
    }
    if (m) out.total = { amount: num(m[2]), cur: curOf(m[3]) || curOf(m[1]) || 'CNY' };
    if (!out.total && out.residual != null && /剩余(?:价值)?\s*[:：约]*\s*[\d.]+\s*(?:元|块|r|¥|￥)?\s*[出收]/i.test(t)) out.total = { amount: out.residual, cur: 'CNY' };
    if (flat && out.premium == null) out.premium = 0; // “原价，无溢价”
    if (!out.total || out.total.cur === 'CNY' || /原价/.test(t)) delete out.loose;
    if (cutTo && out.premium == null) out.ratio = cutTo;
    else if (out.premium == null && (!out.total || out.loose)) {
      if (/(?<!溢价?\s*\+\s*)剩余(?:价值)?[\s,，]*(?:直接|再|原[油邮]|改邮|包\s*push|打包)?\s*[出收]|原价\s*(?:直接|再|原[油邮]|改邮|(?:包\s*)?push|打包)?\s*[出收]|剩余价值的|剩余价值\s*(?:$|[，,。!！~])|(?:^|[\]】)）\s])剩余价值(?=\s+(?!打?折|亏|减|少|低|溢|加|\+|带价|明盘|\d))/i.test(t)) out.ratio = 1; // “【已出】剩余价值 VMRACK”“剩余价值再收”“原价原油收”等均按不加价处理
      // “首发6折”“入门款6折”“8折循环”说的是套餐优惠，“75折出余额”卖的是余额，都不是按剩余价值打折。“黑五折扣”里没有五折。
      const r = t.replace(/黑五(?=\s*折)/g, ' ￭ 折扣').replace(/(?:首发|黑五|循环|首月|续费|正价|款)\s*(?:[五六七八九]|\d(?:\.\d)?|\d\d)\s*折|[年月季]付\s*(?:[五六七八九]|\d(?:\.\d)?|\d\d)\s*折(?!\s*[出收])|(?:[五六七八九]|\d(?:\.\d)?|\d\d)\s*折\s*(?:[(（]?\s*[年月季]付|[出收]\s*余额|款|循环|码|优惠|活动|续费)/g, ' ').match(/(?:^|[^\d.])([五六七八九]|[5-9](?:\.\d)?|[5-9]\d)\s*折/);
      if (r) out.ratio = ('五六七八九'.indexOf(r[1]) >= 0 ? '五六七八九'.indexOf(r[1]) + 5 : num(r[1]) > 10 ? num(r[1]) / 10 : num(r[1])) / 10;
    }
    return out;
  }

  // 型号由地区、线路、档位和价位组成。论坛里“4.9刀”“2222”这类价位、编号本身就是型号。
  const TOKENS = DICT.tokens.map(([name, where, src]) => [name, rx(src), (where.match(/限 (\S+)/) || [])[1] || '']);
  const tokenSet = (name) => new Set(DICT.tokens.filter((x) => x[1].split(' ').includes(name)).map((x) => x[0]));
  const CITY = tokenSet('城市'), COUNTRY = tokenSet('国家'), ISP = tokenSet('运营商'), HOME = tokenSet('家宽');
  const CODE = rx(`(?<![\\w-])(${DICT.words.code})(?![\\w.])`);
  const SIGN = { USD: '$', CNY: '¥', EUR: '€', GBP: '£', CAD: 'C$', HKD: 'HK$', JPY: 'J¥', AUD: 'A$' };
  const DISCOUNTED = new Set(DICT.discounted);

  // 剥离售价、溢价、日期、硬件/网络规格与常见线路/CPU/年份编号后，识别裸整数套餐价或档位编号
  // （如 mk广港268、boil hkt 297、白丝4837 299那款、datawave jp 108、akko 英国299、搬瓦工667）。
  const NON_TIER = new Set([163, 4837, 9929, 10099, 256, 512, 1000, 1024, 2000, 2048, 4000, 4096, 8000, 2680, 2690, 2696, 2699, 7950, 9950, 7763, 7543, 7443, 7351, 1270, 2274, 2288, 5950, 3950, 3900, 5900]);
  function bareTier(t, home, brand, existing) {
    if (!/\d{2}|\d\s*k/i.test(t)) return '';
    // 先把明确不是套餐价的数字去掉
    let s = tidy(t)
      .replace(RXG`(?:总价(?:打包)?|总计?|售价|出售|一口价|出价|预算|明盘|打包价?|溢价|溢|折价|亏本?|倒贴|贴钱|低于剩余(?:价值)?|剩余(?:价值)?|原价|包\\s*push|push\\s*费用?|可以?加|另加|双向|单向)\\s*[:：约+\\-−¥￥$\\s]*\\s*${NUM}(?:\\s*[/~-]\\s*${NUM})?`, ' ')
      .replace(RXG`[+＋\\-−]\\s*¥?\\s*${NUM}(?:\\s*[/~-]\\s*${NUM})?`, ' ')
      .replace(/\d+\s*云|\d+\s*[*x×]\s*\d+\s*=\s*\d+\s*t/gi, ' ').replace(RXG`${NUM}\\s*/\\s*${NUM}\\s*u(?![a-z])|${NUM}\\s*(?:元|块|r)?\\s*(?:不?包|带)\\s*push`, ' ')
      .replace(RXG`${NUM}\\s*(?:元|块|rmb|¥|￥|r(?![a-z]))?\\s*(?:直接|折价|改[邮油]箱?|原[油邮]|打包|(?:不?包|带)?\\s*push)?\\s*(?:[出收卖]了?|转让|秒出|秒了|收到|出个|收个|出一台|收一台|总价|一口价|溢价|明盘|以内|左右|买的|买来|收的|出的)`, ' ')
      .replace(RXG`(?:剩余(?:价值)?\\s*出|出售)\\s*${NUM}`, ' ')
      .replace(RXG`(?:¥|￥)\\s*${NUM}|${NUM}\\s*(?:元|块|rmb)(?!\\s*(?:那?款|套餐|老款|黑五|特价|预售|续费))`, ' ')
      .replace(/(?:e[357]|epyc|ryzen|xeon|amd|intel|i[3579]|至强|双路|单路)\s*[-v]?\s*\d{3,5}[a-z\d]*/gi, ' ')
      .replace(/(?:as\s*\d{3,6}|端口\s*\d{2,5}|\d{1,3}\.\d{1,3}(?:\.\d{1,3})+|\d+\s*[-/.年]\s*\d{1,2}(?:\s*[-/.月]\s*\d{1,2})?)/gi, ' ')
      .replace(/\d+(?:\.\d+)?\s*(?:[tgmk]b?(?:ps)?|mhz|ghz|兆|核|vcpu|cpu|内存|硬盘|流量|带宽|网口|口|段|ip|台|个|只|折|%|号线|波|天|个月|月|年|小时|分钟|日|号|u(?![a-z]))/gi, ' ')
      .replace(/[a-z]\d+(?:\.\d+)?|\d+(?:\.\d+)?[a-z]/gi, ' ');
    const nums = [...new Set([...s.matchAll(/(?<![\da-zA-Z.])(\d{2,4})(?![\da-zA-Z.])/g)].map((m) => Number(m[1])))].filter((v) => !NON_TIER.has(v) && !(v >= 2015 && v <= 2035));
    if (!nums.length) return '';
    // 1) 若品牌目录里已有精确对得上的套餐价，直接按目录币种归类（如 boil 297 → $297、cloudsilk 299 → ¥299、datawave 108 → ¥108）
    const listed = brand && LISTED[brand];
    if (listed) {
      const hits = [];
      for (const v of nums) {
        const plan = listed.flatMap((m) => m.plans || []).find((p) => Math.abs(p.price - v) / p.price <= 0.005);
        if (plan) hits.push(SIGN[plan.cur] + v);
      }
      if (hits.length === 1) return hits[0];
    }
    // 2) 未收录机型：若已有目录机型命中、或已由 CODE/数字 TOKENS 识别出编号（如 KS-LE-3、po0 1188、RS1000），不把末尾裸数字当价位
    if ((brand && match(brand, existing).one) || existing.some((k) => /^\d{2,4}$/.test(k) || /\d{3,4}$/.test(k))) return '';
    const big = nums.filter((v) => v >= 100 && v <= 9999);
    return big.length === 1 ? SIGN[home] + big[0] : '';
  }

  const PUSHFEE = RXG`(?:不?包|含|带|另?加|\\+)\\s*(?:${CUR_RE})?\\s*${NUM}\\s*(?:${CUR_RE})?\\s*的?\\s*push(?:\\s*费用?)?`;
  function tierPrice(t, renew, home, brand = '', existing = []) {
    if (renew && !existing.includes(String(renew.amount))) return SIGN[renew.cur] + renew.amount;
    if (/push/i.test(t)) t = t.replace(PUSHFEE, ' '); if (/已[出收]/.test(t)) t = t.replace(PAID, ' ');
    // 先排除明确的交易金额，再找带币种的价格和裸小数。整数另由 bareTier 处理。
    t = t.replace(RXG`(?:总价|溢价|折价|明盘|一口价|剩余价值|push\\s*费用?)\\s*[:：]?\\s*(?:${PRE_RE})?\\s*${NUM}(?:\\s*[~至-]\\s*${NUM})?(?:\\s*(?:${CUR_RE}))?`, ' ');
    const m = t.match(RXI`(?<![\\d.+])(${NUM})\\s*(刀|🔪|💲|美金|美元|欧|o(?![a-z0-9])|\\$(?!\\d)|cad|加[币元刀]|hkd|港币)(?!\\s*(?:出|收|余额|代金|包\\s*push))`) || t.match(/()(?<!hk|ca?)\$\s*(\d+(?:\.\d+)?)/i);
    if (!m) {
      const n = t.match(/(?<![\d.])(?!20[12]\d\s*款)(\d{1,4}(?:\.\d+)?)\s*(?:元|r)?\s*(?:那?款|套餐|黑五款|双十一款|老款|预售|盲盒|续费|标准型)/) || t.match(/(?<![\w.¥￥+\-]|[到过]期\s*[:：]?\s*)(\d{1,3}\.\d{1,2})(?![\d.]|\s*(?:[gtcmkr](?:b(?:ps|yte)?|ib|hz|ore|pu|mb)?(?![a-z])|[折元出收]|[到过]期))/i);
      if (n && !NON_TIER.has(Number(n[1])) && !existing.includes(String(num(n[1])))) return SIGN[curFor(brand, num(n[1]), 0, home)] + num(n[1]);
      return bareTier(t, home, brand, existing);
    }
    return m[1] ? SIGN[curOf(m[2])] + num(m[1]) : `$${num(m[2])}`;
  }

  function keysOf(t, brand, products, renew) {
    t = under(t);
    let keys = [...products, ...TOKENS.filter(([, re, only]) => (!only || only === brand) && re.test(t)).map(([k]) => k)];
    // 有更具体的词时去掉笼统的那个：写了洛杉矶就不再加 US，写了 ATT 就不再加家宽。
    if (keys.some((k) => CITY.has(k))) keys = keys.filter((k) => !COUNTRY.has(k));
    if (keys.some((k) => ISP.has(k))) keys = keys.filter((k) => !HOME.has(k));
    const code = t.replace(/(?:总价|溢价|[+¥￥])\s*\d{4}(?!\d)|(?<![\da-z.\-]\s*)\d{4}\s*(?:元|块|r)?\s*[出收](?!租)/gi, ' ').match(CODE), cfg = t.match(/(\d+)\s*(?:c|h|vcpu)\s*[/-]?\s*(\d+)\s*g/i);
    if (code && !(cfg && /^vps-\d$/i.test(code[1]))) keys.push(code[1].toUpperCase().replace(/\s+/g, ''));
    else if (cfg && keys.length < 3) keys.push(`${cfg[1]}C${cfg[2]}G`);
    if (DISCOUNTED.has(brand)) { const z = t.match(/(?<![\d.])([一二三四五六七八九]|\d(?:\.\d)?|\d\d)\s*折/); if (z) keys.push(`${'一二三四五六七八九'.indexOf(z[1]) + 1 || (z[1].length === 2 ? z[1] / 10 : z[1])}折`); }
    const tier = tierPrice(t, renew, BRAND[brand].cur, brand, keys);
    if (tier) keys.push(tier);
    return [...new Set(keys)];
  }
  function autoModel(t, brand, products, renew) {
    const keys = keysOf(t, brand, products, renew);
    // 首发 Standard 有直接标志，Plus 同样有首发款，不能只凭“首发”推断。
    if (brand === 'zouter' && !tierOf(keys) && !keys.includes('Plus') && /首发|debut/i.test(t)) {
      if (keys.includes('JP') && !keys.includes('HK') && (keys.includes('Std') || /(?<![\d.])2\s*tb?(?![a-z])/i.test(t) && !/大盘|存储|[24]c[68]g/i.test(t))) return known('zouter-jp-std');
      if (keys.includes('HK') && !keys.includes('JP') && keys.includes('Std')) return known('zouter-hk-std');
    }
    return match(brand, keys, renew ? renew.months : 0).one || fromAutoId(`a:${brand}:${keys.join('|')}`);
  }

  // ---------- 归到官方机型 ----------
  // 同一台机器，有人写价格，有人写档位，有人只写地区。标题里的词都是证据，拿去和目录里这个商家的机型逐个对：
  // 地区、运营商或配置矛盾的排除；写了价格的必须对得上套餐价；没写价格的必须写全这款的特征。只剩一款最合适的才归过去。
  const PLACE = tokenSet('地区'), KINDS = [tokenSet('线路'), tokenSet('档位')], SERIES = tokenSet('系列'), WHERE = (x) => PLACE.has(x) || CITY.has(x) || COUNTRY.has(x) || ISP.has(x), SPEC = /^\d+C[\d.]+G$/;
  const LISTED = {};
  for (const m of MODELS) if (!m.untiered) (LISTED[m.brand] ??= []).push(m);
  const traits = (m) => m.traits || (m.traits = (() => {
    const words = (m.feat || '').split(' ').filter(Boolean).map((w) => w.replace(/~/g, ' ')), text = `${m.name} ${m.route}`, need = words.filter((w) => !w.startsWith('?')).map((w) => w.split('/'));
    const all = new Set([...words.flatMap((w) => w.replace('?', '').split('/')), ...TOKENS.filter(([, re, only]) => (!only || only === m.brand) && re.test(text)).map(([k]) => k)]);
    return { need, all, dedi: DEDI.test(m.name), where: [...all].filter(WHERE), spec: (`${m.name} ${m.config}`.match(/(\d+)C\s*([\d.]+)G/) || []).slice(1).join('C') };
  })());
  const PRICE_KEY = /^(HK\$|C\$|A\$|J¥|[$¥€£])(\d+(?:\.\d+)?)$/, CUR_OF = Object.fromEntries(Object.entries(SIGN).map(([k, v]) => [v, k]));
  // 返回 { one: 唯一对得上的机型, some: 对得上的全部 }。months 为 0 表示标题没写周期。
  function match(brand, names, months = 0) {
    const list = LISTED[brand]; if (!list) return { one: null, some: [] };
    let price = null; const said = [];
    for (const n of names) { const m = n.match(PRICE_KEY); if (m) price = { cur: CUR_OF[m[1]], v: Number(m[2]) }; else said.push(n); }
    const has = (any) => any.some((w) => said.includes(w));
    const where = said.filter(WHERE), spec = (said.find((x) => SPEC.test(x)) || '').replace('G', ''), hits = [];
    for (const m of list) {
      const t = traits(m); let score = 0;
      if (m.not && m.not.test(said.join(' '))) continue;
      // 写了洛杉矶又写了美国，不算矛盾。
      if (where.some((w) => !t.all.has(w) && t.where.some((x) => !(COUNTRY.has(x) !== COUNTRY.has(w) && (CITY.has(x) || CITY.has(w))) && ISP.has(x) === ISP.has(w)))) continue;
      if (spec && t.spec && spec !== t.spec) continue;
      if (said.includes('Storage') && !t.all.has('Storage') && !t.dedi) continue; // 存储款和普通款是两种机器；独服写“大盘”只是形容
      // 同一种属性，标题写的和目录里的完全不同，就不是这款：标题写 CMIN2，这款是 CN2。
      if (KINDS.some((kind) => { const a = said.filter((w) => kind.has(w)), b = [...t.all].filter((w) => kind.has(w)); return a.length && b.length && !a.some((w) => t.all.has(w)); })) continue;
      const full = t.need.length > 0 && t.need.every(has), extra = said.filter((w) => !t.all.has(w) && !(SPEC.test(w) && t.spec) && !(t.dedi && w === 'Storage'));
      if (price) {
        const near = m.plans.filter((p) => p.cur === price.cur && (!months || p.months === months)).map((p) => Math.abs(p.price - price.v) / p.price).sort((a, b) => a - b)[0];
        if (!(near <= (full && !extra.length ? 0.03 : 0.011))) continue; // 24.9 和 24.99、1 欧和 0.99 欧是同一个价；特征写全的可以差到 3%
        score = near < 1e-4 ? 11 : 10 - near * 100; // 精确对上套餐价优先于近似价（如 4.79 与 4.80）
      } else if (!full || extra.length) continue;
      if (price && !t.need.some(has) && t.need.some((x) => x[0] !== '价' && !x.some(WHERE)) && extra.some((w) => KINDS.some((k) => k.has(w)) || SERIES.has(w))) continue; // 只有价格凑巧相同，档位和线路都对不上
      score += said.filter((w) => t.all.has(w)).length - extra.length - t.need.filter((w) => !has(w)).length * 0.5 + (spec && t.spec ? 1 : 0);
      hits.push({ m, score });
    }
    hits.sort((a, b) => b.score - a.score);
    // “taxi 美国 10 刀”：年付款和月付款都是 10 刀，标题没写周期，要特征差得更明显才选。
    const cycles = (m) => (price && !months ? m.plans.filter((p) => p.cur === price.cur && Math.abs(p.price - price.v) < 0.005).map((p) => p.months) : []), twin = hits.length > 1 && cycles(hits[0].m).length && cycles(hits[1].m).length && !cycles(hits[0].m).some((x) => cycles(hits[1].m).includes(x));
    const one = hits.length && (hits.length === 1 || hits[0].score - hits[1].score >= (twin ? 1 : 0.5)) ? hits[0].m : null;
    return { one, some: hits.map((x) => x.m) };
  }
  // ---------- 相近的机型 ----------
  // 标题没写清哪款，或这一款还没有成交时，列出同一家对得上的几款，各写各的行情，不替人选，也不合在一起算。
  // guide：一家里有行情的机型和各自的参考价，后端和离线模式都用它准备。
  const REF = { state: 'open', scope: 'one', premium: 0, price: null, months: 0 };
  const guide = (ids, rowsOf) => [...new Set(ids)].map((id) => known(id)).filter((m, i, all) => m && !m.vague && !m.untiered && all.findIndex((x) => x && x.id === m.id) === i).map((m) => {
    const rows = rowsOf(m.id, null); if (!rows.length) return null;
    const mid = (side) => judge({ ...REF, side, model: m }, [], MIN, rows).mid, sell = mid('sell');
    return sell && { m, sell, buy: mid('buy') || sell };
  }).filter(Boolean);
  const tierOf = (names) => (names.find((n) => PRICE_KEY.test(n)) || '').match(PRICE_KEY), close = (a, b) => Math.abs(a - b) <= b * 0.011;
  function kinOf(i, list) {
    const own = i.model; if (!own || !list || !list.length) return [];
    const names = own.auto ? own.id.split(':')[2].split('|').filter(Boolean) : keysOf(prep(clean(i.text)), own.brand, [], i.renew), tier = tierOf(names), said = names.filter((n) => !PRICE_KEY.test(n)), where = said.filter(WHERE);
    return list.filter(({ m }) => {
      if (m.id === own.id || (m.auto && m.id.split(':')[2].split('|').filter((n) => /^\d{2,}$/.test(n)).length > 1) || (DEDI.test(m.name) && !DEDI.test(i.text))) return false;
      const its = m.auto ? m.id.split(':')[2].split('|') : [...traits(m).all], price = tierOf(its), rest = its.filter((n) => !PRICE_KEY.test(n)), place = rest.filter(WHERE);
      if (tier && !(price ? price[1] === tier[1] && close(tier[2], Number(price[2])) : (m.plans || []).some((p) => p.cur === CUR_OF[tier[1]] && close(tier[2], p.price)))) return false;
      if (where.length && place.length && !where.some((w) => place.includes(w) || (w === 'US' && place.some((x) => CITY.has(x))) || (CITY.has(w) && place.includes('US')))) return false;
      const spec = traits(m).spec, inside = (w) => rest.includes(w) || (w === 'US' && place.some((x) => CITY.has(x))) || (SPEC.test(w) && spec === w.replace('G', ''));
      // 标题并排写了同一类的几个词（HK TW、EB/Pro），对得上其中一个就算
      const alike = (w) => { const same = WHERE(w) ? WHERE : (x) => KINDS.some((k) => k.has(w) && k.has(x)); return said.some((x) => x !== w && same(x) && inside(x)); };
      return said.every((w) => inside(w) || alike(w)) || (!!tier && m.auto && rest.every((w) => said.includes(w)));
    }).map((x) => ({ m: x.m, mid: i.side === 'buy' ? x.buy : x.sell })).sort((a, b) => (b.mid.pool === 'deal') - (a.mid.pool === 'deal') || b.mid.n - a.mid.n);
  }
  // 改机型时给出最像的几款：地区、运营商不矛盾的，按特征重合多少排；价格对得上的排最前。
  function suggest(text, brand, limit = 6) {
    const t = prep(clean(text)), names = brand && BRAND[brand] ? keysOf(t, brand, scan(t).products.filter((p) => p.brand === brand).map((p) => p.name), renewFor(t, brand)) : [];
    const where = names.filter(WHERE), said = names.filter((n) => !PRICE_KEY.test(n)), tier = (names.find((n) => PRICE_KEY.test(n)) || '').match(PRICE_KEY);
    const list = (LISTED[brand] || []).map((m) => {
      const x = traits(m), hit = said.filter((w) => x.all.has(w)).length, clash = where.length && x.where.length && !where.some((w) => x.all.has(w)), price = tier && m.plans.some((p) => p.cur === CUR_OF[tier[1]] && Math.abs(p.price - tier[2]) <= p.price * 0.03);
      return { m, clash, score: hit * 2 + (price ? 5 : 0) - (x.all.size - hit) * 0.1 };
    }), fit = list.filter((x) => !x.clash); // 地区对不上的不列，除非一款对得上的都没有
    return (fit.length ? fit : list).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.m);
  }
  // 标题被读成了什么，给使用者看：商家、地区、线路、档位、价位，以及改过的错别字。
  function readOf(title, brand) {
    const raw = clean(title), sp = spell(raw), t = prep(raw), a = raw.match(/[a-z]{5,}/gi) || [], b = sp.match(/[a-z]{5,}/gi) || [];
    return { words: brand && BRAND[brand] ? [BRAND[brand].name, ...keysOf(t, brand, scan(t).products.filter((p) => p.brand === brand).map((p) => p.name), renewFor(t, brand))] : [], typo: a.map((w, i) => (w.toLowerCase() !== (b[i] || '').toLowerCase() ? [w, b[i]] : null)).filter(Boolean) };
  }

  // 只写了地区、线路、系列、几折的，说不清是哪一款。同一家这样写的机器往往差很多，不能放在一起算行情。
  const LOOSE = new Set(['地区', '城市', '国家', '运营商', '家宽', '线路', '系列'].flatMap((g) => [...tokenSet(g)])), loose = (names) => names.every((n) => LOOSE.has(n) || /折$/.test(n));
  function fromAutoId(id) {
    const [, brand, keys = ''] = id.split(':');
    if (!BRAND[brand]) return null;
    const names = keys ? keys.split('|') : [];
    const tier = names.find((x) => PRICE_KEY.test(x)) || '';
    const unknownRate = !tier && ((brand === 'zouter' && names.includes('Std')) ||
      (brand === 'wawo' && names.includes('仅V6')) ||
      (brand === 'hostdzire' && names.includes('JP') && names.includes('4C6G')));
    return { id, brand, name: [BRAND[brand].name, ...names].join(' '), auto: true, vague: loose(names) || unknownRate, tier, plans: [], q: [BRAND[brand].words[0], ...names.filter((x) => !/^\W|\$/.test(x)).slice(0, 2)].join(' ') };
  }

  // 规则指定的机型和标题写明的价位对不上时，不套用规则。
  const fits = (m, t) => { if (!m || !m.plans || !m.plans.length) return m; const k = tierPrice(spell(t), renewFor(t, m.brand), BRAND[m.brand].cur, m.brand).match(PRICE_KEY), same = k ? m.plans.filter((p) => p.cur === CUR_OF[k[1]]) : []; return same.length && !same.some((p) => Math.abs(p.price - k[2]) <= p.price * 0.03) ? null : m; };
  const phrases = new Map(), words = (phrase) => { let w = phrases.get(phrase); if (!w) { if (phrases.size > 500) phrases.clear(); phrases.set(phrase, w = clean(phrase).toLowerCase().split(/\s+/).filter(Boolean)); } return w; };
  const ruleFor = (rules, title) => { if (!rules.length) return undefined; const t = clean(title).toLowerCase(); return rules.find((r) => { const w = words(r.phrase); return w.length > 0 && w.every((x) => t.includes(x)); }); };
  const ruleHits = (rule, title) => !!ruleFor([rule], title);
  const byId = new Map(MODELS.map((m) => [m.id, m]));
  const known = (id) => byId.get(id) || (String(id).startsWith('a:') ? settle(String(id)) : null);
  // 旧的自动机型编号，目录收录后也指到官方机型，已有的纠错和投票不会失效。
  const settle = (id) => { const [, brand, names = ''] = id.split(':'); return (names && BRAND[brand] && match(brand, names.split('|')).one) || fromAutoId(id); };
  const round = (v) => Math.round(v * 100) / 100;

  // ---------- 把一帖拆成一台一台 ----------
  // 在商家自己的那段文字里找目录机型。表格里靠前的更具体，先占位置，后面的不再重复认。
  const FRAGS = Map.groupBy ? Map.groupBy(MODELS.filter((m) => m.frag), (m) => m.brand) : MODELS.reduce((a, m) => (m.frag ? a.set(m.brand, [...(a.get(m.brand) || []), m]) : a), new Map());
  function pieces(block, brand) {
    const taken = [], out = [];
    for (const m of FRAGS.get(brand) || []) {
      if (m.not && m.not.test(block)) continue;
      for (const hit of block.matchAll(m.frag)) {
        const at = hit.index, end = at + hit[0].length;
        if (!hit[0].trim() || taken.some(([a, b]) => at < b && end > a)) continue;
        taken.push([at, end]);
        const old = out.find((x) => x.model.id === m.id);
        if (!old) out.push({ model: m, at, end }); else if (at < old.at) { old.at = at; old.end = end; }
      }
    }
    // “PPF LIFT S1”里 LIFT 单独也能命中笼统的那条；有了具体档位就不再算一台。
    // “GLIDE S1/S2”：后一个没写系列，跟前一个同系列。
    out.sort((a, b) => a.at - b.at).forEach((x, i) => {
      const prev = out[i - 1], [, fam] = prev ? prev.model.id.split('-') : [], [head, mine, ...rest] = x.model.id.split('-');
      if (!prev || rest.length !== 1 || !fam || fam === mine || !/^[\s/、和或]+$/.test(block.slice(prev.end, x.at)) || new RegExp(mine, 'i').test(block.slice(x.at, x.end))) return;
      const same = MODELS.find((m) => m.id === `${head}-${fam}-${rest[0]}`); if (same) x.model = same;
    });
    // 标题写明“LIFT 创”的，只让给 LIFT 的具体档位；只写“创始人”的，别的系列的创始人款也算具体。
    const loose = (x) => (x.model.name.match(/(\S+)（未写/) || [])[1], series = (x) => { const w = (x.model.name.match(/(\S+) \S+（未写/) || [])[1]; return w && block.slice(x.at, x.end).toLowerCase().includes(w.toLowerCase()) ? w : ''; };
    return out.filter((x) => !loose(x) || !out.some((y) => y !== x && y.model.name.replace(/（.*/, '').includes(loose(x)) && y.model.name.includes(series(x)) && !(loose(y) && loose(y).length <= loose(x).length))).sort((a, b) => a.at - b.at);
  }
  // 两台之间从哪里断开：优先最后一个分隔符，其次“出”“收”之前，再不行就紧贴后一台。
  function cutAt(t, from, to) {
    const mid = t.slice(from, to);
    let cut = -1;
    for (const m of mid.matchAll(/[、,，;；|｜&\n]|\/(?!\s*(?:月|年|季|mo|yr|m\b|y\b|台|个))|以及|还有|或者?|和/gi)) cut = m.index + m[0].length;
    if (cut > 0) { const open = Math.max(mid.lastIndexOf('（', cut - 1), mid.lastIndexOf('(', cut - 1)), end = open < 0 ? -1 : mid.slice(open).search(/[)）]/); if (end > 0 && open + end >= cut) cut = open + end + 1; }
    if (cut < 0) { const m = mid.match(/\+\s*$/) || mid.match(/[\[【(]\s*[^\]】)]{0,6}$/); if (m) cut = m[0].startsWith('+') ? m.index + m[0].length : m.index; }
    if (cut < 0) { const m = (mid.match(/[一两二三四五\d]\s*台[^、,，]{0,14}$/) || mid.match(/[出收]\s*$/)); if (m) cut = m.index; }
    return from + (cut < 0 ? mid.length : cut);
  }
  function blocksOf(t, marks) {
    // “20出 A。+40出 B”：句号后面先写价再写机型的，价归后一台
    const cuts = marks.slice(1).map((m, i) => { const s = t.slice(marks[i].end, m.at), lead = s.match(/^.*[。；;]\s*(?=(?:总价|溢价|\+)?\s*\d+(?:\.\d+)?\s*(?:元|块|r)?\s*[出收][^。；;]*$)/); return lead ? marks[i].end + lead[0].length : cutAt(t, marks[i].end, m.at); });
    return marks.map((m, i) => ({ ...m, from: i ? cuts[i - 1] : 0, to: i < cuts.length ? cuts[i] : t.length }));
  }
  // “收 bero 49o 69o 89o”“收 lowendrack 3.99 5.99 7.99”：目录没收录片段的商家也按价位拆开。
  const TIER_LIST = /(?<![\d.])\d{1,4}(?:\.\d{1,2})?\s*(?:o(?![a-z0-9])|欧|€|刀)(?!\s*[出收])/gi;
  const DEC_LIST = /(?<![\d.])\d{1,3}\.\d{1,2}(?![\d.a-zA-Z]|[gtcmk折元r出收])/gi;
  // “收 po0 999/1188/1699”“小杯中杯都行”：同一属性并排写了几个，是任选其一，每款各算一台。
  const EITHER = TOKENS.filter(([k, , only]) => (only ? /^\d+$/.test(k) : KINDS[1].has(k) && !tokenSet('系列').has(k)));
  function either(block, brand) {
    const hits = EITHER.filter(([, , only]) => !only || only === brand).flatMap(([k, re, only]) => { const m = block.match(re); return m ? [{ k, at: m.index, end: m.index + m[0].length, tight: !!only || /杯$/.test(k) }] : []; }).sort((a, b) => a.at - b.at);
    let best = [], run = [];
    for (const x of hits) { const p = run[run.length - 1], gap = p && x.at >= p.end ? block.slice(p.end, x.at) : null; run = gap != null && (/^\s*(?:[/、，,|]|或者?|和|&)\s*$/.test(gap) || (p.tight && x.tight && /^\s+$/.test(gap))) ? [...run, x] : [x]; if (run.length > best.length) best = run; }
    return best.length < 2 || hits.filter((x) => x.tight).length > best.length ? null : best.map((x) => ({ at: x.at, end: x.end, text: block.slice(0, best[0].at) + block.slice(x.at, x.end) + block.slice(best[best.length - 1].end) }));
  }
  // 同一家的几段各写各的价（“Intel 200M 29刀年付 和 miniv6 7.2刀年付”“溢价900收 JP 33刀 / 溢价1100收 HK 33刀”）：各对上不同机型，或地区各不相同，就是几台。
  const SEG = /[、,，;；|｜&]|以及|还有|或者?|和|另外?|\/(?!\s*(?:三年|两年|半年|月|年|季|mo|yr|m\b|y\b|台|个))|(?<=[\s)）g款])(?=\+\s*\d{2,}\s*[收出])|\s\+\s(?!\s*(?:剩余|push|\d+\s*[收出]))/gi;
  // 后一段没写地区的，地区、线路、档位跟前一段（“绿云 SG gen2 25刀和45刀”）。“5 刀以下”“官网 26 刀”“送 1.58 刀”说的不是另一款；到期日期不是价格。
  const NOT_ONE = /以[内下上]|左右|拼|能转|可转|换|送|涨价|官网|once|一次性|买断|^\s*带|比\s*[¥￥$\d]|(?:push|过户|手续|辛苦|中介)\s*费|费\s*[:：]?\s*$|^\s*(?:不?包|带)?\s*push/i, DUE = /(?<![\d.])\d{1,4}\s*[/.-]\s*\d{1,2}(?:\s*[/.-]\s*\d{1,2})?\s*[日号]?\s*[到过]期|[到过]期[^\d,，]{0,4}\d{1,4}(?:\s*[/.-]\s*\d{1,2}){1,2}/g;
  function segments(block, brand, known) {
    if (!/\d.*(?:[、,，;；|｜&/+或和另]|以及|还有).*\d/.test(block)) return null; // 分隔符两边都有数字，才可能各写各的价
    const list = []; let at = 0; if (/[到过]期/.test(block)) block = block.replace(DUE, (s) => ' '.repeat(s.length));
    for (const m of [...block.matchAll(SEG), { index: block.length, 0: '' }]) { list.push({ at, end: m.index, text: block.slice(at, m.index) }); at = m.index + m[0].length; }
    if (list.length < 2) return null;
    const read = (s) => { const renew = renewFor(s.text, brand), names = keysOf(s.text, brand, [], renew), tier = names.find((n) => PRICE_KEY.test(n)), p = tier && tier.match(PRICE_KEY); return { ...s, renew, names, tier, cur: p && CUR_OF[p[1]], v: p && Number(p[2]), where: names.filter(WHERE), months: renew ? renew.months : /月付|\/\s*月|每月/.test(s.text) ? 1 : /年付|\/\s*年|每年/.test(s.text) ? 12 : 0 }; };
    const fee = /(?:push|过户|手续|辛苦|中介)\s*费?\s*[:：(（]?\s*$/i; let own = list.filter((s, i) => /\d/.test(s.text) && !(i && fee.test(list[i - 1].text)) && !NOT_ONE.test(s.text)); if (own.length < 2) return null;
    own = own.map(read).filter((s) => s.tier); if (own.length < 2) return null;
    own[0] = read({ ...own[0], at: 0, text: block.slice(0, own[0].end) }); if (!own[0].tier) return null;
    const alike = [(x) => KINDS[0].has(x), (x) => KINDS[1].has(x)], head = own[0].names.filter((n) => n !== own[0].tier && !SPEC.test(n));
    for (const [k, s] of own.entries()) {
      const mine = s.names.filter((n) => n !== s.tier), lent = k && !s.where.length ? head.filter((n) => !mine.includes(n) && !alike.some((g) => g(n) && mine.some(g))) : [], months = s.renew ? s.renew.months : 0;
      const m = match(brand, [...s.names, ...lent], months).one || (lent.length && mine.length ? match(brand, s.names, months).one : null);
      // 没写外币也没写周期的数字，要和套餐价一分不差才算：“89o/100”的 100 不是 99 欧那款，“130 CNY 出”是总价。
      const v = String(s.v).replace('.', '\\.'), told = !!s.renew || new RegExp(`(?<![\\d.])${v}(?:\\.0+|(?<=\\.\\d+)0+)?\\s*(?:${FOREIGN})|(?:us\\$|hk\\$|ca?\\$|\\$|€|£)\\s*${v}(?![1-9])`, 'i').test(s.text);
      s.model = m ? (told || m.plans.some((p) => Math.abs(p.price - s.v) < 0.005) ? m : null) : told ? fromAutoId(`a:${brand}:${[...s.names, ...lent].join('|')}`) : null;
    }
    if (!own[0].model) return null;
    own = own.filter((s) => s.model); if (own.length < 2 || new Set(own.map((s) => s.model.id)).size < own.length) return null;
    // 同一台的两种付法（“5 刀/月或 50 刀/年”）、两种币种（“26 欧或 30 刀”）：折成每月的人民币差不多。
    const each = (s) => s.v * RATES[s.cur] / (s.months || 12), same = own.some((x, i) => own.some((y, k) => k > i && ((x.months !== y.months && x.months && y.months) || x.cur !== y.cur) && Math.abs(Math.log(each(x) / each(y))) < (x.cur === y.cur ? 0.6 : 0.15)));
    if (own.every((s) => !s.model.auto)) return own;
    const apart = own.every((s, i) => s.where.length && own.every((o, k) => k === i || !o.where.some((w) => s.where.includes(w))));
    if (apart || same) return apart ? own : null;
    // 已经按档位认出一款的，另一段写的是别的档位或单独报了价（“+400收 20o”）才算第二台；只差价格的是同一款的新旧价。
    if (known && !own.every((s, k) => !s.model.auto || s.names.some((n) => KINDS[1].has(n) && !traits(known).all.has(n)) || (k && moneyOf(s.text).premium != null))) return null;
    return own.every((s) => !s.model.vague) && (own.some((s) => !s.model.auto) || own.every((s) => has(moneyOf(s.text)))) ? own : null;
  }
  // “taxi JP/SG 10刀”“西雅图或者洛杉矶”：并排写了几个地区，每个地区各算一款。写了专线、内网的说的是一条线路，不拆。
  const SPOT = TOKENS.filter(([k, , only]) => !only && (PLACE.has(k) || CITY.has(k) || COUNTRY.has(k)) && !/^[沪深广]/.test(k)).map(([k, re]) => [k, re]);
  function spots(block) {
    if (/iepl|iplc|专线|隧道|互联|内网|对接|中转|[沪深广][日港]/i.test(block)) return null;
    let hits = SPOT.flatMap(([k, re]) => { const m = block.match(re); if (!m) return []; const tail = block.slice(m.index + m[0].length).match(/^[a-z]+/i); return [{ k, re, at: m.index, end: m.index + m[0].length + (tail && /[a-z]$/i.test(m[0]) ? tail[0].length : 0) }]; }).sort((a, b) => a.at - b.at);
    if (hits.some((x) => CITY.has(x.k))) hits = hits.filter((x) => !COUNTRY.has(x.k));
    if (hits.length < 2 || hits.length > 5 || !hits.slice(1).every((x, i) => x.at >= hits[i].end && /^\s*(?:[/、，,|｜&+·]|或者?|和|及|以及|还有|)\s*$/.test(block.slice(hits[i].end, x.at)))) return null;
    const tail = hits.reduce((s, h) => s.replace(new RegExp(h.re.source, 'gi'), ' '), block.slice(hits[hits.length - 1].end));
    return hits.map((x) => ({ at: x.at, end: x.end, text: block.slice(0, hits[0].at) + block.slice(x.at, x.end) + ' ' + tail }));
  }
  function splitItems(t, hits, brands, products) {
    if (!brands.length) return [];
    const runs = [];
    for (const h of hits) { const last = runs[runs.length - 1]; if (last && last.brand === h.brand) last.end = h.end; else runs.push({ brand: h.brand, at: h.at, end: h.end }); }
    if (!runs.length) runs.push({ brand: brands[0], at: 0, end: 0 });
    const merged = [];
    for (const r of runs) { const old = merged.find((x) => x.brand === r.brand); if (!old) merged.push(r); }
    const out = [];
    for (const b of blocksOf(t, merged)) {
      const block = t.slice(b.from, b.to), found = pieces(block, b.brand), own = products.filter((p) => p.brand === b.brand), models = own.filter((p) => !p.resell), sets = found.length || merged.length > 1 || models.length > 1 ? null : either(block, b.brand);
      let segs = found.length < 2 && own.length < 2 ? segments(block, b.brand, found[0] && found[0].model) : null; if (segs && sets && sets.length > segs.length) segs = null;
      if (segs) { for (const [k, x] of segs.entries()) out.push({ brand: b.brand, model: x.model, by: 'auto', pack: groupOf(block), from: b.from + (k ? x.at : 0), to: b.from + x.end, at: k ? b.from + x.at : Math.max(b.from + x.at, Math.min(b.at, b.from + x.end)), end: b.from + x.end }); continue; }
      if (found.length > 1) for (const x of blocksOf(block, found)) out.push({ brand: b.brand, model: x.model, by: 'seed', from: b.from + x.from, to: b.from + x.to, at: b.from + x.at, end: b.from + x.end });
      else if (found.length) out.push({ brand: b.brand, model: found[0].model, by: 'seed', from: b.from, to: b.to, at: b.from + found[0].at, end: b.from + found[0].end });
      else {
        const pickTiers = (re) => { const list = [...block.matchAll(re)]; return list.length > 1 && new Set(list.map((m) => curOf((m[0].match(/[^\d\s.]+$/) || [])[0]) || '').filter(Boolean)).size < 2 && new Set(list.map((m) => num(m[0]))).size === list.length && list.slice(1).every((m, i) => /^(?:[\s、,，/和或]|或者)*$/.test(block.slice(list[i].index + list[i][0].length, m.index))) ? list : null; };
        const tiers = pickTiers(TIER_LIST) || pickTiers(DEC_LIST);
        const marks = tiers ? tiers.map((m) => ({ at: m.index, end: m.index + m[0].length })) : null;
        let areas = marks || sets || merged.length > 1 || models.length > 1 ? null : spots(block);
        if (areas) { areas = areas.map((x) => ({ ...x, model: autoModel(x.text, b.brand, own.map((p) => p.name), renewFor(x.text, b.brand)) })).filter((x, i, all) => all.findIndex((y) => y.model.id === x.model.id) === i); if (areas.length < 2) { out.push({ brand: b.brand, model: areas[0].model, by: 'auto', from: b.from, to: b.to, at: b.at, end: b.end }); continue; } }
        if (marks) for (const x of blocksOf(block, marks)) out.push({ brand: b.brand, model: autoModel(block.slice(0, marks[0].at) + ' ' + block.slice(x.at, x.end) + ' ' + block.slice(marks[marks.length - 1].end), b.brand, own.map((p) => p.name)), by: 'auto', from: b.from + x.from, to: b.from + x.to, at: b.from + x.at, end: b.from + x.end });
        else if (sets) for (const x of sets) out.push({ brand: b.brand, model: autoModel(x.text, b.brand, own.map((p) => p.name)), by: 'auto', text: x.text, alt: true, from: b.from, to: b.to, at: b.from + x.at, end: b.from + x.end });
        else if (areas) for (const x of areas) out.push({ brand: b.brand, model: x.model, by: 'auto', text: x.text, alt: true, spot: true, from: b.from, to: b.to, at: b.from + x.at, end: b.from + x.end });
        else if (models.length > 1) for (const x of blocksOf(t, models)) out.push({ brand: b.brand, model: autoModel(t.slice(x.from, x.to), b.brand, x.name ? [x.name] : []), by: 'auto', from: x.from, to: x.to, at: x.at, end: x.end });
        else out.push({ brand: b.brand, model: autoModel(block, b.brand, own.map((p) => p.name), renewFor(block, b.brand)), by: 'auto', from: b.from, to: b.to, at: b.at, end: b.end });
      }
    }
    return out;
  }

  // 写明的续费价和目录里这款的套餐都差得远，就不是同一款，改按标题自动归类。
  const nickPrice = (m, r) => !!(m && r && m.plans?.some((p) => p.cur === r.cur && p.months === r.months) && !m.plans.some((p) => p.cur === r.cur && Math.abs(p.price - r.amount) <= p.price * 0.12) && new RegExp(`(?<![\\d.])${String(r.amount).replace('.', '\\.')}(?:欧|刀|元|加元|港元)`).test(m.name));
  function matchPlan(x, block) {
    if (x.by === 'seed' && ['bestvm-us-pro', 'lazycat-pavlov-nano'].includes(x.model.id)) {
      // 同款外号覆盖多个续费档。只读本句的月款和套餐折扣，不能拿转让价、Push 费或下一台的报价定档。
      const local = block.split(/[。；;！!]|以及|还有|和|另外/).find((s) => s.search(x.model.frag) >= 0) || '';
      const renew = renewFor(local, x.brand);
      const choices = LISTED[x.brand].filter((m) => m.id.startsWith(x.model.id + '-'));
      const rate = renew && choices.find((m) => m.plans.some((p) => p.cur === renew.cur && p.months === renew.months && p.price === renew.amount));
      const discount = x.brand === 'lazycat' && local.match(/(?<![\d.])([135一三五])\s*折(?!出|收|剩余)/);
      const byDiscount = discount && known(`${x.model.id}-${HAN[discount[1]] || discount[1]}`);
      const half = x.brand === 'bestvm' && /(?:五|5)折\s*11\.5(?![\d.]|\s*(?:出|收|push))/i.test(local);
      const model = renew ? (byDiscount && byDiscount !== rate ? null : rate) : byDiscount || (half && known('bestvm-us-pro-115'));
      return { ...x, model: model || x.model, local };
    }
    if (x.by !== 'seed' || !x.model.plans.length || nickPrice(x.model, renewFor(block, x.brand))) return x;
    const cleanB = block.replace(/剩余(?:价值)?\s*[:：约]*\s*(?:us|ca|hk|au)?\s*\$\s*\d+(?:\.\d+)?/gi, ' ');
    const cur = BRAND[x.brand].cur, renew = renewFor(cleanB, x.brand), m = renew || (() => { const s = cleanB.match(/\$\s*(\d+(?:\.\d+)?)(?!\d)|(?<![\d.])(\d+\.\d+)\s*[刀$]/); return s ? { amount: num(s[1] || s[2]), cur: 'USD' } : null; })();
    if (!m || m.cur === 'CNY' && cur !== 'CNY') return x;
    const same = x.model.plans.filter((p) => p.cur === m.cur && (!renew || p.months === renew.months));
    if (!same.length || same.some((p) => Math.abs(p.price - m.amount) <= p.price * 0.12)) return x;
    const auto = autoModel(block, x.brand, [], renew);
    return { ...x, model: auto, by: 'auto' };
  }

  const CYCLE = { 1: '月付', 3: '季付', 6: '半年付', 12: '年付', 24: '两年付', 36: '三年付', 60: '五年付' };
  // 付费周期：先看续费价，再看“年付”这类字，再看写的价是不是目录里的某个套餐价。都没有就是未注明。
  function cycleOf(block, renew, model, days, tail = '') {
    const fit = (m) => { const plans = (model && model.plans) || []; return days > m * 34 ? (plans.map((p) => p.months).filter((x) => days <= x * 34).sort((a, b) => a - b)[0] || m) : m; }; // 月付款剩一年，说明是按年预付的
    if (renew) return renew.months;
    if (tail && !/[年月季]\s*付/.test(block)) block += tail;
    const seen = new Set();
    for (const [n, re] of [[36, /三年付|三年|(?<![\w.#])(?<![a-z]\s*)3\s*年付/i], [24, /两年付|两年|(?<![\w.#])(?<![a-z]\s*)2\s*年付/i], [6, /半年付/], [12, /(?<!(?:[两三半]|(?<![a-z\d.]\s?)[23])\s*)年付|年费|包年|\/\s*(?:年|yr?\b|year)/i], [3, /季付|\/\s*季/], [1, /月付|月循环|\/\s*(?:月|mo?\b|month)/i]]) if (re.test(block)) seen.add(n);
    if (seen.size === 1) return fit([...seen][0]);
    if (seen.size > 1) return null; // “年付月付均可”
    const plans = (model && model.plans) || [];
    const hit = new Set(plans.filter((p) => new RegExp(`(?<![\\d.])${String(p.price).replace('.', '\\.')}(?![\\d.])`).test(block)).map((p) => p.months));
    if (hit.size === 1) return fit([...hit][0]);
    const only = new Set(plans.map((p) => p.months));
    return only.size === 1 ? fit([...only][0]) : days && plans.length ? fit(1) : null;
  }
  // “1号5机”“一号三鸡”：一个账号下的几台一起转让，写的价是整组的。“一号一机”就是单台。
  const GROUP = /(?<!月\s*)(?:(?<![\d.])1|[一单同])\s*个?\s*(?:号|账号|账户)\s*([一二两三四五六七八九十]|\d{1,2})\s*(?:机|鸡|🐔|台|只|小鸡)/;
  const groupOf = (t) => { const m = t.match(GROUP), n = m ? HAN[m[1]] || Number(m[1]) : 0; return n > 1 && n <= 50 ? n : 0; };
  function qtyOf(block) {
    const m = block.match(/(?<![\d.]|限量\s*)(\d{1,2}|[一两二三四五六])\s*台/) || block.match(/(?<![a-z\d])[x×*]\s*([2-9])(?!\d|\.|\s*[a-z])/i);
    const n = m ? HAN[m[1]] || Number(m[1]) : 1;
    return n >= 1 && n <= 50 ? n : 1;
  }
  const scopeOf = (t, qty, group = 0) => (qty < 2 ? 'one' : /单出\s*[¥\d]|每台|单台|一台\s*[¥\d]|\d\s*(?:元|块|r)\s*[一每]\s*[台个只]|\/\s*[台个]|各\s*[¥+\d]|均价/.test(t) ? 'each' : group || /总价|打包|一共|共\s*\d|全部/.test(t) ? 'all' : 'unknown');

  // 标题没写清哪款时看正文：正文写明的续费价和套餐价对得上，就能定下来。标题自己写了价位的，以标题为准。
  function byBody(x, t, body, side, words) {
    if (x.by === 'fix' || x.by === 'rule' || (x.model && !x.model.auto && !x.model.untiered)) return x;
    let brand = x.brand;
    if (!brand) { const s = side === 'sell' ? scan(gapBrand(spell(body.lines ? body.lines.slice(0, 8).join('\n') : body.text || '')), words).brands : []; if (s.length !== 1) return x; brand = s[0]; }
    const cur = BRAND[brand].cur, names = keysOf(t, brand, scan(t, words).products.filter((p) => p.brand === brand).map((p) => p.name), renewFor(t, brand)), r = inCur(body.renew, brand) || body.fee, done = (model) => ({ ...x, brand, model, by: 'body' });
    if (!(r || body.fee) || tierOf(names)) return x.brand ? x : done(match(brand, names).one || fromAutoId(`a:${brand}:${names.join('|')}`));
    for (const c of new Set([r.cur, cur])) { const one = match(brand, [...names, SIGN[c] + r.amount], r.months).one; if (one) return done(one); }
    return done(fromAutoId(`a:${brand}:${[...names, ...(r.cur === cur || r.cur !== 'CNY' ? [SIGN[r.cur] + r.amount] : [])].join('|')}`));
  }

  // 一台的总价、溢价、剩余价值和折扣率。est 表示续费价取自目录而不是帖子。
  function numbers(it, money, now, rates) {
    const cny = (m) => (m ? round(m.amount * (rates[m.cur] || 1)) : null);
    const plan = !it.noPlan && !it.renew && it.model && (it.model.plans || []).filter((p) => p.months === it.months);
    const renew = it.renew || (plan && plan.length === 1 ? { amount: plan[0].price, cur: plan[0].cur, months: plan[0].months } : null);
    if (money.total && money.ratio > 0 && money.ratio < 1 && it.model && (it.model.plans || []).some((p) => p.cur === money.total.cur && Math.abs(p.price - money.total.amount) <= p.price * 0.05)) money = { ...money, total: null };
    // “10.8cad不包push，溢价出”：这款正好就是 10.8 加元，写的是续费价，不是总价。
    if (money.loose && it.model && (it.model.tier === SIGN[money.total.cur] + money.total.amount || (it.model.plans || []).some((p) => p.cur === money.total.cur && close(money.total.amount, p.price)))) money = { ...money, total: null };
    it.total = money.total || null; it.price = cny(money.total);
    // “+1300 收 A，1111 收 B”：总价比溢价还低，说的是两台，只留写在前面的溢价。
    if (it.price != null && money.premium > 0 && it.price < money.premium) { it.total = null; it.price = null; it.odd = true; }
    // “月付 11.9 + 余额 68 刀，总价 70 刀”：余额占了一成以上，这个价不是机器的价。
    it.mixed = !!it.credit && it.credit >= Math.abs(it.price ?? money.premium ?? Infinity) * 0.1;
    it.renewCny = cny(renew); it.monthly = renew ? it.renewCny / renew.months : null;
    if (it.expiry) { const left = Math.round((Date.parse(it.expiry) - Math.floor(now / DAY) * DAY) / DAY); it.days = left >= 0 ? left : null; }
    it.est = false;
    it.residual = money.residual ?? null;
    if (renew && it.days != null && (it.renew || (it.residual == null && it.days <= renew.months * 34))) { it.residual = it.renewCny * it.days / (renew.months * 365.25 / 12) * (it.scope === 'all' ? it.qty : 1); it.est = !it.renew; }
    // “折价475出”而续费才 609：475 是成交价；“折价20出”续费 352 的，是让掉 20。拿不到续费价时，三位数当成交价。
    if (money.either && it.price == null && (it.residual ?? it.renewCny ? -money.premium > (it.residual ?? it.renewCny) * 0.5 : money.premium <= -100)) { it.total = { amount: -money.premium, cur: 'CNY' }; it.price = -money.premium; money = { ...money, premium: null }; }
    if (it.residual == null && it.price != null && money.ratio > 0) it.residual = it.price / money.ratio;
    if (it.residual != null) it.residual = round(it.residual);
    it.premium = money.premium ?? (it.price != null && it.residual != null && !it.mixed ? it.price - it.residual : null);
    // 月付机最多剩一个周期：续费价远低于总价时，剩余价值按半个周期估，误差不超过总价的一成。
    it.rough = false;
    if (it.premium == null && it.price != null && !it.mixed && it.qty < 2 && renew && renew.months === 1 && it.months === 1 && it.days == null && !/年付|[/每]\s*年/.test(it.text || '') && it.renewCny <= it.price * 0.2) { it.premium = it.price - it.renewCny / 2; it.rough = true; }
    if (it.price == null && money.premium != null && it.residual != null) it.price = money.premium + it.residual;
    for (const k of ['premium', 'price']) if (it[k] != null) it[k] = round(it[k]);
    if (it.premium == null && money.ratio === 1) it.premium = 0; // “剩余价值出”就是溢价 0
    it.ratio = it.price != null && it.residual > 1 && !it.mixed ? round(it.price / it.residual) : money.ratio ?? null;
    it.sure = (it.price != null && it.residual > 1 && !it.mixed) || (it.ratio != null && /剩余[^、,，]{0,8}折|折[^、,，]{0,3}剩余|折价\s*\d+\s*%/.test(it.text || '')); // “7.5折的潘子”是套餐折扣，不是按剩余打折
    if (it.qty > 1 && it.price == null && !it.premium) it.scope = it.premium === 0 ? 'each' : 'one'; // “剩余价值出3台”：每台都按剩余价值，不用分单台还是总价
    return it;
  }
  const MANY = /摆摊|打包|几台|[2-9]\s*[台只]|多台|清仓/; // 标题只说几台，机型逐行写在正文里
  const QUOTE = /(?<![\d.])(\d{2,5})\s*(?:元|块|r)?\s*(?:不?包\s*push\s*)?[收出](?![现国口来去售])/gi, TAGGED_PRICE = RXG`(?<![\\d.])(\\d{1,4}(?:\\.\\d{1,2})?)\\s*(?:${FOREIGN})|[$€]\\s*(\\d{1,4}(?:\\.\\d{1,2})?)`;
  const daysOf = (t) => { const m = t.match(/剩余?\s*(?:时间|时长)?\s*[:：约]*\s*(\d{1,4})\s*天/) || t.match(/(?<!\d)(\d{1,4})\s*天\s*(?:后)?到期/); if (m) return Number(m[1]); const k = t.match(/剩(?:余|下)?\s*(?:时间|时长)?\s*[:：约]*\s*([一二两三四五六七八九十]|\d{1,2})\s*个月/); return k ? (HAN[k[1]] || Number(k[1])) * 30 : null; };
  const has = (m) => m.total || m.premium != null || m.residual != null || m.ratio != null;

  // 多种付法共用一个报价时仍显示报价，但不能把它记到第一档的行情里。
  function alternatives(text) {
    if (/(?:一个月|每月)\s*或者?\s*年付|年付\s*或者?\s*(?:一个月|每月)/.test(text)) return true;
    if (/(?:剩余?\d+天\s*\d+元).*(?:剩余?\d+天\s*\d+元)/.test(text)) return true;
    if (/(?:溢价|\+)\s*\d+\s*收.*(?:溢价|\+)\s*\d+\s*收/.test(text) &&
        new Set([...text.matchAll(/(?:溢价|\+)\s*(\d+)\s*收/g)].map((m) => m[1])).size > 1) return true;
    if (!/[或/、付]|都行|均可/.test(text)) return false;
    const periods = [...text.matchAll(/(?:三年|两年|半年|季|月|年)付|\/(?:月|年|季|mo\b|yr\b|[my]\b)(?!付)/gi)];
    for (let k = 1; k < periods.length; k++) {
      const a = periods[k - 1], b = periods[k], gap = text.slice(a.index + a[0].length, b.index);
      if (gap.length > 24 || /[。；;]|(?:可以?|能|已)(?:升级|转|改)/.test(gap)) continue;
      if (/或|溢价|\d+\s*收/.test(gap)) return true;
      if (gap.includes('/') && !(gap.endsWith('/') && a[0].endsWith(b[0][0]))) return true;
      if (!gap.trim() && a[0] !== b[0] && a[0].endsWith('付') && b[0].endsWith('付')) return true;
    }
    return /(?<![a-z\d.])\d+(?:\.\d+)?\s*(?:刀|元|欧|cad)?\s*(?:或(?:者)?|\/|、)\s*\d+(?:\.\d+)?\s*(?:的?都行|均可|月付|年付|季付|刀\/年|刀\/月)/i.test(text);
  }

  // “$3.9/m 季付”写的是月均价。仅在目录里能核对实际账单时采用该金额。
  function billing(i) {
    if (i.renew?.months !== 1 || !/季付|年付/.test(i.text)) return;
    const period = i.text.match(/(?:\/\s*(?:月|mo\b|m\b)|已升级|已转)\s*[(（]?\s*(三年|两年|半年|年|季)付|(三年|两年|半年|年|季)付\s*[$€¥]?\s*\d+(?:\.\d+)?\s*(?:刀|元|eur|usd|cad)?\s*\/\s*(?:月|mo\b|m\b)/i);
    if (!period) return;
    const months = monthsOf(period[1] || period[2]);
    const plan = i.model?.plans?.find((p) => p.cur === i.renew.cur && p.months === months && close(p.price, i.renew.amount * months));
    const stated = period[1] && renewFor(i.text.slice(period.index + period[0].length - period[1].length - 1), i.brand);
    i.months = months;
    i.renew = stated?.months === months ? stated : null;
    if (!plan && !i.renew) i.noPlan = true;
  }

  // 帖子是容器：{ side, state, kind, relation, bundle, items }。为了好写判例，第一台的字段也抄在最外层。
  // relation: one 单台 / sep 分开卖 / all 打包 / or 任选其一
  function parse(title, body, fix, ctx = {}) {
    const said = clean(title), t = prep(said, ctx.words), now = ctx.now || Date.now(), rates = { ...RATES, ...ctx.rates };
    const { brands, products, words: hits, marks } = scan(t, ctx.words);
    const r = { title: said, spelt: spell(said) !== said, side: sideOf(t), state: stateOf(t), brands, hits, relation: 'one', bundle: null };
    // 没写“出”“收”，但有商家和“总价”“带价”这类只在交易里出现的词，或标题已被改成“已无/没了”等已售状态。
    if (r.side === 'other' && brands.length && !NOSALE.test(t) && !/[?？吗]/.test(t)) r.side = SELLS.test(t) || r.state === 'done' ? 'sell' : BUYS.test(t) ? 'buy' : 'other';
    if (r.side !== 'other' && r.side !== 'rent' && isTalk(t) && !(r.state === 'done' && !TALK.test(t) && !NEWS.test(t))) { r.side = 'other'; r.talk = true; }
    r.kind = brands.length ? (DOMAIN.test(t) || (CREDIT.test(t) && !HARD.test(t)) ? 'other' : DEDI.test(t) && brands.length === 1 ? 'dedi' : 'vps') : OTHER.test(t) ? 'other' : DEDI.test(t) ? 'dedi' : VPS.test(t) ? 'vps' : 'other';

    if (fix && fix.kind) r.kind = fix.kind;
    let parts = splitItems(t, marks, brands, products);
    if (r.kind === 'other' && brands.length && !DOMAIN.test(t) && CREDIT.test(t) && parts.some((x) => x.model && !x.model.vague && !x.model.auto)) r.kind = 'vps';
    if (r.kind === 'vps' && /余额/.test(said) && parts.length && parts.every((x) => !x.model || x.model.vague) && !/鸡|[一两二三\d]\s*台|机(?!器)/.test(t)) r.kind = 'other'; // “7 折出 vmiss 余额”
    const rule = ruleFor([...(ctx.rules || []), ...DICT.rules], t);
    if (rule) { r.rule = rule; if (rule.kind) r.kind = rule.kind; }
    const forced = (fix && fix.model && known(fix.model)) || (rule && rule.model && fits(known(rule.model), t));
    if (forced) { parts = [{ brand: forced.brand, model: forced, by: fix && fix.model ? 'fix' : 'rule', from: 0, to: t.length, at: 0, end: 0 }]; r.kind = 'vps'; }
    // “DMIT Pro.TINY 现在什么价”：不是买卖，但认得出是哪一款，可以给参考价。不进样本，也不入库。
    if (r.side === 'other' && (r.kind === 'vps' || r.kind === 'dedi') && ASK.test(t) && !NEWS.test(t) && parts.length && parts.length < 4 && parts.every((x) => x.model && !x.model.vague && !x.model.untiered)) r.ask = true;
    // 标题只说“几台”，正文逐行写了机型：按正文拆。
    if (parts.length < 2 && !forced && body && body.lines && MANY.test(t)) {
      const list = body.lines.flatMap((line) => { const s = scan(line, ctx.words); return s.brands.length === 1 && has(moneyOf(line)) ? splitItems(line, s.marks, s.brands, s.products).slice(0, 1).map((x) => ({ ...x, text: line })) : []; });
      if (list.length > 1) { parts = list.slice(0, 12); r.fromBody = true; }
    }
    // 没认出商家的买卖帖也留一台，价格和续费照样能看，只是不进行情。
    if (!parts.length && r.kind !== 'other' && (r.side === 'sell' || r.side === 'buy')) parts = [{ brand: '', model: null, by: 'none', from: 0, to: t.length, at: 0, end: 0 }];
    parts = parts.map((x) => matchPlan(x, x.text || (parts.length > 1 ? t.slice(x.from, x.to) : t)));
    if (body && !forced && !r.ask && parts.length === 1 && r.kind === 'vps') { parts = parts.map((x) => byBody(x, t, body, r.side, ctx.words)); if (parts[0].by === 'body' && !r.brands.length) r.brands = [parts[0].brand]; }
    const many = parts.length > 1, vague = !many && !forced && /摆摊|打包|组内网|内网组合|双机|三机|几台|点小鸡|两小鸡|多台|[一1]\s*号\s*多\s*[机鸡台]/.test(t) && r.side === 'sell' && !(parts.length === 1 && qtyOf(t) > 1);
    r.unsplit = vague; // 看得出是几台，但拆不开

    const whole = r.ask ? {} : many ? null : moneyOf(t, rates), credit = many ? 0 : creditOf(spell(said), BRAND[brands[0]]?.cur || 'CNY', rates);
    r.items = parts.map((x) => {
      const text = x.text || (many ? t.slice(x.from, x.to) : t), money = whole || moneyOf(text, rates);
      let renew = renewFor(x.local ?? text, x.brand);
      if (renew && ((t.match(CODE) || [])[1] === String(renew.amount) || nickPrice(x.model, renew))) renew = null; // “2222 三年付”的 2222 是型号
      if (renew && x.model?.plans?.length && !x.model.plans.some((p) => p.cur === renew.cur)) { const fit = x.model.plans.find((p) => p.months === renew.months && Math.abs(p.price - renew.amount) <= p.price * 0.02); if (fit) renew = { ...renew, cur: fit.cur }; }
      const it = { credit: many ? 0 : credit, brand: x.brand, model: x.model, by: x.by, text: text.trim(), side: r.side, state: r.state, renew, expiry: /到期|过期|至期|续费?[至到]/.test(text) ? dateOf(text, now) : null, days: daysOf(text), money, at: x.at, end: x.end, from: x.from };
      if (many) { const s = sideOf(text), st = stateOf(text); if (s === 'buy' || s === 'sell') it.side = s; it.state = st === r.state || stateOf(t.slice(0, parts[0].at)) === r.state ? r.state : st; }
      if (x.pack > 1 && has(money)) { it.qty = x.pack; it.scope = 'all'; return it; }
      const group = groupOf(text); it.qty = many ? qtyOf(text.replace(GROUP, ' ')) : group || qtyOf(text); it.scope = scopeOf(text, it.qty, many ? 0 : group);
      return it;
    });
    if (many && parts.every((x) => x.alt)) {
      // 并排的几款：溢价逐个写了的按顺序分，只有一个价的归整帖，不挂到某一款上。
      const m = moneyOf(t, rates), seq = t.match(/(?:溢价|\+)\s*(\d{2,5}(?:\s*[/、]\s*\d{2,5})+)/), each = seq ? seq[1].split(/[/、]/).map(num) : [], own = each.length === r.items.length, apiece = !own && scopeOf(t, 2) === 'each';
      // 只差地区的，续费价是同一个；一号双机、打包的按整组算。
      const pack = parts[0].spot && (groupOf(t) > 1 || /打包|双[机鸡]|三[机鸡]|一[组套]|全家福/.test(t));
      r.relation = pack ? 'all' : r.side === 'buy' ? 'or' : 'sep'; if (!own && !apiece && has(m)) { r.bundle = m; r.shared = !pack; }
      r.items.forEach((i, k) => { if (!parts[0].spot) i.renew = null; i.qty = 1; i.scope = 'one'; i.money = own ? { premium: each[k] } : apiece ? { ...m } : {}; });
    } else if (many) {
      // “20 出 A，另收 B+C”：后面没写买卖的跟着前一台。
      r.items.forEach((i, k) => { if (k && sideOf(i.text) === 'other') i.side = r.items[k - 1].side; });
      const mixed = new Set(r.items.map((i) => i.side)).size > 1;
      // “出 2 台 A + B”里的 2 台是总数。
      if (r.items[0].qty === r.items.length && r.items.slice(1).every((i) => i.qty === 1) && /台/.test(t.slice(0, parts[0].at))) r.items[0].qty = 1;
      const lump = t.match(RX`(?:一起|打包|全部|全要|都要)[^\\d、，,]{0,6}(${NUM})\\s*(?:元|r|块)?`);
      // “A 或 B，溢价 800/1500”：几个数正好对应几台，按顺序分。
      const seq = t.match(/(?:溢价|\+)\s*(\d{2,5}(?:\s*[/、]\s*\d{2,5})+)/), each = seq && seq[1].split(/[/、]/).map(num);
      if (each && each.length === r.items.length) r.items.forEach((i, k) => { i.money = { premium: each[k] }; });
      const plusJoin = r.items.slice(1).some((i, k) => /\+\s*(?:双\s*)?$|^\s*\+(?!\s*\d{2,4}(?![\d.]))/.test(t.slice(r.items[k].end, i.at)));
      const pack = plusJoin || groupOf(t) > 1 || /打包|组内网|内网组合|组合|一[组套]|一起[出收]|不拆/.test(t), sell = r.side !== 'buy', priced = r.items.filter((i) => has(i.money));
      r.relation = pack ? 'all' : sell ? 'sep' : 'or';
      // 只有一个价，而且写在第一台之前或最后一台之后：它属于整帖，不能挂到某一台上。
      if (lump && !mixed && priced.length > 1) { r.bundle = { total: { amount: num(lump[1]), cur: 'CNY' } }; const last = r.items[r.items.length - 1]; last.money = moneyOf(last.text.replace(lump[0], ' '), rates); r.relation = 'sep'; }
      else if (priced.length === 1 && !mixed && priced[0].money.ratio != null && !priced[0].money.total && priced[0].money.premium == null) for (const i of r.items) i.money = { ratio: priced[0].money.ratio };
      else if (priced.length === 1 && !mixed && !r.fromBody) {
        const i = priced[0], k = r.items.indexOf(i), lead = has(moneyOf(t.slice(0, parts[0].at) + ' 收', rates)), tail = k === r.items.length - 1 && (pack || /总价|打包|一共|明盘/.test(t.slice(i.end)));
        if ((k === 0 && lead) || tail) { r.bundle = i.money; i.money = {}; r.shared = r.relation === 'or'; if (sell) r.relation = 'all'; }
      }
    } else if (r.items[0]) {
      const i = r.items[0];
      if (body && !r.ask) fromBody(i, body, rates);
      if (vague) { r.bundle = i.money; i.money = {}; r.relation = 'all'; }
    }
    if (fix) {
      for (const k of ['kind', 'side', 'state']) if (fix[k] !== undefined) { r[k] = fix[k]; for (const i of r.items) if (k !== 'kind') i[k] = fix[k]; }
      // 多台帖只改其中一台：fix.items = { 第几台: { model, total, premium } }
      for (const [k, one] of Object.entries(fix.items || {})) {
        const i = r.items[k]; if (!i || !one) continue;
        if (one.model && known(one.model)) { i.model = known(one.model); i.brand = i.model.brand; i.by = 'fix'; i.renew = null; }
        if (one.total !== undefined) i.money = { ...i.money, total: one.total, ratio: undefined, ...(one.premium === undefined ? { premium: null } : {}) };
        if (one.premium !== undefined) i.money = { ...i.money, premium: one.premium, ratio: undefined, ...(one.total === undefined && one.premium != null ? { total: null } : {}) };
      }
      const i = r.items.length === 1 && r.items[0];
      if (i) {
        for (const k of ['renew', 'expiry']) if (fix[k] !== undefined) i[k] = fix[k];
        if (fix.total !== undefined) { i.money.total = fix.total; if (fix.premium === undefined) i.money.premium = null; delete i.money.ratio; }
        if (fix.premium !== undefined) { i.money.premium = fix.premium; if (fix.total === undefined && fix.premium != null) i.money.total = null; delete i.money.ratio; }
      }
      r.fixed = true;
    }
    for (const i of r.items) {
      for (const map of [DICT.merges, ctx.alias || {}]) { const to = i.model && map[i.model.id]; if (to && known(to)) i.model = known(to); }
      i.months = cycleOf(many ? i.text : t, i.renew, i.model, i.days, many ? t.slice(r.items[r.items.length - 1].end) : '');
      if (!fix?.renew && fix?.months == null) {
        i.ambiguous = alternatives(i.text) || (!many && /(?:\d+\s*[收出]|[收出][^。；;]*\d+[^。；;]*付).*?[，,。；;\s]\s*(?:加|溢价|\+)\s*\d+\s*[收出]\s*(?:\d|[a-z])/i.test(i.text));
        if (i.ambiguous) { i.months = null; i.renew = null; }
        else billing(i);
      }
      if (fix && fix.months !== undefined) i.months = fix.months;
      numbers(i, i.money, now, rates);
      delete i.money;
    }
    r.quotes = !many && !forced && !!r.items[0] && r.items[0].qty < 2 && /[收出].*[收出]/.test(t) && new Set([...tidy(t).matchAll(QUOTE)].map((m) => num(m[1]))).size > 1 && new Set([...t.matchAll(TAGGED_PRICE)].map((m) => num(m[1] || m[2]))).size > 1;
    if (r.bundle) { const m = r.bundle, n = Math.max(groupOf(t), r.items.reduce((s, i) => s + i.qty, 0)); r.bundle = { price: m.total ? round(m.total.amount * (rates[m.total.cur] || 1)) : null, premium: m.premium ?? null, ratio: m.ratio ?? null, n }; }
    r.multi = many || vague;
    const f = r.items[0] || numbers({ renew: null, days: null, months: null }, moneyOf(t, rates), now, rates);
    for (const k of ['total', 'price', 'premium', 'residual', 'ratio', 'days', 'renew', 'renewCny', 'expiry', 'months', 'monthly']) r[k] = f[k] ?? null;
    r.model = many ? null : f.model || null; r.by = f.by || 'none';
    return r;
  }

  // 正文补标题没写的。标题写了的以标题为准；正文的“溢价”和总价、剩余价值对不上时不用它，“299出台”的 299 是总价。
  function fromBody(i, body, rates) {
    const m = i.money, plans = (i.model && i.model.plans) || [], fits = (x) => !plans.some((p) => p.cur === x.cur) || plans.some((p) => p.cur === x.cur && Math.abs(p.price - x.amount) <= p.price * 0.15);
    const renew = inCur(body.renew, i.brand);
    if (renew && !i.renew && fits(renew)) i.renew = renew;
    if (body.expiry && !i.expiry) i.expiry = body.expiry;
    if (body.days != null && i.days == null) i.days = body.days;
    if (body.residual != null && m.residual == null) m.residual = body.residual;
    if (body.total && !m.total && m.premium == null && m.ratio == null) { m.total = body.total; i.told = true; }
    if (body.premium != null && m.premium == null) {
      const total = m.total && m.total.amount * (rates[m.total.cur] || 1);
      if (total == null || (body.premium < total && (m.residual == null || Math.abs(total - m.residual - body.premium) <= Math.max(5, total * 0.1)))) { m.premium = body.premium; i.told = true; }
    }
  }

  // 正文只有一句价钱的写法：“+60”“60收”“预算60”“玩不来¥65出”。带加号或“溢价”的是溢价，其余是总价。
  const LONE = RXI`^(?:大概|大约|约|预算|心理价位?|最高|出价?|求|想)?\\s*[:：]?\\s*(溢价|\\+)?\\s*(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?\\s*(?:左右|以内|上下|之内)?\\s*(?:包\\s*push)?\\s*(?:收|出|来|私|求)?\\s*[!！。.~～,，]*$`;
  const OFFER = RXG`(?<![\\da-zA-Z.\\-])(溢价|\\+)?\\s*(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?\\s*(?:${TRADE_MOD}\\s*){0,2}(?:收(?!到|货|据|录|费|藏|的)|出(?!国|口|站|现|租|账|来|去|过|的|了(?![\\s,，。!！~]|$)))`;
  const OFFER_NOT = /(?:续费|月付|年付|季付|半年付|每[月年季]|余额|push费用?|手续费|花费?|购入|买来|买入|原价|官网价?|套餐价?|剩余(?:价值)?|约合)\s*[:：约]?\s*$/i;
  const BUDGET = RXI`(?:预算|心理价位?|最高出?)()\\s*[:：]?\\s*(${PRE_RE})?\\s*(${NUM})(?![\\d.]|\\s*[年月天号核gt%折])\\s*(${CUR_RE})?`;

  const EACH = RXI`(?:每台|(?<![\\d.])(?=\\d{1,4}\\s*(?:元|块|r)?\\s*包\\s*push))()\\s*(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?(?!\\s*(?:/|[月年天]))`;
  // 写了续费金额和币种、没写周期，如“续费128 CNY”。
  function feeOf(line) {
    const m = String(line || '').match(RXI`(?<!手)续费(?:价格|金额)?\\s*[:：]?\\s*(${PRE_RE})?\\s*(${NUM})(?![\\d.]|\\s*[-/年月日])\\s*(${CUR_RE})?(?!\\s*[/年月]|\\s*[一每]?\\s*(?:年|月|季|半年))`);
    return m && (m[1] || m[3]) ? { amount: num(m[2]), cur: curOf(m[3]) || curOf(m[1]) } : null;
  }
  // 正文只认带标签的行，避免把配置里的数字当成价格。
  // RSS 摘要把换行去掉了，flat 时在各标签前断开。
  function parseBody(text, now = Date.now(), flat = false) {
    const out = {}, lines = [];
    text = String(text || '').replace(/[·•]/g, ' ');
    if (flat) text = text.replace(/(?=(?<!下次|已|原)续费|(?<!下次)到期(?=日期|时间|日\s*[:：])|(?<![\d日号天]\s*|下次)到期|过期时间|总价|售价|明盘|明牌|转让(?:报价|价)|实付|买家总支出|总支出|剩余价值|剩余天数|卖家[溢折]价|溢价|折价|金额|价格|汇率|配置|网络|流量|周期|综合日均)/g, '\n');
    const noPeriod = `(?!\\s*(?:${CUR_RE})?\\s*(?:/|每)?\\s*(?:${PERIOD})(?![a-z]))(?![\\d.])`;
    for (const raw of clean(text.replace(/\r?\n/g, '\u0001')).split('\u0001')) {
      const line = raw.replace(/[*|`#>]/g, ' ').trim();
      if (!line || line.length > 160) continue;
      if (lines.length < 60 && line.length > 4) lines.push(line);
      if (!out.expiry && /到期|过期|有效期|期限|下次续费|续费?[至到]/.test(line)) out.expiry = dateOf(line, now) || undefined;
      if (out.days == null) out.days = daysOf(line) ?? undefined;
      if (!out.renew && /续费|年付|月付|季付|半年|周期/.test(line)) {
        out.renew = renewOf(line, null) || renewOf(line.replace(/续费(?:价格|金额)?/, ' ').replace(/[:：]/g, ' '), null) || undefined;
      }
      // 只写了“续费：2USD”，没写周期。
      if (!out.renew && !out.fee) out.fee = feeOf(line) || undefined;
      if (out.residual == null) { const m = line.match(RX`剩余价值\\s*[:：约为]*\\s*¥?\\s*(${NUM})(?!\\d|\\.\\d|\\s*[折%天月年:：+])`); if (m) out.residual = num(m[1]); }
      if (out.total == null) {
        const m = line.match(RXI`(?:总价|售价|出售价格?|交易价格?|交易金额|一口价|出价|明盘|明牌|转让(?:报价|价格?)|实付卖家|实付金额|实际支付|实付|买家总支出|总支出)\\s*[:：]?\\s*(${PRE_RE})?\\s*(${NUM})\\s*(${CUR_RE})?${noPeriod}`);
        if (m) out.total = { amount: num(m[2]), cur: curOf(m[3]) || curOf(m[1]) || 'CNY' };
      }
      if (out.total == null && out.residual != null && /剩余(?:价值)?\s*[:：约为]*\s*¥?\s*[\d.]+\s*(?:元|块|r|¥|￥)?\s*[出收]/i.test(line)) out.total = { amount: out.residual, cur: 'CNY' };
      if (out.premium == null) {
        const m = line.match(RX`(?:卖家)?(溢价|折价)(?:金额)?\\s*[:：约]*\\s*([+\\-−])?\\s*¥?\\s*([+\\-−])?\\s*(${NUM})(?!\\d|\\.\\d|\\s*[%折TtGg])`);
        if (m) { const v = num(m[4]), neg = m[1] === '折价' || m[2] === '-' || m[2] === '−' || m[3] === '-' || m[3] === '−'; out.premium = neg ? -Math.abs(v) : v; }
      }
      if (out.premium == null) { const m = line.match(RX`(?:剩余(?:价值)?\\s*[收出]?|(?<![a-zA-Z\\d])[收出])\\s*\\+\\s*¥?\\s*(${NUM})(?!\\d|\\.\\d|\\s*(?:[%折年月天台核]|(?:[gGtTmM][bB]?\\b)))`); if (m) out.premium = num(m[1]); }
      if (out.premium == null) { const m = line.match(RX`(?:剩余(?:价值)?\\s*(?:减|少|-|−)|(?:亏本?|倒贴|贴钱))\\s*¥?\\s*(${NUM})(?!\\d|\\.\\d|\\s*[%折天])`); if (m) out.premium = -num(m[1]); }
      if (out.total == null && out.premium == null) {
        const offer = [...line.matchAll(OFFER)].find((x) => !OFFER_NOT.test(line.slice(0, x.index)) && num(x[3]) >= 5 && num(x[3]) < 3e4);
        const m = line.match(LONE) || offer || line.match(BUDGET) || line.match(EACH), v = m && num(m[3]), cur = m && (curOf(m[4]) || curOf(m[2]) || 'CNY');
        if (m && v >= 5 && v < 3e4) { if (m[1]) out.premium = round(v * (RATES[cur] || 1)); else out.total = { amount: v, cur }; }
      }
    }
    if (flat) out.text = clean(text).slice(0, 160); else if (lines.length > 1) out.lines = lines;
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
  }

  // 发给服务器的正文只留算价用得上的：平时是几个数字和日期；标题说“几台”或没写是哪家时，另带写了商家的那几行，联系方式去掉。
  const CONTACT = /[\w.+-]+@[\w-]+(?:\.\w+)+|(?:https?:\/\/|t\.me\/)\S+|@\w{4,}|(?:tg|telegram|电报|微信|vx|wx|qq|手机号?|电话)\s*(?:号|群)?\s*[:：]?\s*@?[\w-]{5,}|(?<!\d)1[3-9]\d{9}(?!\d)/gi;
  function slim(title, body) {
    if (!body || !body.lines) return body;
    const { lines, ...rest } = body, t = prep(clean(title)), some = scan(t).brands.length, many = MANY.test(t);
    const keep = some && !many ? [] : lines.filter((l, i) => (many || i < 8) && scan(l).brands.length).slice(0, 20).map((l) => l.replace(CONTACT, ' '));
    return keep.length ? { ...rest, lines: keep } : rest;
  }

  // ---------- 样本与统计 ----------
  // 一帖变成几条样本。cohort 是“机型@周期”，只有同一个 cohort 才放在一起算。
  const cohort = (model, months) => `${model}@${months || 0}`;
  function samplesOf(p, meta = {}) {
    if (p.kind !== 'vps') return [];
    return p.items.flatMap((i, k) => {
      if (!i.model || i.model.vague || (i.side !== 'sell' && i.side !== 'buy') || i.scope === 'all' || i.scope === 'unknown') return [];
      if (i.state === 'void') return []; // 撤回的没成交
      if (p.unsplit || (p.bundle && p.relation === 'all')) return [];
      if (p.shared) return []; // “溢价200收 A 或 B”没说各是多少
      if (i.mixed || p.quotes || i.ambiguous) return []; // 含余额、同价任选、或一帖几份报价却只认出一台
      const premium = i.rough ? null : i.premium; // 估算的溢价只展示，不进中位
      if (i.price == null && premium == null && !i.sure) return []; // 没写价格的不算样本
      return [{ id: `${meta.id}#${k}`, post: String(meta.id), model: i.model.id, months: i.months || 0, side: i.side, sold: i.state === 'done', price: i.price, residual: i.residual, premium, ratio: i.sure ? i.ratio : null, days: i.days, est: i.est ? 1 : 0, author: meta.author || '', ts: meta.ts || 0, soldAt: meta.soldAt || 0, title: p.title, note: '' }];
    });
  }
  function quantile(sorted, p) {
    const i = (sorted.length - 1) * p, lo = Math.floor(i);
    return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (i - lo);
  }
  // 离群值：5 条以上用四分位距；3 到 4 条时，只剔除偏离中位数特别远的。
  function split(rows, key) {
    const list = rows.filter((x) => Number.isFinite(x[key])).sort((a, b) => a[key] - b[key]), v = list.map((x) => x[key]), med = v.length ? quantile(v, 0.5) : 0;
    let lo = -Infinity, hi = Infinity;
    const floor = key === 'ratio' ? 0.1 : 10;
    if (v.length >= 5) { const q1 = quantile(v, 0.25), q3 = quantile(v, 0.75), pad = Math.max(1.5 * (q3 - q1), Math.abs(med) * (v.length < 8 ? 0.5 : 0.15), floor); lo = q1 - pad; hi = q3 + pad; }
    else if (v.length >= 3) { const pad = Math.max(Math.abs(med) * 1.5, floor * 6); lo = med - pad; hi = med + pad; }
    return { keep: list.filter((x) => x[key] >= lo && x[key] <= hi), out: list.filter((x) => x[key] < lo || x[key] > hi) };
  }

  const MIN = 5, FEW = 3, MONTH = 30, WINDOWS = [MONTH, 60]; // 近期：先看 30 天，不够 MIN 条再看 60 天。价签、面板和贵贱结论用同一个窗口
  const counted = (x) => !x.off && !x.dup && !(x.doubt && !x.forced);
  const poolOf = (x) => (x.sold ? 'deal' : x.side === 'buy' ? 'bid' : 'ask');
  function stat(rows, key, all) {
    const own = split(rows.filter(counted), key), both = all.filter(counted).map((x) => x[key]).filter(Number.isFinite).sort((a, b) => a - b), size = own.keep.length + own.out.length;
    let { keep, out } = own;
    // 自己这组不到 5 条看不出离群，就和三组合起来的水平比，差得特别远的也剔除。
    if (size && size < 5 && both.length >= 5) { const med = quantile(both, 0.5), pad = Math.max(Math.abs(med) * 2, 3 * (quantile(both, 0.75) - quantile(both, 0.25)), key === 'ratio' ? 0.3 : 60), far = (x) => Math.abs(x[key] - med) > pad; out = [...out, ...keep.filter(far)]; keep = keep.filter((x) => !far(x)); }
    if (!keep.length) return out.length ? { n: 0, key, out: out.map((x) => x.id), ids: [] } : null;
    const sum = (list) => { const v = list.map((x) => x[key]); return { n: v.length, mean: round(v.reduce((a, x) => a + x, 0) / v.length), min: v[0], q1: quantile(v, 0.25), median: round(quantile(v, 0.5)), q3: quantile(v, 0.75), max: v[v.length - 1] }; };
    // 日期不详的不算近期，也不当“上次”，但仍进全部平均。
    const now = Date.now(), dated = keep.filter((x) => x.ts), days = WINDOWS.find((d) => dated.filter((x) => x.ts >= now - d * DAY).length >= MIN), last = dated.reduce((a, x) => (!a || x.ts > a.ts ? x : a), null);
    return { ...sum(keep), key, month: dated.filter((x) => x.ts >= now - MONTH * DAY).length, recent: days ? { days, ...sum(dated.filter((x) => x.ts >= now - days * DAY)) } : null, last: last && { v: last[key], ts: last.ts, post: last.post, side: last.side, soldAt: last.soldAt || 0 }, out: out.map((x) => x.id), ids: keep.map((x) => x.id) };
  }
  // 同一机型同一周期的行情：成交、挂牌、求购三组分开，溢价和折扣率分开。
  // 只有总价、换算不出溢价的帖子价格不明，不进溢价条数，但单独保留总价统计供无溢价样本时作参考。
  const priced = (x) => x.premium != null || x.ratio != null;
  function group(all) {
    const rows = all.filter(priced), withPrice = all.filter((x) => x.price != null && x.price > 0);
    const g = { n: rows.length, onlyTotal: all.length - rows.length, priceN: withPrice.length };
    for (const k of ['deal', 'ask', 'bid']) {
      const list = rows.filter((x) => poolOf(x) === k), plist = withPrice.filter((x) => poolOf(x) === k);
      g[k] = { n: list.length, premium: stat(list, 'premium', rows), ratio: stat(list, 'ratio', rows), price: stat(plist, 'price', withPrice) };
    }
    return g;
  }

  // 存疑成交：标题证明不了自买自卖，只能找出可疑迹象，默认不计入行情，由使用者决定是否计入。
  const NEAR = 30 * DAY;
  function flag(rows) {
    // 同一标题反复发、同一人 30 天内反复挂同款，只算最近一次；有成交的优先留下。
    const once = new Map();
    for (const r of [...rows].sort((a, b) => !!b.sold - !!a.sold || (b.ts || 0) - (a.ts || 0) || Number(b.post) - Number(a.post))) {
      const same = r.title && `${r.id.split('#')[1]} ${r.title.toLowerCase().replace(/[^\p{L}\p{N}+.]/gu, '')}`, who = !r.sold && r.author && `${r.author} ${r.side}`, near = who && once.get(who);
      if ((same && once.has(same)) || (near && near.ts - r.ts <= 30 * DAY && near.post !== r.post)) { r.dup = '重复发帖'; continue; }
      if (same) once.set(same, r); if (who) once.set(who, r);
    }
    const by = new Map();
    for (const r of rows) if (r.author) { if (!by.has(r.author)) by.set(r.author, []); by.get(r.author).push(r); }
    for (const list of by.values()) {
      const deals = list.filter((r) => r.sold).sort((a, b) => (b.ts || 0) - (a.ts || 0));
      deals.forEach((r, i) => {
        const other = list.find((o) => o.side !== r.side && Math.abs((o.ts || 0) - (r.ts || 0)) <= NEAR);
        if (other) r.doubt = '同一人 30 天内又收又出这款';
        else if (i && deals[i - 1].ts - r.ts <= NEAR && deals[i - 1].post !== r.post) r.doubt = '同一人 30 天内多次成交这款，只计最近一次';
      });
    }
    return rows;
  }

  const yuan = (v) => { const n = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10; return `¥${n}`; };
  // 溢价只说到元：不到 1 元就是不加价，“+¥0.1”没有意义。
  const flat = (v) => Math.abs(v) < 1, whole = (v) => `¥${Math.round(Math.abs(v))}`;
  const plus = (v) => (flat(v) ? '不加价' : v < 0 ? `折价 -${whole(v)}` : `溢价 +${whole(v)}`);
  const brief = (key, v) => (key === 'premium' ? (flat(v) ? '不加价' : (v < 0 ? '-' : '+') + whole(v)) : key === 'ratio' ? (Math.abs(v - 1) < 0.005 ? '剩余价值' : v < 1 ? `剩余${Math.round(v * 100) / 10}折` : `剩余×${round(v)}`) : yuan(v));
  const ALL = -1, cycleName = (m) => (m === ALL ? '各周期合计' : CYCLE[m]) || (m ? `${m} 个月付` : '周期未注明');
  const NAME = { deal: '成交', ask: '挂牌', bid: '求购' };
  // 参考价：近期中位、上次成交、全部平均。近期不够 5 条时，中位用全部样本。
  const refOf = (pool, s, more) => ({ pool, key: s.key, median: (s.recent || s).median, n: (s.recent || s).n, days: s.recent ? s.recent.days : 0, total: s.n, mean: s.mean, last: s.last, lo: s.min, hi: s.max, ...more });
  // 价签里只写一个参考价：近期中位，不够三条的写明只有几笔。总价和溢价不是一回事，和本帖口径不同时把名字写全。
  const refOn = (m, basis = 'premium', short = false) => {
    const few = m.n < FEW, unit = m.key === 'price' ? '总价' : m.key === 'premium' && basis !== 'premium' && !flat(m.median) ? '溢价' : '';
    return [`${few ? `仅${m.n}${m.pool === 'deal' ? '笔' : '条'}` : m.days && !short ? `近${m.days}天` : ''}${NAME[m.pool]}${unit}${few || m.days || short ? '' : '中位'}`, midValue(m)];
  };
  // 列表价签第二行：同款成交的笔数、平均、中位、区间，和本帖差多少。只算成交，挂牌和求购另写。
  // 近 30 天不够 5 笔时，写明 30 天有几笔，数值按更长的时间算；不到 3 笔原样列出，不算平均；不到 5 笔不比较贵贱。
  function dealLine(s, { wide = false, basis = 'premium', own = null } = {}) {
    if (!s) return { n: 0, month: 0, head: '暂无同款成交', cells: [], note: '' };
    const f = (v) => brief(s.key, v), unit = s.key === 'price' ? '总价' : s.key === 'premium' && basis !== 'premium' ? '溢价' : '', w = s.recent || s, inMonth = w.days === MONTH || (!w.days && s.month === s.n), base = { n: w.n, month: s.month, total: s.n, days: inMonth ? MONTH : w.days || 0, key: s.key, wide };
    const head = `近${MONTH}天成交 ${s.month} 笔`, scope = inMonth ? '' : w.days ? `近${w.days}天 ${w.n} 笔` : `全部 ${w.n} 笔`, all = wide ? '各周期合计' : '';
    if (s.n < FEW) return { ...base, head, scope, cells: [[unit || (s.n > 1 ? '各为' : '价格'), s.min === s.max ? f(s.min) : `${f(s.min)} 和 ${f(s.max)}`]], note: ['样本不足', all].filter(Boolean).join('，') };
    const cells = [[`${unit}平均`, f(w.mean)], ['中位', f(w.median)], ...(f(w.min) !== f(w.max) ? [['区间', `${f(w.min)} ~ ${f(w.max)}`]] : [])];
    let gap = '';
    if (own != null && w.n >= MIN && !wide && s.key !== 'price') {
      const d = own - w.median, same = s.key === 'ratio' ? Math.abs(d) < 0.005 : flat(d), side = d < 0 ? '低' : '高', pct = s.key === 'premium' && w.median >= 10 && own >= 0 ? Math.round(Math.abs(d) / w.median * 100) : 0;
      gap = same ? '本帖与中位持平' : `本帖比中位${side} ${s.key === 'ratio' ? `${Math.round(Math.abs(d) * 100)}%` : whole(d)}${pct ? `（${pct}%）` : ''}`;
    }
    return { ...base, head, scope, cells, gap, note: [w.n < MIN && '样本少，不比较', all].filter(Boolean).join('，') };
  }
  // 挂牌和求购各写各的条数和中位，不和成交混算。
  const otherLine = (pool, s, basis) => { const w = s.recent || s, unit = s.key === 'price' ? '总价' : s.key === 'premium' && basis !== 'premium' ? '溢价' : ''; return { pool, n: w.n, head: `${w.days ? `近${w.days}天` : ''}${NAME[pool]} ${w.n} 条`, name: s.n < FEW ? unit : `${unit}中位`, show: s.n < FEW && s.min !== s.max ? `${brief(s.key, s.min)} 和 ${brief(s.key, s.max)}` : brief(s.key, w.median) }; };
  const DONE = { buy: '已收', rent: '已租' };
  // 成交时间是第一次看到“已出”的时间，所以只能说“几天内”。
  const took = ({ ts, soldAt, side }) => { const n = ts && soldAt - ts > 6e4 ? Math.ceil((soldAt - ts) / DAY) : 0; return n && n <= 14 ? `${n} 天内${side === 'buy' ? '收到' : side === 'rent' ? '租出' : '出掉'}` : ''; };
  // 平滑走势：局部加权直线回归，离得越近的成交权重越大。不到 5 笔或时间太集中就不画。
  function trend(points, steps = 48) {
    const p = points.filter((x) => x.t && Number.isFinite(x.v)), t0 = Math.min(...p.map((x) => x.t)), t1 = Math.max(...p.map((x) => x.t)), lo = Math.min(...p.map((x) => x.v)), hi = Math.max(...p.map((x) => x.v));
    if (p.length < MIN || t1 - t0 < 3 * DAY) return [];
    const width = Math.max((t1 - t0) * 0.2, 2 * DAY);
    return Array.from({ length: steps + 1 }, (_, k) => {
      const t = t0 + (t1 - t0) * k / steps; let a = 0, b = 0, c = 0, d = 0, e = 0;
      for (const x of p) { const u = (x.t - t) / width, w = Math.exp(-u * u / 2); a += w; b += w * u; c += w * u * u; d += w * x.v; e += w * u * x.v; }
      c += a * 0.25; // 收一收斜率，免得在没有成交的空档里拱出假的高低点
      return { t, v: Math.max(lo, Math.min(hi, (c * d - b * e) / (a * c - b * b))), a };
    }).filter((x) => x.a >= 1.5); // 附近只有一笔成交的地方不画
  }
  // 参考价怎么写：3 条以上写中位，一两条直接写“成交过/挂牌过/求购过”；总价回退始终标明“总价”。
  const midName = (m) => { const unit = m.key === 'price' ? '总价' : ''; return m.n < FEW ? `${NAME[m.pool]}过${unit}` : `${m.days ? `近 ${m.days} 天` : ''}${NAME[m.pool]}${unit}中位`; }, midValue = (m) => (m.n < FEW && m.lo !== m.hi ? `${brief(m.key, m.lo)} 和 ${brief(m.key, m.hi)}` : brief(m.key, m.median));

  // 金额按什么算：溢价和折价都是和剩余价值比，其余是总价。
  const word = (basis, v) => (basis === 'price' ? '总价' : basis !== 'premium' || flat(v) ? '' : v < 0 ? '折价' : '溢价');
  const NONE = '暂无可比较的历史样本。';
  const UNIT = { premium: '溢价', ratio: '' }; // 不下结论时，价签只说明后面那个数是什么

  // 一台的结论。rows 是同 cohort 的其他样本，不含本帖。
  // tone: good 好价 / fair 市场价 / high 偏贵 / buy 求购 / done 已成交 / plain 不下结论
  // 5 笔以上同周期成交才说贵贱。不够时只给参考价，找不到参考价就什么都不写，不拿“暂无样本”占位置。
  // wide 是这款所有周期的样本，同周期不够时用它，并注明是各周期合计。
  function judge(i, rows = [], min = MIN, wide = []) {
    const g = group(rows), wg = wide.length > rows.length ? group(wide) : null, own = (k) => (k === 'premium' ? i.premium : k === 'ratio' ? i.ratio : i.price);
    const metric = i.premium != null ? 'premium' : i.sure ? 'ratio' : null;
    const basis = i.premium != null ? 'premium' : i.price != null ? 'price' : metric || ''; // 能算出溢价就显示溢价，和中位数同一口径
    const out = (tone, label, reason) => ({ tone, label, reason, basis, show: basis ? (i.rough && basis === 'premium' ? '约' : '') + brief(basis, own(basis)) : '', mid: null, group: g, sure: false });
    const at = (k, m, from = g) => from && from[k][m];
    // 参考价：先看溢价/折扣（成交≥3 → 挂牌/求购≥3 → 成交1~2），没有再看同周期总价成交，再看零星挂牌/求购。
    // 总价含剩余价值，绝不跨不同付款周期混算，也绝不下贵贱结论。
    const rest = i.side === 'buy' ? ['bid', 'ask'] : ['ask', 'bid'];
    const priceWideRows = i.months ? wide.filter((x) => !x.months || x.months === i.months) : new Set(wide.map((x) => x.months).filter(Boolean)).size <= 1 ? wide : [];
    const pwg = priceWideRows.length > rows.length ? group(priceWideRows) : null;
    const pick = (key, steps) => { for (const [from, pools, need] of steps) { const pool = pools.find((k) => at(k, key, from)?.n >= need); if (pool) { const s = at(pool, key, from); return refOf(pool, s, { few: s.n < min, wide: from !== g }); } } return null; };
    const mainSteps = [[g, ['deal'], FEW], [wg, ['deal'], FEW], [g, rest, FEW], [wg, rest, FEW], [g, ['deal'], 1], [wg, ['deal'], 1]];
    const fewRest = [[g, rest, 1], [wg, rest, 1]];
    const priceDeals = [[g, ['deal'], FEW], [pwg, ['deal'], FEW], [g, ['deal'], 1], [pwg, ['deal'], 1]];
    const priceRest = [[g, rest, FEW], [pwg, rest, FEW], [g, rest, 1], [pwg, rest, 1]];
    const [k1, k2] = metric === 'ratio' ? ['ratio', 'premium'] : ['premium', 'ratio'];
    const mid = pick(k1, mainSteps) || pick(k2, mainSteps) || pick('price', priceDeals) || pick(k1, fewRest) || pick(k2, fewRest) || pick('price', priceRest);
    const midText = mid ? `${mid.wide ? '各周期合计，' : ''}${midName(mid)} ${midValue(mid)}（${mid.n} ${mid.pool === 'deal' ? '笔' : '条'}${mid.key === 'price' ? '，含剩余价值' : ''}）` : '';
    // 只有总价时，用成交中位倒推：这个价对应还剩多少天的机器。
    const convert = () => {
      if (metric || i.price == null || !mid || mid.pool !== 'deal' || mid.key !== 'premium' || mid.n < FEW || mid.wide || !i.monthly || !i.renewCny) return '';
      const rest = i.price - mid.median;
      return rest <= 0 ? '总价比常见的溢价还低，先问清剩余时间。' : rest > i.renewCny * 1.03 ? `按中位折算，刚续费的也只值约 ¥${Math.round(i.renewCny + mid.median)}。` : `按中位折算，¥${Math.round(i.price)} 对应还剩约 ${Math.max(1, Math.round(rest / i.monthly * 30.44))} 天的机器。`;
    };
    let v;
    if (i.side === 'buy' && i.scope !== 'one' && i.scope !== 'each') v = out('buy', '求购', i.scope === 'all' ? `${i.qty} 台的总价，不和单台比较。` : `写了 ${i.qty} 台，没说价格是单台还是总价，不比较。`);
    else if (i.scope === 'unknown') v = out('plain', '标价', `写了 ${i.qty} 台，没说价格是单台还是总价，不比较。`);
    else if (i.scope === 'all') v = out('plain', '总价', `${i.qty} 台的总价，不和单台比较。`);
    else if (i.mixed && i.side === 'sell') v = out('plain', i.price != null ? '总价' : UNIT[metric] || '总价', `这个价含约 ${yuan(i.credit)} 的账户余额，不和别的帖子比较。${midText ? `${midText}。` : ''}`);
    else if (i.side === 'buy') {
      v = out('buy', '求购', midText ? `${midText}。` : i.model && i.model.vague ? '标题没写清是哪一款，同一家各款差别大，不给参考价。在下面选一款就能看。' : NONE);
      if (mid && !mid.few && !mid.wide && mid.pool === 'deal' && metric === mid.key) { const a = at('deal', metric), s = a.recent || a, x = own(metric), slack = metric === 'ratio' ? 0.03 : Math.max(5, Math.abs(s.median) * 0.05), low = x < s.q1 - slack, top = x > s.q3 + slack; v.bid = low ? '出价偏低' : top ? '出价偏高' : '出价合理'; v.reason += low ? '出价低于多数成交。' : top ? '出价高于多数成交。' : '出价在成交区间内。'; }
      if (i.told) v.reason += '价格取自正文。';
      v.reason += convert();
    } else if (i.side === 'rent') v = out('plain', '出租', '出租帖，租金不和卖价比较。');
    else if (i.model && i.model.untiered) v = out('plain', metric ? UNIT[metric] : i.price != null ? '总价' : '未标价', '标题没写档位，各档价格差别大，不给参考价。在下面选一款就能看。');
    else if (i.side === 'other') v = out('plain', '询价', midText ? `${midText}。${mid.pool === 'deal' ? '' : '这是标价，不代表能成交。'}` : NONE);
    else if (!i.model || i.model.vague) v = out('plain', metric ? UNIT[metric] : i.price != null ? '总价' : '未标价', '标题没写清是哪一款，同一家各款差别大，不给参考价。在下面选一款就能看。');
    else {
      const s = metric && at('deal', metric), x = metric && own(metric), f = (n) => brief(metric, n);
      if (!metric && i.price == null) v = out('plain', '未标价', `标题没写价格。${midText ? `${midText}。` : NONE}`);
      else if (!metric) v = out('plain', '总价', `只写了总价，不知道剩余天数，没法和别人比。${midText ? `${midText}${mid.pool === 'deal' ? '' : '，不代表能成交'}。${convert()}` : NONE}`);
      else if (s && s.n >= min) {
        // 贵贱按近期行情说，“历史低价”要低过全部成交。
        const b = s.recent || s, range = b.min === b.max ? f(b.min) : `${f(b.min)} 至 ${f(b.max)}`, base = `${b.days ? `近 ${b.days} 天 ` : ''}${b.n} 笔成交`, gap = metric === 'ratio' ? 0.05 : Math.max(10, Math.abs(b.median) * 0.05), cheap = b.median - x >= (metric === 'ratio' ? 0.05 : Math.max(5, Math.abs(b.median) * 0.1));
        const roof = b.median + Math.max(10, Math.abs(b.median) * (metric === 'ratio' ? 0.15 : 0.3)), over = b.median > 0 ? `，比中位高 ${Math.round((x / b.median - 1) * 100)}%` : '';
        if (cheap && x < s.min) v = out('good', '历史低价', `低于全部 ${s.n} 笔成交的最低 ${f(s.min)}，${b.days ? `近 ${b.days} 天` : ''}中位 ${f(b.median)}。`);
        else if (cheap && x <= b.q1) v = out('good', '好价', `处在${b.days ? '' : ' '}${base}的低位，中位 ${f(b.median)}。`);
        else if (x <= b.max + gap && x <= roof) v = out('fair', '市场价', `${base}为 ${range}，中位 ${f(b.median)}。`);
        else v = out('high', '偏贵', `${x > b.max ? `高于${b.days ? '' : ' '}${base}的最高 ${f(b.max)}` : `${base}为 ${range}`}，中位 ${f(b.median)}${over}。`);
        v.sure = true;
      } else if (s && s.n >= FEW) v = out('plain', UNIT[metric], `同周期 ${s.n} 笔成交，中位 ${f(s.median)}，本帖${metric === 'premium' ? (flat(x - s.median) ? '持平' : `${x < s.median ? '低' : '高'} ${whole(x - s.median)}`) : Math.abs(x - s.median) < 0.005 ? '持平' : `${x < s.median ? '低' : '高'} ${Math.round(Math.abs(x - s.median) * 100)}%`}，仅供参考。`);
      else v = out('plain', UNIT[metric], midText ? `${midText}，${mid.pool === 'deal' ? '仅供参考' : '不代表能成交'}。` : NONE);
      if (i.rough) v.reason += '标题只有总价，月付机最多剩一个月，溢价按剩半个月估算。';
      if (i.est && metric) v.reason += '剩余价值按目录续费价估算。';
    }
    v.mid = mid;
    // 三组各自取数：溢价或折扣优先，都没有才用总价；同周期没有才用各周期合计。
    if (i.model && !i.model.vague && !i.model.untiered && !i.ambiguous && i.side !== 'rent' && i.state !== 'void') {
      const best = (pool) => { for (const key of [k1, k2, 'price']) { const far = key === 'price' ? pwg : wg; for (const need of [FEW, 1]) for (const from of [g, far]) { const s = at(pool, key, from); if (s?.n >= need) return { s, wide: from !== g }; } } return null; };
      const d = best('deal'), fair = !i.rough && !i.mixed && (i.scope === 'one' || i.scope === 'each' || !i.scope);
      v.deal = dealLine(d?.s, { wide: d?.wide, basis: basis || 'premium', own: d && fair ? own(d.s.key) : null });
      v.others = ['ask', 'bid'].map((k) => [k, best(k)]).filter(([, b]) => b).map(([k, b]) => otherLine(k, b.s, basis || 'premium'));
    }
    v.word = word(basis, basis && own(basis));
    if (v.label === '溢价' && v.word === '折价') v.label = '折价';
    if (i.state !== 'open') { v.verdict = v.sure ? v.label : ''; v.label = i.state === 'done' ? DONE[i.side] || '已出' : i.state === 'void' ? '已撤回' : '交易中'; v.tone = 'done'; }
    return v;
  }

  // ---------- 续费价 ----------
  // 没有成交可比时，续费价就是唯一的参照。只写这一款自己的：先用帖子写的，再用目录里这款的，没有就说未知。
  // 同一家不同机型差别很大，不拿别款的价格代替。
  const PER = { 1: '月', 3: '季', 6: '半年', 12: '年', 24: '两年', 36: '三年', 60: '五年' };
  function span(plans) {
    const by = new Map();
    for (const p of plans) { const k = `${p.cur} ${p.months}`; if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
    return [...by.values()].sort((a, b) => b.length - a.length || b[0].months - a[0].months).slice(0, 2).map((l) => { const v = l.map((p) => p.price), lo = Math.min(...v), hi = Math.max(...v); return `${[...new Set(v)].length > 2 ? `${SIGN[l[0].cur]}${lo}~${hi}` : [...new Set(v)].map((x) => SIGN[l[0].cur] + x).join(' 或 ')}/${PER[l[0].months] || `${l[0].months} 个月`}${l.some((p) => p.promo === '起') ? ' 起' : ''}`; }).join('，');
  }
  // from：post 帖子写的 / plan 目录里这款的 / name 标题里的价位，没写周期
  function renewal(i) {
    if (i.ambiguous || i.noPlan || (i.model?.untiered && !i.renew)) return null;
    const m = i.model, at = (list) => { const same = list.filter((p) => p.months === i.months); return same.length ? same : list; };
    if (i.renew) return { name: '续费', show: span([{ ...i.renew, price: i.renew.amount }]), from: 'post' };
    const fee = feeOf(i.text);
    if (fee && !(m?.plans || []).some((p) => p.price === fee.amount)) return { name: '续费', show: `${SIGN[fee.cur]}${fee.amount}，没写周期`, from: 'post' };
    if (m && m.plans && m.plans.length) {
      const plans = at(m.plans);
      const said = plans.filter((p) => new RegExp(`(?<![\\d.])${String(p.price).replace('.', '\\.')}(?![\\d.])`).test(i.text || ''));
      return { name: '续费', show: span(said.length ? said : plans), from: 'plan' };
    }
    if (m && m.tier) return { name: '续费', show: `${m.tier}${i.months ? `/${PER[i.months] || `${i.months} 个月`}` : '，没写周期'}`, from: 'name' };
    return null;
  }
  // 便宜在哪里。样本不够、不能说“好价”时，也把看得见的便宜写出来。
  function bargain(i, v) {
    if (i.side !== 'sell' || i.state !== 'open' || i.rough || i.mixed || v.sure) return '';
    // 只和同周期、三笔以上的成交比；一两笔不够说便宜。
    const m = v.mid && v.mid.key === 'premium' && v.mid.pool === 'deal' && v.mid.n >= FEW && !v.mid.wide ? v.mid : null, enough = m && Math.max(10, Math.abs(m.median) * 0.15);
    if (m && i.premium != null && m.median - i.premium >= enough) return `比成交中位低 ${whole(m.median - i.premium)}`;
    // 只写了总价，但连剩余价值算上都不到同款的成交溢价，剩余多少天都算便宜。
    if (m && i.premium == null && i.price != null && i.scope === 'one' && m.median - i.price >= enough) return '总价低于成交溢价';
    // 折价要差出 5 元和剩余价值的 5%；剩余价值是估的，要差出 10%。
    const share = i.est ? 0.1 : 0.05;
    return (i.premium != null ? -i.premium >= Math.max(5, (i.residual || 0) * share) : i.sure && i.ratio <= 1 - share) ? '低于剩余价值' : '';
  }

  // 候选款成交溢价的高低两头，给个大概范围；不是成交溢价的不混进来。
  const kinSpan = (list) => { const v = list.filter((k) => k.pool === 'deal' && k.at != null).map((k) => k.at); return v.length > 1 ? [plus(Math.min(...v)), plus(Math.max(...v))].filter((x, i, a) => a.indexOf(x) === i).map((x) => x.replace(/^(?:溢价|折价) /, '')).join(' 至 ') : ''; };

  // 整帖的展示：标签一行，面板每台一块。lookup(model, months) 给出同口径样本，months 为 null 时给出所有周期。
  // 后端和插件的离线模式都走这里，所以两边的结论一定相同。
  // near(brand)：这家有行情的机型（guide 的结果），给没写清哪款的帖子列候选。
  function view(p, lookup, { id = '', min = MIN, ts = 0, soldAt = 0, near: listOf = null } = {}) {
    if (p.kind === 'other' || (p.side === 'other' && !p.fixed && !p.ask) || !p.items.length) return { id, kind: p.kind, suspect: suspect(p), tag: null, cards: [] };
    const cards = p.items.map((i) => {
      const get = (months) => (i.model && !i.model.vague && !i.ambiguous ? lookup(i.model.id, months).filter((x) => x.post !== String(id)) : []), v = judge(i, get(i.months || 0), min, get(null));
      const cheap = p.kind === 'vps' ? bargain(i, v) : ''; if (cheap) { v.tone = 'good'; v.cheap = cheap; }
      const kin = p.kind === 'vps' && listOf && i.model && !v.mid && (i.side === 'sell' || i.side === 'buy') ? kinOf(i, listOf(i.model.brand)) : [];
      if (kin.length) v.reason = `${i.model.vague || i.model.untiered || /未写/.test(i.model.name) ? '标题没写清是哪一款，同一家各款差别大。' : '这一款还没有可比的帖子。'}下面${kin.length > 1 ? '几款' : '这款'}的行情只供对照，不当作本帖的参考价。${i.told ? '价格取自正文。' : ''}`;
      return { kin: kin.slice(0, 8).map(({ m, mid }) => ({ id: m.id, name: m.name, ref: refOn(mid, 'premium', true), pool: mid.pool, n: mid.n, at: mid.key === 'premium' ? mid.median : null })), kinN: kin.length, renewal: renewal(i), model: i.model && { id: i.model.id, name: i.model.name, brand: i.brand, config: i.model.config || '', route: i.model.route || '', status: i.model.status || '', note: i.model.note || '', auto: !!i.model.auto, vague: !!i.model.vague },
        months: i.months || 0, cycle: cycleName(i.months), side: i.side, state: i.state, qty: i.qty, scope: i.scope, text: i.text, price: i.price, premium: i.premium, residual: i.residual, ratio: i.ratio, days: i.days, expiry: i.expiry, renew: i.renew, est: i.est, rough: !!i.rough, n: v.group.n, priceN: v.group.priceN, ...v };
    });
    const n = cards.length, first = cards[0], buy = p.side === 'buy', mixed = new Set(cards.map((c) => c.model?.brand)).size > 1, short = ({ brand, name }) => { const head = `${BRAND[brand].name} `; return !mixed && name.startsWith(head) ? name.slice(head.length) : name; };
    if (p.ask && !cards.some((c) => c.mid || c.kinN)) return { id, kind: p.kind, suspect: false, tag: null, cards: [] }; // 问价的帖子，没有参考价就不打扰
    let tag;
    if (n === 1 && !p.unsplit) tag = { tone: first.tone, label: first.qty > 1 ? `${first.label} ${first.qty}台` : first.label, show: first.show, word: first.word, basis: first.basis, mid: first.side === 'rent' || first.state === 'void' || (first.state === 'done' && first.mid?.pool !== 'deal') ? null : first.mid, hint: first.reason, deal: first.deal, others: first.others };
    else {
      const b = p.bundle, count = p.unsplit ? '几台' : `${n}款`, show = b ? (b.price != null ? brief('price', b.price) : b.premium != null ? brief('premium', b.premium) : '') : '';
      tag = { tone: p.state === 'open' ? (buy ? 'buy' : 'plain') : 'done', label: p.ask ? '询价' : p.state === 'done' ? DONE[p.side] || '已出' : p.state === 'void' ? '已撤回' : p.side === 'rent' ? `出租 ${count}` : buy ? `收 ${count}${p.relation === 'or' ? '任选' : ''}` : p.relation === 'all' ? `${count}打包` : `${count}分开出`, show, word: !b || !show ? '' : word(b.price != null ? 'price' : 'premium', b.price ?? b.premium), basis: b && b.price == null ? 'premium' : 'price', mid: null, hint: '点开看每台的价格和行情。' };
      // 每款各写各的价和行情；整帖一个价的，只写有哪几款。
      const named = cards.filter((c) => c.model);
      tag.items = named.slice(0, 3).map((c) => ({ name: short(c.model), show: c.show && c.basis === 'price' ? `总价 ${c.show}` : c.show, ref: c.mid && c.state === 'open' && c.side !== 'rent' ? refOn(c.mid, c.basis, true).join(' ') : c.renewal ? `${c.renewal.name} ${c.renewal.show}` : '', deal: c.deal?.n ? c.deal : null })); if (n > 3) tag.more = n - 3;
    }
    // 已成交的帖子，写结论和出掉用时；不知道用时的写续费或总价。其余在面板里。
    if (n === 1 && first.state === 'done') { tag.say = first.verdict || ''; tag.facts = [took({ ts, soldAt, side: first.side })].filter(Boolean); }
    // 只说“折价出”没写折多少的，也标明是折价。
    else if (n === 1 && first.side === 'sell' && first.state === 'open' && first.premium == null && first.ratio == null && /(?<!骨)折价/.test(p.title)) tag.say = '折价出';
    else if (n === 1 && first.side === 'buy' && first.state !== 'void') tag.say = first.bid || '';
    if (n === 1 && first.cheap) tag.say = first.cheap;
    // 续费价：没有行情可比的一律写；有行情的，只在标题没写时补上。
    if (n === 1 && !p.unsplit && first.state !== 'void') {
      const w = first.renewal;
      if (w && !tag.facts?.length && (!tag.mid || w.from === 'plan' || (w.from === 'post' && !renewOf(clean(p.title))))) tag.renew = w;
      // 没有自己的行情：同家只有一款够三笔的直接写出来，多了只说有几款和大致区间，点开再挑。
      const solid = first.kin.filter((k) => k.n >= FEW);
      if ((first.state === 'open' || first.state === 'pending') && !tag.mid && solid.length) tag.kin = { why: '可参考', n: solid.length, span: kinSpan(solid), list: solid.length > 1 ? [] : solid.map((k) => ({ name: short({ brand: first.model.brand, name: k.name }), ref: k.ref, pool: k.pool })) };
    }
    if (n === 1 && first.state === 'done' && !tag.facts.length && !tag.renew && first.basis === 'premium' && first.price != null) tag.facts = [`总价 ${yuan(first.price)}`];
    if (p.kind === 'dedi') tag.dedi = true;
    // 没有价格也没有行情的：认出商家就写认成了什么；什么都没认出来就不占一行，页面上鼠标移过去才给入口。
    if (!tag.show && !tag.say && !tag.mid && !tag.kin && !tag.renew && !tag.facts?.length && !tag.items?.length) { const m = first.model; if (m) tag.name = m.vague ? BRAND[m.brand].name : m.name; else tag.bare = true; }
    return { id, kind: p.kind, side: p.side, ask: !!p.ask, state: p.state, relation: p.relation, shared: !!p.shared, unsplit: !!p.unsplit, bundle: p.bundle && { ...p.bundle, each: p.bundle.price != null && p.bundle.n > 1 && !p.shared ? round(p.bundle.price / p.bundle.n) : null }, tag, cards };
  }

  // 卖家改标题是判断成交的唯一依据，但常把价格和型号一起删掉（只剩“已出”），所以保留信息更全的那版标题。
  function richer(oldTitle, newTitle, ctx = {}) {
    const a = parse(oldTitle, null, null, ctx), b = parse(newTitle, null, null, ctx), usable = (p) => (p.kind === 'vps' || p.kind === 'dedi') && p.side !== 'other', priced = (p) => (p.items || []).filter((i) => i.price != null || i.premium != null || i.ratio != null).length;
    const quoted = (p) => priced(p) + (p.bundle ? 1 : 0);
    return usable(b) && ((b.state === 'open' && (quoted(b) > 0 || (usable(a) && a.side !== b.side))) || (priced(b) >= priced(a) && b.items.length >= a.items.length)) ? newTitle : oldTitle; // 还在卖且重新报了价，或从出改成收，以新标题为准
  }

  // 机型库的一行。后端和离线模式共用。不到 3 条不给中位；一两笔成交写在 few 里，原样显示。
  // all：每个周期都不够 3 条、合起来够时，才给各周期合计。
  function entry(m, cycles, rowsOf) {
    const line = (months, rows) => {
      const g = group(rows), key = usePrice(g) ? 'price' : 'premium';
      const mid = (k) => { const s = g[k][key]; if (!(s?.n >= FEW)) return false; const { lo, hi, pool, ...x } = refOf(k, s); return x; };
      const d = g.deal[key], active = key === 'price' ? rows.filter((x) => x.price != null && x.price > 0) : rows.filter(priced);
      const cnt = (k) => (key === 'price' ? active.filter((x) => poolOf(x) === k).length : g[k].n);
      return { months, cycle: cycleName(months), key, n: active.length, deal: mid('deal'), ask: mid('ask'), bid: mid('bid'), few: d?.n && d.n < FEW ? { n: d.n, lo: d.min, hi: d.max, key } : null, count: { deal: cnt('deal'), ask: cnt('ask'), bid: cnt('bid') }, last: active.reduce((a, r) => Math.max(a, r.ts || 0), 0) };
    }, any = (c) => !!(c.deal || c.ask || c.bid);
    const list = cycles.map((months) => line(months, rowsOf(months))).filter((c) => c.n).sort((a, b) => !!b.deal - !!a.deal || any(b) - any(a) || b.n - a.n), sum = (k) => list.reduce((a, c) => a + c.count[k], 0);
    const rawAll = list.length > 1 && !list.some(any) ? rowsOf(null) : null;
    const all = rawAll && !(usePrice(group(rawAll)) && new Set(rawAll.map((x) => x.months).filter(Boolean)).size > 1) ? line(ALL, rawAll) : null;
    return { id: m.id, name: m.name, brand: m.brand, merchant: BRAND[m.brand].name, config: m.config || '', stock: m.status || '', auto: !!m.auto, plans: (m.plans || []).map((p) => ({ ...p, cycle: cycleName(p.months) })), n: list.reduce((a, c) => a + c.n, 0), sold: sum('deal'), ready: list.some(any) || !!(all && any(all)), last: Math.max(0, ...list.map((c) => c.last)), cycles: list, all: all && any(all) ? all : null };
  }
  // 单个机型的全部样本，按周期分组；不止一个周期时，最后加一组合计。
  // 溢价样本不够时改按总价列，取舍和 judge 选参考价的顺序一致。只数真正计入的，重复、存疑和离群的不算。
  const usePrice = (g) => { const [deal, ask, bid] = ['deal', 'ask', 'bid'].map((k) => Math.max(g[k].premium?.n || 0, g[k].ratio?.n || 0)); return g.priceN > 0 && ((!deal && !ask && !bid) || (!deal && ask < FEW && bid < FEW && g.deal.price?.n >= 1)); };
  function cohorts(cycles, rowsOf, post = '') {
    return [...cycles, ...(cycles.length > 1 ? [ALL] : [])].map((months) => {
      const rows = rowsOf(months === ALL ? null : months).filter((x) => x.post !== post), g = group(rows), keys = usePrice(g) ? ['price'] : ['premium', 'ratio'];
      const out = new Set(['deal', 'ask', 'bid'].flatMap((k) => keys.flatMap((x) => g[k][x]?.out || [])));
      return { months, cycle: cycleName(months), group: g, samples: rows.sort((a, b) => (usePrice(g) ? (b.price > 0) - (a.price > 0) : priced(b) - priced(a)) || priced(b) - priced(a) || (b.price != null) - (a.price != null) || !!b.sold - !!a.sold || Number(b.post) - Number(a.post)).slice(0, 80).map(({ author, est, ...r }) => ({ ...r, est: !!est, outlier: out.has(r.id) })) };
    });
  }
  const SORT = { deal: (a, b) => b.sold - a.sold || b.n - a.n, n: (a, b) => b.n - a.n, last: (a, b) => b.last - a.last };
  // 查询机型库：brand 商家，q 搜索词，part=ready 只要有行情的，part=few 只要样本不足的。
  function browse(all, { q = '', brand = '', part = '', sort = 'n', from = 0, limit = 100 } = {}) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean), hit = words.length ? scan(words.join(' ')).brands : [], found = all.filter((m) => words.every((w) => `${m.name} ${m.merchant} ${m.config}`.toLowerCase().includes(w) || (hit.includes(m.brand) && scan(w).brands.length)));
    const mine = found.filter((m) => !brand || m.brand === brand), ready = mine.filter((m) => m.ready).length, brands = new Map();
    for (const m of found) { const b = brands.get(m.brand) || { id: m.brand, name: m.merchant, ready: 0, n: 0 }; b.n += m.n; b.ready += m.ready; brands.set(m.brand, b); }
    const rows = mine.filter((m) => !part || m.ready === (part === 'ready')).sort(SORT[sort] || SORT.n);
    return { total: mine.length, ready, few: mine.length - ready, brands: [...brands.values()].filter((b) => b.n).sort((a, b) => b.n - a.n), models: rows.slice(from, from + limit) };
  }
  // 商家汇总：买卖各多少帖，最常交易的几款现在什么价。
  function shops(all) {
    const by = new Map();
    for (const m of all) if (m.n) {
      if (!by.has(m.brand)) by.set(m.brand, { id: m.brand, name: m.merchant, models: 0, ready: 0, samples: 0, deal: 0, ask: 0, bid: 0, last: 0, top: [] });
      const s = by.get(m.brand); s.models += 1; s.ready += m.ready; s.samples += m.n; s.last = Math.max(s.last, m.last); for (const c of m.cycles) for (const k of ['deal', 'ask', 'bid']) s[k] += c.count[k];
      if (m.ready) { const c = m.all || m.cycles[0], pool = c.deal ? 'deal' : c.ask ? 'ask' : 'bid'; s.top.push({ id: m.id, name: m.name, cycle: c.cycle, pool, key: c.key || 'premium', median: c[pool].median, n: m.n }); }
    }
    for (const s of by.values()) s.top = s.top.sort((a, b) => b.n - a.n).slice(0, 3);
    return [...by.values()].sort((a, b) => b.samples - a.samples);
  }

  // 没认成 VPS 买卖帖，但标题里有商家、配置或线路，值得提示一下。
  const suspect = (p) => !/[?？吗]/.test(p.title) && ((p.kind === 'vps' && p.side === 'other') || (p.kind === 'other' && p.side !== 'other' && !OTHER.test(p.title) && (p.brands.length > 0 && !CREDIT.test(p.title) && !DOMAIN.test(p.title) || /\d\s*[ch]\s*\d+\s*g|\d+\s*(?:核|vcpu)|\bisp\b|住宅\s*ip|原生\s*ip/i.test(p.title))));
  const postId = (url) => (String(url || '').match(/\/post-(\d+)/) || [])[1] || null;
  // “同类都改”的建议词：商家加上标题里写明的地区、线路、档位。只有商家名太宽，不建议。
  const phraseFor = (p) => {
    const t = clean(p.title), at = p.brands[0], has = at ? [p.hits[0], ...TOKENS.filter(([, , only]) => !only || only === at).map(([, re]) => (t.match(re) || [])[0])] : [];
    const list = [...new Set(has.filter(Boolean).map((x) => x.toLowerCase().trim()))].filter((x, i, all) => !all.some((y, k) => k !== i && y.includes(x)));
    return list.length > 1 ? list.slice(0, 5).join(' ') : '';
  };

  return { DICT, MODELS, BRAND, TIERS, RATES, MIN, FEW, ALL, CYCLE, NAME, clean, scan, stateOf, stateNow, parse, parseBody, slim, samplesOf, cohort, group, flag, split, judge, view, midName, midValue, refOf, refOn, flat, took, trend, priced, usePrice, cohorts, entry, browse, shops, richer, suspect, ruleHits, postId, phraseFor, suggest, guide, kinOf, readOf, renewal, span, spell, match, known, keysOf: (t, brand) => { const c = prep(clean(t)); return `a:${brand}:${keysOf(c, brand, scan(c).products.filter((p) => p.brand === brand).map((p) => p.name), renewFor(c, brand)).join('|')}`; }, fromAutoId, cycleName, yuan, plus, brief };
});
