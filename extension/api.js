// 访问价签服务器。扩展在后台里用，油猴版在页面里用，重试和歇息的规则只写在这里。
(function (root) {
  'use strict';
  let rest = 0, failed = 0;
  // 返回 { data } 或 { error }。
  root.NSPCall = async function call(path, body) {
    const { settings = {} } = await chrome.storage.local.get('settings'), base = (settings.api || root.NSPStore.API).replace(/\/+$/, '');
    if (Date.now() < rest && path === '/api/tag') return { error: '服务器暂时连不上' }; // 连不上时先歇一会，页面直接用离线行情
    const ask = () => fetch(base + path, { method: body ? 'POST' : 'GET', credentials: 'omit', signal: AbortSignal.timeout(8000), headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(settings.token ? { authorization: `Bearer ${settings.token}` } : {}) }, body: body && JSON.stringify(body) });
    try {
      // 刚开浏览器时第一次连接偶尔会断，服务器更新时有一两秒答不上来，都隔一会再试一次；投票和纠错不重发。
      const safe = !body || path === '/api/tag', again = () => new Promise((r) => { setTimeout(r, 900); }).then(ask);
      let res = await ask().catch((e) => { if (!safe) throw e; return again(); });
      if (safe && res.status >= 502 && res.status <= 504) res = await again();
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { if (res.status === 429 || res.status >= 500) rest = Date.now() + 3e4; return { error: (data && data.error) || `服务器返回 ${res.status}` }; }
      failed = 0; rest = 0;
      return { data };
    } catch { failed += 1; rest = Date.now() + Math.min(3e5, 15e3 * 2 ** failed); return { error: '服务器暂时连不上' }; }
  };
})(self);
