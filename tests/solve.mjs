// Boundary tests for app/solve.mjs: JSON fences, empty/readonly blanks, BOM, EEXIST.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const solvePath = path.join(root, 'app/solve.mjs');
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'unipus-solve-'));

const good = {
  schema: 'unipus.answer.v1',
  exerciseId: '',
  choices: [{index: 0, labels: ['A'], reason: 'mock'}],
  blanks: [{index: 0, value: 'value', reason: 'mock'}],
  unresolved: []
};
let mode = 'good';
const mock = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    let content = JSON.stringify(good);
    let finish = 'stop';
    if (mode === 'fenced') content = '```json\n' + content + '\n```';
    else if (mode === 'array') content = [{type: 'text', text: JSON.stringify(good)}];
    else if (mode === 'empty') content = JSON.stringify({...good, blanks: [{index: 0, value: '   ', reason: 'mock'}]});
    else if (mode === 'missing') content = JSON.stringify({...good, choices: [], blanks: []});
    else if (mode === 'badindex') content = JSON.stringify({...good, choices: [{index: 9, labels: ['A'], reason: 'mock'}]});
    else if (mode === 'truncated') finish = 'length';
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({choices: [{finish_reason: finish, message: {content}}]}));
  });
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
const mockPort = mock.address().port;

const request = {
  schema: 'unipus.request.v1',
  exerciseId: 'solve-ex',
  exercise: {
    choices: [{
      index: 0, type: 'multiple-choice', title: 'Q1',
      options: [{index: 0, label: 'A', text: 'a'}, {index: 1, label: 'B', text: 'b'}]
    }],
    blanks: [{index: 0, tag: 'input', label: '', placeholder: '', value: '', readonly: false}],
    media: []
  }
};
const readonlyRequest = structuredClone(request);
readonlyRequest.exercise.blanks[0].readonly = true;

const requestPath = path.join(tmp, 'request.json');
const readonlyPath = path.join(tmp, 'request-readonly.json');
const bomPath = path.join(tmp, 'request-bom.json');
await fs.writeFile(requestPath, JSON.stringify(request), 'utf8');
await fs.writeFile(readonlyPath, JSON.stringify(readonlyRequest), 'utf8');
await fs.writeFile(bomPath, '\uFEFF' + JSON.stringify(request), 'utf8');

function runSolve(requestFile, outputFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [solvePath, requestFile, outputFile], {
      cwd: tmp,
      env: {
        ...process.env,
        UNIPUS_API_URL: `http://127.0.0.1:${mockPort}/chat/completions`,
        UNIPUS_MODEL: 'mock-model',
        UNIPUS_API_KEY: 'sk-test'
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    const timer = setTimeout(() => { child.kill(); reject(Error('solve timeout')); }, 15000);
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timer); resolve({code, out, err}); });
  });
}

let checks = 0;
function check(name, fn) { fn(); checks++; console.log('PASS ' + name); }
const readAnswer = file => JSON.parse(fsSync.readFileSync(file, 'utf8'));

try {
  mode = 'good';
  let output = path.join(tmp, 'out-good.json');
  let result = await runSolve(requestPath, output);
  check('good response is saved', () => {
    assert.equal(result.code, 0, result.err);
    const answer = readAnswer(output);
    assert.equal(answer.exerciseId, 'solve-ex');
    assert.equal(answer.choices.length, 1);
    assert.equal(answer.blanks.length, 1);
    assert.deepEqual(answer.unresolved, []);
  });

  mode = 'fenced';
  output = path.join(tmp, 'out-fenced.json');
  result = await runSolve(requestPath, output);
  check('markdown-fenced JSON is parsed', () => {
    assert.equal(result.code, 0, result.err);
    assert.equal(readAnswer(output).choices.length, 1);
  });

  mode = 'array';
  output = path.join(tmp, 'out-array.json');
  result = await runSolve(requestPath, output);
  check('array content is joined and parsed', () => {
    assert.equal(result.code, 0, result.err);
    assert.equal(readAnswer(output).blanks.length, 1);
  });

  mode = 'empty';
  output = path.join(tmp, 'out-empty.json');
  result = await runSolve(requestPath, output);
  check('whitespace blank is dropped and reported', () => {
    assert.equal(result.code, 0, result.err);
    const answer = readAnswer(output);
    assert.equal(answer.blanks.length, 0);
    assert.ok(answer.unresolved.some(item => item.includes('为空')));
  });

  mode = 'good';
  output = path.join(tmp, 'out-readonly.json');
  result = await runSolve(readonlyPath, output);
  check('readonly blank is ignored, choices kept', () => {
    assert.equal(result.code, 0, result.err);
    const answer = readAnswer(output);
    assert.equal(answer.blanks.length, 0);
    assert.equal(answer.choices.length, 1);
    assert.ok(answer.unresolved.some(item => item.includes('只读')));
  });

  mode = 'missing';
  output = path.join(tmp, 'out-missing.json');
  result = await runSolve(requestPath, output);
  check('missing answers are reported', () => {
    assert.equal(result.code, 0, result.err);
    assert.equal(readAnswer(output).unresolved.length, 2);
  });

  mode = 'badindex';
  output = path.join(tmp, 'out-badindex.json');
  result = await runSolve(requestPath, output);
  check('invalid index fails without a stack trace', () => {
    assert.equal(result.code, 1);
    assert.match(result.err, /无效或重复题号/);
    assert.ok(!result.err.includes('    at '), result.err);
  });

  mode = 'truncated';
  output = path.join(tmp, 'out-truncated.json');
  result = await runSolve(requestPath, output);
  check('length finish reason is reported', () => {
    assert.equal(result.code, 1);
    assert.match(result.err, /被截断/);
  });

  mode = 'good';
  output = path.join(tmp, 'out-eexist.json');
  await runSolve(requestPath, output);
  result = await runSolve(requestPath, output);
  check('existing output path gives a friendly error', () => {
    assert.equal(result.code, 1);
    assert.match(result.err, /答案文件已存在/);
    assert.ok(!result.err.includes('    at '), result.err);
  });

  output = path.join(tmp, 'out-bom.json');
  const bomResult = await runSolve(bomPath, output);
  check('BOM-prefixed request is accepted', () => {
    assert.equal(bomResult.code, 0, bomResult.err);
  });

  console.log(`\n${checks} solve checks passed`);
} finally {
  mock.close();
  await fs.rm(tmp, {recursive: true, force: true});
}
