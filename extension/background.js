// 后台做三件事：替页面访问价签服务器、打开机型库、本地解压模式自动检测新版并静默重载。
// 翻页读列表在 scan.js，只由维护者手动开启。
importScripts('dict.js', 'core.js', 'store.js', 'api.js');
let lastCheck = 0;

async function readBuild() {
  try { return await (await fetch(chrome.runtime.getURL('build.json'), { cache: 'no-store' })).json(); } catch { return null; }
}
async function markLoaded() {
  const b = await readBuild();
  if (b?.build) await chrome.storage.session?.set({ loadedBuild: b.build }).catch(() => {});
}
chrome.runtime.onInstalled.addListener(markLoaded);
chrome.runtime.onStartup.addListener(markLoaded);

// 本机开发者模式加载解压目录时，磁盘文件更新后自动调用官方 chrome.runtime.reload()，无需手动去扩展页点刷新。
async function checkDiskUpdate() {
  const now = Date.now();
  if (now - lastCheck < 5000) return;
  lastCheck = now;
  const sess = await chrome.storage.session?.get('loadedBuild').catch(() => ({})) || {};
  const disk = await readBuild();
  if (!disk?.build) return;
  if (!sess.loadedBuild) { await chrome.storage.session?.set({ loadedBuild: disk.build }).catch(() => {}); return; }
  if (disk.build === sess.loadedBuild) return;
  const { scan = {}, _reloadedBuild = '' } = await chrome.storage.local.get(['scan', '_reloadedBuild']);
  if (scan.on || _reloadedBuild === disk.build) return; // 正在慢速翻页或已触发过同版本重载，避免打断或循环
  await chrome.storage.local.set({ _reloadedBuild: disk.build });
  setTimeout(() => chrome.runtime.reload(), 250);
}

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.runtime.onMessage.addListener((msg, from, reply) => {
  if (msg && msg.reload) { reply({ ok: true }); setTimeout(() => chrome.runtime.reload(), 80); return true; }
  if (msg && typeof msg.api === 'string' && msg.api.startsWith('/api/')) {
    NSPCall(msg.api, msg.body).then((r) => { reply(r); checkDiskUpdate(); });
    return true;
  }
  if (msg && msg.manage) {
    const tab = from.tab; // 在当前标签页旁边新开，不复用别的窗口里已有的那个，免得看起来没反应
    chrome.tabs.create({ url: chrome.runtime.getURL(`manage.html#${msg.manage}`), ...(tab ? { index: tab.index + 1, windowId: tab.windowId } : {}) }).then(() => { reply({ ok: true }); checkDiskUpdate(); }, (e) => reply({ error: e.message }));
    return true;
  }
  return false;
});
