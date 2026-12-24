// 只读 NodeSeek 官方 RSS，不登录、不带 cookie。出错就退避，最长一小时，不重试轰炸。
const plain = (s) => s.replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
export function parseRss(xml, postId) {
  return xml.split('<item>').slice(1).map((x) => {
    const get = (tag) => { const m = x.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)); return m ? plain(m[1].trim()) : ''; };
    return { id: postId(get('link')), title: get('title'), author: get('dc:creator'), cat: get('category'), ts: Date.parse(get('pubDate')) || Date.now(), text: get('description') };
  }).filter((x) => x.id && x.title);
}
export function follow(S, C, { url = 'https://rss.nodeseek.com/?category=trade', every = 45, log = console.log, fetcher = fetch } = {}) {
  const info = { ok: 0, error: '', added: 0, last: 0, wait: every };
  let timer, stopped = false, etag = '';
  async function tick() {
    try {
      const res = await fetcher(url, { headers: { 'user-agent': 'ns-price-rss/1.0', ...(etag ? { 'if-none-match': etag } : {}) }, signal: AbortSignal.timeout(15000) });
      if (res.status !== 304) {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const list = parseRss(await res.text(), C.postId);
        if (!list.length) throw new Error('RSS 里没有帖子');
        etag = res.headers.get('etag') || '';
        S.tx(() => { for (const x of list) if (!x.cat || x.cat === 'trade') { const body = x.text ? JSON.stringify({ raw: x.text.slice(0, 600) }) : null; if (S.put({ ...x, body })) info.added += 1; } });
      }
      info.ok = Date.now(); info.error = ''; info.wait = every;
    } catch (e) { info.error = String(e.message || e); info.wait = Math.min(3600, info.wait * 2); log(`RSS 读取失败：${info.error}，${info.wait} 秒后再试`); }
    info.last = Date.now();
    if (!stopped) timer = setTimeout(tick, info.wait * 1000 * (0.9 + Math.random() * 0.2));
  }
  return { info, tick, start: tick, stop: () => { stopped = true; clearTimeout(timer); } };
}
