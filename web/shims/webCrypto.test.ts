import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebCryptoSubtle, installWebCryptoPolyfill } from "./webCrypto";

const encoder = new TextEncoder();
const plaintext = encoder.encode("Netcatty web vault payload");

test("installs subtle only when native Web Crypto is missing", () => {
  const target: { subtle?: SubtleCrypto } = {};
  assert.equal(installWebCryptoPolyfill(target), true);
  assert.ok(target.subtle);
  const installed = target.subtle;
  assert.equal(installWebCryptoPolyfill(target), false);
  assert.equal(target.subtle, installed);
});

test("digest matches native Web Crypto", async () => {
  const subtle = createWebCryptoSubtle();
  const nativeSubtle = globalThis.crypto.subtle;
  for (const algorithm of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"] as const) {
    const [actual, expected] = await Promise.all([
      subtle.digest(algorithm, plaintext),
      nativeSubtle.digest(algorithm, plaintext),
    ]);
    assert.deepEqual(new Uint8Array(actual), new Uint8Array(expected));
  }
});

test("PBKDF2 AES-GCM keys and ciphertexts interoperate with native Web Crypto", async () => {
  const subtle = createWebCryptoSubtle();
  const nativeSubtle = globalThis.crypto.subtle;
  const password = encoder.encode("correct horse battery staple");
  const salt = new Uint8Array(16).fill(5);
  const pbkdf2 = {
    name: "PBKDF2",
    salt,
    iterations: 10,
    hash: "SHA-256",
  } as const;
  const aesGcm = { name: "AES-GCM", length: 256 } as const;

  const oursBase = await subtle.importKey("raw", password, "PBKDF2", false, ["deriveKey"]);
  const nativeBase = await nativeSubtle.importKey("raw", password, "PBKDF2", false, ["deriveKey"]);
  const oursKey = await subtle.deriveKey(pbkdf2, oursBase, aesGcm, true, ["encrypt", "decrypt"]);
  const nativeKey = await nativeSubtle.deriveKey(pbkdf2, nativeBase, aesGcm, true, ["encrypt", "decrypt"]);

  const [oursRaw, nativeRaw] = await Promise.all([
    subtle.exportKey("raw", oursKey),
    nativeSubtle.exportKey("raw", nativeKey),
  ]);
  assert.deepEqual(new Uint8Array(oursRaw), new Uint8Array(nativeRaw));

  const iv = new Uint8Array(12).fill(7);
  const parameters = { name: "AES-GCM", iv, tagLength: 128 } as const;
  const oursCiphertext = await subtle.encrypt(parameters, oursKey, plaintext);
  const nativeDecrypted = await nativeSubtle.decrypt(parameters, nativeKey, oursCiphertext);
  assert.deepEqual(new Uint8Array(nativeDecrypted), plaintext);

  const nativeCiphertext = await nativeSubtle.encrypt(parameters, nativeKey, plaintext);
  const oursDecrypted = await subtle.decrypt(parameters, oursKey, nativeCiphertext);
  assert.deepEqual(new Uint8Array(oursDecrypted), plaintext);
});

test("AES-GCM rejects tampered ciphertext", async () => {
  const subtle = createWebCryptoSubtle();
  const key = await subtle.importKey(
    "raw",
    new Uint8Array(32).fill(9),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const iv = new Uint8Array(12).fill(3);
  const ciphertext = new Uint8Array(
    await subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext),
  );
  ciphertext[0] ^= 1;

  await assert.rejects(
    subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext),
    (error) => error instanceof DOMException && error.name === "OperationError",
  );
});
