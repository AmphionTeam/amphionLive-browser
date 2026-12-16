#!/usr/bin/env node
// Serves examples/ on this computer, for trying AmphionLive on a page made up for it:
//   node scripts/serve-examples.mjs [port]      → http://127.0.0.1:8080/expense/
// Only on 127.0.0.1; nothing leaves the page.
import http from 'node:http';
import {existsSync, readFileSync, statSync} from 'node:fs';
import {extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../examples/', import.meta.url));
const port = Number(process.argv[2] ?? process.env.PORT ?? 8080);
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png'};

/** A request's file under examples/, or undefined. */
export function exampleFile(url) {
  const path = normalize(decodeURIComponent(new URL(url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  if (path.startsWith('..')) return undefined;
  let file = join(root, path);
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  return existsSync(file) ? file : undefined;
}

export function serveExamples(listenPort = port) {
  return http.createServer((req, res) => {
    const file = exampleFile(req.url ?? '/');
    if (!file) {
      res.writeHead(404, {'content-type': 'text/plain; charset=utf-8'});
      return res.end('没有这个页面。试试 /expense/');
    }
    res.writeHead(200, {'content-type': TYPES[extname(file)] ?? 'application/octet-stream'});
    res.end(readFileSync(file));
  }).listen(listenPort, '127.0.0.1');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  serveExamples().on('listening', () => console.log(`示例页：http://127.0.0.1:${port}/expense/  （Ctrl+C 停止）`));
}
