// Zero-dependency MQTT v3.1.1 over WebSockets (WSS) client for browser environments.
// Supports CONNECT, CONNACK, SUBSCRIBE, SUBACK, PUBLISH (QoS 0/1 + retain), PUBACK, PINGREQ/PINGRESP.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeRemainingLength(length) {
  const bytes = [];
  let x = length;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 0x80;
    bytes.push(encodedByte);
  } while (x > 0);
  return bytes;
}

export function decodeRemainingLength(buffer, offset) {
  let multiplier = 1;
  let value = 0;
  let idx = offset;
  let encodedByte = 0;

  do {
    if (idx >= buffer.length) return null;
    encodedByte = buffer[idx++];
    value += (encodedByte & 127) * multiplier;
    if (multiplier > 128 * 128 * 128) {
      throw new Error('Malformed MQTT remaining length');
    }
    multiplier *= 128;
  } while ((encodedByte & 128) !== 0);

  return { length: value, nextOffset: idx };
}

function encodeUtf8String(str) {
  const bytes = encoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatUint8(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function buildConnectPacket(clientId, keepAliveSec = 30) {
  const protoName = encodeUtf8String('MQTT');
  const protoLevel = new Uint8Array([4]);
  const connectFlags = new Uint8Array([0x02]);
  const keepAlive = new Uint8Array([(keepAliveSec >> 8) & 0xff, keepAliveSec & 0xff]);
  const clientIdBytes = encodeUtf8String(clientId);

  const body = concatUint8(protoName, protoLevel, connectFlags, keepAlive, clientIdBytes);
  const remLen = new Uint8Array(encodeRemainingLength(body.length));
  return concatUint8(new Uint8Array([0x10]), remLen, body);
}

export function buildSubscribePacket(packetId, topic, qos = 1) {
  const pid = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qosByte = new Uint8Array([qos & 0x03]);
  const body = concatUint8(pid, topicBytes, qosByte);
  const remLen = new Uint8Array(encodeRemainingLength(body.length));
  return concatUint8(new Uint8Array([0x82]), remLen, body);
}

export function buildPublishPacket(topic, payloadStr, { retain = false, qos = 0, packetId = 1 } = {}) {
  const flags = (retain ? 0x01 : 0x00) | ((qos & 0x03) << 1);
  const headerByte = 0x30 | flags;
  const topicBytes = encodeUtf8String(topic);
  const payloadBytes = typeof payloadStr === 'string' ? encoder.encode(payloadStr) : payloadStr;
  const pid = qos > 0 ? new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]) : new Uint8Array(0);
  const body = concatUint8(topicBytes, pid, payloadBytes);
  const remLen = new Uint8Array(encodeRemainingLength(body.length));
  return concatUint8(new Uint8Array([headerByte]), remLen, body);
}

export function buildPubAckPacket(packetId) {
  return new Uint8Array([0x40, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]);
}

export function buildPingReqPacket() {
  return new Uint8Array([0xc0, 0x00]);
}

export function buildDisconnectPacket() {
  return new Uint8Array([0xe0, 0x00]);
}

export function parseMqttPackets(buffer) {
  const packets = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const packetType = firstByte >> 4;
    const flags = firstByte & 0x0f;

    const rem = decodeRemainingLength(buffer, offset + 1);
    if (!rem) break;

    const packetEnd = rem.nextOffset + rem.length;
    if (packetEnd > buffer.length) break;

    const body = buffer.subarray(rem.nextOffset, packetEnd);

    if (packetType === 2 && body.length >= 2) {
      packets.push({ type: 'connack', returnCode: body[1] });
    } else if (packetType === 3) {
      const qos = (flags >> 1) & 0x03;
      const retain = (flags & 0x01) === 1;
      const topicLen = (body[0] << 8) | body[1];
      const topicStart = 2;
      const topicEnd = topicStart + topicLen;
      const topic = decoder.decode(body.subarray(topicStart, topicEnd));
      let payloadStart = topicEnd;
      let packetId = null;
      if (qos > 0) {
        packetId = (body[payloadStart] << 8) | body[payloadStart + 1];
        payloadStart += 2;
      }
      const payload = decoder.decode(body.subarray(payloadStart));
      packets.push({ type: 'publish', topic, payload, qos, retain, packetId });
    } else if (packetType === 9) {
      packets.push({ type: 'suback' });
    } else if (packetType === 13) {
      packets.push({ type: 'pingresp' });
    } else if (packetType === 4) {
      packets.push({ type: 'puback' });
    }

    offset = packetEnd;
  }

  return { packets, remaining: buffer.subarray(offset) };
}

