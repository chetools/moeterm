// Minimal RFC 6455 WebSocket server — just enough for MoeTerm, zero deps.
// Text messages, ping/pong heartbeat, fragmentation, close. No extensions.
// Cloudflare Tunnel proxies WebSocket upgrades to this origin unchanged;
// if a school filter kills persistent connections, clients fall back to
// HTTPS polling with the identical message schema.

import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 262_144;

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (data.length < 126) {
    header = Buffer.from([0x80 | opcode, data.length]);
  } else if (data.length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([header, data]);
}

export function handleUpgrade(req, socket, onConnection) {
  const key = req.headers["sec-websocket-key"];
  if (!key) { socket.destroy(); return; }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);

  let buffer = Buffer.alloc(0);
  let fragments = [];
  let closed = false;
  const conn = {
    send(text) { if (!closed) socket.write(encodeFrame(0x1, text)); },
    close() { if (!closed) { closed = true; socket.end(encodeFrame(0x8, "")); } },
    onMessage: null,
    onClose: null,
  };
  const heartbeat = setInterval(() => {
    if (!closed) socket.write(encodeFrame(0x9, ""));
  }, 25_000);
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    conn.onClose?.();
  };
  socket.on("close", finish);
  socket.on("error", finish);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const fin = buffer[0] & 0x80;
      const opcode = buffer[0] & 0x0f;
      const masked = buffer[1] & 0x80;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < offset + 2) return;
        length = buffer.readUInt16BE(offset); offset += 2;
      } else if (length === 127) {
        if (buffer.length < offset + 8) return;
        length = Number(buffer.readBigUInt64BE(offset)); offset += 8;
      }
      if (length > MAX_PAYLOAD) { conn.close(); return; }
      const maskOffset = offset;
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      let payload = buffer.subarray(offset, offset + length);
      if (masked) {
        const mask = buffer.subarray(maskOffset, maskOffset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
      }
      buffer = buffer.subarray(offset + length);
      if (opcode === 0x8) { conn.close(); finish(); return; }
      if (opcode === 0x9) { socket.write(encodeFrame(0xa, payload)); continue; }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(fragments).toString("utf8");
          fragments = [];
          conn.onMessage?.(text);
        }
      }
    }
  });
  onConnection(conn);
}
