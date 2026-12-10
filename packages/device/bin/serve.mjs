#!/usr/bin/env node
// The device service on this computer: node bin/serve.mjs [--port 8795] [--brain script|livecode]
//   --brain livecode needs XIAOAN_SERVICE_LINK. Prints one pairing code; Enter prints another.
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DeviceHost} from '../src/index.mjs';
import {DeviceStore, createService} from '../src/service.mjs';
import {ScriptBrain} from '../src/brains/script.mjs';
import {AmphionLiveBrain, ticketFromLink} from '../src/brains/livecode.mjs';
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
const kind = arg('--brain', 'script');
const link = process.env.XIAOAN_SERVICE_LINK;
if (kind === 'livecode' && !link) throw new Error('--brain livecode 需要 XIAOAN_SERVICE_LINK');
const host = new DeviceHost({createBrain: () => (kind === 'livecode' ? new AmphionLiveBrain({ticket: ticketFromLink(link)}) : new ScriptBrain()), log: m => console.error(m)});
const service = createService({host, store: new DeviceStore(arg('--store', join(homedir(), '.config', 'xiaoan', 'devices.json')))});
const port = await service.listen(Number(arg('--port', 8795)));
console.log(`设备接入服务 http://127.0.0.1:${port}（${kind}）\n配对码 ${service.newCode()}（10 分钟内有效，一次性）`);
process.stdin.on('data', () => console.log(`配对码 ${service.newCode()}`));
