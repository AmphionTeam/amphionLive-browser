/**
 * How AmphionLive stands, as Amphion Work is told over the management link (protocol's BrowserState): the
 * desktop pet, the account login and the versions of the parts. All of it read from what the extension
 * keeps anyway (settings, the pet's state, the pet's version once it has said it).
 */
import type {BrowserState} from '@littlea/protocol';
import {petState, type PetState} from './pet-state.js';
import {loadSettings, type Settings} from './settings.js';

export const PET_VERSION_KEY = 'petVersion';

export async function petVersion(): Promise<string | null> {
  const value = (await chrome.storage.local.get(PET_VERSION_KEY))[PET_VERSION_KEY];
  return typeof value === 'string' && /^\d+(\.\d+){1,3}$/.test(value) ? value : null;
}
export const setPetVersion = (version: string) => chrome.storage.local.set({[PET_VERSION_KEY]: version});

/** The state from its parts (pure, for the tests). */
export function stateOf(settings: Pick<Settings, 'desktopPet' | 'account' | 'accountExpired'>, pet: PetState, versions: {extension: string; pet: string | null}): Omit<BrowserState, 'type'> {
  const name = settings.account.trim() || null;
  return {
    pet: pet === 'missing' ? 'missing' : settings.desktopPet ? 'shown' : 'hidden',
    // What there really is: the switch on says nothing of a pet that did not start or ended.
    petLive: settings.desktopPet || pet === 'missing' ? pet : 'off',
    account: name ? {state: settings.accountExpired ? 'expired' : 'ok', name: name.slice(0, 64)} : {state: 'none', name: null},
    versions,
  };
}

export async function managedState(): Promise<Omit<BrowserState, 'type'>> {
  const [settings, pet, version] = await Promise.all([loadSettings(), petState(), petVersion()]);
  return stateOf(settings, pet, {extension: chrome.runtime.getManifest().version, pet: version});
}

/** Called when anything the state is made of may have changed. */
export function onManagedChange(listener: () => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.settings || changes.petState || changes[PET_VERSION_KEY])) listener();
  });
}
