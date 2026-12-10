export class Brain {
  on(event: string, fn: (value: never) => void): void;
  emit(event: string, value?: unknown): void;
  start(session: unknown): Promise<void>;
  stop(): void;
  cancel(): void;
  audioIn(data: unknown): void;
  text(words: string): void;
}
