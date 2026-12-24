// 慢速翻页：在你自己打开的 NodeSeek 标签页里，一页一页读交易列表，把“已出”的标题交给服务器。
// 只有填了维护口令才能用。遇到验证、报错或读不到帖子就停下，不重试、不绕过。
(function (root) {
  'use strict';
  const S = root.NSPStore, KEY = 'scan', LAST = 100, DAILY = 10, DAY = 864e5; // 站点最多翻到第 100 页
  const GAP = [12000, 22000]; // 两页之间随机等 12 到 22 秒
  const read = async () => (await S.get(KEY))[KEY] || {}, save = async (patch) => S.set({ [KEY]: { ...(await read()), ...patch, at: Date.now() } });
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

  async function page(n, rowsOf) {
    let res; try { res = await fetch(`/categories/trade/page-${n}`, { credentials: 'same-origin', signal: AbortSignal.timeout(30000) }); } catch { return { error: '网络断了，已停下' }; }
    if (res.status === 403 || res.status === 429 || res.status === 503) return { error: `NodeSeek 要求验证或嫌太快（${res.status}），已停下。先打开交易列表确认能正常看，过一会再继续` };
    if (!res.ok) return { error: `NodeSeek 返回 ${res.status}，已停下` };
    const rows = rowsOf(new DOMParser().parseFromString(await res.text(), 'text/html'));
    return rows.length ? { rows } : { error: '这一页没有读到帖子，可能是登录失效或站点改版，已停下' };
  }

  async function run(rowsOf) {
    for (;;) {
      const s = await read(); if (!s.on) return;
      if (s.next > s.to) { await save({ on: false, last: Date.now(), next: 1, msg: '' }); return; }
      const got = await page(s.next, rowsOf); if (got.error) { await save({ on: false, msg: got.error }); return; }
      const r = await S.call('/api/tag', { posts: got.rows.map((x) => ({ id: x.id, t: x.title, a: x.author || undefined })), share: true });
      if (r.error) { await save({ on: false, msg: `价签服务器没有收下：${r.error}` }); return; }
      const now = await read(); // 等待期间可能点了停止
      await save({ next: s.next + 1, seen: (now.seen || 0) + got.rows.length, changed: (now.changed || 0) + r.data.changed, msg: '' });
      if (s.next < s.to) await wait(GAP[0] + Math.random() * (GAP[1] - GAP[0]));
    }
  }

  let waiting = false;
  root.NSPScan = {
    LAST, KEY,
    // 开了好几个标签页时，浏览器锁保证只有一个在翻；它关掉后下一个接着翻。
    async wake(rowsOf) {
      const { settings = {} } = await S.get('settings'), s = await read(); if (!settings.token || waiting) return;
      if (!s.on && s.daily && !s.msg && Date.now() - (s.last || 0) > DAY) await save({ on: true, next: 1, to: DAILY, seen: 0, changed: 0 }); else if (!s.on) return;
      waiting = true; try { await navigator.locks.request('nsp-scan', () => run(rowsOf)); } finally { waiting = false; }
    },
  };
})(self);
