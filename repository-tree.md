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
