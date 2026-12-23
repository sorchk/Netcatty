"use strict";

const FRAME_TYPES = new Set([
  "rpc",
  "rpc-reply",
  "send",
  "event",
  "port-open",
  "port-message",
  "port-close",
]);

function defineOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function encodeValue(value, seen = new Set()) {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    return { __ncUndefined: true };
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    return { __ncBytes: bytes.toString("base64") };
  }
  if (value instanceof Error) {
    return {
      __ncError: {
        name: value.name,
        message: value.message,
        stack: value.stack,
      },
    };
  }
  if (seen.has(value)) {
    throw new TypeError("Cannot encode circular structure");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => encodeValue(item, seen));
    }
    const result = {};
    for (const key of Object.keys(value)) {
      defineOwn(result, key, encodeValue(value[key], seen));
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function decodeValue(value, seen = new Set()) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value.__ncUndefined === true) {
    return undefined;
  }
  if (typeof value.__ncBytes === "string") {
    return new Uint8Array(Buffer.from(value.__ncBytes, "base64"));
  }
  if (value.__ncError !== null && typeof value.__ncError === "object") {
    const info = value.__ncError;
    const error = new Error(info.message);
    if (info.name !== undefined) error.name = info.name;
    if (info.stack !== undefined) error.stack = info.stack;
    return error;
  }
  if (seen.has(value)) {
    throw new TypeError("Cannot decode circular structure");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => decodeValue(item, seen));
    }
    const result = {};
    for (const key of Object.keys(value)) {
      defineOwn(result, key, decodeValue(value[key], seen));
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function createFrame(type, fields = {}) {
  return { type, ...fields };
}

function isProtocolFrame(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    FRAME_TYPES.has(value.type)
  );
}

module.exports = { encodeValue, decodeValue, createFrame, isProtocolFrame };
