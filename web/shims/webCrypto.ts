import { gcm } from "@noble/ciphers/aes.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { pbkdf2Async } from "@noble/hashes/pbkdf2.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import type { CHash } from "@noble/hashes/utils.js";

type CryptoLike = {
  subtle?: SubtleCrypto;
  getRandomValues?: Crypto["getRandomValues"];
};

type KeyAlgorithmRecord = {
  name: string;
  hash?: { name: string };
  length?: number;
};

type KeyRecord = {
  raw: Uint8Array;
  algorithm: KeyAlgorithmRecord;
  extractable: boolean;
  usages: string[];
};

type Pbkdf2Params = {
  salt: Uint8Array;
  iterations: number;
  hash: CHash;
};

const HASHES: Record<string, CHash> = {
  "SHA-1": sha1,
  "SHA-256": sha256,
  "SHA-384": sha384,
  "SHA-512": sha512,
};

const keyRecords = new WeakMap<object, KeyRecord>();

class PolyfillCryptoKey {
  readonly type = "secret";
  readonly extractable: boolean;
  readonly algorithm: KeyAlgorithmRecord;
  readonly usages: string[];

  constructor(algorithm: KeyAlgorithmRecord, extractable: boolean, usages: string[]) {
    this.algorithm = algorithm;
    this.extractable = extractable;
    this.usages = [...usages];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function canonicalAlgorithmName(algorithm: unknown): string {
  const rawName =
    typeof algorithm === "string"
      ? algorithm
      : isRecord(algorithm) && typeof algorithm.name === "string"
        ? algorithm.name
        : null;
  if (!rawName) throw new TypeError("Algorithm: name is required");
  return rawName.replace(/[-_]/g, "").toUpperCase();
}

function canonicalHashName(algorithm: unknown): string {
  const name = canonicalAlgorithmName(algorithm);
  switch (name) {
    case "SHA1":
      return "SHA-1";
    case "SHA256":
      return "SHA-256";
    case "SHA384":
      return "SHA-384";
    case "SHA512":
      return "SHA-512";
    default:
      throw new DOMException(`Unsupported hash algorithm: ${name}`, "NotSupportedError");
  }
}

function hashFunction(hashName: string): CHash {
  const hash = HASHES[hashName];
  if (!hash) {
    throw new DOMException(`Unsupported hash algorithm: ${hashName}`, "NotSupportedError");
  }
  return hash;
}

function toBytes(value: unknown, label: string): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`${label} must be a BufferSource`);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer as ArrayBuffer;
}

function createSecretKey(
  raw: Uint8Array,
  algorithm: KeyAlgorithmRecord,
  extractable: boolean,
  usages: string[],
): CryptoKey {
  const key = new PolyfillCryptoKey(algorithm, extractable, usages);
  keyRecords.set(key, {
    raw: new Uint8Array(raw),
    algorithm,
    extractable,
    usages: [...usages],
  });
  return key as unknown as CryptoKey;
}

function recordForKey(key: unknown): KeyRecord {
  if ((typeof key !== "object" && typeof key !== "function") || key === null) {
    throw new DOMException("The key is not a supported secret key", "InvalidAccessError");
  }
  const record = keyRecords.get(key as object);
  if (!record) {
    throw new DOMException("The key is not a supported secret key", "InvalidAccessError");
  }
  return record;
}

function assertUsage(record: KeyRecord, usage: string): void {
  if (!record.usages.includes(usage)) {
    throw new DOMException(`The key does not support the "${usage}" operation`, "InvalidAccessError");
  }
}

function normalizeImportAlgorithm(algorithm: unknown): KeyAlgorithmRecord {
  const name = canonicalAlgorithmName(algorithm);
  switch (name) {
    case "PBKDF2":
      return { name: "PBKDF2" };
    case "AESGCM":
      return { name: "AES-GCM" };
    case "HMAC": {
      const hash = isRecord(algorithm) ? algorithm.hash : undefined;
      if (hash === undefined) throw new TypeError("HMAC key algorithm requires a hash");
      return { name: "HMAC", hash: { name: canonicalHashName(hash) } };
    }
    default:
      throw new DOMException(`Unsupported key algorithm: ${name}`, "NotSupportedError");
  }
}

