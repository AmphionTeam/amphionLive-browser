#!/usr/bin/env node
// Checks a device: prints a pairing code, waits for it to join, and reports the level it reaches.
import {DeviceHost} from '../src/index.mjs';
import {createService} from '../src/service.mjs';
import {ScriptBrain} from '../src/brains/script.mjs';
import {runConformance} from '../src/conformance.mjs';
const host = new DeviceHost({createBrain: () => new ScriptBrain()});
const service = createService({host});
const i = process.argv.indexOf('--port');
const port = await service.listen(i < 0 ? 8796 : Number(process.argv[i + 1]));
console.log(`把设备接到 http://127.0.0.1:${port}，配对码 ${service.newCode()}`);
host.onSession = session => setTimeout(async () => {
  const r = await runConformance(session);
  for (const x of r.results) console.log(`${x.ok ? '通过' : '没过'}  ${x.level.padEnd(4)} ${x.name}${x.why ? `：${x.why}` : ''}`);
  console.log(`\n达到：${r.level ?? '未达到基本要求'}\n还要人工看：`);
  for (const m of r.manual) console.log(`  ${m.level} ${m.name}`);
  await service.close();
  process.exit(r.level ? 0 : 1);
}, 300);
