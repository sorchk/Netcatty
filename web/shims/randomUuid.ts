type UuidCrypto = Partial<Pick<Crypto, "randomUUID" | "getRandomValues">>;

function uuidFromBytes(bytes: Uint8Array): string {
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * `crypto.randomUUID()` is only exposed in secure contexts. Web service mode is
 * commonly reached over plain HTTP from a LAN address, where the API is
 * undefined even though `crypto.getRandomValues()` remains available.
 */
function randomUuidFromCrypto(cryptoObject: UuidCrypto | undefined): string {
  const bytes = new Uint8Array(16);
  if (typeof cryptoObject?.getRandomValues === "function") {
    cryptoObject.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return uuidFromBytes(bytes);
}

export function createRandomUuid(cryptoObject: UuidCrypto | undefined = globalThis.crypto): string {
  if (typeof cryptoObject?.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return randomUuidFromCrypto(cryptoObject);
}

export function installRandomUuidPolyfill(
  cryptoObject: UuidCrypto | undefined = globalThis.crypto,
): void {
  if (!cryptoObject || typeof cryptoObject.randomUUID === "function") return;

  try {
    Object.defineProperty(cryptoObject, "randomUUID", {
      value: () => randomUuidFromCrypto(cryptoObject),
      configurable: true,
      writable: true,
    });
  } catch {
    // Leave the runtime untouched when the crypto object is not extensible.
  }
}

installRandomUuidPolyfill();
