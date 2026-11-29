# 仓库路径图 · 0.5.0

从浏览器上的一次点击追到本地结果，可以按 `userscripts/unipus.user.js → app/server.mjs → app/solve.mjs` 阅读。听力题在调用模型前，还会经过 `app/transcribe.py`。

```text
unipus-assistant/
├── README.md                     安装、配置与使用
├── .gitignore                    排除密钥、个人任务数据和本地依赖
├── config.example.json           可提交的配置样例
├── package.json                  Node 启动与测试命令
├── package-lock.json             锁定 Node 依赖
├── 启动工作流.cmd                直接启动本地服务
├── unipus.cmd                    命令行入口
├── Start-Unipus.bat              PowerShell 启动器入口
├── launch.ps1                    启动器实现
├── userscripts/
│   └── unipus.user.js            练习采集、面板、回填核对、切题
├── app/
│   ├── server.mjs                连接验证、任务、媒体下载和缓存清理
│   ├── solve.mjs                 模型调用与答案校验
│   ├── transcribe.py             本地英语转写
│   └── cli.mjs                   环境检查、转写、解题和流水线命令
├── tests/
│   ├── choice-adapter.mjs        选项状态与回填
│   ├── identity.mjs              题目匹配与媒体选择
│   ├── solve.mjs                 模型响应处理
│   ├── config.mjs                配置读取与启动
│   └── bridge.mjs                本地服务、任务与清理
└── docs/
    └── repository-tree.md        本图
```

上图列出 GitHub 源码版的主要文件。本地部署还包含以下路径，现有 `.gitignore` 会将它们排除：

```text
config.local.json                 本机接口、密钥与连接码
node_modules/                     npm ci 安装的依赖
runtime/asr-venv/                 本机 Python 环境
models/base.en/                   离线英语模型
data/jobs/<任务编号>/              请求、答案、状态和任务缓存
archive/                          历史版本及采集快照
```
