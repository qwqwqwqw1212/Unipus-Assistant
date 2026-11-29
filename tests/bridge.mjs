// End-to-end smoke test for the local bridge. Spawns a temporary copy of server.mjs
// against a mock model, then checks auth, validation, job lifecycle and persistence.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'bridge-test-token';
let mockDelay = 0;
const answer = {
  schema: 'unipus.answer.v1',
  exerciseId: '',
  choices: [{index: 0, labels: ['A'], reason: 'mock'}],
  blanks: [{index: 0, value: 'mock answer', reason: 'mock'}],
  unresolved: []
};
const mock = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    setTimeout(() => {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({choices: [{finish_reason: 'stop', message: {content: JSON.stringify(answer)}}]}));
    }, mockDelay);
  });
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
const mockPort = mock.address().port;

const freePort = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.on('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const port = probe.address().port;
    probe.close(() => resolve(port));
  });
});

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'unipus-bridge-'));
await fs.mkdir(path.join(tmp, 'app'), {recursive: true});
await fs.copyFile(path.join(root, 'app/server.mjs'), path.join(tmp, 'app/server.mjs'));
await fs.copyFile(path.join(root, 'app/solve.mjs'), path.join(tmp, 'app/solve.mjs'));
await fs.writeFile(path.join(tmp, 'config.local.json'), JSON.stringify({
  apiUrl: `http://127.0.0.1:${mockPort}/chat/completions`,
  model: 'mock-model',
  apiKey: 'sk-test',
  token: TOKEN
}), 'utf8');

const child = spawn(process.execPath, [path.join(tmp, 'app/server.mjs')], {
  cwd: tmp,
  env: {...process.env, UNIPUS_PORT: String(freePort)},
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
});
let boot = '';
child.stdout.on('data', chunk => { boot += chunk; });
child.stderr.on('data', chunk => { boot += chunk; });
const exited = new Promise(resolve => child.on('close', resolve));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const request = (method, route, {headers = {}, body} = {}) => new Promise((resolve, reject) => {
  const req = http.request({
    host: '127.0.0.1',
    port: freePort,
    path: route,
    method,
    headers: {'Content-Type': 'application/json', ...headers}
  }, res => {
    let data = '';
    res.on('data', chunk => { data += chunk; });
    res.on('end', () => {
      let json = null;
      try { json = JSON.parse(data); } catch {}
      resolve({status: res.statusCode, json, text: data});
    });
  });
  req.on('error', reject);
  if (body !== undefined) req.write(JSON.stringify(body));
  req.end();
});
const auth = {Authorization: `Bearer ${TOKEN}`};

async function waitForBoot() {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (boot.includes('已启动')) return;
    if (boot.includes('Error') || boot.includes('EADDRINUSE')) break;
    await sleep(50);
  }
  throw Error('服务启动失败：\n' + boot);
}

async function waitJob(id) {
  let last = null;
  for (let i = 0; i < 60; i++) {
    await sleep(150);
    last = (await request('GET', `/jobs/${id}`, {headers: auth})).json;
    if (last && last.state !== 'running') return last;
  }
  return last;
}

const exercise = media => ({
  schema: 'unipus.request.v1',
  exerciseId: 'bridge-ex',
  exercise: {
    choices: [{
      index: 0, type: 'multiple-choice', title: 'Q1',
      options: [{index: 0, label: 'A', text: 'a', selected: false}, {index: 1, label: 'B', text: 'b', selected: false}]
    }],
    blanks: [{index: 0, tag: 'input', label: '', placeholder: '', value: '', readonly: false}],
    media: media || []
  }
});
const jobBody = (opts = {}) => ({request: exercise(opts.media), mediaIndexes: opts.mediaIndexes || [], material: '', textOnly: true});

let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log('PASS ' + name); };

