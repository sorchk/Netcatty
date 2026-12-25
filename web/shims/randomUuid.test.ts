import assert from "node:assert/strict";
import { test } from "node:test";
import { createRandomUuid, installRandomUuidPolyfill } from "./randomUuid";

test("installs a non-recursive crypto.randomUUID fallback in insecure contexts", () => {
  const source = new Uint8Array(16);
  for (let index = 0; index < source.length; index += 1) {
    source[index] = index * 16;
  }
  const fakeCrypto = {
    getRandomValues(array: Uint8Array) {
      array.set(source.subarray(0, array.length));
      return array;
    },
  };

  installRandomUuidPolyfill(fakeCrypto as unknown as Crypto);
  assert.equal(typeof (fakeCrypto as { randomUUID?: () => string }).randomUUID, "function");

  const randomUUID = (fakeCrypto as { randomUUID: () => string }).randomUUID;
  assert.equal(randomUUID(), "00102030-4050-4070-8090-a0b0c0d0e0f0");
  assert.equal(randomUUID(), "00102030-4050-4070-8090-a0b0c0d0e0f0");
});

test("createRandomUuid works without native randomUUID", () => {
  const fakeCrypto = {
    getRandomValues(array: Uint8Array) {
      array.fill(0xff);
      return array;
    },
  };

  const uuid = createRandomUuid(fakeCrypto as unknown as Crypto);
  assert.equal(uuid, "ffffffff-ffff-4fff-bfff-ffffffffffff");
});
