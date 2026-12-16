/** In the pet's window: the bridge to the program around it (native/main.swift). */
import type {DeviceTransport} from '@littlea/device/host';
import {htmlLang, t, useWhalePack, type AvatarPack} from '@littlea/kit';
import whale from '../../kit/assets/whale.json';
import {DesktopPet, type PetWindow} from './pet.js';

// 鲸鱼娘's pictures come inside pet.html: the window fetches nothing.
useWhalePack(whale as AvatarPack | null);
document.documentElement.lang = htmlLang();
document.title = t('AmphionLive');

interface NativeWindow extends Window {
  webkit?: {messageHandlers: {pet: {postMessage(message: unknown): void}}};
  petReceive?(json: string): void;
  petSide?(side: string, stack: string): void;
  petAlone?(browser: string): void;
  petWakeOnJoin?(): void;
}
const native = window as NativeWindow;
const post = (message: unknown) => native.webkit?.messageHandlers.pet.postMessage(message);

const transport: DeviceTransport = {
  send: message => post({t: 'rpc', json: JSON.stringify(message)}),
  close: () => post({t: 'quit'}),
};
const frame: PetWindow = {
  fit: (size, boxes) => post({t: 'fit', ...size, boxes}),
  drag: () => post({t: 'drag'}),
  open: () => post({t: 'open'}),
  quit: () => post({t: 'quit'}),
  home: () => post({t: 'home'}),
};
const pet = new DesktopPet(document, transport, frame);
native.petReceive = json => transport.onMessage?.(JSON.parse(json));
native.petSide = (side, stack) => pet.setSide(side === 'left' ? 'left' : 'right', stack === 'below' ? 'below' : 'above');
native.petAlone = browser => pet.alone(browser);
native.petWakeOnJoin = () => pet.wakeOnJoin();
void pet.join();