try {
  await waitForBoot();

  let result = await request('GET', '/health');
  check('health rejects missing token', () => assert.equal(result.status, 401));

  result = await request('GET', '/health', {headers: auth});
  check('health reports ready + api version', () => {
    assert.equal(result.status, 200);
    assert.equal(result.json.ready, true);
    assert.equal(result.json.api, 1);
    assert.deepEqual(result.json.issues, []);
  });

  result = await request('GET', '/health', {headers: {...auth, Host: `evil.example:${freePort}`}});
  check('rejects foreign Host header', () => assert.equal(result.status, 403));

  result = await request('GET', '/health', {headers: {...auth, Origin: 'https://evil.example'}});
  check('rejects foreign Origin', () => assert.equal(result.status, 403));

  result = await request('GET', '/health', {headers: {...auth, Origin: 'chrome-extension://abcdef'}});
  check('accepts extension Origin', () => assert.equal(result.status, 200));

  result = await request('POST', '/jobs', {headers: auth, body: {request: {schema: 'nope'}, mediaIndexes: []}});
  check('invalid request is a synchronous 400', () => {
    assert.equal(result.status, 400);
    assert.match(result.json.error, /练习数据无效/);
  });

  result = await request('POST', '/jobs', {headers: auth, body: jobBody()});
  check('valid text-only job returns 202', () => assert.equal(result.status, 202));
  const jobId = result.json.id;
  let job = await waitJob(jobId);
  check('text-only job completes', () => {
    assert.equal(job.state, 'done');
    assert.equal(job.answer.schema, 'unipus.answer.v1');
    assert.equal(job.answer.exerciseId, 'bridge-ex');
  });
  const dir = path.join(tmp, 'data/jobs', jobId);
  const files = await fs.readdir(dir);
  check('job directory contains answer and status', () => {
    assert.ok(files.includes('answer.json'));
    assert.ok(files.includes('status.json'));
    assert.ok(files.includes('request.json'));
  });

  result = await request('POST', '/jobs', {
    headers: auth,
    body: jobBody({media: [{index: 0, type: 'audio', url: 'https://evil.example/a.mp3'}], mediaIndexes: [0]})
  });
  job = await waitJob(result.json.id);
  check('rejects non-unipus media host', () => {
    assert.equal(job.state, 'error');
    assert.match(job.stage, /媒体只支持/);
  });

  result = await request('POST', '/jobs', {
    headers: auth,
    body: jobBody({
      media: [0, 1, 2, 3, 4].map(index => ({index, type: 'audio', url: `https://unipus.cn/${index}.mp3`})),
      mediaIndexes: [0, 1, 2, 3, 4]
    })
  });
  check('rejects more than four media before queueing', () => {
    assert.equal(result.status, 400);
    assert.match(result.json.error, /四段/);
  });

  mockDelay = 500;
  result = await request('POST', '/jobs', {headers: auth, body: jobBody()});
  const first = result.json.id;
  const concurrent = await request('POST', '/jobs', {headers: auth, body: jobBody()});
  check('rejects concurrent job', () => {
    assert.equal(concurrent.status, 409);
    assert.match(concurrent.json.error, /已有任务运行/);
  });
  job = await waitJob(first);
  check('slow job still completes', () => assert.equal(job.state, 'done'));
  mockDelay = 0;

  result = await request('GET', '/jobs/00000000-0000-0000-0000-000000000000', {headers: auth});
  check('unknown job is 404', () => assert.equal(result.status, 404));

  const cleanupRoute = `/jobs/${jobId}/cleanup`;
  const cache = ['media-0.bin','transcript-0.md','transcript-0.json','material.md'];
  for (const name of cache) await fs.writeFile(path.join(dir,name),'test');
  result = await request('POST', cleanupRoute, {body:{}});
  check('cleanup requires authorization', () => assert.equal(result.status,401));
  assert.ok((await fs.readdir(dir)).includes(cache[0]));
  for (let attempt=0;attempt<2;attempt++) {
    result = await request('POST', cleanupRoute, {headers:auth,body:{}});
    assert.equal(result.status,200);
  }
  const retained = await fs.readdir(dir);
  check('cleanup can be repeated and keeps request, answer and status', () => {
    assert.deepEqual(retained.sort(), ['answer.json','request.json','status.json']);
  });

  result = await request('GET', `/jobs/${jobId}`, {headers: auth});
  check('completed job can be fetched by id', () => assert.equal(result.status, 200));

  console.log(`\n${checks} bridge checks passed`);
} finally {
  child.kill();
  await Promise.race([exited, sleep(2000)]);
  mock.close();
  await fs.rm(tmp, {recursive: true, force: true});
}