function normalizeDerivedAlgorithm(algorithm: unknown): KeyAlgorithmRecord {
  const name = canonicalAlgorithmName(algorithm);
  switch (name) {
    case "AESGCM": {
      const requested = isRecord(algorithm) && algorithm.length !== undefined
        ? Number(algorithm.length)
        : 256;
      if (requested !== 128 && requested !== 192 && requested !== 256) {
        throw new DOMException("AES-GCM key length must be 128, 192, or 256 bits", "OperationError");
      }
      return { name: "AES-GCM", length: requested };
    }
    case "HMAC": {
      const hashInput = isRecord(algorithm) ? algorithm.hash : undefined;
      if (hashInput === undefined) throw new TypeError("HMAC key algorithm requires a hash");
      const hashName = canonicalHashName(hashInput);
      const defaultLength = hashFunction(hashName).outputLen * 8;
      const length = isRecord(algorithm) && algorithm.length !== undefined
        ? Number(algorithm.length)
        : defaultLength;
      if (!Number.isFinite(length) || length <= 0 || length % 8 !== 0) {
        throw new DOMException("HMAC key length must be a positive multiple of 8 bits", "OperationError");
      }
      return { name: "HMAC", hash: { name: hashName }, length };
    }
    default:
      throw new DOMException(`Unsupported derived key algorithm: ${name}`, "NotSupportedError");
  }
}

function normalizePbkdf2Params(algorithm: unknown): Pbkdf2Params {
  if (canonicalAlgorithmName(algorithm) !== "PBKDF2") {
    throw new DOMException("Unsupported key derivation algorithm", "NotSupportedError");
  }
  if (!isRecord(algorithm)) throw new TypeError("PBKDF2 parameters are required");
  const salt = toBytes(algorithm.salt, "PBKDF2 salt");
  const iterations = Number(algorithm.iterations);
  if (!Number.isInteger(iterations) || iterations <= 0) {
    throw new DOMException("PBKDF2 iterations must be a positive integer", "OperationError");
  }
  const hashName = canonicalHashName(algorithm.hash);
  return { salt, iterations, hash: hashFunction(hashName) };
}

async function derivePbkdf2Bytes(
  params: Pbkdf2Params,
  baseKey: unknown,
  bitLength: number,
): Promise<Uint8Array> {
  const record = recordForKey(baseKey);
  if (record.algorithm.name !== "PBKDF2") {
    throw new DOMException("The base key is not a PBKDF2 key", "InvalidAccessError");
  }
  if (!Number.isInteger(bitLength) || bitLength <= 0 || bitLength % 8 !== 0) {
    throw new DOMException("The derived key length must be a positive multiple of 8 bits", "OperationError");
  }
  const output = await pbkdf2Async(params.hash, record.raw, params.salt, {
    c: params.iterations,
    dkLen: bitLength / 8,
    asyncTick: 8,
  });
  return new Uint8Array(output);
}

function normalizeUsages(value: unknown): string[] {
  if (!Array.isArray(value)) throw new TypeError("keyUsages must be an array");
  const usages: string[] = [];
  for (const usage of value) {
    if (typeof usage !== "string") throw new TypeError("keyUsages entries must be strings");
    if (!usages.includes(usage)) usages.push(usage);
  }
  return usages;
}

