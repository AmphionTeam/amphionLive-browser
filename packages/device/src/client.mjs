/** The device's side: give it a manifest and a transport, and say what each thing does. */
import {Peer} from './protocol.mjs';

export async function connectDevice({manifest, transport, onState, onCaption, onAudio, onClear, onExpress, onConfirm, onConfirmCancel, tools = {}, log}) {
  const peer = new Peer(transport, {log});
  peer.on('state/changed', p => onState?.(p.state));
  peer.on('state/caption', p => onCaption?.(p));
  peer.on('audio/clear', () => onClear?.());
  peer.on('express/play', p => onExpress?.(p));
  peer.on('confirm/cancel', p => onConfirmCancel?.(p.id));
  peer.onBinary = data => onAudio?.(data);
  peer.method('ping', () => ({}));
  peer.method('confirm/ask', async q => ({approve: (await onConfirm?.(q)) === true}));
  peer.method('tools/call', async ({name, arguments: args}) => {
    try {
      const value = tools[name] ? await tools[name](args ?? {}) : undefined;
      if (value === undefined && !tools[name]) return {isError: true, content: [{type: 'text', text: `没有工具 ${name}`}]};
      return {content: [{type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? {})}]};
    } catch (error) {
      return {isError: true, content: [{type: 'text', text: String(error.message ?? error)}]};
    }
  });
  const agreed = await peer.request('initialize', {manifest});
  return {
    peer, agreed,
    wake: () => peer.request('session/wake', {}, 30_000),
    sleep: () => peer.request('session/sleep'),
    stop: () => peer.request('session/stop'),
    say: text => peer.request('session/text', {text}),
    audio: data => peer.sendBinary(data),
    sensor: (name, value) => peer.notify('sensors/event', {name, value}),
    close: () => peer.close('bye'),
  };
}
