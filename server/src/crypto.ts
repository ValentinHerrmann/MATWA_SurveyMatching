/**
 * Encryption at rest. The record formats live in migrations/lib/v1/crypto.ts (frozen, shared with migration 0002);
 * this module re-exports them and adds the streaming format for file contents.
 *
 * File format: MAGIC (8 bytes) followed by chunks of at most CHUNK plaintext bytes, each AES-256-GCM encrypted with the
 * file's own random key, nonce = 0x00000000 | chunk counter (uint64 BE), AAD = "file-chunk" | final flag.
 * The final flag makes truncation detectable; a key is never reused across files, so counter nonces are safe.
 */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readSync, statSync, writeSync } from 'node:fs';
import { Transform } from 'node:stream';
import { DecryptError } from './migrations/lib/v1/crypto';

export * from './migrations/lib/v1/crypto';

export const FILE_MAGIC = Buffer.from('MATWAE1\n', 'latin1');
const CHUNK = 64 * 1024;
const TAG = 16;
const ENC_CHUNK = CHUNK + TAG;

function chunkNonce(counter: number): Buffer {
  const n = Buffer.alloc(12);
  n.writeBigUInt64BE(BigInt(counter), 4);
  return n;
}
function chunkAad(final: boolean): Buffer {
  return Buffer.from(final ? 'file-chunk\x01' : 'file-chunk\x00', 'latin1');
}

function encryptChunk(key: Buffer, counter: number, pt: Buffer, final: boolean): Buffer {
  const c = createCipheriv('aes-256-gcm', key, chunkNonce(counter));
  c.setAAD(chunkAad(final));
  return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
}

function decryptChunk(key: Buffer, counter: number, ct: Buffer, final: boolean): Buffer {
  if (ct.length < TAG) throw new DecryptError();
  try {
    const d = createDecipheriv('aes-256-gcm', key, chunkNonce(counter));
    d.setAAD(chunkAad(final));
    d.setAuthTag(ct.subarray(ct.length - TAG));
    return Buffer.concat([d.update(ct.subarray(0, ct.length - TAG)), d.final()]);
  } catch {
    throw new DecryptError();
  }
}

/** Plaintext in, encrypted file format out. */
export function encryptStream(key: Buffer): Transform {
  let buf: Buffer = Buffer.alloc(0);
  let counter = 0;
  let started = false;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      try {
        if (!started) {
          this.push(FILE_MAGIC);
          started = true;
        }
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        // Keep at least one byte back so the last chunk is always emitted (with the final flag) in flush().
        while (buf.length > CHUNK) {
          this.push(encryptChunk(key, counter++, buf.subarray(0, CHUNK), false));
          buf = buf.subarray(CHUNK);
        }
        cb();
      } catch (e) {
        cb(e as Error);
      }
    },
    flush(cb) {
      try {
        if (!started) this.push(FILE_MAGIC);
        this.push(encryptChunk(key, counter++, buf, true));
        cb();
      } catch (e) {
        cb(e as Error);
      }
    },
  });
}

/** Encrypted file format in, plaintext out. Errors (DecryptError) on tampering or truncation. */
export function decryptStream(key: Buffer): Transform {
  let buf: Buffer = Buffer.alloc(0);
  let counter = 0;
  let headerDone = false;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        if (!headerDone) {
          if (buf.length < FILE_MAGIC.length) return cb();
          if (!buf.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) throw new DecryptError();
          buf = buf.subarray(FILE_MAGIC.length);
          headerDone = true;
        }
        while (buf.length > ENC_CHUNK) {
          this.push(decryptChunk(key, counter++, buf.subarray(0, ENC_CHUNK), false));
          buf = buf.subarray(ENC_CHUNK);
        }
        cb();
      } catch (e) {
        cb(e as Error);
      }
    },
    flush(cb) {
      try {
        if (!headerDone) throw new DecryptError();
        this.push(decryptChunk(key, counter++, buf, true));
        cb();
      } catch (e) {
        cb(e as Error);
      }
    },
  });
}

/** True if the buffer starts with the encrypted-file magic. */
export function hasFileMagic(head: Buffer): boolean {
  return head.length >= FILE_MAGIC.length && head.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC);
}

/** Synchronous whole-file encryption into the same format as encryptStream (used once, at startup). */
export function encryptFileSync(src: string, dst: string, key: Buffer): void {
  const size = fstatSize(src);
  const chunks = Math.max(1, Math.ceil(size / CHUNK));
  const fin = openSync(src, 'r');
  const fout = openSync(dst, 'wx', 0o640);
  try {
    writeSync(fout, FILE_MAGIC);
    const buf = Buffer.alloc(CHUNK);
    for (let i = 0; i < chunks; i++) {
      const want = Math.min(CHUNK, size - i * CHUNK);
      let got = 0;
      while (got < want) {
        const n = readSync(fin, buf, got, want - got, i * CHUNK + got);
        if (n === 0) throw new Error('File shrank while encrypting');
        got += n;
      }
      writeSync(fout, encryptChunk(key, i, buf.subarray(0, want), i === chunks - 1));
    }
    fsyncSync(fout);
  } finally {
    closeSync(fin);
    closeSync(fout);
  }
}

function fstatSize(path: string): number {
  return statSync(path).size;
}
