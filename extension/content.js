// 页面侧：给交易帖挂价签、筛选列表、打开每台一块的行情面板、试算剩余价值与当场纠错。
(async () => {
  'use strict';
  const C = globalThis.NSP, S = globalThis.NSPStore, OFF = globalThis.NSPOffline, url = (p) => chrome.runtime.getURL(p);
  if (!document.body || document.documentElement.dataset.nspOn) return; // 扩展和油猴版同时装了，只让先到的那个工作
  document.documentElement.dataset.nspOn = '1';

  let data = await S.load(), offline = '', names = null;
  const posts = new Map(); // 帖子编号 -> { id, title, author, row, slot, body, v }
  const details = new Map(), seen = {}; // 机型详情缓存；卖家票数
  let filter = sessionStorage.getItem('nsp-filter') || 'all', openId = null, edit = null, own = 0, ui = new Map(); // ui：每台卡片的展开状态

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false && x !== ''));
    return el;
  };

  // ---------- 读页面 ----------
  // 标题只取文字本身，链接里夹带的角标、图标数字不算标题。
  const titleOf = (el) => { const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('').replace(/\s+/g, ' ').trim(); return own || el.textContent.replace(/\s+/g, ' ').trim(); };
  // 列表里的一行。站点改版时只改这里和 readPost。
  function readRow(li, listed = false) {
    const link = li.querySelector('.post-title a[href*="/post-"]'), slot = li.querySelector('.post-info'), id = link && C.postId(link.getAttribute('href'));
    if (!id || !slot) return null;
    const a = li.querySelector('.info-author a'), cat = li.querySelector('.post-category'), trade = cat ? /\/categories\/trade/.test(cat.getAttribute('href') || '') || cat.textContent.trim() === '交易' : listed || /\/categories\/trade/.test(location.pathname);
    return trade ? { id, title: titleOf(link), author: a ? a.textContent.trim() : '', slot, row: li } : null;
  }
  function readRows(root) {
    const rows = root.matches && root.matches('.post-list-item') ? [root] : [...root.querySelectorAll('.post-list-item')], found = [];
    for (const li of rows) { const x = readRow(li), old = x && posts.get(x.id); if (x && !(old && old.row === li)) { posts.set(x.id, x); found.push(x.id); } }
    return found;
  }
  function readPost() {
    const id = C.postId(location.pathname), page = Number((location.pathname.match(/post-\d+-(\d+)/) || [])[1] || 1);
    const link = [...document.querySelectorAll('.post-title a.post-title-link, .nsk-post .post-title a[href^="/post-"], .post-title h1 a, .post-title a[href^="/post-"], .post-title h1')].find((a) => !a.closest('.post-list-item'));
    if (!id || !link) return null;
    const title = titleOf(link.querySelector('a') || link), guess = C.parse(title);
    const trade = [...document.querySelectorAll('a[href*="/categories/trade"]')].some((a) => a.closest('.nsk-post, .post-title, .nsk-content-meta-info, .content-category, .breadcrumb'));
    if (!trade && !data.fixes[id] && !(guess.kind === 'vps' && guess.brands.length && (guess.side !== 'other' || guess.ask))) return null; // 版块标记读不到时，只对认得出商家的买卖和询价标题显示
    const first = page === 1 ? document.querySelector('.nsk-post article.post-content, .nsk-post .post-content, article.post-content') : null, a = document.querySelector('.nsk-post a.author-name, .nsk-post .author-info a[href*="/space/"], a.author-name');
    let slot = document.querySelector('.nsp-solo'); if (!slot) { slot = h('div', { class: 'nsp-solo', hidden: !data.settings.tags }); (link.closest('.post-title') || link).after(slot); }
    const body = first ? C.parseBody(first.innerText) : null;
    posts.set(id, { id, title, author: a ? a.textContent.trim() : '', row: null, slot, solo: true, body: body && Object.keys(body).length ? body : null });
    return id;
  }

  // ---------- 取行情：一页一次请求 ----------
  const shared = (x) => ({ id: x.id, t: x.title, a: x.author || undefined, body: C.slim(x.title, x.body) || undefined, fix: S.fixFor(data, x.id, x.title, x.body) });
  function put(res) { Object.assign(seen, res.sellers); if (res.rates) Object.assign(C.RATES, res.rates); for (const [id, v] of Object.entries(res.posts)) if (posts.has(id)) posts.get(id).v = v; paintAll(); if (openId && res.posts[openId] && !edit) render(); }
  // 这个标签页刚看过的价签：再打开或返回列表时先照上次的画，服务器答复后再更新。标题或纠错变了就不用旧的，最多记 120 帖、半小时。
  const LAST = 'nsp-last', VER = chrome.runtime.getManifest().version, same = (x) => JSON.stringify([VER, x.t, x.fix]);
  const last = { read() { try { return JSON.parse(sessionStorage.getItem(LAST)) || {}; } catch { return {}; } }, drop() { try { sessionStorage.removeItem(LAST); } catch { /* 存不了就不记 */ } } };
  function recall(list) {
    const all = last.read(), got = {}, sellers = {};
    for (const x of list) { const o = all[x.id]; if (!o || o.k !== same(x) || !o.v?.cards || Date.now() - o.at > 18e5) continue; got[x.id] = o.v; if (o.s) sellers[x.a] = o.s; }
    if (!Object.keys(got).length) return;
    try { put({ posts: got, sellers }); } catch (e) { last.drop(); for (const id of Object.keys(got)) posts.get(id).v = undefined; console.warn('[NS 价签] 上次的结果', e); }
  }
  function remember(list, res) {
    const all = last.read(), at = Date.now(); for (const x of list) if (res.posts[x.id]) all[x.id] = { k: same(x), at, v: res.posts[x.id], s: res.sellers?.[x.a] };
    try { sessionStorage.setItem(LAST, JSON.stringify(Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 120)))); } catch { last.drop(); }
  }
  // changed：刚改过纠错或设置，已经画出来的也要重算。
  async function take(ids, changed = false) {
    const list = ids.map((id) => posts.get(id)).filter(Boolean).map(shared); if (!list.length) return;
    if (!changed) recall(list);
    let done = false;
    const local = (part) => { const need = changed ? part : part.filter((x) => !posts.get(x.id)?.v); return need.length ? OFF.tag(need) : { posts: {}, sellers: {} }; }; // 刚看过的比安装包里的新，不换成旧的
    const slow = setTimeout(() => { if (!done) put(local(list)); }, 2500); // 服务器慢时先显示离线行情，回来后再换
    for (let i = 0; i < list.length; i += 150) {
      const part = list.slice(i, i + 150), r = await S.call('/api/tag', { posts: part, share: data.settings.share, keep: data.settings.share && told });
      done = true; clearTimeout(slow); offline = r.error || '';
      put(r.data || local(part)); if (r.data) remember(part, r.data);
    }
  }
  async function detail(id) {
    const key = `${id} ${openId}`; if (details.has(key)) return details.get(key);
    const r = await S.call(`/api/models/${encodeURIComponent(id)}?post=${openId}`), d = r.data || OFF.detail(id, openId);
    if (r.data) details.set(key, d);
    return d;
  }

  async function write(fn) {
    own += 1;
    try { return await fn(); } catch (e) {
      if (!chrome.runtime || !chrome.runtime.id) toast('扩展已更新，刷新页面后继续使用'); else { console.warn('[NS 价签]', e); toast('没有保存成功，请再试一次'); }
      return null;
    } finally { setTimeout(() => { own -= 1; }, 60); }
  }

  // ---------- 价签 ----------
  // 金额前都写明按什么算；没有贵贱结论的卖帖，前面写“出售”。
  const amount = (t) => (t.word ? `${t.word} ${t.show}` : t.show), kindOf = (t) => (t.label ? t.label.replace(/^(?:溢价|折价|总价|标价)/, '出售') : t.show ? '出售' : '');
  // 价签分三层，每层最多说一件事：框里是类型、价格和结论；框外先写一个参考价，再写一条次要信息。查不到的不写。
  // 一种颜色只表示一件事：左格是类型（出售、求购、已成交、出租、询价），价格和结论是贵贱（便宜绿、偏贵红，其余不上色）。
  const VERDICT = { 好价: 'good', 历史低价: 'good', 市场价: 'fair', 偏贵: 'high' };
  function parts(v) {
    const t = v.tag, label = kindOf(t), [, word, qty] = label.match(/^(好价|历史低价|市场价|偏贵|未标价)(.*)$/) || [], cheap = v.cards.some((c) => c.cheap), done = v.state === 'done' || v.state === 'void';
    const say = VERDICT[word] ? word : t.say || '', tone = VERDICT[say] || (cheap && !done ? 'good' : 'none');
    return { type: done ? 'done' : v.ask ? 'ask' : v.side === 'buy' ? 'buy' : v.side === 'rent' ? 'rent' : 'sell', label: `${t.dedi ? '独服' : ''}${word ? `出售${qty}` : label}`, say, tone, price: t.show ? amount(t) : '', ref: t.mid ? C.refOn(t.mid, t.basis) : null };
  }
  const sellerMark = (a) => { const mine = data.sellers[a], v = seen[a]; if (mine) return mine.v === 'good' ? ['good', '靠谱'] : ['bad', '避雷']; if (v && v[1] >= 3 && v[1] > v[0] * 2) return ['bad', `避雷 ${v[1]}票`]; if (v && v[0] >= 3 && v[0] > v[1] * 2) return ['good', `靠谱 ${v[0]}票`]; return null; };
  // 成交行：笔数、平均、中位、区间、和本帖的差距。几台的帖子每台一行，省掉区间。
  const dealCells = (d, brief) => [h('em', { class: 'nsp-n' }, d.head), d.scope && h('em', {}, d.scope), d.cells.filter(([k]) => !brief || k !== '区间').map(([k, v]) => h('em', {}, k, h('strong', {}, v))), !brief && d.gap && h('em', { class: 'nsp-gap' }, d.gap), d.note && h('em', { class: 'nsp-few' }, d.note)];
  const glue = (t) => t.replace(/([+-])¥/g, '$1\u2060¥'); // 正负号和金额不拆到两行
  const dealText = (d) => [d.head, d.scope, ...d.cells.map((c) => c.join(' ')), d.gap, d.note].filter(Boolean).join('，');
  function paint(x) {
    if (!x.v) return;
    const { tag } = x.v, s = data.settings, box = x.row || x.slot, old = box.querySelector('.nsp-tag');
    const good = tag && x.v.cards.some((c) => c.tone === 'good');
    const v = x.v.cards[0] || {}, p = tag && parts(x.v), mark = sellerMark(x.author), bare = tag && tag.bare && !mark;
    const show = !s.tags ? '' : tag && !bare ? (!s.onlyGood || good || x.solo ? 'tag' : '') : (x.solo || (s.hint && !s.onlyGood)) ? 'add' : '';
    const title = bare ? '没有认出是哪款，也没有价格。可以在这里补上。' : tag ? [x.v.cards.map((c) => c.model && c.model.name).filter(Boolean).join('、'), tag.hint].join('\n') : '没有识别成服务器买卖帖。识别错了可以在这里改。';
    const sig = JSON.stringify([show, tag, p, mark, title]);
    x.row ? x.row.classList.toggle('nsp-current', x.id === openId) : (x.slot.hidden = !show);
    if (old && old.dataset.sig === sig) return; // 内容没变就不动页面，避免正在点的按钮被换掉
    old && old.remove();
    if (!show) return;
    const el = show === 'tag'
      ? h('button', { type: 'button', class: 'nsp-tag', 'data-type': p.type, 'data-tone': p.tone, 'data-multi': tag.items?.length > 1, title, 'aria-label': `${[p.label, p.price, p.say, tag.deal ? dealText(tag.deal) : (p.ref || []).join(' ')].filter(Boolean).join(' ')}，查看行情与纠错` },
          h('span', { class: 'nsp-row' }, h('span', { class: 'nsp-key' }, p.label && h('b', { class: 'nsp-type' }, p.label), p.price && (tag.show ? h('strong', {}, tag.word && h('small', {}, tag.word), tag.show) : h('span', {}, p.price)), p.say && h('b', { class: p.tone === 'good' ? 'nsp-cheap' : 'nsp-say' }, p.say)),
          tag.name && h('em', { class: 'nsp-one' }, h('span', {}, tag.name)),
          tag.items?.length > 2 && h('em', {}, `另 ${(tag.more || 0) + tag.items.length - 2} 款`),
          !tag.deal && p.ref && h('em', { 'data-pool': tag.mid.pool }, p.ref[0], h('strong', {}, p.ref[1])),
          tag.kin && (tag.kin.list.length ? tag.kin.list.map((m) => h('em', { class: 'nsp-one', 'data-pool': m.pool }, h('small', {}, '可参考'), h('span', {}, m.name), h('small', {}, m.ref[0]), h('strong', {}, m.ref[1]))) : h('em', {}, `同家 ${tag.kin.n} 款可参考`, tag.kin.span && [' 成交溢价', h('strong', {}, tag.kin.span)])),
          tag.renew?.show ? h('em', {}, tag.renew.name, h('strong', {}, tag.renew.show)) : (tag.facts || []).slice(0, 1).map((f) => h('em', {}, f)),
          (tag.others || []).map((o) => h('em', { class: tag.deal?.n ? 'nsp-other' : null, 'data-pool': o.pool }, o.head, h('strong', {}, o.name && h('small', {}, o.name), o.show))),
          mark && h('i', { 'data-mark': mark[0] }, mark[1])),
          tag.deal && h('span', { class: 'nsp-row nsp-deal', 'data-tone': v.sure ? p.tone : null }, dealCells(tag.deal)),
          (tag.items || []).slice(0, 2).map((i) => h('span', { class: 'nsp-row nsp-deal nsp-item' }, h('em', { class: 'nsp-one' }, h('span', {}, i.name), i.show && h('strong', {}, i.show)), i.deal ? dealCells(i.deal, true) : i.ref && h('em', {}, i.ref))))
      : h('button', { type: 'button', class: `nsp-tag nsp-add${x.solo ? ' nsp-on' : ''}`, title }, bare ? '补充机型' : '是 VPS？');
    el.dataset.sig = sig;
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openPanel(x.id); });
    (x.row ? x.row.querySelector('.post-title') : x.slot).append(el);
  }
  const live = (x) => x.v && x.v.tag && x.v.state !== 'done' && x.v.state !== 'void', has = (x, side) => live(x) && x.v.cards.some((c) => c.side === side);
  const groups = {
    all: ['本页全部', () => true],
    sell: ['VPS 出售', (x) => has(x, 'sell')],
    good: ['便宜', (x) => live(x) && x.v.cards.some((c) => c.tone === 'good')],
    buy: ['VPS 求购', (x) => has(x, 'buy')],
    done: ['已成交', (x) => x.v && x.v.tag && x.v.state === 'done'],
  };
  let bar = null;
  // 筛选条只建一次，之后只改数字和选中状态。
  function paintBar() {
    const rows = [...posts.values()].filter((x) => x.row && x.row.isConnected);
    if (!/\/categories\/trade/.test(location.pathname) || !rows.length || !data.settings.tags) { bar && bar.remove(); rows.forEach((x) => x.row.classList.remove('nsp-hide')); return; }
    if (!bar) bar = h('div', { class: 'nsp-bar', role: 'group', 'aria-label': 'VPS 筛选' },
      Object.entries(groups).map(([k, [name]]) => h('button', { type: 'button', 'data-f': k, onclick: () => { filter = k; sessionStorage.setItem('nsp-filter', k); paintBar(); } }, name, h('small'))),
      h('span', { class: 'nsp-off', role: 'status' }),
      h('span', { class: 'nsp-tools' },
        h('button', { type: 'button', onclick: () => openLibrary('lib') }, '机型库'),
        h('button', { type: 'button', class: 'nsp-set', onclick: () => openLibrary('set'), title: '打开设置与慢速翻页' }, '设置')));
    if (!bar.isConnected) rows[0].row.closest('.post-list').before(bar);
    // 价签还没到时先把筛选条摆好，只写本页条数，免得列表随后被顶下去。
    const ready = rows.some((x) => x.v), count = Object.fromEntries(Object.entries(groups).map(([k, [, fn]]) => [k, rows.filter(fn).length]));
    if (!groups[filter] || (ready && (filter === 'good' || filter === 'done') && !count[filter])) filter = 'all';
    for (const b of bar.querySelectorAll('[data-f]')) { const k = b.dataset.f, n = ready || k === 'all' ? String(count[k]) : '', small = b.querySelector('small'); if (small.textContent !== n) small.textContent = n; b.setAttribute('aria-pressed', String(k === filter)); b.disabled = (k === 'good' || k === 'done') && !count[k]; }
    const note = offline ? '服务器连不上，暂用安装包里的行情' : ''; if (bar.querySelector('.nsp-off').textContent !== note) bar.querySelector('.nsp-off').textContent = note;
    for (const x of rows) x.row.classList.toggle('nsp-hide', ready && !groups[filter][1](x));
  }
  async function openLibrary(tab) { try { const r = await chrome.runtime.sendMessage({ manage: `${tab}${tab.includes('?') ? '&' : '?'}dark=${isDark() ? 1 : 0}` }); if (!r || !r.ok) throw new Error((r && r.error) || '后台没有响应'); } catch (e) { toast(chrome.runtime && chrome.runtime.id ? `没有打开：${e.message}。可以点浏览器工具栏的图标进入` : '扩展已更新，刷新页面后继续使用'); } }
  function paintAll() { posts.forEach(paint); paintBar(); }

  // 可用 ‹/› 步进切换的当前页有价签帖子列表
  const navIds = () => [...posts.values()].filter((x) => x.row && x.row.isConnected && !x.row.classList.contains('nsp-hide') && x.v?.tag).map((x) => x.id);

  // ---------- 面板 ----------
  let host = null, root = null, panel = null, toastEl = null, toastTimer = 0;
  async function mount() {
    if (host) return;
    host = h('div', { id: 'nsp-host' }); root = host.attachShadow({ mode: 'open' });
    const css = await (await fetch(url('panel.css'))).text();
    root.append(h('style', {}, css.replace(/url\((art\/[^)]+)\)/g, (_, p) => `url("${url(p)}")`))); document.documentElement.append(host); dark();
    fetch(url('art/station-ui.woff2')).then((r) => r.arrayBuffer()).then((b) => new FontFace('NSP Pixel', b).load()).then((f) => document.fonts.add(f)).catch((e) => console.warn('[NS 价签] 字体', e));
  }
  // 除了站点自己的夜间类名，也看列表的实际底色，第三方夜间样式同样适用。
  function isDark() {
    if (document.body.classList.contains('dark-layout')) return true;
    for (let el = document.querySelector('.post-list, .nsk-post') || document.body; el; el = el.parentElement) { const c = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).map(Number); if (c.length >= 3 && (c[3] ?? 1) > 0.5) return c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11 < 110; }
    return false;
  }
  const dark = () => { const on = isDark(); document.documentElement.toggleAttribute('data-nsp-dark', on); host && host.toggleAttribute('data-dark', on); };

  async function toast(text, undo, label = '撤销') {
    await mount(); clearTimeout(toastTimer); toastEl && toastEl.remove();
    toastEl = h('div', { class: 'toast', role: 'status' }, h('span', {}, text), undo && h('button', { type: 'button', onclick: async () => { toastEl.remove(); await write(undo); await reload(); } }, label));
    root.append(toastEl); const el = toastEl; toastTimer = setTimeout(() => el.remove(), label !== '撤销' ? 20000 : undo ? 9000 : 4500);
  }
  async function reload() { data = await S.load(); details.clear(); last.drop(); paintAll(); await take([...posts.keys()], true); }
  // 改动先在本机生效，同时把纠错交给服务器审核；撤销时两边一起收回。
  async function change(patch, drop, text, send) {
    for (const [k, v] of Object.entries(patch)) if (k.startsWith('f:')) patch[k] = { ...v, title: posts.get(k.slice(2))?.title || v.title }; // 标题只存在本机，给“我的纠错”看
    const back = await write(() => S.change(patch, drop)); if (!back) return false;
    edit = null; const voter = await S.who(data), sent = send && data.settings.share ? await S.call('/api/correct', { ...send, voter }) : null;
    await reload(); openId && render();
    const tail = !sent ? '' : sent.error ? `，没能提交给维护者：${sent.error}` : `，${sent.data.status}`;
    toast(text + tail, async () => { await back(); if (sent?.data) await S.call('/api/correct', { kind: 'withdraw', id: sent.data.id, voter }); });
    return true;
  }

  async function openPanel(id, scroll = false) {
    await mount(); posts.get(openId)?.row?.classList.remove('nsp-current');
    const entering = !panel, x = posts.get(id); if (!x || !x.v) return;
    openId = id; edit = x.v.tag ? null : { k: 0, focus: '' }; ui = new Map(); x.row?.classList.add('nsp-current');
    if (scroll && x.row) x.row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // 只有一台时直接展开历史；几台时先看结论，历史点开再取。
    if (x.v.cards.length === 1 && x.v.cards[0].model && !x.v.cards[0].model.vague) ui.set(0, { history: true });
    render(); if (entering) panel.classList.add('enter'); panel.focus({ preventScroll: true });
  }
  function stepPanel(dir) {
    const ids = navIds(), idx = ids.indexOf(openId); if (idx < 0) return;
    const next = ids[idx + dir]; if (next) openPanel(next, true);
  }
  function closePanel() { const x = posts.get(openId); x?.row?.classList.remove('nsp-current'); panel && panel.remove(); panel = null; openId = null; edit = null; x && (x.row || x.slot).querySelector('.nsp-tag')?.focus({ preventScroll: true }); }
  const go = (k, patch) => { ui.set(k, { ...ui.get(k), ...patch }); render(); };

  const per = (n) => ({ 1: '月', 3: '季', 6: '半年', 12: '年', 24: '2 年', 36: '3 年' }[n] || `${n} 个月`), CUR = { CNY: '¥', USD: '$', EUR: '€', GBP: '£' };
  const cash = (m) => (CUR[m.cur] ? `${CUR[m.cur]}${m.amount ?? m.price}` : `${m.amount ?? m.price} ${m.cur}`);
  const date = (t) => (t ? new Date(t).toLocaleDateString('zh-CN', { year: '2-digit', month: 'numeric', day: 'numeric' }) : '日期不详');
  const status = (s) => (s.side === 'buy' ? (s.sold ? '已收' : '求购') : s.sold ? '已出' : '挂牌');
  const btn = (text, onclick, more = {}) => h('button', { type: 'button', onclick, ...more }, text);
  const priceNode = (text) => text.includes(' 和 ') ? text.split(' 和 ').flatMap((p, i) => [i ? ' / ' : '', h('span', { class: 'v' }, p)]) : h('span', { class: 'v' }, text);

  // 横轴日期，纵轴价格。实心成交、空心挂牌、菱形求购；离群值贴边画成三角，不撑大纵轴。
  // 曲线是成交的平滑走势；虚线标出近期中位、全部平均和本帖价，数值写在右边。点按数据点可跳到对应帖子。
  const HIGH = 190, svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const nice = (lo, hi, least = 0) => { const raw = Math.max(least, (hi - lo) / 4 || 1), p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, least ? 3 : 2.5, 5, 10].find((k) => k * p >= raw) * p, list = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) list.push(Math.round(v * 1000) / 1000 || 0); return list; };
  function chart(rows, key, mine, ref, onPick) {
    const all = rows.filter((s) => s[key] != null && !s.off && !s.dup && s.ts), kept = all.filter((s) => !s.outlier), core = kept.map((s) => s[key]);
    if (all.length < 2 || !core.length) return null;
    const near = mine != null && mine >= Math.min(...core) - Math.abs(Math.max(...core)) && mine <= Math.max(...core) * 2 + 1, lo = Math.min(...core, ...(near ? [mine] : [])), hi = Math.max(...core, ...(near ? [mine] : [])), pad = (hi - lo || Math.abs(hi) || 1) * 0.1;
    const y = (v) => Math.max(3, Math.min(97, (hi + pad - v) / (hi - lo + pad * 2) * 100)), t0 = Math.min(...all.map((s) => s.ts)), t1 = Math.max(...all.map((s) => s.ts)), px = (t) => (t1 === t0 ? 50 : 4 + (t - t0) / (t1 - t0) * 92), out = all.filter((s) => s.outlier).length;
    const at = (s) => [px(s.ts), s.outlier ? (s[key] > hi ? 3 : 97) : y(s[key])], say = (s) => `${status(s)} ${C.brief(key, s[key])}${s.days != null ? ` · 剩${s.days}天` : ''} · ${date(s.ts)}${s.outlier ? '（离群）' : ''}`;
    const curve = C.trend(kept.filter((s) => s.sold).map((s) => ({ t: s.ts, v: s[key] }))), days = t1 === t0 ? [t0] : [t0, (t0 + t1) / 2, t1];
    const keys = [ref && [`mid ${ref.pool}`, ref.pool !== 'deal' ? C.NAME[ref.pool] : ref.days ? '近期' : '中位', ref.median], ref && ref.pool === 'deal' && ['avg', '平均', ref.mean], near && ['me', '本帖', mine]].filter(Boolean).map(([cls, name, v]) => ({ cls, name, v, top: y(v) })).sort((p, q) => p.top - q.top);
    // 右侧文字至少隔开一行，再整体收回到图内。
    const gap = 17 / HIGH * 100; let low = 0; for (const k of keys) { k.at = Math.max(k.top, low); low = k.at + gap; } let max = 97; for (const k of [...keys].reverse()) { k.at = Math.min(k.at, max); max = k.at - gap; }
    const tip = h('p', { class: 'tip', hidden: true }), cross = h('i', { class: 'cross', hidden: true });
    const dots = all.map((s) => { const [l, t] = at(s), el = h('i', { class: `pt ${s.sold ? 'deal' : s.side === 'buy' ? 'bid' : 'ask'}${s.outlier ? (s[key] > hi ? ' up' : ' down') : ''}`, style: `left:${l}%;top:${t}%` }); return { s, l, t, el }; });
    const ticks = nice(lo, hi, key === 'premium' ? 1 : 0), hasZero = key === 'premium' && lo < 0 && hi > 0;
    const box = h('div', { class: 'chart', role: 'img', 'aria-label': `${date(t0)} 至 ${date(t1)} 的${key === 'premium' ? '溢价' : key === 'price' ? '总价' : '折扣'}走势，共 ${all.length} 条。${keys.map((k) => `${k.name} ${C.brief(key, k.v)}`).join('，')}` },
      ticks.map((v) => [h('i', { class: `grid${hasZero && v === 0 ? ' zero' : ''}`, style: `top:${y(v)}%` }), h('b', { style: `top:${y(v)}%` }, C.brief(key, v))]),
      keys.map((k) => [h('i', { class: `key ${k.cls}`, style: `top:${k.top}%` }), h('span', { class: `lab ${k.cls}`, style: `top:${k.at}%` }, k.name, h('strong', {}, C.brief(key, k.v)))]),
      cross, dots.map((d) => d.el));
    if (curve.length) { const g = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }); g.append(svg('path', { d: curve.map((p, i) => `${i ? 'L' : 'M'}${px(p.t).toFixed(2)} ${y(p.v).toFixed(2)}`).join('') })); box.append(g); }
    box.append(tip);
    let active = null;
    const clear = () => { if (active) { active.el.classList.remove('active'); active = null; } tip.hidden = true; cross.hidden = true; box.classList.remove('on'); };
    // 指针靠近哪个点就高亮并写出它的价格和日期，点击定位到对应样本。
    box.addEventListener('pointermove', (e) => {
      const r = box.getBoundingClientRect(), best = dots.map((d) => ({ d, dist: Math.hypot(d.l / 100 * r.width - e.clientX + r.left, d.t / 100 * r.height - e.clientY + r.top) })).sort((p, q) => p.dist - q.dist)[0];
      if (!best || best.dist > 28) return clear();
      if (active && active !== best.d) active.el.classList.remove('active');
      active = best.d; active.el.classList.add('active'); box.classList.add('on');
      cross.hidden = false; cross.style.left = `${active.l}%`;
      tip.hidden = false; tip.textContent = say(active.s); tip.style.cssText = `${active.l > 50 ? `right:${100 - active.l}%` : `left:${active.l}%`};top:${active.t}%`; tip.classList.toggle('under', active.t < 25);
    });
    box.addEventListener('pointerleave', clear);
    box.addEventListener('click', () => { if (active && onPick) onPick(active.s); });
    const leg = (...kids) => h('span', { class: 'leg' }, ...kids);
    return [box, h('div', { class: 'axis' }, days.map((t) => h('span', {}, date(t)))),
      h('p', { class: 'legend' },
        curve.length > 0 && leg(h('i', { class: 'wave' }), '成交走势'),
        leg(h('i', { class: 'pt deal' }), '成交'),
        all.some((s) => !s.sold && s.side !== 'buy') && leg(h('i', { class: 'pt ask' }), '挂牌'),
        all.some((s) => !s.sold && s.side === 'buy') && leg(h('i', { class: 'pt bid' }), '求购'),
        out > 0 && leg(h('i', { class: 'pt up' }), `离群 ${out} 个`))];
  }

  // 历史价格：先给三个中位数，点哪个就只看算出它的那几条。
  function history(c, k) {
    const u = ui.get(k) || {}, d = u.detail;
    if (!d) { detail(c.model.id).then((r) => { if (openId && ui.get(k)?.history) go(k, { detail: r }); }); return h('p', { class: 'hint' }, '正在取历史价格……'); }
    const hasData = (x) => (C.usePrice(x.group) ? x.group.priceN : x.group.n) || x.group.priceN || 0;
    const big = [...d.cohorts].filter(hasData).sort((a, b) => (!C.usePrice(b.group) && b.group.n > 0) - (!C.usePrice(a.group) && a.group.n > 0) || hasData(b) - hasData(a))[0];
    const months = u.months ?? (c.mid?.wide ? C.ALL : d.cohorts.some((x) => x.months === c.months && hasData(x)) ? c.months : big ? big.months : c.months);
    const co = d.cohorts.find((x) => x.months === months);
    const key = co && C.usePrice(co.group) ? 'price' : (c.mid?.key && c.mid.key !== 'price' ? c.mid.key : (c.premium == null && c.ratio != null && co?.group.deal.ratio ? 'ratio' : 'premium'));
    const chips = d.cohorts.length > 1 || (d.cohorts[0] && d.cohorts[0].months !== c.months) ? h('div', { class: 'chips', role: 'group', 'aria-label': '周期' }, d.cohorts.map((x) => btn(`${x.cycle} ${hasData(x)}`, () => go(k, { months: x.months, pool: '', all: false, hit: '' }), { 'aria-pressed': String(x.months === months) }))) : null;
    if (!co) return [chips, h('p', { class: 'hint' }, d.cohorts.length ? '可以点上面看别的周期。' : '这款还没有别的买卖帖。')];
    const rows = co.samples, hide = (s) => s.off || s.dup || s.outlier || s.doubt || (key === 'price' ? !(s.price > 0) : s.premium == null && s.ratio == null), stat = u.pool && co.group[u.pool][key];
    const list = stat ? rows.filter((s) => stat.ids.includes(s.id)) : u.all ? rows : rows.filter((s) => !hide(s)), hidden = rows.filter(hide).length;
    // 没有数据的一组不占位置；一两条就把价格原样写出来，不算中位。
    const unit = key === 'price' ? '总价' : '';
    const cell = (p) => { const s = co.group[p][key]; if (!s?.n) return null; const m = C.refOf(p, s), val = C.midValue(m); return h('button', { type: 'button', class: 'mid', 'data-k': p, 'aria-pressed': String(u.pool === p), onclick: () => go(k, { pool: u.pool === p ? '' : p, all: false, hit: '' }) }, h('span', {}, s.n < C.FEW ? `${C.NAME[p]}${unit}` : m.days ? `近${m.days}天${C.NAME[p]}${unit}` : C.midName(m)), h('strong', { class: val.includes(' 和 ') ? 'pair-val' : null }, priceNode(val)), h('span', {}, `${m.n} ${p === 'deal' ? '笔' : '条'}${s.n >= C.FEW ? `，平均 ${glue(C.brief(key, (s.recent || s).mean))}` : ''}${s.n < C.MIN ? '，样本少' : m.days ? `，全部 ${s.n}` : ''}`)); }, cells = [cell('deal'), cell('ask'), cell('bid')].filter(Boolean);
    const why = (s) => (s.off ? s.note : s.outlier ? '离群值' : s.doubt ? `存疑：${s.doubt}` : s.dup || (key === 'price' ? (!(s.price > 0) ? '没写总价' : '') : (s.premium == null && s.ratio == null ? '只有总价，不知剩余价值' : '')));
    const soonest = (s) => (s.sold ? C.took(s) : '');
    const item = (s) => h('li', { class: [hide(s) ? 'off' : '', u.hit === s.id ? 'hit' : ''].filter(Boolean).join(' ') || null, 'data-sid': s.id }, h('a', { href: `/post-${s.post}-1`, target: '_blank', rel: 'noopener' },
      h('span', { class: 'line' }, s.premium != null && h('b', { class: 'pre' }, C.brief('premium', s.premium)), s.price != null && h('b', {}, `总价 ${C.yuan(s.price)}`), s.price == null && s.premium == null && s.ratio != null && h('b', {}, C.brief('ratio', s.ratio)), h('em', { 'data-s': s.sold ? 'deal' : s.side === 'buy' ? 'bid' : 'ask' }, status(s)), h('span', {}, s.days != null ? `剩 ${s.days} 天` : '剩余天数不详'), h('span', {}, date(s.ts)), soonest(s) && h('span', {}, soonest(s))),
      h('span', { class: 'txt' }, s.title || s.note || `帖子 ${s.post}`), hide(s) && h('span', { class: 'no' }, `不计入：${why(s)}`)));
    const max = u.more ? 80 : 12, pool = ['deal', 'ask', 'bid'].find((p) => co.group[p][key]?.n >= C.FEW), now = stat && C.refOf(u.pool, stat);
    const pick = (s) => {
      const patch = { hit: s.id };
      if (hide(s)) { patch.pool = ''; patch.all = true; }
      else if (u.pool && !list.some((x) => x.id === s.id)) patch.pool = '';
      if (!u.more && rows.findIndex((x) => x.id === s.id) >= 12) patch.more = true;
      go(k, patch);
      requestAnimationFrame(() => panel?.querySelector(`li[data-sid="${CSS.escape(s.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    };
    return [chips, key === 'price' && h('p', { class: 'hint' }, '这款历史帖多只写总价（含剩余价值），下面按总价汇总，仅供参考，不直接判断贵贱。'), cells.length > 0 && h('div', { class: 'mids' }, cells), chart(rows.filter((s) => !s.doubt), key, months === c.months ? c[key] : null, pool && C.refOf(pool, co.group[pool][key]), pick),
      stat && h('p', { class: 'hint' }, stat.n >= C.FEW ? `${C.midName(now)} ${C.midValue(now)}${now.days ? `（${now.n} 条）` : ''}，全部平均 ${C.brief(key, stat.mean)}，由下面 ${list.length} 条算出，都是${co.cycle}。` : `${C.NAME[u.pool]}只有下面 ${list.length} 条，按原价列出，不算中位数。`),
      list.length ? h('ul', { class: 'rows' }, list.slice(0, max).map(item)) : h('p', { class: 'hint' }, hidden ? '这几帖都没写明溢价，算不出可以比较的价格。' : '这个周期没有别的帖子。'),
      h('div', { class: 'acts' }, list.length > max && btn(`再看 ${Math.min(80, list.length) - max} 条`, () => go(k, { more: true }), { class: 'bare' }), !u.pool && hidden > 0 && btn(u.all ? '收起不计入的' : `看不计入的 ${hidden} 条`, () => go(k, { all: !u.all }), { class: 'bare' }))];
  }

  function about(c, k) {
    const d = ui.get(k)?.detail; if (!d) { detail(c.model.id).then((r) => { if (openId && ui.get(k)?.about) go(k, { detail: r }); }); return h('p', { class: 'hint' }, '正在取机型资料……'); }
    const row = (name, v) => v && h('div', {}, h('dt', {}, name), h('dd', {}, v));
    return h('dl', { class: 'spec' }, row('配置', d.config || '未收录，看原帖'), row('线路', d.route), row('官方价', d.plans.length ? d.plans.map((p) => h('span', {}, `${cash(p)} / ${p.cycle}${p.promo ? `（${p.promo}）` : ''}`)) : '未收录'), row('库存', d.stock || '未知'), row('性价比', d.score != null ? `${d.score} 分，按官方价和配置在收录机型里排位，不含线路` : '资料不全，算不出'), row('说明', d.note));
  }

  // 快捷试算剩余价值：填剩余天数或到期日，当场算出剩余价值与折合溢价/折价，可选保存为纠错。
  function calcBox(c, k, x) {
    const u = ui.get(k) || {}, d = u.detail, plan = c.renew || (() => {
      const list = (d?.plans || C.known(c.model?.id)?.plans || []);
      const fit = list.filter((p) => !c.months || p.months === c.months).sort((a, b) => a.price - b.price)[0] || list[0];
      return fit ? { amount: fit.price, cur: fit.cur, months: fit.months } : null;
    })();
    const st = u.calcState || { renew: plan ? String(plan.amount) : '', cur: plan?.cur || (c.model && C.BRAND[c.model.brand]?.cur) || 'USD', months: String(plan?.months || c.months || 12), days: c.days != null ? String(c.days) : '', expiry: c.expiry || '' };
    if (!u.calcState) ui.set(k, { ...u, calcState: st });
    const out = h('div', { class: 'calc-out', 'aria-live': 'polite' });
    const dayEl = h('input', { type: 'number', min: '0', max: '3650', placeholder: '例如 180', value: st.days, 'aria-label': '剩余天数' });
    const expEl = h('input', { type: 'date', value: st.expiry, 'aria-label': '到期日' });
    const renEl = h('input', { type: 'number', step: 'any', min: '0', placeholder: '续费价', value: st.renew, 'aria-label': '续费金额' });
    const curEl = h('select', { 'aria-label': '币种' }, Object.keys(C.RATES).map((cc) => h('option', { value: cc, selected: cc === st.cur }, cc)));
    const monEl = h('select', { 'aria-label': '续费周期' }, [1, 3, 6, 12, 24, 36].map((n) => h('option', { value: String(n), selected: String(n) === String(st.months) }, per(n))));
    const saveBtn = x.v.cards.length === 1 && btn('保存为本帖纠错', async () => {
      const rVal = Number(renEl.value), mVal = Number(monEl.value), exp = expEl.value;
      if (!(rVal > 0) || !exp) { toast('请先填续费价和到期日（或剩余天数）'); return; }
      const fix = { ...(data.fixes[x.id] || {}), renew: { amount: rVal, cur: curEl.value, months: mVal }, months: mVal, expiry: exp };
      await change({ [`f:${x.id}`]: fix }, [], '已保存剩余价值', { kind: 'fix', post: x.id, title: x.title, value: fix });
    }, { class: 'main' });

    const todayUtc = () => { const n = new Date(); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); };
    const compute = () => {
      st.renew = renEl.value; st.cur = curEl.value; st.months = monEl.value; st.days = dayEl.value; st.expiry = expEl.value;
      const rAmt = Number(st.renew), mVal = Number(st.months), days = st.days === '' ? null : Number(st.days);
      if (!(rAmt > 0) || days == null || days < 0 || Number.isNaN(days)) {
        out.replaceChildren('填上续费价和剩余天数（或到期日），立即按当前汇率换算溢价/折价。');
        if (saveBtn) saveBtn.disabled = true;
        return;
      }
      const renewCny = rAmt * (C.RATES[st.cur] || 1), residual = Math.round(renewCny * days / (mVal * 365.25 / 12) * 100) / 100, prem = Math.round((c.price - residual) * 100) / 100;
      const m = c.mid && c.mid.key === 'premium' && c.mid.n >= C.FEW ? c.mid : null;
      let diffText = '', tone = '';
      if (m) {
        const diff = Math.round(prem - m.median), few = Math.max(5, Math.abs(m.median) * 0.1);
        if (C.flat(diff)) { diffText = `与${C.midName(m)}持平`; tone = 'fair'; }
        else if (diff < 0) { diffText = `低于${C.midName(m)} ¥${-diff}`; tone = -diff >= few ? 'good' : 'fair'; }
        else { const pct = m.median > 0 ? `（+${Math.round(diff / m.median * 100)}%）` : ''; diffText = `高于${C.midName(m)} ¥${diff}${pct}`; tone = diff > Math.max(10, Math.abs(m.median) * 0.3) ? 'high' : 'fair'; }
      } else if (-prem >= Math.max(5, residual * 0.05)) tone = 'good';
      out.replaceChildren('剩余价值约 ', h('strong', {}, C.yuan(residual)), ' → ', h('b', { 'data-tone': tone || null }, C.plus(prem)), ...(diffText ? [' · ', diffText] : []));
      if (saveBtn) saveBtn.disabled = !expEl.value;
    };
    dayEl.addEventListener('input', () => { const n = Number(dayEl.value); if (dayEl.value !== '' && n >= 0 && n <= 3650) expEl.value = new Date(todayUtc() + Math.round(n) * 864e5).toISOString().slice(0, 10); compute(); });
    expEl.addEventListener('input', () => { if (expEl.value) { const left = Math.round((Date.parse(expEl.value) - todayUtc()) / 864e5); dayEl.value = left >= 0 ? String(left) : ''; } compute(); });
    renEl.addEventListener('input', compute); curEl.addEventListener('change', compute); monEl.addEventListener('change', compute);
    compute();
    return h('div', { class: 'calc' },
      h('div', { class: 'calc-head' }, h('strong', {}, `试算剩余价值（总价 ${C.yuan(c.price)}）`), btn('收起', () => go(k, { calc: false }), { class: 'bare' })),
      h('div', { class: 'pair' },
        h('label', {}, '续费', h('div', { class: 'join' }, renEl, curEl)),
        h('label', {}, '周期', monEl)),
      h('div', { class: 'pair' },
        h('label', {}, '剩余天数', dayEl),
        h('label', {}, '或到期日', expEl)),
      out,
      saveBtn && h('div', { class: 'acts', style: 'margin-top:0' }, saveBtn));
  }

  function voteRow(type, target, votes, mine, labels) {
    const press = (val) => async () => {
      const now = mine === val ? 0 : val, voter = await S.who(data), r = await S.call('/api/vote', { type, target, v: now, voter });
      if (r.error) { toast(`没有投成：${r.error}`); return; }
      const key = type === 'model' ? `v:${target}` : `s:${target}`; await write(() => S.change(now ? { [key]: { v: type === 'model' ? now : now === 1 ? 'good' : 'bad', ts: Date.now() } } : {}, now ? [] : [key]));
      data = await S.load(); details.clear();
      if (type === 'seller') seen[target] = r.data.votes; else for (const x of posts.values()) for (const c of x.v?.cards || []) if (c.model?.id === target) c.votes = r.data.votes;
      paintAll(); render();
    };
    return h('div', { class: 'vote' }, btn(`${labels[0]} ${votes ? votes[0] : 0}`, press(1), { 'aria-pressed': String(mine === 1) }), btn(`${labels[1]} ${votes ? votes[1] : 0}`, press(-1), { 'aria-pressed': String(mine === -1) }));
  }

  // 每台一块：型号、配置、本帖价和口径、同款中位、结论、试算器、可折叠的历史。
  // 改机型：最像的几款直接列出来，点一下就改好，能撤销。勾上“同类都改”，以后标题里有这些词的都这样归。
  function picker(c, k, x) {
    const kin = c.kin || [], refAt = new Map(kin.map((m) => [m.id, m]));
    const u = ui.get(k) || {}, text = c.text || x.title, brand = c.model?.brand || C.parse(text).brands[0] || '', sure = c.model && !c.model.auto && !c.model.vague, phrase = C.phraseFor(C.parse(x.title)), many = x.v.cards.length > 1;
    const list = h('div', { class: 'picks' }), same = [...posts.values()].filter((o) => C.ruleHits({ phrase }, o.title)).length;
    const pick = (m) => {
      const was = data.fixes[x.id] || {}, fix = many ? { ...was, items: { ...was.items, [k]: { ...was.items?.[k], model: m.id } } } : { ...was, model: m.id }, all = !many && u.all && { phrase: phrase.slice(0, 40), model: m.id };
      const patch = { [`f:${x.id}`]: fix }; if (all) patch[`r:${Date.now().toString(36)}`] = { ...all, ts: Date.now() };
      change(patch, [], `已改成 ${m.name}`, all ? { kind: 'rule', post: x.id, title: x.title, value: all } : { kind: 'fix', post: x.id, title: x.title, value: fix });
    };
    const show = (q = '') => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean), found = words.length ? C.MODELS.filter((m) => !m.untiered && words.every((w) => `${m.name} ${C.BRAND[m.brand].words.join(' ')}`.toLowerCase().includes(w))).slice(0, 8) : [...kin.map((m) => ({ id: m.id, name: m.name, plans: C.MODELS.find((o) => o.id === m.id)?.plans || [] })), ...C.suggest(text, brand).filter((m) => m.id !== c.model?.id && !kin.some((o) => o.id === m.id))].slice(0, Math.max(6, kin.length));
      list.replaceChildren(...found.map((m) => btn([h('b', {}, m.name), refAt.has(m.id) && h('span', { class: 'ref', 'data-pool': refAt.get(m.id).pool }, `${refAt.get(m.id).ref.join(' ')}${refAt.get(m.id).n < C.FEW ? '' : `（${refAt.get(m.id).n} ${refAt.get(m.id).pool === 'deal' ? '笔' : '条'}）`}`), m.plans.length > 0 && h('small', {}, C.span(m.plans))], () => pick(m))), ...(found.length ? [] : [h('p', { class: 'hint' }, words.length ? '目录里没有。点“都不是”写上名字，交给维护者收录。' : brand ? '这家还没有收录机型。' : '')]));
    };
    show();
    return h('div', { class: 'pick' }, h('p', {}, kin.length ? `${sure ? '这款还没有成交。' : ''}同一家对得上的有 ${c.kinN} 款有行情${c.kinN > kin.length ? `，先列样本最多的 ${kin.length} 款` : ''}，${sure ? '价格仅供对照。' : '是哪一款点一下就改好。'}` : !brand ? '没认出是哪家的。搜一下商家或机型，点一下就改好。' : sure ? '应该是哪一款？点一下就改好。' : c.model && !c.model.vague ? '目录里没有完全对得上的。是下面哪一款？点一下就改好。' : '知道是哪一款的话，点一下就改好。'),
      list, h('input', { type: 'search', placeholder: '搜别的，如 vmiss basic', 'aria-label': '搜机型', autocomplete: 'off', oninput: (e) => show(e.target.value) }),
      !many && phrase && same > 1 && h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!u.all, onchange: (e) => { ui.set(k, { ...u, all: e.target.checked }); u.all = e.target.checked; } }), h('span', {}, `标题里有“${phrase}”的都这样改（本页 ${same} 帖）`)),
      h('div', { class: 'acts' }, btn('都不是，自己填', () => { edit = { k, focus: 'model' }; render(); }, { class: 'bare' }), sure && btn('收起', () => go(k, { pick: false }), { class: 'bare' })));
  }

  function card(c, k, x) {
    const u = ui.get(k) || {}, real = c.model && !c.model.vague, sure = real && !c.model.auto, seen = C.readOf(c.text || x.title, c.model?.brand), unit = c.qty > 1 ? { each: '每台', all: `${c.qty} 台总价`, unknown: `${c.qty} 台，单台还是总价没写明`, one: `${c.qty} 台` }[c.scope] : '';
    const price = c.premium != null ? [`${c.rough ? '约' : ''}${C.brief('premium', c.premium)}`, `${C.flat(c.premium) ? '按剩余价值' : c.premium < 0 ? '折价，比剩余价值少' : '溢价，比剩余价值多'}${c.rough ? '，估算' : ''}`] : c.price != null ? [C.yuan(c.price), '总价'] : c.ratio != null ? [C.brief('ratio', c.ratio), '折扣'] : null;
    const m = c.mid;
    // 计算与参考中位的差价提示，一眼看出高多少/低多少
    let deltaEl = null;
    if (m && m.n >= C.FEW && m.key === 'premium' && c.premium != null) {
      // 差出 5 元和一成才上色，零头不算便宜也不算贵
      const diff = Math.round(c.premium - m.median), far = c.side !== 'buy' && Math.abs(diff) >= Math.max(5, Math.abs(m.median) * 0.1);
      if (C.flat(diff)) deltaEl = h('span', { class: 'delta' }, '与参考持平');
      else if (diff < 0) deltaEl = h('span', { class: 'delta', 'data-d': far ? 'low' : null }, `低于参考 ¥${-diff}`);
      else { const pct = m.median > 0 ? ` (+${Math.round(diff / m.median * 100)}%)` : ''; deltaEl = h('span', { class: 'delta', 'data-d': far ? 'high' : null }, `高于参考 ¥${diff}${pct}`); }
    }
    const cell = (name, val, sub, more = {}) => h('div', {}, h('dt', {}, name), h('dd', { class: val ? null : 'none', 'data-tone': more.tone || null }, val ? priceNode(val) : '未写'), more.extra, sub && h('small', {}, sub));
    const sum = [c.days != null && `剩余 ${c.days} 天`, c.renewal && `${c.renewal.name} ${c.renewal.show}${{ plan: '（目录价）', name: '', post: '' }[c.renewal.from]}`, c.expiry && `${c.expiry} 到期`, c.residual != null && `剩余价值 ${C.yuan(c.residual)}${c.est ? '（按目录价估）' : ''}`, c.price != null && c.premium != null && `总价 ${C.yuan(c.price)}`].filter(Boolean).join('，');
    const full = m && m.pool === 'deal' && m.n >= C.FEW && m.last, d = c.deal, side = c.side === 'buy' ? '出价' : c.side === 'rent' ? '租金' : '本帖价';
    const canCalc = c.residual == null && c.price != null && (c.side === 'sell' || c.side === 'buy');
    return h('section', { class: 'card', 'data-tone': c.tone },
      h('div', { class: 'name' }, h('h2', {}, c.model ? c.model.name : '机型没认出来'), c.label && !/^(?:溢价|折价|总价)$/.test(c.label) && h('span', { class: 'stamp', 'data-tone': c.tone }, c.bid && c.state === 'open' ? c.bid : c.label)),
      h('p', { class: 'cfg' }, [c.model?.config || (real ? '配置未收录，看原帖' : ''), c.cycle, unit].filter(Boolean).join('　')),
      (seen.words.length > 1 || seen.typo.length > 0) && h('p', { class: 'read' }, '标题读成', seen.words.map((w) => h('i', {}, w)), seen.typo.length > 0 && h('small', {}, seen.typo.map(([a, b]) => `${a} 按 ${b} 认`).join('，'))),
      h('dl', { class: full ? 'nums four' : 'nums' },
        cell(side, price?.[0], price && [price[1], c.qty > 1 && c.scope === 'each' ? '每台' : ''].filter(Boolean).join('，'), { tone: c.tone !== 'done' && c.tone !== 'plain' ? c.tone : '', extra: deltaEl }),
        m && cell(C.midName(m), C.midValue(m), `${m.n} ${m.pool === 'deal' ? '笔' : '条'}${m.few ? '，样本少' : ''}${m.wide ? '，各周期合计' : ''}${m.key === 'price' ? '，含剩余价值' : ''}`),
        full && cell(m.key === 'price' ? '上次成交总价' : '上次成交', C.brief(m.key, m.last.v), [`${date(m.last.ts)} 的帖子`, C.took(m.last)].filter(Boolean).join('，')),
        full && cell(m.key === 'price' ? '全部总价平均' : '全部成交平均', C.brief(m.key, m.mean), `${m.total} 笔，已剔除离群`)),
      d && h('dl', { class: 'market' },
        h('div', {}, h('dt', {}, '成交'), h('dd', {}, glue(dealText(d)))),
        (c.others || []).map((o) => h('div', { 'data-k': o.pool }, h('dt', {}, C.NAME[o.pool]), h('dd', {}, glue(`${o.head}，${o.name ? `${o.name} ` : ''}${o.show}`))))),
      h('p', { class: 'why' }, c.state !== 'open' && c.verdict ? `按现有样本属于“${c.verdict}”。` : '', glue(c.reason), c.model?.note ? ` ${c.model.note}` : ''),
      sum && h('p', { class: 'hint' }, `${sum}。`),
      h('div', { class: 'acts' },
        sure && btn('机型不对', () => go(k, { pick: !u.pick }), { 'aria-pressed': String(!!u.pick) }),
        btn('价格不对', () => { edit = { k, focus: 'total' }; render(); }),
        canCalc && btn(u.calc ? '收起试算' : '试算剩余价值', () => go(k, { calc: !u.calc }), { class: u.calc ? '' : 'main', 'aria-pressed': String(!!u.calc) }),
        real && btn('机型库 ↗', () => openLibrary(`lib?m=${encodeURIComponent(c.model.id)}`), { class: 'bare' })),
      (!sure || u.pick || c.kinN > 0) && picker(c, k, x),
      canCalc && u.calc && calcBox(c, k, x),
      real && [h('div', { class: 'folds' }, btn(`历史价格${(c.mid?.key === 'price' ? c.priceN : c.n || c.priceN) ? ` ${c.mid?.key === 'price' ? c.priceN : c.n || c.priceN} 条` : ''}`, () => go(k, { history: !u.history }), { class: 'fold', 'aria-expanded': String(!!u.history) }), btn('机型资料', () => go(k, { about: !u.about }), { class: 'fold', 'aria-expanded': String(!!u.about) })),
        u.about && about(c, k), u.history && h('div', { class: 'history' }, history(c, k)),
        h('div', { class: 'foot' }, h('span', {}, '这款机型'), voteRow('model', c.model.id, c.votes, data.votes[c.model.id]?.v, ['好价', '避雷']))]);
  }

  function view(x) {
    const { v } = x, n = v.cards.length, b = v.bundle, fixed = data.fixes[x.id], restore = fixed && btn('恢复自动识别', () => change({}, [`f:${x.id}`], '已恢复自动识别'));
    const REL = { or: `想收 ${n} 款，任选其一`, all: `${n} 款打包`, sep: `${n} 款分开出` }, buy = v.side === 'buy';
    const head = (n > 1 || v.unsplit) && h('div', { class: 'whole' }, h('h2', {}, v.unsplit ? '好几台一起，标题没写全' : v.side === 'rent' ? `出租 ${n} 款` : n > 1 && v.relation === 'all' && buy ? `想收 ${n} 款，要一整组` : REL[v.relation] || `${n} 款`),
      b && h('p', {}, h('strong', {}, b.price != null ? C.yuan(b.price) : b.premium != null ? C.brief('premium', b.premium) : C.brief('ratio', b.ratio || 1)), v.shared ? ' 对每一款都适用，没说各是多少。' : b.price != null ? ` 是${n > 1 ? `${b.n} 台` : '整帖'}的总价${b.each != null ? `，平均每台 ${C.yuan(b.each)}` : ''}。没写各台多少钱，所以不分别评价。` : ` 是${n > 1 ? `${b.n} 台` : '整帖'}合计的溢价，不分摊到单台。`));
    const seller = x.author;
    return [offline && h('p', { class: 'note' }, '服务器连不上，暂用安装包里的行情。投票和最新成交要等恢复后才有。'), head, v.cards.map((c, k) => card(c, k, x)),
      h('section', { class: 'end' }, seller && h('div', { class: 'foot' }, h('span', {}, `卖家 ${seller}`), voteRow('seller', seller, seen[seller], { good: 1, bad: -1 }[data.sellers[seller]?.v], ['靠谱', '避雷'])),
        h('div', { class: 'acts' }, btn('这帖不是卖服务器的', () => change({ [`f:${x.id}`]: { ...fixed, kind: 'other' } }, [], '已标为不是服务器', { kind: 'fix', post: x.id, title: x.title, value: { kind: 'other' } })), restore, btn('打开机型库', () => openLibrary('lib'))))];
  }

  function render() {
    const x = posts.get(openId); if (!x || !x.v) return closePanel();
    const top = panel && panel.dataset.id === openId ? panel.querySelector('.body').scrollTop : 0, had = panel?.dataset.edit === '1', at = root.activeElement, mark = at && [...panel.querySelectorAll('button')].indexOf(at);
    const ids = x.solo ? [] : navIds(), idx = ids.indexOf(openId);
    const next = h('div', { class: 'panel', tabindex: '-1', role: 'dialog', 'aria-label': 'VPS 行情与纠错', 'data-id': openId, 'data-edit': edit ? '1' : '0' },
      h('div', { class: 'bar' },
        ids.length > 1 && btn('‹', () => stepPanel(-1), { class: 'step', disabled: idx <= 0, title: '上一帖 (Alt+↑)', 'aria-label': '上一帖' }),
        ids.length > 1 && btn('›', () => stepPanel(1), { class: 'step', disabled: idx < 0 || idx >= ids.length - 1, title: '下一帖 (Alt+↓)', 'aria-label': '下一帖' }),
        h('p', { title: x.title }, x.title),
        !x.solo && h('a', { class: 'jump', href: `/post-${x.id}-1`, target: '_blank', rel: 'noopener', title: '新标签打开原帖' }, '原帖 ↗'),
        h('button', { type: 'button', class: 'close', 'aria-label': '关闭', onclick: closePanel }, '×')),
      h('div', { class: 'body' }, edit ? form(x, edit) : view(x)));
    if (panel) panel.replaceWith(next); else root.append(next);
    panel = next; panel.querySelector('.body').scrollTop = edit || had ? 0 : top;
    if (edit) { const f = edit.focus && panel.querySelector(`[name="${edit.focus}"]`); (f || panel).focus(); } else if (mark >= 0) panel.querySelectorAll('button')[mark]?.focus({ preventScroll: true });
  }

  // ---------- 纠错 ----------
  function form(x, { k }) {
    const many = x.v.cards.length > 1, auto = C.parse(x.title, x.body, null, data.ctx), now = C.parse(x.title, x.body, S.fixFor(data, x.id, x.title, x.body)), one = now.items[k] || {}, base = auto.items[k] || {}, was = data.fixes[x.id] || {};
    const draft = { kind: now.kind === 'dedi' ? 'dedi' : now.kind === 'vps' || !x.v.tag ? 'vps' : 'other', side: now.side === 'buy' ? 'buy' : 'sell', state: now.state };
    if (!names) { names = new Map(C.MODELS.filter((m) => !m.vague).map((m) => [m.name, m.id])); S.call('/api/models?limit=300').then((r) => { for (const m of r.data?.models || OFF.models()) if (!names.has(m.name)) names.set(m.name, m.id); const dl = panel?.querySelector('datalist'); dl && dl.replaceChildren(...options()); }); }
    if (one.model && !names.has(one.model.name)) names.set(one.model.name, one.model.id);
    const options = () => [...names.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN')).map((n) => h('option', { value: n }));
    const curs = (name, value) => h('select', { name, 'aria-label': '币种' }, Object.keys(C.RATES).map((c) => h('option', { value: c, selected: c === value }, c)));
    const field = (name, value, more = {}) => h('input', { name, value: String(value ?? ''), inputmode: 'decimal', autocomplete: 'off', ...more });
    const seg = (key, opts) => { const box = h('div', { class: 'seg', role: 'group' }); for (const [val, text] of opts) box.append(btn(text, (e) => { draft[key] = val; box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); update(); }, { 'aria-pressed': String(draft[key] === val) })); return box; };
    const own = one.total ? (one.residual != null ? null : one.premium) : one.premium;
    const vps = h('div', { class: 'grid' },
      !many && h('fieldset', {}, h('legend', {}, '买卖'), seg('side', [['sell', '出售'], ['buy', '求购']])),
      h('label', {}, '机型', h('input', { name: 'model', list: 'nsp-models', value: one.model ? one.model.name : '', placeholder: '选已有机型；没有就写名字，会交给维护者', autocomplete: 'off' })), h('datalist', { id: 'nsp-models' }, options()),
      h('div', { class: 'pair' }, h('label', {}, '总价', h('div', { class: 'join' }, field('total', one.total?.amount), curs('totalCur', one.total?.cur || 'CNY'))), h('label', {}, '溢价（元，折价填负数）', field('premium', own))),
      !many && [h('div', { class: 'pair' }, h('label', {}, '续费', h('div', { class: 'join' }, field('renew', one.renew?.amount), curs('renewCur', one.renew?.cur || (one.brand && C.BRAND[one.brand].cur) || 'USD'))), h('label', {}, '续费周期', h('select', { name: 'months' }, [1, 3, 6, 12, 24, 36].map((n) => h('option', { value: String(n), selected: n === (one.renew?.months || one.months || 12) }, per(n)))))),
        h('label', {}, '到期日', h('input', { name: 'expiry', type: 'date', value: one.expiry || '' })), h('fieldset', {}, h('legend', {}, '状态'), seg('state', [['open', '在售'], ['pending', '交易中'], ['done', '已成交']]))]);
    const phrase = h('input', { name: 'phrase', value: C.phraseFor(auto), autocomplete: 'off' }), teach = h('input', { type: 'checkbox', name: 'teach' }), hit = h('span', { class: 'hint' }), teachText = h('span', {}), more = h('div', { hidden: true }, h('label', {}, '标题同时包含这些词（空格隔开）', phrase), hit);
    const preview = h('p', { class: 'note', 'aria-live': 'polite', hidden: true }), err = h('p', { class: 'err', role: 'alert' });
    const el = h('form', { onsubmit: save, oninput: update }, !many && h('fieldset', {}, h('legend', {}, '这帖卖的是'), seg('kind', [['vps', 'VPS'], ['dedi', '独服'], ['other', '都不是']])), vps, !many && [h('label', { class: 'check' }, teach, teachText), more], preview, err,
      h('div', { class: 'acts' }, h('button', { type: 'submit', class: 'main' }, '保存'), btn('取消', () => { if (x.v.tag) { edit = null; render(); } else closePanel(); }), data.fixes[x.id] && btn('恢复自动识别', () => change({}, [`f:${x.id}`], '已恢复自动识别'))), h('p', { class: 'hint' }, data.settings.share ? '本机立刻生效，同时提交给维护者，通过后所有人都能用上。' : '只在本机生效。想提交给维护者，可在设置里打开。'));
    const val = (n) => el.elements[n]?.value.trim() ?? '', number = (n) => { const s = val(n).replace(/[,，]/g, ''); return s === '' ? null : Number(s); }, same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

    // 只记下真正改过的字段，其余继续跟随自动识别。
    function collect() {
      if (draft.kind === 'other') return { fix: { kind: 'other' } };
      const fix = {}, total = number('total'), premium = number('premium'), renew = number('renew'), name = val('model');
      if ([total, premium, renew].some(Number.isNaN)) return { error: '价格只能填数字。' };
      if (total < 0 || renew < 0) return { error: '总价和续费不能是负数。' };
      const tm = total == null ? null : { amount: total, cur: val('totalCur') };
      if (!same(tm, base.total)) fix.total = tm;
      if (premium != null ? premium !== base.premium : !tm && base.premium != null) fix.premium = premium;
      let fresh = ''; if (name && name !== base.model?.name) { const id = names.get(name); if (id) fix.model = id; else fresh = name; }
      if (many) return { fix: Object.keys(fix).length ? { ...was, items: { ...was.items, [k]: fix } } : was, name, fresh };
      if (auto.kind !== draft.kind) fix.kind = draft.kind; if (draft.side !== auto.side) fix.side = draft.side; if (draft.state !== auto.state) fix.state = draft.state;
      const rm = renew == null ? null : { amount: renew, cur: val('renewCur'), months: Number(val('months')) };
      if (!same(rm, base.renew)) { fix.renew = rm; if (rm) fix.months = rm.months; } if (!same(val('expiry') || null, base.expiry)) fix.expiry = val('expiry') || null;
      return { fix, name, fresh };
    }
    function update() {
      vps.hidden = draft.kind === 'other'; teachText.textContent = draft.kind !== 'other' ? '以后同类标题都归到这个机型' : '以后同类标题都不算服务器'; more.hidden = !teach.checked;
      if (teach.checked) { const n = [...posts.values()].filter((o) => C.ruleHits({ phrase: phrase.value }, o.title)).length; hit.textContent = phrase.value.trim() ? `本页有 ${n} 帖符合` : '至少写一个词'; }
      const c = collect(); err.textContent = c.error || ''; if (c.error || draft.kind === 'other') { preview.hidden = true; return; }
      const q = C.parse(x.title, x.body, { ...c.fix, kind: draft.kind }, data.ctx).items[k] || {}, parts = [q.price != null && `总价 ${C.yuan(q.price)}`, q.residual != null && `剩余价值 ${C.yuan(q.residual)}`, q.premium != null && C.plus(q.premium)].filter(Boolean);
      preview.hidden = !parts.length; preview.textContent = parts.join('，');
    }
    async function save(e) {
      e.preventDefault(); const c = collect(); if (c.error) { err.textContent = c.error; return; }
      const model = c.fix.model || base.model?.id;
      if (teach.checked && !phrase.value.trim()) { err.textContent = '写上标题里要包含的词。'; phrase.focus(); return; }
      if (teach.checked && draft.kind !== 'other' && (!model || c.fresh)) { err.textContent = '先选一个已有机型。'; el.elements.model.focus(); return; }
      if (c.fresh) { const r = await S.call('/api/correct', { kind: 'model', post: x.id, title: x.title, value: { name: c.fresh }, voter: await S.who(data) }); if (r.error) { err.textContent = `新机型没有提交成功：${r.error}`; return; } }
      const patch = {}, drop = [], n = Object.keys(c.fix).length;
      if (n) patch[`f:${x.id}`] = c.fix; else if (data.fixes[x.id]) drop.push(`f:${x.id}`);
      const rule = teach.checked && { phrase: phrase.value.trim().slice(0, 40), ...(draft.kind !== 'other' ? { model } : { kind: 'other' }) }; if (rule) patch[`r:${Date.now().toString(36)}`] = { ...rule, ts: Date.now() };
      if (!Object.keys(patch).length && !drop.length) { edit = null; render(); if (c.fresh) toast(`“${c.fresh}”已交给维护者，收录前先不显示行情`); return; }
      await change(patch, drop, rule ? '已保存，同类标题一起改了' : '已保存', rule ? { kind: 'rule', post: x.id, title: x.title, value: rule } : n ? { kind: 'fix', post: x.id, title: x.title, value: c.fix } : null);
    }
    queueMicrotask(update);
    return [h('h2', {}, x.v.tag ? many ? `改第 ${k + 1} 台：${one.model?.name || '机型没认出来'}` : '改识别结果' : '这帖是什么？'), el];
  }

  // ---------- 启动 ----------
  dark();
  const solo = readPost();
  let told = !!(await S.get('told')).told;
  const first = [...readRows(document), ...(solo ? [solo] : [])]; paintBar(); take(first);

  // 第一次读到正文价格时先说明，从下一帖起才保存。
  if (solo && posts.get(solo)?.body && data.settings.share && !told) { await S.set({ told: true }); toast('从下一帖起，你打开帖子时读到的价格和到期日会存到服务器，让大家在列表里也能看到。不存正文原文，不带你的账号，也看不出你还看过哪些帖。', async () => { await S.set({ settings: { ...data.settings, share: false } }); }, '不共享'); }

  let queue = new Set(), timer = 0;
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains('nsp-tag') && (n.matches('.post-list-item, .post-list') || n.querySelector?.('.post-list-item'))) queue.add(n);
    if (queue.size && !timer) timer = setTimeout(() => { const roots = [...queue]; queue = new Set(); timer = 0; take(roots.filter((r) => r.isConnected).flatMap(readRows)); }, 120);
  }).observe(document.body, { childList: true, subtree: true });
  for (const el of [document.body, document.documentElement]) new MutationObserver(() => setTimeout(dark, 60)).observe(el, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  const listed = (doc) => [...doc.querySelectorAll('.post-list-item')].map((li) => readRow(li, true)).filter(Boolean), wake = () => { globalThis.NSPScan.wake(listed).catch((e) => console.warn('[NS 价签] 翻页', e)); };
  setTimeout(wake, 3000);
  chrome.storage.onChanged.addListener((c) => { if (c.scan && c.scan.newValue?.on && !c.scan.oldValue?.on) wake(); });
  chrome.storage.onChanged.addListener((c) => { if (!own && Object.keys(c).some((k) => k !== 'who' && k !== 'scan' && k !== 'told')) { clearTimeout(reload.t); reload.t = setTimeout(reload, 200); } });
  document.addEventListener('keydown', (e) => {
    if (!panel) return;
    if (e.key === 'Escape') { e.stopPropagation(); if (edit && posts.get(openId)?.v.tag) { edit = null; render(); panel.focus(); } else closePanel(); }
    else if (!edit && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); stepPanel(e.key === 'ArrowUp' ? -1 : 1); }
  }, true);
})();
