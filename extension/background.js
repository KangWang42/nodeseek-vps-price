// 后台只做两件事：替页面访问价签服务器、打开机型库。翻页读列表在 scan.js，只由维护者手动开启。
importScripts('dict.js', 'core.js', 'store.js');
let rest = 0, failed = 0;
async function call(path, body) {
  const { settings = {} } = await chrome.storage.local.get('settings'), base = (settings.api || NSPStore.API).replace(/\/+$/, '');
  if (Date.now() < rest && path === '/api/tag') return { error: '服务器暂时连不上' }; // 连不上时先歇一会，页面直接用离线行情
  const ask = () => fetch(base + path, { method: body ? 'POST' : 'GET', credentials: 'omit', signal: AbortSignal.timeout(8000), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(settings.token ? { authorization: `Bearer ${settings.token}` } : {}) }, body: body && JSON.stringify(body) });
  try {
    // 刚开浏览器时第一次连接偶尔会断，隔一会再试一次；投票和纠错不重发。
    const res = await ask().catch((e) => { if (body && path !== '/api/tag') throw e; return new Promise((r) => { setTimeout(r, 700); }).then(ask); });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) { if (res.status === 429 || res.status >= 500) rest = Date.now() + 3e4; return { error: (data && data.error) || `服务器返回 ${res.status}` }; }
    failed = 0; rest = 0;
    return { data };
  } catch { failed += 1; rest = Date.now() + Math.min(3e5, 15e3 * 2 ** failed); return { error: '服务器暂时连不上' }; }
}
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.runtime.onMessage.addListener((msg, from, reply) => {
  if (msg && typeof msg.api === 'string' && msg.api.startsWith('/api/')) { call(msg.api, msg.body).then(reply); return true; }
  if (msg && msg.manage) {
    const tab = from.tab; // 在当前标签页旁边新开，不复用别的窗口里已有的那个，免得看起来没反应
    chrome.tabs.create({ url: chrome.runtime.getURL(`manage.html#${msg.manage}`), ...(tab ? { index: tab.index + 1, windowId: tab.windowId } : {}) }).then(() => reply({ ok: true }), (e) => reply({ error: e.message }));
    return true;
  }
  return false;
});
