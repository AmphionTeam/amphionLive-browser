/** Transports are interchangeable: a WebSocket, a pipe (Chrome native messaging framing), or memory. */
const MAX_FRAME = 256 * 1024;

export function webSocketTransport(ws) {
  const t = {
    send: message => ws.readyState === 1 && ws.send(JSON.stringify(message)),
    sendBinary: data => ws.readyState === 1 && ws.send(data),
    close: reason => ws.close(1000, String(reason ?? '').slice(0, 60)),
  };
  const receive = (data, binary) => {
    if (binary) return t.onBinary?.(Buffer.from(data));
    const raw = data.toString();
    if (raw.length > MAX_FRAME) return;
    let message;
    try { message = JSON.parse(raw); } catch { message = undefined; }
    t.onMessage?.(message);
  };
  if (typeof ws.on === 'function') {
    ws.on('message', receive);
    ws.on('close', (code, reason) => t.onClose?.(reason?.toString() || code));
    ws.on('error', () => undefined);
  } else {
    ws.binaryType = 'arraybuffer';
    ws.onmessage = e => receive(e.data, typeof e.data !== 'string');
    ws.onclose = e => t.onClose?.(e.reason || e.code);
  }
  return t;
}

/** Length-prefixed JSON on two streams: what Chrome speaks with a native messaging host. */
export function pipeTransport(input, output) {
  let buffer = Buffer.alloc(0);
  const t = {
    send(message) {
      const body = Buffer.from(JSON.stringify(message));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      output.write(Buffer.concat([head, body]));
    },
    close() { output.end?.(); },
  };
  input.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readUInt32LE(0);
      if (size > MAX_FRAME) { t.onClose?.('frame too large'); input.destroy?.(); return; }
      if (buffer.length < 4 + size) return;
      const raw = buffer.subarray(4, 4 + size);
      buffer = buffer.subarray(4 + size);
      let message;
      try { message = JSON.parse(raw.toString()); } catch { message = undefined; }
      t.onMessage?.(message);
    }
  });
  input.on('end', () => t.onClose?.('end'));
  return t;
}

/** Two ends in one process: tests, and devices that live with the host. */
export function memoryPair() {
  const make = () => ({queue: []});
  const a = make(), b = make();
  const join = (from, to) => {
    from.send = m => queueMicrotask(() => to.onMessage?.(JSON.parse(JSON.stringify(m))));
    from.sendBinary = d => queueMicrotask(() => to.onBinary?.(Buffer.from(d)));
    from.close = r => queueMicrotask(() => to.onClose?.(r));
  };
  join(a, b);
  join(b, a);
  return [a, b];
}