export class MiniMqttClient {
  constructor(url, { onConnect, onMessage, onClose, onError } = {}) {
    this.url = url;
    this.onConnect = onConnect;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.onError = onError;

    this.clientId = `oxy_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    this.ws = null;
    this.connected = false;
    this.closedByUser = false;
    this.buffer = new Uint8Array(0);
    this.nextPacketId = 1;
    this.pingTimer = null;
    this.connectTimer = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.subscriptions = new Set();
  }

  getPacketId() {
    this.nextPacketId = (this.nextPacketId % 65534) + 1;
    return this.nextPacketId;
  }

  connect() {
    if (this.closedByUser) return;
    this.cleanupSocket();

    try {
      const ws = new WebSocket(this.url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      this.connectTimer = setTimeout(() => {
        if (!this.connected && this.ws === ws) {
          try {
            ws.close();
          } catch {
            /* noop */
          }
        }
      }, 7000);

      ws.onopen = () => {
        if (this.ws !== ws) return;
        ws.send(buildConnectPacket(this.clientId, 30));
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        const incoming = new Uint8Array(event.data);
        this.buffer = concatUint8(this.buffer, incoming);

        try {
          const { packets, remaining } = parseMqttPackets(this.buffer);
          this.buffer = remaining;
          for (const pkt of packets) {
            this.handlePacket(pkt);
          }
        } catch (err) {
          this.onError?.(err);
          try {
            ws.close();
          } catch {
            /* noop */
          }
        }
      };

      ws.onerror = () => {
        /* onclose triggers reconnect */
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        const wasConnected = this.connected;
        this.connected = false;
        this.clearTimers();
        if (wasConnected) this.onClose?.();
        if (!this.closedByUser) this.scheduleReconnect();
      };
    } catch (err) {
      this.onError?.(err);
      if (!this.closedByUser) this.scheduleReconnect();
    }
  }

  handlePacket(pkt) {
    if (pkt.type === 'connack') {
      if (pkt.returnCode === 0) {
        clearTimeout(this.connectTimer);
        this.connected = true;
        this.reconnectAttempts = 0;
        this.startKeepAlive();
        for (const topic of this.subscriptions) {
          this.sendRaw(buildSubscribePacket(this.getPacketId(), topic, 1));
        }
        this.onConnect?.();
      } else {
        try {
          this.ws?.close();
        } catch {
          /* noop */
        }
      }
    } else if (pkt.type === 'publish') {
      if (pkt.qos === 1 && pkt.packetId != null) {
        this.sendRaw(buildPubAckPacket(pkt.packetId));
      }
      this.onMessage?.(pkt.topic, pkt.payload, pkt.retain);
    }
  }

  startKeepAlive() {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
        this.sendRaw(buildPingReqPacket());
      }
    }, 20000);
  }

  scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    const delay = Math.min(15000, 1200 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 8);
    this.reconnectTimer = setTimeout(() => {
      if (!this.closedByUser) this.connect();
    }, delay);
  }

  reconnectNow() {
    if (this.closedByUser) return;
    if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      for (const topic of this.subscriptions) {
        this.sendRaw(buildSubscribePacket(this.getPacketId(), topic, 1));
      }
      return;
    }
    this.reconnectAttempts = 0;
    clearTimeout(this.reconnectTimer);
    this.connect();
  }

  subscribe(topic) {
    this.subscriptions.add(topic);
    if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      this.sendRaw(buildSubscribePacket(this.getPacketId(), topic, 1));
    }
  }

  publish(topic, payloadStr, { retain = false, qos = 1 } = {}) {
    if (!this.connected || this.ws?.readyState !== WebSocket.OPEN) return false;
    return this.sendRaw(buildPublishPacket(topic, payloadStr, { retain, qos, packetId: this.getPacketId() }));
  }

  sendRaw(bytes) {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(bytes);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  clearTimers() {
    clearInterval(this.pingTimer);
    clearTimeout(this.connectTimer);
    clearTimeout(this.reconnectTimer);
  }

  cleanupSocket() {
    this.clearTimers();
    this.buffer = new Uint8Array(0);
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.onopen = old.onmessage = old.onerror = old.onclose = null;
        if (old.readyState === WebSocket.OPEN) old.send(buildDisconnectPacket());
        old.close();
      } catch {
        /* noop */
      }
    }
    this.connected = false;
  }

  close() {
    this.closedByUser = true;
    this.cleanupSocket();
  }
}
