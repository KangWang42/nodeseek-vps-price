// 连不上服务器时的后备：用安装包里的行情和同一套规则在本机算，结果格式和接口一致。
(function (root) {
  'use strict';
  const C = root.NSP, groups = new Map();
  for (const [id, model, months, buy, sold, price, residual, premium, ratio, days, day, title, note, off] of root.NSP_SNAPSHOT || []) {
    const k = C.cohort(model, months); if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ id, post: id.split('#')[0], model, months, side: buy ? 'buy' : 'sell', sold: !!sold, price, residual, premium, ratio, days, ts: day * 864e5, soldAt: 0, title, note, ...(off ? { off: 1 } : {}) });
  }
  groups.forEach((rows) => C.flag(rows));
  const cycles = (model) => [...groups.keys()].filter((k) => k.slice(0, k.lastIndexOf('@')) === model).map((k) => Number(k.slice(k.lastIndexOf('@') + 1))).sort((a, b) => a - b);
  const rows = (model, months) => (months === null ? C.flag(cycles(model).flatMap((m) => rows(model, m)).map((x) => ({ ...x, doubt: undefined, dup: undefined }))) : groups.get(C.cohort(model, months)) || []);
  const guides = new Map(), near = (brand) => { if (!guides.has(brand)) guides.set(brand, C.guide([...groups.keys()].map((k) => k.slice(0, k.lastIndexOf('@'))).filter((id) => C.known(id)?.brand === brand), rows)); return guides.get(brand); };
  root.NSPOffline = {
    tag(list) { return { posts: Object.fromEntries(list.map((x) => { const v = C.view(C.parse(x.t, x.body, x.fix), rows, { id: x.id, near }); for (const c of v.cards) if (c.model) c.cycles = cycles(c.model.id); return [x.id, v]; })), sellers: {} }; },
    detail(id, post = '') {
      const m = C.known(id); if (!m) return null;
      return { id, name: m.name, brand: m.brand, merchant: C.BRAND[m.brand].name, config: m.config || '', route: m.route || '', stock: m.status || '未知', note: m.note || '', auto: !!m.auto, plans: (m.plans || []).map((p) => ({ ...p, cycle: C.cycleName(p.months) })), score: null, votes: null,
        cohorts: C.cohorts(cycles(id), (months) => rows(id, months), post) };
    },
    models() {
      return [...new Set([...C.MODELS.map((m) => m.id), ...[...groups.keys()].map((k) => k.slice(0, k.lastIndexOf('@')))])].map((id) => { const m = C.known(id); return m && C.entry({ ...m, id }, cycles(id), (months) => rows(id, months)); }).filter(Boolean);
    },
  };
})(self);
