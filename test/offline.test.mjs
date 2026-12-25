// 离线行情：平时不花时间，第一次用才建索引；结果格式和服务器一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { compile } from '../ns.mjs';

const day = Math.floor(Date.now() / 864e5), row = (id, premium, sold = 1, months = 12) => [`${id}#0`, 'dmit-lax-pro-wee', months, 0, sold, null, null, premium, null, 200, day - 3, `【出】dmit wee 溢价${premium}`, '', 0];
function load(rows) {
  let read = 0; const box = { NSP: createRequire(import.meta.url)('../extension/core.js')(compile().dict), get NSP_SNAPSHOT() { read += 1; return rows; } };
  new vm.Script(fs.readFileSync(new URL('../extension/offline.js', import.meta.url), 'utf8')).runInNewContext({ self: box });
  return { OFF: box.NSPOffline, reads: () => read };
}

test('离线行情第一次用时才建索引，之后不再重建', () => {
  const { OFF, reads } = load([row(1, 700), row(2, 720), row(3, 740)]); assert.equal(reads(), 0);
  const v = OFF.tag([{ id: '9', t: '【出】dmit lax pro wee 年付 溢价800' }]).posts['9']; assert.equal(reads(), 1);
  assert.equal(v.cards[0].model.id, 'dmit-lax-pro-wee'); assert.equal(v.cards[0].mid.median, 720); assert.deepEqual([...v.cards[0].cycles], [12]);
  OFF.detail('dmit-lax-pro-wee', '9'); OFF.models(); assert.equal(reads(), 1);
});
test('离线详情按周期分开，周期从短到长', () => {
  const { OFF } = load([row(1, 700), row(2, 20, 1, 3), row(3, 10, 0, 1)]), d = OFF.detail('dmit-lax-pro-wee');
  assert.deepEqual([...d.cohorts].map((c) => c.months).filter((m) => m > 0), [1, 3, 12]); assert.equal(OFF.detail('没有这款'), null);
});