function aesGcmCipher(
  algorithm: unknown,
  key: unknown,
  usage: "encrypt" | "decrypt",
): { cipher: ReturnType<typeof gcm>; inputLabel: string } {
  const record = recordForKey(key);
  if (record.algorithm.name !== "AES-GCM") {
    throw new DOMException("The key is not an AES-GCM key", "InvalidAccessError");
  }
  assertUsage(record, usage);
  if (!isRecord(algorithm)) throw new TypeError("AES-GCM parameters are required");
  const iv = toBytes(algorithm.iv, "AES-GCM iv");
  if (iv.byteLength === 0) {
    throw new DOMException("AES-GCM iv must not be empty", "DataError");
  }
  const tagLength = algorithm.tagLength === undefined ? 128 : Number(algorithm.tagLength);
  if (tagLength !== 128) {
    throw new DOMException("Only 128-bit AES-GCM auth tags are supported", "NotSupportedError");
  }
  const additionalData = algorithm.additionalData === undefined || algorithm.additionalData === null
    ? undefined
    : toBytes(algorithm.additionalData, "AES-GCM additionalData");
  return {
    cipher: gcm(record.raw, iv, additionalData),
    inputLabel: usage === "encrypt" ? "plaintext" : "ciphertext",
  };
}

function operationFailed(): DOMException {
  return new DOMException("The operation failed for an operation-specific reason", "OperationError");
}

function fillRandom(cryptoObject: CryptoLike | undefined, bytes: Uint8Array): void {
  if (!cryptoObject || typeof cryptoObject.getRandomValues !== "function") {
    throw new DOMException(
      "A cryptographically secure random number generator is unavailable",
      "NotSupportedError",
    );
  }
  cryptoObject.getRandomValues(bytes);
}

function defaultCrypto(): CryptoLike | undefined {
  return typeof globalThis.crypto === "undefined" ? undefined : (globalThis.crypto as CryptoLike);
}

/**
 * Web Crypto's `subtle` namespace is exposed only in secure contexts. Web
 * service mode is frequently opened over plain HTTP from a LAN address, so
 * Vault encryption and cloud sync need a local implementation backed by the
 * already bundled pure-JS primitives.
 */
