// Chrome for tests that can never reach the DSH running on this computer (127.0.0.1:47613): that DSH
// trusts this extension's id, so a test browser connected to it would act for the person at this
// computer (and has: it handed over their login). Rewriting WebSocket in pages does not cover the
// offscreen document or the service worker; on macOS the whole browser runs in a sandbox that
// refuses that one port. Elsewhere: plain Chrome (stop DSH first).
import {chmodSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export const DSH_PORT = 47613;

let wrapper;
/** Launch options for playwright-core: spread them in place of `channel: 'chrome'`. */
export function chromeWithoutDsh() {
  if (process.platform !== 'darwin') return {channel: 'chrome'};
  if (!wrapper) {
    // One folder for every run (rewritten each time), not a new one left behind per run.
    const dir = join(tmpdir(), 'chrome-without-dsh');
    mkdirSync(dir, {recursive: true});
    const profile = join(dir, 'no-dsh.sb');
    writeFileSync(profile, `(version 1)\n(allow default)\n(deny network-outbound (remote ip "localhost:${DSH_PORT}"))\n`);
    wrapper = join(dir, 'chrome');
    writeFileSync(wrapper, `#!/bin/sh\nexec /usr/bin/sandbox-exec -f '${profile}' '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' "$@"\n`);
    chmodSync(wrapper, 0o755);
  }
  return {executablePath: wrapper};
}
