/**
 * The implementations a host offers, by slot. A host (the extension, a site) builds its catalog
 * from the factories it bundles; nothing registers itself globally, so an implementation that is
 * not bundled cannot appear in a list.
 */
import {fieldMissing, type ImplConfig, type ImplEnv, type ImplFactory, type ImplMeta, type Slot} from './types.js';

export interface SlotChoice {
  id: string;
  config: ImplConfig;
}

export interface Catalog {
  list(slot: Slot): ImplMeta[];
  get<T>(slot: Slot, id: string): ImplFactory<T> | undefined;
  create<T>(slot: Slot, choice: SlotChoice, env: ImplEnv): T;
  /** Fields the user still has to fill in before this choice works. */
  missing(slot: Slot, choice: SlotChoice): string[];
}

export function createCatalog(factories: ImplFactory<unknown>[]): Catalog {
  const bySlot = new Map<Slot, ImplFactory<unknown>[]>();
  for (const factory of factories) {
    if (factory.supported && !factory.supported()) continue;
    const list = bySlot.get(factory.meta.slot) ?? [];
    if (list.some(f => f.meta.id === factory.meta.id)) throw new Error(`duplicate implementation ${factory.meta.id}`);
    list.push(factory);
    bySlot.set(factory.meta.slot, list);
  }
  const get = <T>(slot: Slot, id: string) =>
    bySlot.get(slot)?.find(f => f.meta.id === id) as ImplFactory<T> | undefined;
  return {
    list: slot => (bySlot.get(slot) ?? []).map(f => f.meta),
    get,
    create<T>(slot: Slot, choice: SlotChoice, env: ImplEnv): T {
      const factory = get<T>(slot, choice.id);
      if (!factory) throw new Error(`no ${slot} implementation "${choice.id}" in this build`);
      return factory.create(choice.config, env);
    },
    missing(slot, choice) {
      const factory = get(slot, choice.id);
      if (!factory) return [];
      return factory.meta.fields.filter(f => fieldMissing(f, choice.config)).map(f => f.label);
    },
  };
}
