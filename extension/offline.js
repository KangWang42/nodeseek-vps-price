// 连不上服务器时的后备：用安装包里的行情和同一套规则在本机算，结果格式和接口一致。平时用不到，第一次用时才建索引。
(function (root) {
  'use strict';
  const C = root.NSP;
  let groups = null, months = null;
  function open() {
    groups = new Map(); months = new Map();
    for (const [id, model, cycle, buy, sold, price, residual, premium, ratio, days, day, title, note, off] of root.NSP_SNAPSHOT || []) {
      const k = C.cohort(model, cycle);
      if (!groups.has(k)) { groups.set(k, []); if (!months.has(model)) months.set(model, []); months.get(model).push(cycle); }
      groups.get(k).push({ id, post: id.split('#')[0], model, months: cycle, side: buy ? 'buy' : 'sell', sold: !!sold, price, residual, premium, ratio, days, ts: day * 864e5, soldAt: 0, title, note, ...(off ? { off: 1 } : {}) });
    }
    groups.forEach((list) => C.flag(list)); months.forEach((list) => list.sort((a, b) => a - b));
  }
  const models = () => { if (!groups) open(); return [...months.keys()]; }, cycles = (model) => { if (!groups) open(); return months.get(model) || []; };
  const rows = (model, cycle) => { if (!groups) open(); return cycle === null ? C.flag(cycles(model).flatMap((m) => rows(model, m)).map((x) => ({ ...x, doubt: undefined, dup: undefined }))) : groups.get(C.cohort(model, cycle)) || []; };
  const guides = new Map(), near = (brand) => { if (!guides.has(brand)) guides.set(brand, C.guide(models().filter((id) => C.known(id)?.brand === brand), rows)); return guides.get(brand); };
  root.NSPOffline = {
    tag(list) { return { posts: Object.fromEntries(list.map((x) => { const v = C.view(C.parse(x.t, x.body, x.fix), rows, { id: x.id, near }); for (const c of v.cards) if (c.model) c.cycles = cycles(c.model.id); return [x.id, v]; })), sellers: {} }; },
    detail(id, post = '') {
      const m = C.known(id); if (!m) return null;
      return { id, name: m.name, brand: m.brand, merchant: C.BRAND[m.brand].name, config: m.config || '', route: m.route || '', stock: m.status || '未知', note: m.note || '', auto: !!m.auto, plans: (m.plans || []).map((p) => ({ ...p, cycle: C.cycleName(p.months) })), score: null, votes: null,
        cohorts: C.cohorts(cycles(id), (cycle) => rows(id, cycle), post) };
    },
    models() {
      return [...new Set([...C.MODELS.map((m) => m.id), ...models()])].map((id) => { const m = C.known(id); return m && C.entry({ ...m, id }, cycles(id), (cycle) => rows(id, cycle)); }).filter(Boolean);
    },
  };
})(self);
