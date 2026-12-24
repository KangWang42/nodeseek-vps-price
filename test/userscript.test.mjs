import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { userscript, LIMIT } from '../userscript.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), text = userscript(ROOT);
const meta = Object.groupBy([...text.split('// ==/UserScript==')[0].matchAll(/^\/\/ @(\S+) *(.*)$/gm)], (m) => m[1]);

test('油猴脚本能解析，版本和扩展一致，不超过 Greasy Fork 上限', () => {
  new vm.Script(text);
  assert.equal(meta.version[0][2], JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8')).version);
  assert.ok(Buffer.byteLength(text) < LIMIT);
});
test('用到的油猴接口都声明了权限', () => {
  const used = new Set(fs.readFileSync(path.join(ROOT, 'userscript/shim.js'), 'utf8').match(/GM_\w+/g)); used.add('GM_addStyle');
  assert.deepEqual([...used].sort(), meta.grant.map((m) => m[2]).sort());
});
test('仓库里的油猴脚本是最新生成的', () => {
  assert.ok(fs.readFileSync(path.join(ROOT, 'userscript/ns-price.user.js'), 'utf8').replace(/\r\n/g, '\n') === text, '源文件改过但没有重新运行 node ns.mjs build');
});