export function createWebCryptoSubtle(cryptoObject: CryptoLike | undefined = defaultCrypto()): SubtleCrypto {
  const subtle = {
    async digest(algorithm: unknown, data: unknown): Promise<ArrayBuffer> {
      const hash = hashFunction(canonicalHashName(algorithm));
      return toArrayBuffer(hash(toBytes(data, "digest data")));
    },

    async importKey(
      format: unknown,
      keyData: unknown,
      algorithm: unknown,
      extractable: boolean,
      keyUsages: unknown,
    ): Promise<CryptoKey> {
      if (format !== "raw") {
        throw new DOMException(`Unsupported key format: ${String(format)}`, "NotSupportedError");
      }
      const bytes = toBytes(keyData, "keyData");
      const normalized = normalizeImportAlgorithm(algorithm);
      if (normalized.name === "AES-GCM") {
        if (bytes.byteLength !== 16 && bytes.byteLength !== 24 && bytes.byteLength !== 32) {
          throw new DOMException("AES-GCM key must be 128, 192, or 256 bits", "DataError");
        }
        normalized.length = bytes.byteLength * 8;
      } else if (normalized.name === "HMAC") {
        normalized.length = bytes.byteLength * 8;
      }
      return createSecretKey(
        bytes,
        normalized,
        Boolean(extractable),
        normalizeUsages(keyUsages),
      );
    },

    async exportKey(format: unknown, key: unknown): Promise<ArrayBuffer> {
      if (format !== "raw") {
        throw new DOMException(`Unsupported key format: ${String(format)}`, "NotSupportedError");
      }
      const record = recordForKey(key);
      if (!record.extractable) {
        throw new DOMException("The key is not extractable", "InvalidAccessError");
      }
      return toArrayBuffer(record.raw);
    },

    async deriveBits(algorithm: unknown, baseKey: unknown, length: unknown): Promise<ArrayBuffer> {
      const params = normalizePbkdf2Params(algorithm);
      const bitLength = typeof length === "number" ? length : Number(length);
      return toArrayBuffer(await derivePbkdf2Bytes(params, baseKey, bitLength));
    },

    async deriveKey(
      algorithm: unknown,
      baseKey: unknown,
      derivedKeyType: unknown,
      extractable: boolean,
      keyUsages: unknown,
    ): Promise<CryptoKey> {
      const params = normalizePbkdf2Params(algorithm);
      const derived = normalizeDerivedAlgorithm(derivedKeyType);
      const bitLength = derived.length ?? 256;
      const raw = await derivePbkdf2Bytes(params, baseKey, bitLength);
      return createSecretKey(
        raw,
        derived,
        Boolean(extractable),
        normalizeUsages(keyUsages),
      );
    },

    async encrypt(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
      const { cipher, inputLabel } = aesGcmCipher(algorithm, key, "encrypt");
      const plaintext = toBytes(data, inputLabel);
      try {
        return toArrayBuffer(cipher.encrypt(plaintext));
      } catch {
        throw operationFailed();
      }
    },

    async decrypt(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
      const { cipher, inputLabel } = aesGcmCipher(algorithm, key, "decrypt");
      const ciphertext = toBytes(data, inputLabel);
      try {
        return toArrayBuffer(cipher.decrypt(ciphertext));
      } catch {
        throw operationFailed();
      }
    },

    async generateKey(
      algorithm: unknown,
      extractable: boolean,
      keyUsages: unknown,
    ): Promise<CryptoKey> {
      const normalized = normalizeDerivedAlgorithm(algorithm);
      const bitLength = normalized.length ?? 256;
      const bytes = new Uint8Array(bitLength / 8);
      fillRandom(cryptoObject, bytes);
      return createSecretKey(
        bytes,
        normalized,
        Boolean(extractable),
        normalizeUsages(keyUsages),
      );
    },

    async sign(algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
      const record = recordForKey(key);
      if (record.algorithm.name !== "HMAC" || !record.algorithm.hash) {
        throw new DOMException("The key is not an HMAC key", "InvalidAccessError");
      }
      assertUsage(record, "sign");
      const hash = hashFunction(record.algorithm.hash.name);
      return toArrayBuffer(hmac(hash, record.raw, toBytes(data, "data")));
    },

    async verify(
      algorithm: unknown,
      key: unknown,
      signature: unknown,
      data: unknown,
    ): Promise<boolean> {
      const record = recordForKey(key);
      if (record.algorithm.name !== "HMAC" || !record.algorithm.hash) {
        throw new DOMException("The key is not an HMAC key", "InvalidAccessError");
      }
      assertUsage(record, "verify");
      const hash = hashFunction(record.algorithm.hash.name);
      const expected = hmac(hash, record.raw, toBytes(data, "data"));
      const actual = toBytes(signature, "signature");
      if (expected.byteLength !== actual.byteLength) return false;
      let difference = 0;
      for (let index = 0; index < expected.byteLength; index += 1) {
        difference |= expected[index] ^ actual[index];
      }
      return difference === 0;
    },
  };

  return subtle as unknown as SubtleCrypto;
}

export function installWebCryptoPolyfill(cryptoObject?: CryptoLike): boolean {
  const target = cryptoObject ?? defaultCrypto();
  if (!target) return false;

  let existing: unknown;
  try {
    existing = target.subtle;
  } catch {
    existing = undefined;
  }
  if (existing && (typeof existing === "object" || typeof existing === "function")) return false;

  const subtle = createWebCryptoSubtle(target);
  try {
    Object.defineProperty(target, "subtle", {
      value: subtle,
      configurable: true,
      writable: true,
    });
    return target.subtle === subtle;
  } catch {
    // Fall through to the prototype when the crypto object is not extensible.
  }

  try {
    const prototype = Object.getPrototypeOf(target) as object | null;
    if (!prototype) return false;
    Object.defineProperty(prototype, "subtle", {
      value: subtle,
      configurable: true,
      writable: true,
    });
    return target.subtle === subtle;
  } catch {
    return false;
  }
}

installWebCryptoPolyfill();
