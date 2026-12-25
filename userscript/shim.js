// 油猴版的适配层：用油猴管理器的接口实现扩展代码用到的几个 chrome.* 方法，业务代码和扩展完全相同。
// 由 userscript.mjs 拼进 ns-price.user.js；FILES、VERSION、PAGE、runManage 来自拼好的文件。
const hub = new Set(); // 存储变化的监听者
const SYNC = '_sync'; // 每次写入后更新这个键，让其他标签页知道改了什么
const store = {
  async get(keys) {
    const names = keys == null ? GM_listValues().filter((k) => k !== SYNC) : [].concat(keys), out = {};
    for (const k of names) { const v = GM_getValue(k); if (v !== undefined) out[k] = v; }
    return out;
  },
  async set(patch) {
    const changes = {};
    for (const [k, v] of Object.entries(patch)) { changes[k] = { oldValue: GM_getValue(k), newValue: v }; GM_setValue(k, v); }
    tell(changes);
  },
  async remove(keys) {
    const changes = {};
    for (const k of [].concat(keys)) { changes[k] = { oldValue: GM_getValue(k) }; GM_deleteValue(k); }
    tell(changes);
  },
};
const emit = (changes) => hub.forEach((fn) => fn(changes, 'local'));
function tell(changes) {
  if (!Object.keys(changes).length) return;
  setTimeout(() => emit(changes), 0);
  GM_setValue(SYNC, { changes, at: `${Date.now()} ${Math.random()}` });
}
GM_addValueChangeListener(SYNC, (name, before, now, remote) => { if (remote && now) emit(now.changes); });

const dataUrl = (p) => `data:${FILES[p][0]};base64,${FILES[p][1]}`;
// 内置文件从脚本里取，本站页面用浏览器自己的请求，价签服务器走油猴接口（不带 Cookie）。
function fetch(target, options = {}) {
  const link = new URL(target, location.href);
  if (link.protocol === 'data:') { const [head, body] = target.split(','); return Promise.resolve(new Response(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)), { headers: { 'content-type': head.slice(5, -7) } })); }
  if (link.origin === location.origin) return window.fetch(link.href, options);
  return new Promise((done, fail) => {
    const stop = () => fail(new Error('网络断了'));
    GM_xmlhttpRequest({
      url: link.href, method: options.method || 'GET', headers: options.headers, data: options.body, anonymous: true, timeout: 8000,
      onload: (r) => done({ ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => JSON.parse(r.responseText) }),
      onerror: stop, ontimeout: stop, onabort: stop,
    });
  });
}

const chrome = {
  storage: { local: store, onChanged: { addListener: (fn) => hub.add(fn) } },
  runtime: {
    id: 'userscript',
    getURL: dataUrl,
    getManifest: () => ({ version: VERSION, userscript: true }),
    async sendMessage(msg) {
      if (msg.api) return scope.NSPCall(msg.api, msg.body);
      if (msg.manage) { openManage(msg.manage); return { ok: true }; }
      return { error: '油猴版没有这个功能' };
    },
  },
};

// 机型库等页面：扩展里是单独的标签页，这里放进盖住当前页的内嵌框，样式和站点互不影响。
let closeManage = null;
function openManage(hash) {
  closeManage?.();
  const frame = document.createElement('iframe'), added = [], overflow = document.documentElement.style.overflow, from = document.activeElement;
  frame.id = 'nsp-manage'; frame.title = 'NodeSeek VPS 价签：机型库与设置';
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483600;color-scheme:normal'; frame.style.background = /dark=1/.test(hash) ? '#1a1b26' : '#fcf8f2'; // 样式到位前先铺底色，深色站点不闪白
  frame.srcdoc = '<!doctype html><html lang="zh-CN"><head></head><body></body></html>'; // 必须带 doctype，否则按旧式排版，手机宽度会错位
  document.documentElement.append(frame); document.documentElement.style.overflow = 'hidden';
  closeManage = () => { added.forEach((fn) => hub.delete(fn)); frame.remove(); document.documentElement.style.overflow = overflow; closeManage = null; from?.focus?.({ preventScroll: true }); };
  frame.addEventListener('load', () => {
    const win = frame.contentWindow, doc = win.document;
    const style = doc.createElement('style'), view = doc.createElement('meta');
    view.name = 'viewport'; view.content = 'width=device-width,initial-scale=1';
    style.textContent = PAGE.css.replace(/url\((art\/[^)]+)\)/g, (_, p) => `url("${dataUrl(p)}")`);
    doc.head.append(view, style); doc.body.innerHTML = PAGE.html;
    const close = doc.createElement('button');
    close.type = 'button'; close.className = 'theme-btn'; close.id = 'close-btn'; close.textContent = '× 返回帖子'; close.addEventListener('click', () => closeManage?.());
    doc.querySelector('.hdr-meta').append(close);
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeManage?.(); });
    const own = { ...chrome, storage: { ...chrome.storage, onChanged: { addListener: (fn) => { hub.add(fn); added.push(fn); } } } };
    // 内嵌框没有自己的网址，页内切换只改这里的 hash。
    const place = { hash: `#${hash}` }, past = { replaceState: (state, title, to) => { place.hash = to; } };
    runManage(win, doc, place, past, own);
    close.focus({ preventScroll: true });
  }, { once: true });
}

for (const [name, tab] of [['机型库', 'lib'], ['我的纠错', 'fix'], ['设置', 'set']]) GM_registerMenuCommand(name, () => openManage(`${tab}?dark=${document.documentElement.hasAttribute('data-nsp-dark') ? 1 : 0}`));
