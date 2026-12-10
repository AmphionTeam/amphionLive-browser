/** What the extension uses of the host; the package itself is plain JavaScript. */
export interface DeviceTransport {
  send(message: unknown): void;
  close(reason?: string): void;
  onMessage?: (message: unknown) => void;
  onClose?: (reason?: string) => void;
}
export interface DevicePeer {
  closed: boolean;
  notify(method: string, params?: object): void;
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void;
  close(reason?: string): void;
}
export interface DeviceSession {
  peer: DevicePeer;
  awake: boolean;
  state: string;
}
export interface DeviceModule {
  id: string;
  offer(config: Record<string, unknown>): object | undefined;
  attach?(session: DeviceSession, agreed: object): void;
}
export class DeviceHost {
  constructor(options: {createBrain: (manifest: object) => unknown; modules?: DeviceModule[]; info?: {name: string; version: string}; confirmMs?: number; helloMs?: number; log?: (message: string) => void});
  onSession?: (session: DeviceSession) => void;
  accept(transport: DeviceTransport): DevicePeer;
}
