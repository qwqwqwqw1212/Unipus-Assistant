import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'config.local.json');
const HOST = '127.0.0.1';
const PORT = Number(process.env.UNIPUS_PORT) || 17861;
const VERSION = '0.5.0';
const API_VERSION = 1;
const MAX_MEDIA = 4;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const stripBom = text => text.replace(/^\uFEFF/, '');
const writeJson = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2), 'utf8');

async function loadConfig() {
  let raw;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const fresh = {apiUrl: '', model: '', apiKey: '', token: crypto.randomBytes(24).toString('hex')};
    await writeJson(configPath, fresh);
    return {config: fresh, created: true};
  }
  let config;
  try {
    config = JSON.parse(stripBom(raw));
  } catch (error) {
    throw Error(`配置文件不是合法 JSON：${configPath}\n请检查多余逗号、注释或 BOM。原始错误：${error.message}`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error(`配置文件内容必须是 JSON 对象：${configPath}`);
  let changed = false;
  for (const key of ['apiUrl', 'model', 'apiKey', 'token']) {
    if (typeof config[key] !== 'string') {
      config[key] = config[key] == null ? '' : String(config[key]);
      changed = true;
    }
  }
  if (!config.token.trim()) {
    config.token = crypto.randomBytes(24).toString('hex');
    changed = true;
  }
  if (changed) await writeJson(configPath, config);
  return {config, created: false};
}

let config;
let createdConfig = false;
try {
  const loaded = await loadConfig();
  config = loaded.config;
  createdConfig = loaded.created;
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
config.apiUrl = config.apiUrl.trim();
config.model = config.model.trim();
config.apiKey = config.apiKey.trim();
config.token = config.token.trim();

const env = {
  ...process.env,
  UNIPUS_API_URL: process.env.UNIPUS_API_URL?.trim() || config.apiUrl,
  UNIPUS_MODEL: process.env.UNIPUS_MODEL?.trim() || config.model,
  UNIPUS_API_KEY: process.env.UNIPUS_API_KEY?.trim() || config.apiKey,
  PYTHONDONTWRITEBYTECODE: '1'
};

function configIssues() {
  const issues = [];
  const urlText = (env.UNIPUS_API_URL || '').trim();
  if (!urlText) issues.push('apiUrl 未设置');
  else {
    try {
      const url = new URL(urlText);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) issues.push('远程 apiUrl 必须使用 HTTPS');
    } catch {
      issues.push('apiUrl 不是合法 URL');
    }
  }
  if (!(env.UNIPUS_MODEL || '').trim()) issues.push('model 未设置');
  if (!(env.UNIPUS_API_KEY || '').trim()) issues.push('apiKey 未设置');
  return issues;
}
const ready = () => configIssues().length === 0;

function maskToken(token) {
  return token.length <= 8 ? '********' : token.slice(0, 4) + '...' + token.slice(-4);
}

function authorized(header) {
  if (typeof header !== 'string') return false;
  const actual = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${config.token}`);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

let job = null;

function run(exe, args, timeout = 15 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let log = '';
    child.stdout.on('data', () => {});
    child.stderr.on('data', chunk => { log = (log + chunk).slice(-4000); });
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      const lines = log.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const detail = lines.slice(-2).join(' | ').slice(0, 600) || `退出码 ${code}`;
      reject(Error('处理失败：' + detail.replaceAll(env.UNIPUS_API_KEY || '__none__', '[隐藏]')));
    });
  });
}

function validateRequest(request) {
  if (!request || request.schema !== 'unipus.request.v1') throw Error('练习数据无效');
  if (typeof request.exerciseId !== 'string' || !request.exerciseId) throw Error('练习标识缺失');
  if (!Array.isArray(request.exercise?.choices) || !Array.isArray(request.exercise?.blanks)) throw Error('练习数据无效');
  if (request.exercise.media != null && !Array.isArray(request.exercise.media)) throw Error('媒体数据无效');
}

function checkMediaUrl(url) {
  const host = url.hostname;
  if (url.protocol !== 'https:' || !(host === 'unipus.cn' || host.endsWith('.unipus.cn')) || url.username || url.password || url.port) {
    throw Error('媒体只支持 unipus.cn 的 HTTPS 地址；其他来源请提供转写文本');
  }
}

async function persist(current, dir) {
  try {
    await writeJson(path.join(dir, 'status.json'), {
      id: current.id,
      state: current.state,
      stage: current.stage,
      updatedAt: new Date().toISOString()
    });
  } catch {}
}

async function loadJob(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const dir = path.join(root, 'data/jobs', id);
  try {
    const status = JSON.parse(stripBom(await fs.readFile(path.join(dir, 'status.json'), 'utf8')));
    const answer = await fs.readFile(path.join(dir, 'answer.json'), 'utf8')
      .then(text => JSON.parse(stripBom(text)))
      .catch(() => null);
    return {...status, answer};
  } catch {
    return null;
  }
}

async function markInterruptedJobs() {
  let entries = [];
  try { entries = await fs.readdir(path.join(root, 'data/jobs'), {withFileTypes: true}); }
  catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, 'data/jobs', entry.name, 'status.json');
    try {
      const status = JSON.parse(stripBom(await fs.readFile(file, 'utf8')));
      if (status.state !== 'running') continue;
      await writeJson(file, {...status, state: 'error', stage: '服务已重启，任务中断，请重新开始', updatedAt: new Date().toISOString()});
    } catch {}
  }
}
await markInterruptedJobs();

async function execute(current, body) {
  const dir = path.join(root, 'data/jobs', current.id);
  try {
    await fs.mkdir(dir, {recursive: true});
    await persist(current, dir);
    const request = body.request;
    validateRequest(request);
    const media = request.exercise.media || [];
    const selected = media.filter(item => body.mediaIndexes.includes(item.index));
    if (selected.length !== body.mediaIndexes.length) throw Error('媒体索引与页面不一致，请重新准备解题');
    if (selected.length > MAX_MEDIA) throw Error('一次最多处理四段媒体');

    let material = body.material;
    const transcriptionArgs = [];
    for (const [index, item] of selected.entries()) {
      current.stage = `下载媒体 ${index + 1}/${selected.length}`;
      if (!item || typeof item.url !== 'string') throw Error('媒体地址缺失，请改为粘贴转写文本');
      const url = new URL(item.url);
      url.hash = '';
      checkMediaUrl(url);
      const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(120000)});
      if (!response.ok) throw Error(`媒体下载失败 HTTP ${response.status}，可改为粘贴转写文本`);
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) throw Error('媒体超过100MB');
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType && !/^(audio\/|video\/|application\/octet-stream)/.test(contentType)) {
        throw Error(`媒体类型不支持：${contentType}`);
      }
      const audio = path.join(dir, `media-${index}.bin`);
      const file = await fs.open(audio,'wx');
      try {
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_MEDIA_BYTES) throw Error('媒体超过100MB');
        await file.writeFile(chunk);
      }
      } finally { await file.close(); }

      current.stage = `离线转写 ${index + 1}/${selected.length}`;
      const prefix = path.join(dir, `transcript-${index}`);
      transcriptionArgs.push(audio, prefix);
    }
    if (transcriptionArgs.length) {
      current.stage = '离线转写';
      await run(path.join(root,'runtime/asr-venv/Scripts/python.exe'), ['-B',path.join(root,'app/transcribe.py'),'--batch',...transcriptionArgs], selected.length * 15 * 60 * 1000);
      for (let i=0;i<selected.length;i++) material += '\n' + await fs.readFile(path.join(dir,`transcript-${i}.md`),'utf8');
    }

    if (body.textOnly !== true && !material && media.length) {
      throw Error('请选择题目媒体、提供材料，或明确勾选纯文字题');
    }
    request.exercise.media = selected;
    await writeJson(path.join(dir, 'request.json'), request);
    if (material) await fs.writeFile(path.join(dir, 'material.md'), material, 'utf8');

    current.stage = '模型解题';
    await persist(current, dir);
    await run(process.execPath, [
      path.join(root, 'app/solve.mjs'),
      path.join(dir, 'request.json'),
      path.join(dir, 'answer.json'),
      ...(material ? [path.join(dir, 'material.md')] : [])
    ]);
    current.answer = JSON.parse(stripBom(await fs.readFile(path.join(dir, 'answer.json'), 'utf8')));
    current.stage = '完成';
    await persist({...current,state:'done'}, dir);
    current.state = 'done';
  } catch (error) {
    current.state = 'error';
    current.stage = error.message;
  } finally {
    await persist(current, dir);
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const send = (status, data) => { res.writeHead(status); res.end(JSON.stringify(data)); };
  const host = req.headers.host;
  if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) return send(403, {error: '非法访问地址'});
  const origin = req.headers.origin;
  if (origin && !/^https:\/\/ucontent\.unipus\.cn$/.test(origin) && !/^(chrome|moz|safari-web)-extension:\/\//.test(origin)) {
    return send(403, {error: '来源不允许'});
  }
  if (!authorized(req.headers.authorization)) return send(401, {error: '连接码不正确'});
  try {
    if (req.method === 'GET' && req.url === '/health') {
      return send(200, {ready: ready(), issues: configIssues(), version: VERSION, api: API_VERSION});
    }
    if (req.method === 'GET' && req.url?.startsWith('/jobs/')) {
      const id = req.url.slice('/jobs/'.length);
      if (job && id === job.id) return send(200, job);
      const saved = await loadJob(id);
      return saved ? send(200, saved) : send(404, {error: '任务不存在'});
    }
    const cleanup = req.method === 'POST' && /^\/jobs\/([0-9a-f-]{36})\/cleanup$/i.exec(req.url || '');
    if (cleanup) {
      const id = cleanup[1];
      const saved = await loadJob(id);
      if (!saved) return send(404, {error: '任务不存在'});
      if (saved.state !== 'done' || !saved.answer || (job?.id === id && job.state !== 'done')) {
        return send(409, {error: '任务尚未成功完成'});
      }
      const jobsDir = await fs.realpath(path.join(root, 'data/jobs'));
      const dir = path.join(jobsDir,id);
      if ((await fs.lstat(dir)).isSymbolicLink() || await fs.realpath(dir) !== dir) {
        return send(409, {error: '任务目录无法安全清理'});
      }
      for (const name of await fs.readdir(dir)) {
        if (!/^(?:media-\d+\.bin|transcript-\d+\.(?:md|json)|material\.md)$/.test(name)) continue;
        await fs.unlink(path.join(dir,name)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      return send(200, {cleaned:true});
    }
    if (req.method !== 'POST' || req.url !== '/jobs') return send(404, {error: '不存在'});
    if (!ready()) return send(400, {error: '模型配置不完整：' + configIssues().join('；') + '。请编辑 ' + configPath + ' 后重启服务'});
    if (job?.state === 'running') return send(409, {error: '已有任务运行，请等待完成'});

    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return send(413, {error: '请求过大'});
    }
    if (!raw.trim()) throw Error('请求体为空');
    let body;
    try { body = JSON.parse(stripBom(raw)); }
    catch { throw Error('请求体不是合法 JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('请求体必须是 JSON 对象');
    validateRequest(body.request);
    if (!Array.isArray(body.mediaIndexes)) throw Error('mediaIndexes 必须是数组');
    if (body.mediaIndexes.length > MAX_MEDIA) throw Error('一次最多处理四段媒体');
    if (typeof body.material !== 'string') throw Error('material 必须是字符串');
    if (body.textOnly !== undefined && typeof body.textOnly !== 'boolean') throw Error('textOnly 必须是布尔值');

    job = {id: crypto.randomUUID(), state: 'running', stage: '检查材料'};
    send(202, {id: job.id});
    void execute(job, body);
  } catch (error) {
    send(400, {error: error.message});
  }
});

server.listen(PORT, HOST, () => {
  console.log('Unipus 本地工作流已启动。保持此窗口开启。');
  console.log(`地址：http://${HOST}:${PORT}`);
  const showToken = createdConfig || process.env.UNIPUS_SHOW_TOKEN === '1';
  console.log('连接码：' + (showToken ? config.token : maskToken(config.token)));
  if (!showToken) console.log('（完整连接码见 config.local.json 的 token 字段；设置 UNIPUS_SHOW_TOKEN=1 可在此显示）');
  const issues = configIssues();
  console.log('模型配置：' + (issues.length ? '未就绪（' + issues.join('；') + '）' : '已设置'));
});
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${PORT} 已占用，请检查是否已经启动服务` : error.message);
  process.exitCode = 1;
});
