const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  encodeValue,
  decodeValue,
  createFrame,
  isProtocolFrame,
} = require("./protocol.cjs");

test("round-trips nested buffers, typed arrays, errors, undefined, arrays and objects", () => {
  const error = new TypeError("boom");
  const input = {
    text: "hello",
    count: 42,
    ratio: 1.5,
    flag: false,
    nothing: null,
    missing: undefined,
    bytes: Buffer.from([1, 2, 3]),
    view: new Uint8Array([4, 5, 6]),
    error,
    list: [Buffer.from("a"), undefined, new Uint8Array([7]), { nested: "ok" }],
    nested: { deep: { value: "yes" } },
  };

  const encoded = encodeValue(input);
  const decoded = decodeValue(JSON.parse(JSON.stringify(encoded)));

  assert.equal(decoded.text, "hello");
  assert.equal(decoded.count, 42);
  assert.equal(decoded.ratio, 1.5);
  assert.equal(decoded.flag, false);
  assert.equal(decoded.nothing, null);
  assert.ok(Object.prototype.hasOwnProperty.call(decoded, "missing"));
  assert.equal(decoded.missing, undefined);
  assert.ok(decoded.bytes instanceof Uint8Array);
  assert.equal(Buffer.isBuffer(decoded.bytes), false);
  assert.deepEqual(Array.from(decoded.bytes), [1, 2, 3]);
  assert.ok(decoded.view instanceof Uint8Array);
  assert.deepEqual(Array.from(decoded.view), [4, 5, 6]);
  assert.ok(decoded.error instanceof Error);
  assert.equal(decoded.error.name, "TypeError");
  assert.equal(decoded.error.message, "boom");
  assert.equal(decoded.error.stack, error.stack);
  assert.ok(decoded.list[0] instanceof Uint8Array);
  assert.deepEqual(Array.from(decoded.list[0]), [97]);
  assert.equal(decoded.list[1], undefined);
  assert.deepEqual(Array.from(decoded.list[2]), [7]);
  assert.deepEqual(decoded.list[3], { nested: "ok" });
  assert.deepEqual(decoded.nested, { deep: { value: "yes" } });
});

test("encodes binary values as base64 markers and decodes to Uint8Array", () => {
  const input = new Uint8Array([0, 255, 16, 32]);
  const encoded = encodeValue(input);

  assert.deepEqual(encoded, { __ncBytes: "AP8QIA==" });

  const decoded = decodeValue(encoded);
  assert.ok(decoded instanceof Uint8Array);
  assert.deepEqual(Array.from(decoded), [0, 255, 16, 32]);
});

test("encodes a subarray view using only its visible bytes", () => {
  const backing = new Uint8Array([1, 2, 3, 4]);
  const view = backing.subarray(1, 3);

  assert.deepEqual(encodeValue(view), { __ncBytes: "AgM=" });
});

test("round-trips binary values without a Buffer global", () => {
  const originalBuffer = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined;

    const bytes = new Uint8Array([0, 128, 255, 16, 32, 127, 65, 200]);
    const encoded = encodeValue(bytes);
    assert.equal(encoded.__ncBytes, "AID/ECB/Qcg=");

    const decoded = decodeValue(encoded);
    assert.ok(decoded instanceof Uint8Array);
    assert.deepEqual(Array.from(decoded), Array.from(bytes));

    const emptyEncoded = encodeValue(new Uint8Array([]));
    assert.deepEqual(emptyEncoded, { __ncBytes: "" });
    const emptyDecoded = decodeValue(emptyEncoded);
    assert.ok(emptyDecoded instanceof Uint8Array);
    assert.equal(emptyDecoded.length, 0);

    const backing = new Uint8Array([9, 8, 7, 6, 5]);
    const view = backing.subarray(2, 4);
    assert.deepEqual(encodeValue(view), { __ncBytes: "BwY=" });
    assert.deepEqual(Array.from(decodeValue(encodeValue(view))), [7, 6]);

    const large = new Uint8Array(0x8000 + 137);
    for (let i = 0; i < large.length; i += 1) {
      large[i] = i % 256;
    }
    const largeDecoded = decodeValue(encodeValue(large));
    assert.ok(largeDecoded instanceof Uint8Array);
    assert.deepEqual(largeDecoded, large);
  } finally {
    globalThis.Buffer = originalBuffer;
  }
});

test("encodes errors as name, message and stack markers", () => {
  const error = new RangeError("out of range");
  const encoded = encodeValue(error);

  assert.deepEqual(encoded, {
    __ncError: {
      name: "RangeError",
      message: "out of range",
      stack: error.stack,
    },
  });

  const decoded = decodeValue(encoded);
  assert.ok(decoded instanceof Error);
  assert.equal(decoded.name, "RangeError");
  assert.equal(decoded.message, "out of range");
  assert.equal(decoded.stack, error.stack);
});

test("encodes undefined, functions and symbols as undefined markers", () => {
  assert.deepEqual(encodeValue(undefined), { __ncUndefined: true });
  assert.deepEqual(encodeValue(() => {}), { __ncUndefined: true });
  assert.deepEqual(encodeValue(Symbol("s")), { __ncUndefined: true });

  const encoded = encodeValue({
    fn: () => {},
    sym: Symbol("s"),
    undef: undefined,
  });
  assert.deepEqual(encoded, {
    fn: { __ncUndefined: true },
    sym: { __ncUndefined: true },
    undef: { __ncUndefined: true },
  });

  const decoded = decodeValue(encoded);
  assert.equal(decoded.fn, undefined);
  assert.equal(decoded.sym, undefined);
  assert.equal(decoded.undef, undefined);
});

test("decodeValue restores undefined from the undefined marker", () => {
  assert.equal(decodeValue({ __ncUndefined: true }), undefined);
});

test("encoding produces a deep copy of plain objects and arrays", () => {
  const input = { list: [1], nested: { value: "a" } };
  const encoded = encodeValue(input);

  input.list.push(2);
  input.nested.value = "b";

  assert.deepEqual(encoded, { list: [1], nested: { value: "a" } });
});

test("encodes circular references by throwing", () => {
  const input = {};
  input.self = input;

  assert.throws(() => encodeValue(input), /circular/i);

  const circularArray = [];
  circularArray.push(circularArray);
  assert.throws(() => encodeValue(circularArray), /circular/i);
});

test("createFrame returns the type with the supplied fields", () => {
  assert.deepEqual(createFrame("rpc", { id: 1, channel: "x", args: [] }), {
    type: "rpc",
    id: 1,
    channel: "x",
    args: [],
  });
  assert.deepEqual(createFrame("event", {}), { type: "event" });
});

test("isProtocolFrame accepts every known frame type", () => {
  const types = [
    "rpc",
    "rpc-reply",
    "send",
    "event",
    "port-open",
    "port-message",
    "port-close",
  ];

  for (const type of types) {
    assert.equal(isProtocolFrame(createFrame(type, {})), true, type);
  }
});

test("isProtocolFrame rejects unknown types and non-frame values", () => {
  assert.equal(isProtocolFrame({ type: "unknown" }), false);
  assert.equal(isProtocolFrame({}), false);
  assert.equal(isProtocolFrame(null), false);
  assert.equal(isProtocolFrame(undefined), false);
  assert.equal(isProtocolFrame("rpc"), false);
  assert.equal(isProtocolFrame(42), false);
});
