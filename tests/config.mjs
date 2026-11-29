// Config handling tests: BOM tolerance, missing fields reported by /health, invalid JSON exits cleanly.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverSource = path.join(root, 'app/server.mjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function makeRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unipus-config-'));
  await fs.mkdir(path.join(dir, 'app'), {recursive: true});
  await fs.copyFile(serverSource, path.join(dir, 'app/server.mjs'));
  return dir;
}

function start(dir, port) {
  const child = spawn(process.execPath, [path.join(dir, 'app/server.mjs')], {
    cwd: dir,
    env: {...process.env, UNIPUS_PORT: String(port)},
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { out += chunk; });
  const closed = new Promise(resolve => child.on('close', code => resolve({code, out})));
  return {child, closed, output: () => out};
}

function health(port, token) {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, path: '/health', method: 'GET', headers: {Authorization: `Bearer ${token}`}}, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({status: res.statusCode, json: JSON.parse(data)}));
    });
    req.on('error', reject);
    req.end();
  });
}

let checks = 0;
function check(name, fn) { fn(); checks++; console.log('PASS ' + name); }

const roots = [];
try {
  {
    const dir = await makeRoot();
    roots.push(dir);
    const port = await freePort();
    const config = {apiUrl: '', model: '', apiKey: '', token: 'bom-token'};
    await fs.writeFile(path.join(dir, 'config.local.json'), '\uFEFF' + JSON.stringify(config), 'utf8');
    const proc = start(dir, port);
    try {
      const deadline = Date.now() + 8000;
      let result = null;
      while (Date.now() < deadline) {
        try { result = await health(port, 'bom-token'); break; }
        catch { await sleep(80); }
      }
      check('BOM config boots and reports missing fields', () => {
        assert.ok(result, proc.output());
        assert.equal(result.status, 200);
        assert.equal(result.json.ready, false);
        assert.ok(result.json.issues.some(item => item.includes('apiKey')));
        assert.ok(result.json.issues.some(item => item.includes('apiUrl')));
      });
    } finally {
      proc.child.kill();
      await proc.closed;
    }
  }

  {
    const dir = await makeRoot();
    roots.push(dir);
    const port = await freePort();
    await fs.writeFile(path.join(dir, 'config.local.json'), '{"apiUrl": "https://example.com", ', 'utf8');
    const proc = start(dir, port);
    const {code, out} = await proc.closed;
    check('invalid config exits with a friendly message', () => {
      assert.equal(code, 1);
      assert.match(out, /配置文件不是合法 JSON/);
      assert.ok(!out.includes('    at '), out);
    });
  }

  console.log(`\n${checks} config checks passed`);
} finally {
  await Promise.all(roots.map(dir => fs.rm(dir, {recursive: true, force: true})));
}
