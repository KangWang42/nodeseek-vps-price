// 机型库、商家榜、我的纠错、审核、设置。数据来自服务器，连不上时用安装包里的行情。
(async () => {
  'use strict';
  const C = NSP, S = NSPStore, OFF = NSPOffline, main = document.getElementById('main'), tip = document.querySelector('.toast');
  const statusPill = document.getElementById('status-pill'), themeBtn = document.getElementById('theme-btn');

  // ---------- 主题切换（自动 / 晨光 / 夜航） ----------
  const THEMES = [['', '主题：自动'], ['light', '主题：晨光'], ['dark', '主题：夜航']];
  // 从 NodeSeek 打开时，“自动”跟随站点的深浅色；从工具栏图标打开时跟随系统。
  const from = new URLSearchParams(location.hash.split('?')[1] || '').get('dark'); if (from) sessionStorage.setItem('nsp-site', from === '1' ? 'dark' : 'light');
  let theme = localStorage.getItem('nsp-theme') || '';
  function applyTheme(t) {
    theme = THEMES.some(([k]) => k === t) ? t : '';
    const now = theme || sessionStorage.getItem('nsp-site'); if (now) document.documentElement.dataset.theme = now; else delete document.documentElement.dataset.theme;
    localStorage.setItem('nsp-theme', theme);
    themeBtn.textContent = THEMES.find(([k]) => k === theme)[1];
  }
  themeBtn.addEventListener('click', () => { const i = THEMES.findIndex(([k]) => k === theme); applyTheme(THEMES[(i + 1) % THEMES.length][0]); });
  applyTheme(theme);

  // ---------- 解析深链（#lib?m=modelId / #lib?b=brand&q=xxx） ----------
  function parseHash() {
    const raw = location.hash.slice(1) || 'lib', [name, qs = ''] = raw.split('?'), p = new URLSearchParams(qs);
    return { tab: name || 'lib', m: p.get('m') || '', b: p.get('b') || '', q: p.get('q') || '' };
  }
  const init = parseHash();
  let data = await S.load(), tab = init.tab, find = init.q, brand = init.b, sort = 'deal', onlyDeal = false, autoOpen = init.m;
  if (autoOpen && !find) { const k = C.known(autoOpen); if (k) { brand = k.brand; find = k.name; } }
  let timer = 0, turn = 0, healthCache = null;
  const detailCache = new Map();

  const h = (tag, attrs = {}, ...kids) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v == null || v === false) continue; if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k in el && typeof v !== 'string') el[k] = v; else el.setAttribute(k, v === true ? '' : v); } el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false && x !== '')); return el; };
  const btn = (text, onclick, more = {}) => h('button', { type: 'button', onclick, ...more }, text);
  function say(text, undo) { clearTimeout(timer); tip.hidden = false; tip.replaceChildren(h('span', {}, text), ...(undo ? [btn('撤销', async () => { tip.hidden = true; await undo(); await reload(); })] : [])); timer = setTimeout(() => { tip.hidden = true; }, undo ? 9000 : 4500); }
  async function reload() { data = await S.load(); detailCache.clear(); healthCache = null; checkHealth(); await draw(); }
  async function change(patch, drop, text) { try { const undo = await S.change(patch, drop); await reload(); say(text, undo); } catch (e) { say(`没有保存成功：${e.message}`); } }
  const day = (ts) => (ts ? new Date(ts).toLocaleDateString('zh-CN') : '日期不详'), shortDay = (ts) => (ts ? new Date(ts).toLocaleDateString('zh-CN', { year: '2-digit', month: 'numeric', day: 'numeric' }) : '不详'), link = (id, text) => h('a', { href: `https://www.nodeseek.com/post-${id}-1`, target: '_blank', rel: 'noopener' }, text), nameOf = (id) => C.known(id)?.name || id;
  const status = (s) => (s.side === 'buy' ? (s.sold ? '已收' : '求购') : s.sold ? '已出' : '挂牌'), warn = (e) => h('p', { class: 'sheet mute', role: 'status' }, `${e}，下面是安装包里的数据。`);
  const POOL = ['deal', 'ask', 'bid'], prem = (v) => C.brief('premium', v), vspan = (s) => h('span', { class: 'v' }, s);
  const ago = (ts) => { if (!ts) return '不详'; const n = Math.floor((Date.now() - ts) / 864e5); return n < 1 ? '今天' : n < 31 ? `${n} 天前` : shortDay(ts); };
  const table = (cls, cols, body) => h('table', { class: cls }, h('thead', {}, h('tr', {}, cols.map(([name, c]) => h('th', { class: c, scope: 'col' }, name)))), body);
  const pick = (label, list, now, on) => h('div', { class: 'pick', role: 'group', 'aria-label': label }, list.map(([k, t]) => btn(t, () => on(k), { 'aria-pressed': String(k === now) })));
  const money = (p) => `${{ USD: '$', EUR: '€', CNY: '¥', GBP: '£' }[p.cur] || `${p.cur} `}${p.price}`;

  // 页头实时连接状态胶囊
  async function checkHealth() {
    const r = await S.call('/api/health'); healthCache = r;
    if (r.data) { statusPill.dataset.s = 'ok'; statusPill.replaceChildren(h('i', { class: 'dot' }), h('span', {}, `已连服务器 · ${r.data.posts} 帖 · ${r.data.sold} 成交`)); }
    else { statusPill.dataset.s = 'off'; statusPill.replaceChildren(h('i', { class: 'dot' }), h('span', {}, '离线快照')); }
  }
  checkHealth();

  // ---------- 共享走势图（机型库展开每个周期时使用） ----------
  const HIGH = 180, svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const nice = (lo, hi, least = 0) => { const raw = Math.max(least, (hi - lo) / 4 || 1), p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, least ? 3 : 2.5, 5, 10].find((k) => k * p >= raw) * p, list = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) list.push(Math.round(v * 1000) / 1000 || 0); return list; };
  function chart(rows, ref, onPick, key = 'premium') {
    const fmt = (v) => C.brief(key, v), all = rows.filter((s) => s[key] != null && !s.off && !s.dup && s.ts), kept = all.filter((s) => !s.outlier), core = kept.map((s) => s[key]);
    if (all.length < 2 || !core.length) return null;
    const lo = Math.min(...core), hi = Math.max(...core), pad = (hi - lo || Math.abs(hi) || 1) * 0.1;
    const y = (v) => Math.max(3, Math.min(97, (hi + pad - v) / (hi - lo + pad * 2) * 100)), t0 = Math.min(...all.map((s) => s.ts)), t1 = Math.max(...all.map((s) => s.ts)), px = (t) => (t1 === t0 ? 50 : 4 + (t - t0) / (t1 - t0) * 92), out = all.filter((s) => s.outlier).length;
    const at = (s) => [px(s.ts), s.outlier ? (s[key] > hi ? 3 : 97) : y(s[key])], say = (s) => `${status(s)} ${fmt(s[key])}${s.days != null ? ` · 剩${s.days}天` : ''} · ${shortDay(s.ts)}${s.outlier ? '（离群）' : ''}`;
    const curve = C.trend(kept.filter((s) => s.sold).map((s) => ({ t: s.ts, v: s[key] }))), days = t1 === t0 ? [t0] : [t0, (t0 + t1) / 2, t1];
    const keys = [ref && [`mid ${ref.pool}`, ref.pool !== 'deal' ? C.NAME[ref.pool] : ref.days ? '近期' : '中位', ref.median], ref && ref.pool === 'deal' && ['avg', '平均', ref.mean]].filter(Boolean).map(([cls, name, v]) => ({ cls, name, v, top: y(v) })).sort((p, q) => p.top - q.top);
    const gap = 17 / HIGH * 100; let low = 0; for (const k of keys) { k.at = Math.max(k.top, low); low = k.at + gap; } let max = 97; for (const k of [...keys].reverse()) { k.at = Math.min(k.at, max); max = k.at - gap; }
    const tipEl = h('p', { class: 'tip', hidden: true }), cross = h('i', { class: 'cross', hidden: true });
    const dots = all.map((s) => { const [l, t] = at(s), el = h('i', { class: `pt ${s.sold ? 'deal' : s.side === 'buy' ? 'bid' : 'ask'}${s.outlier ? (s[key] > hi ? ' up' : ' down') : ''}`, style: `left:${l}%;top:${t}%` }); return { s, l, t, el }; });
    const ticks = nice(lo, hi, key === 'premium' ? 1 : 0), hasZero = key === 'premium' && lo < 0 && hi > 0;
    const box = h('div', { class: 'chart', role: 'img', 'aria-label': `${shortDay(t0)} 至 ${shortDay(t1)} 的${key === 'price' ? '总价' : '溢价'}走势，共 ${all.length} 条。` },
      ticks.map((v) => [h('i', { class: `grid${hasZero && v === 0 ? ' zero' : ''}`, style: `top:${y(v)}%` }), h('b', { style: `top:${y(v)}%` }, fmt(v))]),
      keys.map((k) => [h('i', { class: `key ${k.cls}`, style: `top:${k.top}%` }), h('span', { class: `lab ${k.cls}`, style: `top:${k.at}%` }, k.name, h('strong', {}, fmt(k.v)))]),
      cross, dots.map((d) => d.el));
    if (curve.length) { const g = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }); g.append(svg('path', { d: curve.map((p, i) => `${i ? 'L' : 'M'}${px(p.t).toFixed(2)} ${y(p.v).toFixed(2)}`).join('') })); box.append(g); }
    box.append(tipEl);
    let active = null;
    const clear = () => { if (active) { active.el.classList.remove('active'); active = null; } tipEl.hidden = true; cross.hidden = true; box.classList.remove('on'); };
    box.addEventListener('pointermove', (e) => {
      const r = box.getBoundingClientRect(), best = dots.map((d) => ({ d, dist: Math.hypot(d.l / 100 * r.width - e.clientX + r.left, d.t / 100 * r.height - e.clientY + r.top) })).sort((p, q) => p.dist - q.dist)[0];
      if (!best || best.dist > 28) return clear();
      if (active && active !== best.d) active.el.classList.remove('active');
      active = best.d; active.el.classList.add('active'); box.classList.add('on');
      cross.hidden = false; cross.style.left = `${active.l}%`;
      tipEl.hidden = false; tipEl.textContent = say(active.s); tipEl.style.cssText = `${active.l > 50 ? `right:${100 - active.l}%` : `left:${active.l}%`};top:${active.t}%`; tipEl.classList.toggle('under', active.t < 25);
    });
    box.addEventListener('pointerleave', clear);
    box.addEventListener('click', () => { if (active && onPick) onPick(active.s); });
    const leg = (...kids) => h('span', { class: 'leg' }, ...kids);
    return [box, h('div', { class: 'axis' }, days.map((t) => h('span', {}, shortDay(t)))),
      h('p', { class: 'legend' },
        curve.length > 0 && leg(h('i', { class: 'wave' }), '成交走势'),
        leg(h('i', { class: 'pt deal' }), '成交'),
        all.some((s) => !s.sold && s.side !== 'buy') && leg(h('i', { class: 'pt ask' }), '挂牌'),
        all.some((s) => !s.sold && s.side === 'buy') && leg(h('i', { class: 'pt bid' }), '求购'),
        out > 0 && leg(h('i', { class: 'pt up' }), `离群 ${out} 个`))];
  }

  // ---------- 机型库：左边挑商家，右边一行一款，中位数按列对齐 ----------
  const PAGE = 60;
  async function library() {
    const side = h('aside', { class: 'side' }), body = h('div', { class: 'lib' }), state = h('div'); let all = null, wait = 0;
    const ask = async (more) => {
      const o = { q: find.trim(), brand, sort, limit: PAGE, ...more };
      if (!all) { const r = await S.call(`/api/models?${new URLSearchParams(o)}`); if (r.data?.brands) return r.data; state.replaceChildren(warn(r.error || '服务器还是旧版本')); all = OFF.models(); }
      return C.browse(all, o);
    };
    const mid = (c, k) => {
      const key = c.key || 'premium', fmt = (v) => C.brief(key, v), unit = key === 'price' ? '总价 ' : '';
      return h('td', { class: 'num', 'data-l': C.NAME[k] },
        c[k] ? [h('b', { class: k }, vspan(fmt(c[k].median))), h('small', {}, `${unit}${c[k].days ? `近${c[k].days}天 ` : ''}${c[k].n} ${k === 'deal' ? '笔' : '条'}`),
          k === 'deal' && c[k].mean != null && h('small', {}, ...[c[k].last && vspan(`上次 ${fmt(c[k].last.v)}`), vspan(`平均 ${fmt(c[k].mean)}`)].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])))]
          : k === 'deal' && c.few ? [h('b', { class: k }, c.few.lo === c.few.hi ? vspan(fmt(c.few.lo)) : [vspan(fmt(c.few.lo)), ' / ', vspan(fmt(c.few.hi))]), h('small', {}, `${unit}${c.few.n} 笔，原价`)] : '');
    };
    const group = (m) => {
      const usable = m.cycles.filter((c) => c.deal || c.ask || c.bid), cy = usable.length ? usable.slice(0, 3) : m.all ? [m.all] : m.cycles.length ? m.cycles.slice(0, 1) : [null], t = h('tbody', { 'data-mid': m.id }), span = String(cy.length), known = [...new Set(m.plans.map((p) => p.months))];
      const official = (c) => { const p = m.plans.filter((x) => c && x.months === c.months).sort((x, y) => x.price - y.price)[0]; return p ? money(p) : ''; };
      let open = null;
      const toggle = async () => { if (open) { open.remove(); open = null; } else { open = h('tr', { class: 'open' }, h('td', { colspan: '7' }, h('p', { class: 'mute' }, '正在读取……'))); t.append(open); await fill(open.firstChild, m.id); } name.setAttribute('aria-expanded', String(!!open)); };
      const name = btn(m.name, toggle, { class: 'name', 'aria-expanded': 'false' });
      const head = h('td', { class: 'who', rowspan: span }, name, h('small', {}, [m.config || (known.length ? '' : '配置未收录'), !m.all && m.cycles.length > cy.length && `另有 ${m.cycles.length - cy.length} 种周期，点开看`].filter(Boolean).join(' · ')));
      t.append(...cy.map((c, i) => h('tr', {}, i === 0 && head, h('td', { 'data-l': '付款周期' }, c ? c.cycle : ''), ...POOL.map((k) => (c ? mid(c, k) : h('td', { class: 'num' }))), h('td', { class: 'num', 'data-l': '官方价' }, official(c)), i === 0 && h('td', { class: 'num last', rowspan: span, 'data-l': '最近一帖' }, m.n ? [ago(m.last), h('small', {}, `共 ${m.n} 条`)] : ''))));
      if (autoOpen && m.id === autoOpen) { autoOpen = ''; queueMicrotask(() => { toggle(); t.scrollIntoView({ block: 'start', behavior: 'smooth' }); }); }
      return t;
    };
    const COLS = [['机型'], ['周期'], ['近期成交', 'num'], ['近期挂牌', 'num'], ['近期求购', 'num'], ['官方价', 'num'], ['最近一帖', 'num']];
    const list = (part, first, total) => {
      const shown = onlyDeal && part === 'ready' ? first.filter((m) => m.sold > 0) : first;
      const t = table('grid', COLS, shown.map(group)), box = h('div', {}, t); let got = first.length;
      const more = btn('', async () => { more.disabled = true; const r = await ask({ part, from: got }); const next = onlyDeal && part === 'ready' ? r.models.filter((m) => m.sold > 0) : r.models; t.append(...next.map(group)); got += r.models.length; more.disabled = false; label(); }, { class: 'more' }), label = () => { more.hidden = got >= total; more.textContent = `再看 ${Math.min(PAGE, total - got)} 款，还剩 ${total - got} 款`; };
      label(); box.append(more); return box;
    };
    const search = h('input', { type: 'search', placeholder: '搜机型、商家或俗称', value: find, 'aria-label': '搜索机型', oninput: (e) => { find = e.target.value; clearTimeout(wait); wait = setTimeout(show, 250); } });
    const dealBtn = btn('只看有成交', () => { onlyDeal = !onlyDeal; dealBtn.setAttribute('aria-pressed', String(onlyDeal)); show(); }, { class: 'chip', 'aria-pressed': String(onlyDeal) });
    const content = h('div');
    async function show() {
      const n = ++turn, r = await ask({ part: 'ready' }); if (n !== turn) return;
      const choose = (id) => { brand = id; show(); }, sum = r.brands.reduce((x, b) => x + b.n, 0), here = r.brands.find((b) => b.id === brand);
      const items = [{ id: '', name: '全部商家', n: sum }, ...r.brands]; if (brand && !here) items.splice(1, 0, { id: brand, name: C.BRAND[brand]?.name || brand, n: 0 });
      const y = side.querySelector('ul')?.scrollTop || 0;
      side.replaceChildren(h('h2', {}, '商家'), h('ul', {}, items.map((b) => h('li', {}, btn('', () => choose(b.id), { 'aria-pressed': String(b.id === brand) })))), h('select', { 'aria-label': '商家', onchange: (e) => choose(e.target.value) }, items.map((b) => h('option', { value: b.id, selected: b.id === brand }, `${b.name}（${b.n}）`))));
      side.querySelectorAll('li button').forEach((el, i) => el.append(h('span', {}, items[i].name), h('small', {}, String(items[i].n)))); side.querySelector('ul').scrollTop = y;
      const few = h('details', { class: 'few', ontoggle: async () => { if (few.open && few.children.length < 2) { const x = await ask({ part: 'few', sort: 'n' }); few.append(list('few', x.models, r.few)); } } }, h('summary', { class: 'plain' }, `另有 ${r.few} 款买卖帖不足 3 条，只收录了资料或零星价格`));
      const readyList = onlyDeal ? r.models.filter((m) => m.sold > 0) : r.models;
      content.replaceChildren(
        h('div', { class: 'top' }, h('h2', { class: 'grow' }, `${brand ? items.find((b) => b.id === brand).name : '全部商家'}：${r.ready} 款有行情`), pick('排序', [['deal', '成交多'], ['n', '样本多'], ['last', '最近有帖']], sort, (k) => { sort = k; show(); })),
        readyList.length ? list('ready', r.models, r.ready) : h('p', { class: 'empty' }, onlyDeal && r.ready ? '当前筛选下没有带成交记录的机型，可取消“只看有成交”。' : r.few ? '这里的机型样本都还不足 3 条，点下面可以逐款看。' : '没有找到。可以换个俗称或简称再搜。'),
        ...(r.few ? [few] : []));
      // 深链指定的机型如果落在 few 里，自动打开并展示它
      if (autoOpen && !r.models.some((m) => m.id === autoOpen) && r.few > 0) { few.open = true; }
    }
    body.append(
      h('div', { class: 'lib-bar' }, search, dealBtn, (brand || find) && btn('重置', () => { brand = ''; find = ''; onlyDeal = false; search.value = ''; dealBtn.setAttribute('aria-pressed', 'false'); show(); }, { class: 'bare' })),
      h('p', { class: 'lib-note' }, '数值为相对剩余价值的溢价/折价，', h('b', { class: 'deal' }, '成交'), '为真实价格，大字为近期中位数。点机型名看走势图与逐帖样本。'),
      content);
    show();
    return [state, h('section', { class: 'sheet split' }, side, body)];
  }

  // 展开一款：资料、每个周期的行情、内嵌走势图、逐帖样本
  async function fill(box, id) {
    let m = detailCache.get(id);
    if (!m) { const r = await S.call(`/api/models/${encodeURIComponent(id)}`); m = r.data || OFF.detail(id); if (r.data) detailCache.set(id, m); if (!m) { box.replaceChildren(h('p', { class: 'empty' }, r.error || '没有读到')); return; } }
    const spec = [['配置', m.config || '未收录'], ['线路', m.route], ['官方价', m.plans.map((p) => `${money(p)}/${p.cycle.replace('付', '')}${p.promo && p.promo !== '常规' ? ` ${p.promo}` : ''}`).join('，') || '未收录'], ['库存', m.stock === '未知' ? '' : m.stock], ['性价比', m.score != null ? `${m.score} 分，满分 100，按官方价和配置排位` : ''], ['口碑', m.votes && (m.votes[0] || m.votes[1]) ? `好价 ${m.votes[0]} 票，避雷 ${m.votes[1]} 票` : ''], ['说明', m.note]].filter(([, v]) => v);
    const cohort = (c) => {
      const key = C.usePrice(c.group) ? 'price' : 'premium', fmt = (v) => C.brief(key, v);
      const whyOf = (s) => (s.off ? s.note || '组合价' : s.outlier ? '价格离群' : s.doubt || s.dup || (key === 'price' ? (!(s.price > 0) ? '没写总价' : '') : (s.premium == null && s.ratio == null ? (s.price == null ? '没写价格' : '只有总价，不知剩余天数') : '')));
      const rowOf = (s, odd) => h('tr', { 'data-sid': s.id }, h('td', {}, h('span', { class: `state ${s.sold ? 'deal' : s.side === 'buy' ? 'bid' : 'ask'}` }, status(s))), h('td', { class: 'num' }, s.premium != null ? h('b', {}, vspan(prem(s.premium))) : ''), h('td', { class: 'num' }, s.price != null ? C.yuan(s.price) : ''), h('td', { class: 'num' }, s.days != null ? `${s.days} 天` : ''), h('td', { class: 'num' }, s.ts ? day(s.ts) : '不详'), h('td', { class: 't' }, link(s.post, (s.title || s.note || '').replace(/[：:\s]+$/, '') || `帖子 ${s.post}`), odd && h('small', {}, whyOf(s))));
      const good = c.samples.filter((s) => !whyOf(s)), odd = c.samples.filter(whyOf);
      const sec = h('section', { class: 'cycle' });
      const stat = (k) => { const p = c.group[k][key], n = p?.n || 0, r = n && C.refOf(k, p); return n > 0 && h('div', { class: `stat ${k}` }, h('span', {}, n >= C.FEW ? C.midName(r) : `${C.NAME[k]}${key === 'price' ? '总价' : ''}`), h('b', {}, vspan(C.midValue(r))), k === 'deal' && n >= C.FEW && [p.last && h('small', {}, '上次 ', vspan(fmt(p.last.v)), `（${day(p.last.ts)}）`), h('small', {}, '全部平均 ', vspan(fmt(p.mean)))], h('small', {}, n >= C.FEW ? [ `${n} ${k === 'deal' ? '笔' : '条'}，`, vspan(fmt(p.min)), ' 至 ', vspan(fmt(p.max)) ] : `${n} ${k === 'deal' ? '笔' : '条'}，不算中位`)); };
      const buildRows = (list, oddFlag) => {
        const t = h('tbody', {}, list.slice(0, 8).map((s) => rowOf(s, oddFlag)));
        let expanded = list.length <= 8;
        const expandAll = () => { if (expanded) return; t.append(...list.slice(8).map((s) => rowOf(s, oddFlag))); more && more.remove(); expanded = true; };
        const more = list.length > 8 ? btn(`再看 ${list.length - 8} 条`, expandAll, { class: 'more' }) : null;
        return { els: [table('posts', [['状态'], ['溢价', 'num'], ['总价', 'num'], ['剩余', 'num'], ['日期', 'num'], ['帖子']], t), more], expandAll };
      };
      const goodPart = good.length > 0 ? buildRows(good, false) : null;
      const oddPart = odd.length > 0 ? buildRows(odd, true) : null;
      const oddDet = oddPart && h('details', {}, h('summary', { class: 'plain' }, `没有计入行情的 ${odd.length} 条`), ...oddPart.els);
      const pool = ['deal', 'ask', 'bid'].find((p) => c.group[p][key]?.n >= C.FEW);
      const onPick = (s) => {
        sec.querySelectorAll('tr.hit').forEach((tr) => tr.classList.remove('hit'));
        if (whyOf(s)) { if (oddDet) oddDet.open = true; oddPart?.expandAll(); } else goodPart?.expandAll();
        const tr = sec.querySelector(`tr[data-sid="${CSS.escape(s.id)}"]`);
        if (tr) { tr.classList.add('hit'); tr.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      };
      const ch = chart(c.samples.filter((s) => !s.doubt), pool && C.refOf(pool, c.group[pool][key]), onPick, key);
      sec.append(h('h3', {}, `${c.cycle}${key === 'price' ? '（按总价汇总，含剩余价值）' : ''}`), h('div', { class: 'stats' }, POOL.map(stat)), ...(ch || []), ...(goodPart ? goodPart.els : []), ...(oddDet ? [oddDet] : []));
      return sec;
    };
    box.replaceChildren(h('dl', { class: 'spec' }, spec.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))), ...(m.cohorts.length ? m.cohorts.filter((c) => c.months !== C.ALL || !m.cohorts.some((x) => x.months !== C.ALL && POOL.some((k) => x.group[k].premium?.n >= C.FEW))).sort((a, b) => POOL.map((k) => (b.group[k].premium?.n >= C.FEW) - (a.group[k].premium?.n >= C.FEW)).find(Boolean) || b.group.n - a.group.n).map(cohort) : [h('p', { class: 'mute' }, '还没有这款的买卖帖。')]));
  }

  // ---------- 商家榜 ----------
  let rank = 'deal', shopFind = '';
  async function merchants() {
    const r = await S.call('/api/merchants'), list = r.data?.merchants?.[0]?.top ? r.data.merchants : C.shops(OFF.models()).map((x) => ({ ...x, votes: [0, 0] })), voted = list.some((m) => m.votes[0] || m.votes[1]), net = (m) => m.votes[0] - m.votes[1];
    const SORTS = { deal: (a, b) => b.deal - a.deal || b.samples - a.samples, samples: (a, b) => b.samples - a.samples, vote: (a, b) => net(b) - net(a) || b.samples - a.samples };
    const top = Math.max(1, ...list.map((m) => m.samples));
    const to = (b, q, mid) => () => { brand = b; find = q || ''; autoOpen = mid || ''; go('lib'); };
    const line = (m, i) => h('tr', {}, h('td', { class: 'rank' }, String(i + 1)), h('td', { class: 'who' }, btn(m.name, to(m.id), { class: 'name' }), h('small', {}, `${m.models} 款，${m.ready} 款有行情`)),
      h('td', { class: 'mix', 'data-l': '买卖帖' }, h('span', { class: 'bar', 'aria-hidden': 'true', style: `width:${Math.max(3, m.samples / top * 100)}%` }, POOL.filter((k) => m[k]).map((k) => h('i', { class: k, style: `flex-grow:${m[k]}` }))), h('small', {}, POOL.map((k) => h('span', { class: k }, `${C.NAME[k]} ${m[k]}`)))),
      h('td', { class: 'tops', 'data-l': '常见机型' }, m.top.length ? m.top.map((x) => btn('', to(m.id, x.name, x.id), { class: 'pickup' })) : h('small', { class: 'none' }, '样本还不够算中位')),
      voted && h('td', { class: 'num', 'data-l': '口碑' }, m.votes[0] || m.votes[1] ? [h('b', {}, `好价 ${m.votes[0]}`), h('small', {}, `避雷 ${m.votes[1]}`)] : h('small', { class: 'none' }, '无')));
    const make = (m, i) => { const el = line(m, i); el.querySelectorAll('.pickup').forEach((b, k) => { const x = m.top[k]; b.append(h('span', {}, x.name), h('small', { class: x.pool }, `${C.NAME[x.pool]}${x.key === 'price' ? '总价' : ''} `, vspan(C.brief(x.key || 'premium', x.median)))); }); return el; };
    const box = h('div'), headTitle = h('h2', { class: 'grow' }, `${list.length} 家商家`);
    const renderList = () => {
      const q = shopFind.trim().toLowerCase(), hit = q ? C.scan(q).brands : [];
      const filtered = q ? list.filter((m) => m.name.toLowerCase().includes(q) || m.id.includes(q) || hit.includes(m.id) || m.top.some((x) => x.name.toLowerCase().includes(q))) : list;
      const sorted = [...filtered].sort(SORTS[rank]);
      headTitle.textContent = q ? `${sorted.length} / ${list.length} 家商家` : `${list.length} 家商家`;
      if (!sorted.length) { box.replaceChildren(h('p', { class: 'empty' }, '没有找到对应商家，可换个俗称再搜。')); return; }
      const body = h('tbody', {}, sorted.slice(0, 40).map(make)), more = sorted.length > 40 && btn(`再看其余 ${sorted.length - 40} 家`, () => { body.append(...sorted.slice(40).map((m, i) => make(m, i + 40))); more.remove(); }, { class: 'more' });
      box.replaceChildren(table('shops', [['名次', 'rank'], ['商家'], ['买卖帖'], ['常见机型和溢价中位'], ...(voted ? [['口碑', 'num']] : [])], body), ...(more ? [more] : []));
    };
    const search = h('input', { type: 'search', placeholder: '搜商家名、俗称或热门机型', value: shopFind, 'aria-label': '搜索商家', oninput: (e) => { shopFind = e.target.value; renderList(); } });
    renderList();
    return [r.data ? '' : warn(r.error), h('section', { class: 'sheet' },
      h('div', { class: 'top' }, headTitle, search, pick('排序', [['deal', '成交最多'], ['samples', '发帖最多'], ...(voted ? [['vote', '口碑最好']] : [])], rank, (k) => { rank = k; draw(); })),
      h('p', { class: 'mute' }, `色条长短是二手买卖帖的多少，不代表商家好坏。点常见机型直接展开走势。${voted ? '' : '还没有人投过口碑票，在帖子的价签面板里可以投好价或避雷。'}`), box)].filter(Boolean);
  }

  // ---------- 我的纠错 ----------
  function fixes() {
    const money = (m, none) => (m ? `${m.amount} ${m.cur}` : none), text = (f) => [f.kind && (f.kind === 'vps' ? '是 VPS' : '不是 VPS'), f.side && (f.side === 'buy' ? '求购' : '出售'), f.model && nameOf(f.model), f.total !== undefined && `总价 ${money(f.total, '没写')}`, f.premium !== undefined && (f.premium == null ? '没有溢价' : C.plus(f.premium)), f.renew !== undefined && `续费 ${money(f.renew, '没写')}`, f.expiry && `到期 ${f.expiry}`, f.state && { open: '在售', pending: '交易中', done: '已成交' }[f.state], ...Object.entries(f.items || {}).map(([k, x]) => `第 ${Number(k) + 1} 台 ${text(x)}`)].filter(Boolean).join('，');
    const block = (title, rows, empty, ...top) => h('section', { class: 'sheet' }, h('div', { class: 'top' }, h('h2', {}, title), ...top), rows.length ? h('ul', {}, rows) : h('div', { class: 'empty' }, empty)), del = (key, done) => btn('删除', () => change({}, [key], done), { class: 'bare' });
    const word = h('input', { placeholder: '例如 潘子', 'aria-label': '俗称', maxlength: '30' }), brandEl = h('select', { 'aria-label': '对应商家' }, Object.values(C.BRAND).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map((b) => h('option', { value: b.id }, b.name)));
    const add = async (e) => { e.preventDefault(); const w = word.value.trim(); if (w.length < 2) { say('俗称至少写两个字符'); return; } const value = { word: w, brand: brandEl.value }; if (data.settings.share) await S.call('/api/correct', { kind: 'word', value, voter: await S.who(data) }); change({ [`w:${w.toLowerCase()}`]: value }, [], `“${w}”以后认作 ${C.BRAND[value.brand].name}`); };
    return [block('同类标题规则', data.ctx.rules.map((r) => h('li', { class: 'row' }, h('span', { class: 't' }, `标题含“${r.phrase}”`), h('span', {}, r.kind === 'other' ? '不算 VPS' : `归到 ${nameOf(r.model)}`), del(`r:${r.id}`, '规则已删除'))), '改识别结果时勾选“以后同类标题……”，规则会出现在这里。'),
      block('单帖纠正', Object.entries(data.fixes).map(([id, f]) => h('li', { class: 'row' }, h('span', { class: 't' }, link(id, f.title || `帖子 ${id}`)), h('span', { class: 'mute' }, text(f)), del(`f:${id}`, '已恢复自动识别'))), '还没有纠正过帖子。'),
      block('我加的俗称', Object.entries(data.words).map(([k, w]) => h('li', { class: 'row' }, h('span', { class: 't' }, w.word), h('span', {}, C.BRAND[w.brand]?.name || w.brand), del(`w:${k}`, '已删除'))), '标题里的外号没认出来时，在上面加一个。', h('form', { class: 'tools', onsubmit: add }, word, brandEl, h('button', { type: 'submit', class: 'main' }, '添加'))),
      h('details', { class: 'sheet' }, h('summary', { class: 'plain' }, `内置俗称：${Object.keys(C.BRAND).length} 家`), h('ul', { class: 'dict' }, Object.values(C.BRAND).map((b) => h('li', {}, b.name, ' ', h('span', {}, b.words.join('、'))))))];
  }

  // ---------- 审核（填了维护口令才有） ----------
  async function queue() {
    const r = await S.call('/api/admin/queue'); if (r.error) return h('section', { class: 'sheet' }, h('p', { class: 'empty' }, r.error));
    const NAME = { fix: '单帖', rule: '规则', alias: '合并机型', word: '俗称', model: '新机型' }, show = (x) => { const v = x.value; return x.kind === 'word' ? `“${v.word}”是 ${C.BRAND[v.brand]?.name}` : x.kind === 'alias' ? `${nameOf(v.from)} 归到 ${nameOf(v.to)}` : x.kind === 'model' ? v.name : `${v.phrase ? `标题含“${v.phrase}”，` : ''}${v.kind === 'other' ? '不是 VPS' : ''}${v.model ? nameOf(v.model) : ''}${v.total ? ` 总价 ${v.total.amount} ${v.total.cur}` : ''}${v.premium != null ? ` ${C.plus(v.premium)}` : ''}${v.items ? Object.entries(v.items).map(([k, i]) => ` 第 ${Number(k) + 1} 台 ${i.model ? nameOf(i.model) : ''}${i.premium != null ? C.plus(i.premium) : ''}${i.total ? `总价 ${i.total.amount}` : ''}`).join('') : ''}` || '其他字段'; };
    const act = (id, accept) => async () => { const a = await S.call('/api/admin/decide', { id, accept }); say(a.error || (accept ? '已通过，对所有人生效' : '已驳回')); detailCache.clear(); draw(); }, q = r.data;
    return [h('section', { class: 'sheet' }, h('h2', {}, `待审核 ${q.corrections.length} 条`), q.corrections.length ? h('ul', {}, q.corrections.map((x) => h('li', { class: 'row' }, h('span', {}, NAME[x.kind]), h('span', { class: 't' }, x.post ? link(x.post, x.title || `帖子 ${x.post}`) : '', h('div', {}, show(x))), btn('通过', act(x.id, true), { class: 'main' }), btn('驳回', act(x.id, false))))) : h('p', { class: 'empty' }, '没有待审核的纠错。')),
      h('section', { class: 'sheet' }, h('h2', {}, '可能是新商家'), h('p', { class: 'mute' }, `从标题里自动攒出来的，确认后加进 data/brands.tsv。另有 ${q.models} 个自动建档的机型还没有官方资料。`), h('ul', {}, q.merchants.map((m) => h('li', { class: 'row' }, h('b', {}, m.name), h('span', {}, `${m.seen} 次`), h('span', { class: 't mute' }, m.example)))))];
  }

  // ---------- 设置 ----------
  async function settings() {
    const mf = chrome.runtime.getManifest(), s = data.settings, save = (more, text) => change({ settings: { ...s, ...more } }, [], text), check = (key, text) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s[key], onchange: (e) => save({ [key]: e.target.checked }, '已保存') }), text);
    const r = healthCache || await S.call('/api/health'), d = r.data, file = h('input', { type: 'file', accept: '.json', hidden: true, onchange: () => restore(file.files[0]) });
    const api = h('input', { value: s.api, placeholder: S.API, 'aria-label': '服务器地址', type: 'url' }), token = h('input', { type: 'password', value: s.token, 'aria-label': '维护口令', autocomplete: 'off' });
    const scan = (await S.get('scan')).scan || {}, put = async (patch) => { await S.set({ scan: { ...(await S.get('scan')).scan, ...patch } }); draw(); }, done = Math.max(0, (scan.next || 1) - 1), half = !scan.on && done > 0;
    const begin = (to) => () => put({ on: true, next: 1, to, seen: 0, changed: 0, msg: '', at: Date.now() }), idle = scan.on && Date.now() - (scan.at || 0) > 9e4;
    const crawl = !!s.token && h('section', { class: 'sheet form' }, h('h2', {}, '慢速翻页，补成交价'),
      h('p', {}, '用你已登录的 NodeSeek 标签页，从最新一页往前翻交易列表，找出后来改成“已出”的帖子。每页隔 12 到 22 秒，100 页大约半小时，期间请留一个 NodeSeek 标签页开着。遇到验证就停，不会硬闯。'),
      (scan.on || half || scan.msg) && h('p', { role: 'status' }, scan.on ? `正在翻第 ${Math.min(scan.next, scan.to)} 页，共 ${scan.to} 页。已看 ${scan.seen || 0} 帖，更新 ${scan.changed || 0} 帖。${idle ? '超过 90 秒没有动静，请确认有一个 NodeSeek 标签页开着。' : ''}` : `${scan.msg || '已暂停'}。停在第 ${scan.next || 1} 页，已看 ${scan.seen || 0} 帖，更新 ${scan.changed || 0} 帖。`),
      !scan.on && !half && scan.last && h('p', {}, `上次翻完：${new Date(scan.last).toLocaleString('zh-CN')}，看了 ${scan.seen || 0} 帖，更新 ${scan.changed || 0} 帖。`),
      h('div', { class: 'acts' }, scan.on ? btn('暂停', () => put({ on: false })) : [half && btn('接着翻', () => put({ on: true, msg: '', at: Date.now() }), { class: 'main' }), btn(half ? `从头翻 ${NSPScan.LAST} 页` : `翻 ${NSPScan.LAST} 页`, begin(NSPScan.LAST), { class: half ? null : 'main' }), btn('只翻最新 10 页', begin(10))]),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!scan.daily, onchange: (e) => put({ daily: e.target.checked }) }), '以后每天打开 NodeSeek 时，自动翻最新 10 页'));
    return [crawl, h('section', { class: 'sheet form' }, h('h2', {}, '显示'), check('tags', '在 NodeSeek 显示价签'), check('onlyGood', '列表里只标好价'), check('hint', '没认出来的帖子，鼠标移上去时提示“是 VPS？”')),
      h('section', { class: 'sheet form' }, h('h2', {}, '数据'), h('p', {}, d ? `服务器正常：${d.posts} 帖，${d.samples} 条样本，其中成交 ${d.sold} 笔，${d.models} 个机型。${d.rss ? (d.rss.error ? `RSS 最近一次失败：${d.rss.error}` : `最近读取新帖：${new Date(d.rss.ok).toLocaleTimeString('zh-CN')}`) : ''}` : `${r.error}，暂用安装包里的行情。`),
        h('p', { class: 'mute' }, '价签由服务器计算，所以会把当前页交易帖的编号、标题、发帖人和正文里的价格、到期日发给它。标题没写清是哪家、或一帖里有好几台时，再带上正文里写了商家的那几行，去掉联系方式，只算这一次，不保存。不发送账号、Cookie 和其他浏览内容。'), check('share', '共享我看到的标题、正文价格和到期日，帮大家补上价格和成交状态，并把纠错交给维护者')),
      h('section', { class: 'sheet form' }, h('h2', {}, '自建服务器'), h('label', {}, '服务器地址', api), h('label', {}, '维护口令', token), h('p', { class: 'mute' }, '一般不用填。自己部署后端时填地址；维护者填口令后会出现“审核”页和“慢速翻页”，自己看到的标题变化也立即生效。'), h('div', { class: 'acts' }, btn('保存', () => { const v = api.value.trim().replace(/\/+$/, ''); if (v && !/^https:\/\/[^/]+$|^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(v)) { say('地址要以 https:// 开头，只写到域名'); return; } save({ api: v, token: token.value.trim() }, '已保存'); }, { class: 'main' }))),
      h('section', { class: 'sheet form' }, h('h2', {}, '备份与版本'),
        h('p', {}, `当前版本：v${mf.version}。${mf.userscript ? '新版本由油猴管理器自动更新，也可以在它的面板里手动检查。' : '本地解压安装的扩展在目录更新后会自动静默重载；也可点下方按钮立即重载。'}`),
        h('div', { class: 'acts' }, btn('导出', backup), btn('导入', () => file.click()), !mf.userscript && btn('立即重载插件', () => chrome.runtime.sendMessage({ reload: true }).catch(() => {})), file),
        h('p', { class: 'mute' }, '导出文件包含纠错、规则、俗称、投票记录和显示设置，不含维护口令。'))].filter(Boolean);
  }
  const KEEP = /^[frwavs]:/;
  async function backup() {
    const all = await S.get(null), keep = Object.fromEntries(Object.entries(all).filter(([k]) => KEEP.test(k))); if (all.settings) keep.settings = { ...all.settings, token: '' };
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify({ app: 'ns-price', version: 2, data: keep }, null, 1)], { type: 'application/json' })), download: `ns-price-backup-${new Date().toISOString().slice(0, 10)}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function restore(f) {
    if (!f) return;
    try {
      const j = JSON.parse(await f.text()); if (j.app !== 'ns-price' || !j.data) throw new Error('不是本插件导出的文件');
      const ok = Object.fromEntries(Object.entries(j.data).filter(([k, v]) => v && typeof v === 'object' && KEEP.test(k))), s = j.data.settings || {};
      ok.settings = { ...data.settings, ...Object.fromEntries(['tags', 'onlyGood', 'hint', 'share'].filter((k) => typeof s[k] === 'boolean').map((k) => [k, s[k]])) }; // 不从文件里接受服务器地址
      await change(ok, [], `已导入 ${Object.keys(ok).length - 1} 项`);
    } catch (e) { say(`导入失败：${e.message}`); }
  }

  const VIEW = { lib: library, shop: merchants, fix: fixes, queue, set: settings }; let drawing = 0;
  async function draw() {
    if (!VIEW[tab] || (tab === 'queue' && !data.settings.token)) tab = 'lib';
    document.querySelector('[data-tab=queue]').hidden = !data.settings.token; document.querySelectorAll('nav button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    const n = ++drawing, y = window.scrollY, kids = [await VIEW[tab]()].flat(); if (n === drawing) { main.replaceChildren(...kids); window.scrollTo(0, y); }
  }
  function go(t) { tab = t; history.replaceState(null, '', `#${tab}`); window.scrollTo(0, 0); return draw(); }
  document.querySelector('nav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.tab); });
  chrome.storage.onChanged.addListener((c) => { if (c.scan && tab === 'set' && !main.contains(document.activeElement?.closest('input'))) draw(); });
  draw();
})();
