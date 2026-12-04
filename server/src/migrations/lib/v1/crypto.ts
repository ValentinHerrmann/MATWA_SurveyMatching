// FROZEN helper (v1). Never change; copy to lib/v2/ if behaviour must change.
//
// Encryption formats for data at rest. The application reads and writes exactly these formats (it re-exports this
// module), so a value written by migration 0002 and a value written by the running server are interchangeable.
//
//   AEAD blob      "1." + base64url(nonce[12] | ciphertext | tag[16])        AES-256-GCM, AAD = purpose label
//   Sealed blob    "1." + base64url(ephemeralSpki[44] | nonce[12] | ct | tag)  X25519 + HKDF-SHA256 + AES-256-GCM
//   Password KEK   scrypt(N=2^14, r=8, p=1), password = purpose \0 linkKey \0 code, salt = per-survey kdf_salt
//   Token KEK      HKDF-SHA256(ikm = sha256(token), salt, info = "matwa/" + purpose)
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  scryptSync,
} from 'node:crypto';

export const KEY_BYTES = 32;
const NONCE = 12;
const TAG = 16;
const SPKI_X25519 = 44;
const PREFIX = '1.';

export class DecryptError extends Error {
  constructor() {
    super('Decryption failed');
    this.name = 'DecryptError';
  }
}

export const b64u = (b: Buffer): string => b.toString('base64url');
export const fromB64u = (s: string): Buffer => Buffer.from(s, 'base64url');

export function randomKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/** A random URL-safe secret (32 bytes, 43 characters). Used for link keys. */
export function randomLinkKey(): string {
  return b64u(randomBytes(KEY_BYTES));
}

export function sha256HexOf(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

export function hkdf(ikm: Buffer, salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, `matwa/${info}`, KEY_BYTES));
}

function aesSeal(key: Buffer, plaintext: Buffer, aad: string): Buffer {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([nonce, ct, c.getAuthTag()]);
}

function aesOpen(key: Buffer, raw: Buffer, aad: string): Buffer {
  if (raw.length < NONCE + TAG) throw new DecryptError();
  try {
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, NONCE));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(raw.subarray(raw.length - TAG));
    return Buffer.concat([d.update(raw.subarray(NONCE, raw.length - TAG)), d.final()]);
  } catch {
    throw new DecryptError();
  }
}

function unpack(blob: string): Buffer {
  if (typeof blob !== 'string' || !blob.startsWith(PREFIX)) throw new DecryptError();
  return fromB64u(blob.slice(PREFIX.length));
}

export function seal(key: Buffer, plaintext: Buffer | string, purpose: string): string {
  const pt = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  return PREFIX + b64u(aesSeal(key, pt, purpose));
}

export function open(key: Buffer, blob: string, purpose: string): Buffer {
  return aesOpen(key, unpack(blob), purpose);
}

export function sealJson(key: Buffer, value: unknown, purpose: string): string {
  return seal(key, JSON.stringify(value), purpose);
}

export function openJson<T = unknown>(key: Buffer, blob: string, purpose: string): T {
  return JSON.parse(open(key, blob, purpose).toString('utf8')) as T;
}

// --- Key-encryption keys -----------------------------------------------------------------------

export const SCRYPT_KEK = { N: 16384, r: 8, p: 1 } as const;

/** Slow KEK from a link key and a human-chosen code. `linkKey` is '' for links issued before encryption. */
export function passwordKek(purpose: string, linkKey: string, code: string, salt: Buffer): Buffer {
  return scryptSync(`${purpose}\0${linkKey}\0${code}`, salt, KEY_BYTES, { ...SCRYPT_KEK, maxmem: 64 * 1024 * 1024 });
}

/** Fast KEK from a high-entropy secret. */
export function secretKek(purpose: string, secret: string, salt: Buffer): Buffer {
  return hkdf(Buffer.from(secret, 'utf8'), salt, purpose);
}

/**
 * KEK from a bearer token, given as its sha256 hex digest (what the database used to store). The database now stores
 * only sha256(digest) for lookups, so the digest itself - and with it this key - exists only in the holder's hands.
 */
export function tokenKek(tokenDigestHex: string, salt: Buffer, purpose: string): Buffer {
  return hkdf(Buffer.from(tokenDigestHex, 'hex'), salt, purpose);
}

/** HMAC tag used to find a submission by its normalised name without storing the name. */
export function nameTag(surveyKey: Buffer, normalizedName: string): string {
  return createHmac('sha256', hkdf(surveyKey, Buffer.alloc(0), 'name-tag')).update(normalizedName, 'utf8').digest('hex');
}

// --- Sealed boxes (write-only for students, readable with the survey's private key) --------------

export function generateSealKeyPair(): { publicKey: string; privateKey: Buffer } {
  const kp = generateKeyPairSync('x25519');
  return {
    publicKey: b64u(kp.publicKey.export({ type: 'spki', format: 'der' })),
    privateKey: kp.privateKey.export({ type: 'pkcs8', format: 'der' }),
  };
}

function sealedKey(shared: Buffer, ephSpki: Buffer, recipientSpki: Buffer): Buffer {
  return hkdf(shared, Buffer.concat([ephSpki, recipientSpki]), 'sealed');
}

export function sealTo(publicKey: string, plaintext: Buffer | string, purpose: string): string {
  const recipientSpki = fromB64u(publicKey);
  const recipient = createPublicKey({ key: recipientSpki, format: 'der', type: 'spki' });
  const eph = generateKeyPairSync('x25519');
  const ephSpki = eph.publicKey.export({ type: 'spki', format: 'der' });
  const key = sealedKey(diffieHellman({ privateKey: eph.privateKey, publicKey: recipient }), ephSpki, recipientSpki);
  const pt = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  return PREFIX + b64u(Buffer.concat([ephSpki, aesSeal(key, pt, purpose)]));
}

export interface SealOpener {
  open(blob: string, purpose: string): Buffer;
}

export function sealOpener(publicKey: string, privateKeyDer: Buffer): SealOpener {
  const recipientSpki = fromB64u(publicKey);
  const priv = createPrivateKey({ key: privateKeyDer, format: 'der', type: 'pkcs8' });
  return {
    open(blob, purpose) {
      const raw = unpack(blob);
      if (raw.length < SPKI_X25519 + NONCE + TAG) throw new DecryptError();
      const ephSpki = raw.subarray(0, SPKI_X25519);
      let shared: Buffer;
      try {
        shared = diffieHellman({ privateKey: priv, publicKey: createPublicKey({ key: ephSpki, format: 'der', type: 'spki' }) });
      } catch {
        throw new DecryptError();
      }
      return aesOpen(sealedKey(shared, ephSpki, recipientSpki), raw.subarray(SPKI_X25519), purpose);
    },
  };
}
