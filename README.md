# Unipus Assistant 0.5.0

在 Unipus 练习页上解答选择题和填空题。浏览器脚本读取当前题目，本机服务处理听力材料、调用你配置的模型，并把答案送回页面。回填后，脚本会重新读取每个控件，核对网页实际显示的答案。最后的提交由使用者完成。

## 安装与启动

需要 Windows、Node.js 18 或更高版本、Tampermonkey，以及支持 Chat Completions 和 JSON 输出的模型接口。纯文字题只需要 Node 服务和模型配置。音视频转写的额外依赖见下文。

1. 在项目根目录运行以下命令，启动本机服务。首次启动会生成 `config.local.json` 并显示连接码。

   ```powershell
   npm ci
   npm start
   ```

2. 打开生成的配置，填写 `apiUrl`（完整接口地址）、`model`（服务商提供的模型名）和 `apiKey`，保留自动生成的 `token`。保存后重启服务。配置字段可参考 [config.example.json](config.example.json)。远程接口使用 HTTPS。
3. 在 Tampermonkey 新建脚本，将 [unipus.user.js](userscripts/unipus.user.js) 的完整内容粘贴并保存。如果已有旧版，更新原脚本。刷新 `https://ucontent.unipus.cn/` 下的练习页。
4. 在面板中打开 **更多 → 连接本地服务**，输入连接码。以后可直接点击 **解答当前题**。日常启动也可双击根目录的 `启动工作流.cmd`，使用期间保持服务窗口开启。

## 使用

| 操作 | 页面行为 |
| --- | --- |
| 解答当前题 | 纯文字题直接开始。有音视频时，勾选题干对应的材料，再点「开始解题」。同页的单词发音可略过。 |
| 连续做题 | 从当前练习开始，核对成功后点击可识别的「下一题」。遇到不支持的控件会记录题号或处理顺序。到达结束入口或无法继续时，弹窗汇总本次结果。 |
| 更多 → 补充材料 | 可粘贴已有转写、图片描述或个人经历。视频处理仅转写声音，依赖画面的题目需要补充描述。 |
| 更多 → 导入答案 | 选择已有答案 JSON。脚本核对网址、题干和控件后，显示「回填答案」。 |

自动回填默认开启。模型报告缺少材料时，可在「更多」查看结果并补充信息。页面已有作答时，自动覆盖前会请求确认。练习网站可能自行保存已填写的内容。

## 本地英语转写

首次在一台新电脑部署时，在仓库根目录创建 Python 环境并安装转写库：

```powershell
py -m venv runtime/asr-venv
.\runtime\asr-venv\Scripts\python.exe -m pip install faster-whisper
```

将 **faster-whisper 可加载的 CTranslate2 格式英语模型 `base.en`** 放到 `models/base.en/`，使 `model.bin`、`config.json`、`tokenizer.json` 和 `vocabulary.txt` 直接位于该目录。运行 `.\unipus.cmd doctor` 检查模型能否在本机加载。项目使用 CPU 和 int8 转写，并从本地模型目录加载权重。已有完整本地部署的用户可以复用其环境和模型。

## 数据和缓存

服务默认监听 `127.0.0.1:17861`。语音转写在本机完成，题目及转写文本会发送到配置的模型接口。本机配置中的模型密钥和连接码都应保存在本地。

每个任务保存在 `data/jobs/<任务编号>/`。浏览器完成与本地任务关联的回填并核对成功后，服务会清理该任务的媒体、转写和合并材料，保留 `request.json`、`answer.json` 和 `status.json`。失败任务及从外部文件导入的答案不会触发这项清理。

## 开发与验证

```powershell
npm test             # 选项回填、题目匹配、模型响应、配置及本地服务测试
.\unipus.cmd doctor   # 检查当前机器的环境和转写模型
```

浏览器端入口是 [userscripts/unipus.user.js](userscripts/unipus.user.js)，本地服务入口是 [app/server.mjs](app/server.mjs)。完整目录及各模块职责见 [仓库路径图](docs/repository-tree.md)。
