import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'config.local.json');
const python = path.join(root, 'runtime/asr-venv/Scripts/python.exe');
const args = process.argv.slice(2);
const command = args.shift();
const abs = value => path.resolve(value);
const fresh = () => new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
function run(executable, argv) {
  const result = spawnSync(executable, argv, { stdio: 'inherit', windowsHide: true, env: {...process.env, PYTHONDONTWRITEBYTECODE:'1'} });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`子程序执行失败 (${result.status ?? result.signal})`);
}
function transcribe(audio, prefix) {
  run(python, ['-B', path.join(root, 'app/transcribe.py'), abs(audio), '--out', prefix]);
}
function solve(request, output, transcript) {
  run(process.execPath, [path.join(root, 'app/solve.mjs'), abs(request), output, ...(transcript ? [abs(transcript)] : [])]);
}
function configStatus() {
  if (!fs.existsSync(configPath)) return '未找到 config.local.json（首次启动服务会生成）';
  try {
    const config = readJson(configPath);
    const filled = ['apiUrl', 'model', 'apiKey'].filter(key => String(config[key] || '').trim()).length;
    return filled === 3 ? 'config.local.json 已填写（doctor 不请求接口）' : `config.local.json 已填写 ${filled}/3 项`;
  } catch (error) {
    return `config.local.json 无法读取：${error.message}`;
  }
}
// CLI commands use config.local.json as a fallback; explicit environment variables still win.
try {
  const config = readJson(configPath);
  for (const [envKey, configKey] of [['UNIPUS_API_URL', 'apiUrl'], ['UNIPUS_MODEL', 'model'], ['UNIPUS_API_KEY', 'apiKey']]) {
    if (!String(process.env[envKey] || '').trim() && String(config[configKey] || '').trim()) {
      process.env[envKey] = String(config[configKey]).trim();
    }
  }
} catch {}
try {
  switch (command) {
    case 'doctor': {
      for (const file of ['runtime/asr-venv/Scripts/python.exe','models/base.en/model.bin','models/base.en/config.json','models/base.en/tokenizer.json','models/base.en/vocabulary.txt','userscripts/unipus.user.js','app/server.mjs','app/solve.mjs','app/transcribe.py','config.example.json']) {
        if (!fs.existsSync(path.join(root, file))) throw Error(`缺少文件: ${file}`);
      }
      run(python, ['-B', '-c', 'import sys; from faster_whisper import WhisperModel; WhisperModel(sys.argv[1],device="cpu",compute_type="int8",local_files_only=True); print("PASS: offline speech model loaded")', path.join(root, 'models/base.en')]);
      console.log(`PASS: Node ${process.version}; 项目文件、转写环境与模型可用。`);
      console.log('模型配置: ' + configStatus());
      if (!['UNIPUS_API_URL','UNIPUS_MODEL','UNIPUS_API_KEY'].every(k=>process.env[k])) console.log('环境变量: 未完整设置（可使用 config.local.json）');
      break;
    }
    case 'serve': {
      run(process.execPath, [path.join(root, 'app/server.mjs')]);
      break;
    }
    case 'transcribe': {
      if (!args[0]) throw Error('用法: unipus.cmd transcribe 音频路径 [输出前缀]');
      transcribe(args[0], args[1] ? abs(args[1]) : path.join(root, 'data/transcripts', fresh()));
      break;
    }
    case 'solve': {
      if (!args[0]) throw Error('用法: unipus.cmd solve 请求.json [转写.md] [答案.json]');
      solve(args[0], args[2] ? abs(args[2]) : path.join(root, 'data/answers', fresh()+'.json'), args[1]);
      break;
    }
    case 'pipeline': {
      if (!args[0] || !args[1]) throw Error('用法: unipus.cmd pipeline 请求.json 音频路径');
      const request = readJson(abs(args[0]));
      if (request.schema !== 'unipus.request.v1') throw Error('无效的请求文件');
      if (!['UNIPUS_API_URL','UNIPUS_MODEL','UNIPUS_API_KEY'].every(k=>process.env[k])) throw Error('请先配置三个 UNIPUS_API 环境变量，详见 README');
      const stamp = fresh();
      const prefix = path.join(root, 'data/transcripts', stamp);
      transcribe(args[1], prefix);
      solve(args[0], path.join(root, 'data/answers', stamp+'.json'), prefix+'.md');
      break;
    }
    default:
      console.log('Unipus Assistant\n  doctor                         检查环境\n  serve                          启动本地解题服务\n  transcribe 音频 [输出前缀]      离线转写\n  solve 请求 [转写] [答案]        调用配置的模型解题\n  pipeline 请求 音频             连续转写并解题\n详细使用方法见 README.md');
      if (command && command !== 'help') process.exitCode=1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
