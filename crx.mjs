// CRX3 打包签名与 Edge/Chrome 自动更新清单（updates.xml）。纯 Node 标准库，无第三方依赖。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const varint = (n) => {
  const out = [];
  let v = n >>> 0;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
};
const lenField = (num, buf) => Buffer.concat([varint((num << 3) | 2), varint(buf.length), buf]);
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };

export function crxIdOf(pubDer) {
  return crypto.createHash('sha256').update(pubDer).digest().subarray(0, 16);
}

export function extIdOf(pubDer) {
  const id = crxIdOf(pubDer);
  let out = '';
  for (const b of id) out += String.fromCharCode(97 + (b >> 4), 97 + (b & 0x0f));
  return out;
}

export function ensureKey(keyPath) {
  if (fs.existsSync(keyPath)) return fs.readFileSync(keyPath, 'utf8');
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
  return privateKey;
}

export function packCrx(zipBuf, keyPem) {
  const priv = crypto.createPrivateKey(keyPem);
  const pubDer = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
  const crxId = crxIdOf(pubDer);
  const signedHeader = lenField(1, crxId); // SignedData { crx_id = 1 }
  const payload = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'ascii'), u32(signedHeader.length), signedHeader, zipBuf]);
  const sig = crypto.sign('sha256', payload, priv);
  if (!crypto.verify('sha256', payload, crypto.createPublicKey(priv), sig)) throw new Error('CRX3 签名自检失败');
  const proof = Buffer.concat([lenField(1, pubDer), lenField(2, sig)]); // AsymmetricKeyProof
  const header = Buffer.concat([lenField(2, proof), lenField(10000, signedHeader)]); // CrxFileHeader
  return {
    id: extIdOf(pubDer),
    crx: Buffer.concat([Buffer.from('Cr24', 'ascii'), u32(3), u32(header.length), header, zipBuf]),
  };
}

export function updateXml(id, version, codebase) {
  return `<?xml version='1.0' encoding='UTF-8'?>\n<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>\n  <app appid='${id}'>\n    <updatecheck codebase='${codebase}' version='${version}' />\n  </app>\n</gupdate>\n`;
}

export function buildCrx(zipPath, version, outDir, keyPath, baseUrl = 'https://ns.alol.im/ext') {
  if (!keyPath || !fs.existsSync(keyPath)) return null;
  const keyPem = fs.readFileSync(keyPath, 'utf8');
  const zipBuf = fs.readFileSync(zipPath);
  const { id, crx } = packCrx(zipBuf, keyPem);
  const name = `ns-price-${version}.crx`;
  const crxPath = path.join(outDir, name);
  const xmlPath = path.join(outDir, 'updates.xml');
  fs.writeFileSync(crxPath, crx);
  fs.writeFileSync(xmlPath, updateXml(id, version, `${baseUrl.replace(/\/+$/, '')}/${name}`));
  return { id, crxPath, xmlPath, name, size: crx.length };
}
