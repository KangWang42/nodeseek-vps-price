import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { packCrx, updateXml, extIdOf } from '../crx.mjs';

test('CRX3 签名包结构合法、扩展 ID 稳定且 updates.xml 格式正确', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'der' },
  });
  const zip = Buffer.from('PK\x05\x06' + '\x00'.repeat(18), 'binary');
  const { id, crx } = packCrx(zip, privateKey);
  assert.match(id, /^[a-p]{32}$/);
  assert.equal(id, extIdOf(publicKey));
  assert.equal(crx.subarray(0, 4).toString('ascii'), 'Cr24');
  assert.equal(crx.readUInt32LE(4), 3);
  const hLen = crx.readUInt32LE(8);
  assert.ok(hLen > 300);
  assert.deepEqual(crx.subarray(12 + hLen), zip);
  const xml = updateXml(id, '2.7.2', 'https://ns.alol.im/ext/ns-price-2.7.2.crx');
  assert.match(xml, new RegExp(`appid='${id}'`));
  assert.match(xml, /version='2\.7\.2'/);
});
