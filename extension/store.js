// 本机只存你自己的东西，每条一个键，多个标签页同时写入互不覆盖。
// f:单帖纠正 r:同类标题规则 w:俗称 a:机型合并 v:我对机型的投票 s:我对卖家的投票
(function (root) {
  'use strict';
  const PREFIX = { f: 'fixes', r: 'rules', w: 'words', a: 'alias', v: 'votes', s: 'sellers' }, API = 'https://ns.alol.im';
  const DEFAULTS = { tags: true, onlyGood: false, hint: true, share: true, api: '', token: '' };
  const C = root.NSP;

  function shape(all) {
    const d = { settings: { ...DEFAULTS, ...all.settings }, who: all.who || '' };
    for (const k of Object.values(PREFIX)) d[k] = {};
    for (const [k, v] of Object.entries(all)) if (k[1] === ':' && PREFIX[k[0]]) d[PREFIX[k[0]]][k.slice(2)] = v;
    d.ctx = { rules: Object.entries(d.rules).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts), words: Object.values(d.words), alias: d.alias };
    d.mine = d.ctx.rules.length + d.ctx.words.length + Object.keys(d.alias).length > 0;
    return d;
  }

  root.NSPStore = {
    PREFIX, API, shape,
    async load() { return shape(await chrome.storage.local.get(null)); },
    set(patch) { return chrome.storage.local.set(patch); },
    get(keys) { return chrome.storage.local.get(keys); },
    // 写入前留底，返回的函数把这几个键恢复原样。
    async change(patch, drop = []) {
      const keys = [...Object.keys(patch), ...drop], before = await chrome.storage.local.get(keys);
      if (drop.length) await chrome.storage.local.remove(drop);
      if (Object.keys(patch).length) await chrome.storage.local.set(patch);
      return async () => { const gone = keys.filter((k) => !(k in before)); if (gone.length) await chrome.storage.local.remove(gone); await chrome.storage.local.set(before); };
    },
    // 你自己的规则、俗称和合并只在本机生效：换算成这一帖的纠正，随请求一起发给服务器。
    fixFor(d, id, title, body) {
      const own = d.fixes[id]; if (!d.mine) return own;
      const a = C.parse(title, body, own, d.ctx), b = C.parse(title, body, own), fix = { ...own };
      if (a.kind !== b.kind) fix.kind = a.kind;
      if (a.items.length === 1 && a.model && a.model.id !== b.model?.id) fix.model = a.model.id;
      else if (a.items.length === b.items.length) a.items.forEach((i, k) => { if (i.model && i.model.id !== b.items[k].model?.id) fix.items = { ...fix.items, [k]: { ...(fix.items || {})[k], model: i.model.id } }; });
      return Object.keys(fix).length ? fix : undefined;
    },
    // 所有网络请求都由后台发出。返回 { data } 或 { error }。
    async call(path, body) {
      try { return (await chrome.runtime.sendMessage({ api: path, body })) || { error: '后台没有响应' }; } catch (e) { return { error: chrome.runtime?.id ? e.message : '插件已自动更新，刷新页面后继续使用' }; }
    },
    // 随机编号，只用来保证一人一票，和账号无关。
    async who(d) { if (!d.who) { d.who = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join(''); await chrome.storage.local.set({ who: d.who }); } return d.who; },
  };
})(self);
