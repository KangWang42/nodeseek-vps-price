// 把 data/samples-all.json 的历史样本换成统一格式。机型名靠 models.tsv 的“种子名”对应。
import fs from 'node:fs';

const cycle = (s) => (/三年|\/3年/.test(s) ? 36 : /两年|\/2年/.test(s) ? 24 : /半年/.test(s) ? 6 : /季/.test(s) ? 3 : /月付|\/月|\d月付/.test(s) ? 1 : /年付|刀年|\/年|年$/.test(s) ? 12 : 0);

export function seeds(file, models) {
  if (!fs.existsSync(file)) return { rows: [], skipped: [] };
  const byName = new Map(models.flatMap((m) => (m.seeds || []).map((n) => [n, m.id]))), rows = [], skipped = [], seen = new Map();
  const num = (v) => (Number.isFinite(v) ? v : null), round = (v) => Math.round(v * 100) / 100;
  for (const x of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    const post = (String(x.url).match(/post-(\d+)/) || [])[1], note = x.note || '';
    let model = byName.get(x.model);
    // 同一个种子名下混了不同价位的，按备注分开。
    if (x.model === 'VMR L2') model = /26刀/.test(note) ? 'vmr-l2-26' : /45刀/.test(note) ? 'vmr-l2-45' : 'vmr-l2';
    // 只认备注明确写出的月款。总价、余额和过户费都不能用来推档。
    if (model === 'bestvm-us-pro') {
      const rate = note.match(/(?<![\d.])([57])元月款/);
      if (rate) model += `-${rate[1]}`;
    }
    if (model === 'lazycat-pavlov-nano') {
      const discount = note.match(/(?<![\d.])([135])折/);
      if (discount) model += `-${discount[1]}`;
    }
    if (x.model === 'DMIT LAX Pro.TINY 年付' && /88/.test(note)) model = 'dmit-lax-an4-pro-tiny';
    if (/MINIMO2/.test(note)) model = 'ppf-lift-minimo2';
    if (!post || !model) { skipped.push(`${x.model} ${x.url}`); continue; }
    const text = `${note} ${x.model}`, plans = models.find((m) => m.id === model).plans;
    const only = [...new Set(plans.map((p) => p.months))];
    let months = cycle(note.replace(/月循环/, '')) || cycle(x.model) || (only.length === 1 ? only[0] : 0);
    if (months === 1 && x.remainingDays > 100) months = 12; // 月价宣传、按年预付
    if (!months && x.remainingDays > 100 && only.includes(12)) months = 12;
    // “溢价”类的 price 就是溢价；总价要由溢价加剩余价值得出。
    const residual = num(x.residual), isPremium = x.priceType === '溢价';
    let price = isPremium ? null : num(x.price), premium = num(x.premium) ?? (isPremium ? num(x.price) : null);
    if (premium == null && price != null && residual != null) premium = round(price - residual);
    if (price == null && premium != null && residual != null) price = round(premium + residual);
    const buy = /求购|已收/.test(x.type), sold = /已出|已收|已秒出|已卖出|已出售/.test(x.type);
    const k = seen.get(post) || 0; seen.set(post, k + 1);
    rows.push({ id: `${post}#s${k}`, post, model, months, side: buy ? 'buy' : 'sell', sold, price, residual, premium, ratio: price != null && residual > 1 ? round(price / residual) : null, days: num(x.remainingDays), est: 0, author: '', ts: 0, soldAt: 0, title: '', note: `${x.model}：${note}`.slice(0, 120),
      ...(x.type === '组合已出' ? { off: 1, note: `组合价，不计入。${note}` } : {}),
      ...(/含\d+余额/.test(note) ? { off: 1, note: `含余额，不计入。${note}` } : {}) });
  }
  return { rows, skipped };
}

// data/samples.tsv：人工整理的零散样本，和上面重复的帖子不再加。
export function extra(rows, table, models) {
  const have = new Set(rows.map((r) => r.post)), num = (s) => (s === '' ? null : Number(s));
  return table.filter((r) => !have.has(r.帖子) && models.some((m) => m.id === r.机型)).map((r, k) => {
    const only = [...new Set(models.find((m) => m.id === r.机型).plans.map((p) => p.months))], price = num(r.总价), residual = num(r.剩余价值);
    return { id: `${r.帖子}#t${k}`, post: r.帖子, model: r.机型, months: cycle(r.备注) || (only.length === 1 ? only[0] : 0), side: r.买卖 === '求购' ? 'buy' : 'sell', sold: r.已出 === '是', price, residual, premium: num(r.溢价), ratio: price != null && residual > 1 ? Math.round(price / residual * 100) / 100 : null, days: null, est: 0, author: '', ts: 0, soldAt: 0, title: '', note: r.备注 };
  });
}

// 帖子编号随时间递增，用已知日期的帖子推算其余帖子的日期。范围外的不猜。
export function clock(pairs) {
  const list = pairs.filter(([, t]) => t > 0).sort((a, b) => a[0] - b[0]);
  return (id) => {
    const n = Number(id); if (!list.length || n < list[0][0] || n > list[list.length - 1][0]) return 0;
    let lo = 0, hi = list.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (list[m][0] <= n) lo = m; else hi = m; }
    const [a, b] = [list[lo], list[hi]]; return Math.round(a[1] + (n - a[0]) / (b[0] - a[0] || 1) * (b[1] - a[1]));
  };
}
