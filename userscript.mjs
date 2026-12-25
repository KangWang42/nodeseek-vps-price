// 把 extension/ 里的同一份源码拼成一个油猴脚本 userscript/ns-price.user.js。不压缩、不改写，方便 Greasy Fork 审阅。
import fs from 'node:fs';
import path from 'node:path';

const REPO = 'https://github.com/KangWang42/nodeseek-vps-price';
const MIME = { '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.css': 'text/css' };
export const LIMIT = 2 * 1024 * 1024; // Greasy Fork 单个脚本的上限

export function userscript(root) {
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n').trimEnd(), ext = (f) => read('extension', f);
  const mf = JSON.parse(ext('manifest.json')), page = mf.content_scripts[0], manageCss = ext('manage.css'), html = ext('manage.html');
  const b64 = (f) => [MIME[path.extname(f)], fs.readFileSync(path.join(root, 'extension', f)).toString('base64')];
  // 只带实际引用到的素材
  const art = [...new Set([manageCss, ext('content.js')].flatMap((t) => t.match(/art\/[\w.-]+\.(?:woff2|webp|png)/g) || []))].sort();
  const files = Object.fromEntries(['panel.css', ...art].map((f) => [f, b64(f)]));
  const body = html.match(/<body>([\s\S]*?)<script /)[1].trim();
  // 内容脚本的顺序以 manifest.json 为准，api.js 顶替扩展的后台
  const modules = page.js.filter((f) => f !== 'content.js').flatMap((f) => (f === 'store.js' ? [f, 'api.js'] : [f]));
  const wrap = (f) => `// ===== extension/${f} =====\n(function (self, globalThis) {\n${ext(f)}\n})(scope, scope);\n`;
  const meta = [
    ['name', mf.name], ['namespace', REPO], ['version', mf.version],
    ['description', '给 NodeSeek 交易帖标上 VPS 行情：成交价、挂牌价、求购价和续费价，认错了可以当场改。为计算价签，会把交易帖的编号、标题、发帖人和正文里的价格、到期日发给 ns.alol.im，默认保存下来供所有人对照，可在设置里关掉；标题没写清哪家或一帖几台时，另带正文里写了商家的那几行，只算这一次，不保存；不发送账号和 Cookie。'],
    ['author', 'KangWang42'], ['license', 'MIT'], ['homepageURL', REPO], ['supportURL', `${REPO}/issues`],
    ['icon', `data:image/png;base64,${b64('art/icon32.png')[1]}`],
    ...page.matches.map((m) => ['match', m]), ['connect', 'ns.alol.im'],
    ...['GM_addStyle', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_addValueChangeListener', 'GM_registerMenuCommand', 'GM_xmlhttpRequest'].map((g) => ['grant', g]),
    ['antifeature', 'tracking 默认用你看到的交易帖标题更新公共成交状态，并把纠错交给维护者，不含账号信息，可在设置里关闭'],
    ['run-at', 'document-idle'], ['noframes', ''],
  ];
  const out = `// ==UserScript==
${meta.map(([k, v]) => `// @${k.padEnd(12)} ${v}`.trimEnd()).join('\n')}
// ==/UserScript==

// 由 node ns.mjs build 从 ${REPO} 的 extension/ 生成，不要手改；要改请改仓库里的源文件。
// 代码和词库采用 MIT 许可；内嵌的像素图保留权利。
// 内嵌字体是 Fusion Pixel Font 的子集，Copyright (c) 2022, TakWolf，采用 SIL OFL 1.1，
// 完整许可与其他字体来源：${REPO}/blob/main/extension/art/station-font-license.txt

(function () {
'use strict';
const scope = {}, VERSION = ${JSON.stringify(mf.version)};
// 内嵌的样式、图片和字体：[类型, base64]
const FILES = ${JSON.stringify(files, null, 1)};
const PAGE = { css: ${JSON.stringify(manageCss)}, html: ${JSON.stringify(body)} };

// ===== userscript/shim.js =====
${read('userscript', 'shim.js')}

GM_addStyle(${JSON.stringify(ext('page.css'))});

${modules.map(wrap).join('\n')}
// ===== extension/manage.js，打开机型库时才运行 =====
function runManage(window, document, location, history, chrome) {
const { NSP, NSPStore, NSPOffline, NSPScan } = scope;
${ext('manage.js')}
}

// ===== extension/content.js =====
(function (globalThis) {
${ext('content.js')}
})(scope);
})();
`;
  const size = Buffer.byteLength(out);
  if (size > LIMIT) throw new Error(`油猴脚本 ${size} 字节，超过 Greasy Fork 的 2 MB 上限`);
  return out;
}
