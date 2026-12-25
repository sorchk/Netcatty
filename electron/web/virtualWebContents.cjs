"use strict";

const { EventEmitter } = require("node:events");
const { encodeValue } = require("./protocol.cjs");

function isTransferablePort(port) {
  return (
    port !== null &&
    typeof port === "object" &&
    typeof port.on === "function" &&
    typeof port.postMessage === "function"
  );
}

class VirtualWebContents extends EventEmitter {
  constructor({
    id,
    url,
    origin,
    sendEvent = () => {},
    openPort = () => {},
    closePort = () => {},
  }) {
    super();
    this._id = id;
    this._url = url;
    this._origin = origin;
    this._sendEvent = sendEvent;
    this._openPort = openPort;
    this._closePort = closePort;
    this._senderFrame = { url, origin };
    this._ports = new Map();
    this._portCounter = 0;
    this._destroyed = false;
    this.__netcattyWebClient = true;
  }

  send(channel, ...args) {
    if (this._destroyed) return;
    this._sendEvent(channel, args);
  }

  postMessage(channel, message, transfer = []) {
    if (this._destroyed) return;
    const ports = Array.from(transfer || []).filter(isTransferablePort);
    if (ports.length === 0) return;
    const encodedMessage = encodeValue(message);
    for (const port of ports) {
      const portId = `p${++this._portCounter}`;
      this._ports.set(portId, port);
      port.on("message", (event) => {
        if (this._destroyed || this._ports.get(portId) !== port) return;
        this._sendEvent("port-message", {
          portId,
          data: encodeValue(event && event.data),
        });
      });
      if (typeof port.start === "function") port.start();
      this._openPort({ portId, channel, message: encodedMessage });
    }
  }

  deliverPortMessage(portId, data) {
    if (this._destroyed) return;
    const port = this._ports.get(portId);
    if (!port) return;
    port.postMessage(data);
  }

  closePort(portId) {
    const port = this._ports.get(portId);
    if (!port) return;
    this._ports.delete(portId);
    if (typeof port.close === "function") port.close();
  }

  isDestroyed() {
    return this._destroyed;
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    const portIds = Array.from(this._ports.keys());
    for (const portId of portIds) {
      this.closePort(portId);
      this._closePort(portId);
    }
    this.emit("destroyed");
  }

  get id() {
    return this._id;
  }

  getURL() {
    return this._url;
  }

  get senderFrame() {
    return this._senderFrame;
  }

  get mainFrame() {
    return this._senderFrame;
  }
}

function createVirtualWebContents(options) {
  return new VirtualWebContents(options);
}

module.exports = { VirtualWebContents, createVirtualWebContents };
