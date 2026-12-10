import type {DevicePeer, DeviceTransport} from './host.mjs';
export interface Question {
  id: string;
  title: string;
  detail?: string;
  [extra: string]: unknown;
}
export interface Device {
  peer: DevicePeer;
  wake(): Promise<unknown>;
  sleep(): Promise<unknown>;
  stop(): Promise<unknown>;
  sensor(name: string, value?: unknown): void;
}
export function connectDevice(options: {
  manifest: object;
  transport: DeviceTransport;
  onState?: (state: string) => void;
  onCaption?: (caption: Record<string, unknown>) => void;
  onConfirm?: (question: Question) => Promise<boolean> | boolean;
  onConfirmCancel?: (id: string) => void;
  log?: (message: string) => void;
}): Promise<Device>;
