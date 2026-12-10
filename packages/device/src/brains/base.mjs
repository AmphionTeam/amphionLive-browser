export class Brain {
  #listeners = new Map();
  on(event, fn) { (this.#listeners.get(event) ?? this.#listeners.set(event, []).get(event)).push(fn); }
  emit(event, value) { for (const fn of this.#listeners.get(event) ?? []) fn(value); }
  async start() {}
  stop() {}
  cancel() {}
  audioIn() {}
  text() {}
}
