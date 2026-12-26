# 学习平台 / Learning Platform

![An illustrated learning journey](docs/images/learning-platform-cover.png)

[中文](#中文) | [English](#english)

> **预览版 / Preview:** 此版本适合本地体验和开发，英文翻译及安全审查仍在进行，请勿用于生产或高风险考核。
> This preview is for local evaluation and development. Translation and security review are incomplete; do not use it in production or for high-stakes assessments.

| 资料库 / Materials library | 学习项目 / Learning project |
| --- | --- |
| ![管理端资料库的示例截图 / Materials library with sample content](docs/images/materials-demo.jpg) | ![学员学习项目的示例截图 / A learner's sample project](docs/images/learning-project-demo.jpg) |

截图来自隔离的演示环境，所有人物、课程和数据均为示例。<br>
Screenshots use synthetic people, courses, and data from an isolated demonstration environment.

## 中文

这是一个面向团队培训的自部署学习平台。它包含学习资料、学习项目与地图、考试、学习进度、能力模型、成长记录和管理看板，并提供可选的 AI 和企业系统集成。

### 功能一览

- **学习内容：**管理文字、文件及其他资料，组织学习项目和阶段，向学员分配内容。
- **练习与考核：**创建练习卷或正式考试卷，查看进度和成绩。
- **成长与管理：**展示经验、徽章、能力模型和管理看板，并支持不同角色。
- **可选集成：**AI 问答和资料生成、钉钉登录等功能需要自行配置，详见下方限制。

**语言支持：**登录页、侧边导航、学员首页与项目、资料库、笔记、错题、部分考试页面，以及管理端的数据看板、考核筛选、学习项目和题库等页面提供部分中文和英文切换。切换语言不会翻译用户填写的名称或内容。仍有未翻译的动态文案、集成页面和服务端提示，不能视作完整英文版。

### 本地试运行

需要 Node.js 22.13 或以上的 22.x 版本，或 Node.js 24 及以上版本。首次创建空数据库时，必须设置初始管理员账号和至少 12 位的密码。下面的值仅用于本机演示，实际使用时请替换为自己的强密码。

PowerShell：

```powershell
npm ci
$env:BOOTSTRAP_ADMIN_ACCOUNT = 'admin'
$env:BOOTSTRAP_ADMIN_PASSWORD = 'replace-with-a-strong-password'
npm start
```

macOS / Linux：

```bash
npm ci
export BOOTSTRAP_ADMIN_ACCOUNT='admin'
export BOOTSTRAP_ADMIN_PASSWORD='replace-with-a-strong-password'
npm start
```

浏览器访问 `http://127.0.0.1:3001`，使用设置的管理员账号登录。默认只监听本机；如确需局域网访问，可自行配置 `HOST` 并设置适当的访问控制。初始化只在数据库为空时执行；后续更改环境变量不会修改已有管理员。配置文件、数据库、密钥、上传文件和备份都不应提交到代码仓库。

启动后可在另一个终端运行 `npm run test:smoke`，检查首页与健康接口是否可访问。如更改了监听端口，可先设置环境变量 `SMOKE_BASE_URL`，例如 `http://127.0.0.1:3002`。

管理员可手动创建用户并设置至少 12 位的密码。表格批量导入暂时只能更新已有用户，新账号的安全批量开通功能尚未完成。AI 和钉钉登录需要单独配置，尚未完成全面验证；Moka 同步脚本尚未纳入当前候选版。钉钉集成启用后，钉钉客户端中的自动登录会从官方 CDN 加载 SDK。新建试卷时可选择练习卷或正式考试卷，创建后类型不可更改。正式考试卷仅对已分配学员提供题目，答案不随启动数据下发；考试由服务端计分，留空时默认只允许 1 次。请不要将已公开的练习题复用于正式考试。当前计时与多进程部署仍需进一步完善，不适用于高风险考核。

一级管理员强制删除学习项目或地图及其关联学习记录时，需要输入**当前管理员账号密码**确认；密码通过请求正文提交，不放入网址。连续验证失败会暂时限制强制删除操作；该限制仅存在于当前进程，重启后重置，多进程部署需要独立配置共享限流。此操作不可恢复，使用前请先验证备份。

学习地图编辑器会显示保存状态；遇到网络或服务端错误时，修改会暂留在当前页面，可点击“重试保存”。返回列表前会等待保存，刷新或关闭页面前请确认已保存。未保存的修改仅保存在当前浏览器会话中，不能替代备份。

### 项目结构与后续工作

- `public/`：浏览器界面及本地字体、图标和 PDF 阅读组件。
- `server.js`、`store.js`：应用接口和数据存储；新数据库优先使用 Node.js 内置 SQLite。
- `scripts/`：账号、考试和浏览器回归检查；`docs/images/`：项目配图和演示截图。
- 下一步重点：补齐英文动态文案和服务端提示、验证可选集成，并继续完善考试计时、多进程行为与安全审查。

### 开发验证

`npm test` 检查初始化、账号、上传、导入、学习分配和服务端考试计分；`npm run test:browser` 使用本机默认安装位置的 Microsoft Edge 验证角色操作、部分语言切换、笔记保存失败处理、AI 对话会话清理与考试提交，当前测试脚本为 Windows 环境编写。正式考试的安全回归检查可通过 `npm run test:exam-security` 运行。PDF 上传正文提取和浏览器渲染也包含在这些检查中。GitHub Actions 分别在 Linux 和 Windows 上运行这些检查；它们不等同于完整安全测试或全功能验收。

### 许可证

本项目代码采用 MIT 许可证。第三方字体、图标和 PDF.js 的许可与来源请参阅 `THIRD_PARTY_NOTICES.md`。

## English

A self-hosted learning platform for team training. It includes learning materials, projects and maps, assessments, progress tracking, competency models, achievements, and administrative dashboards. AI and enterprise integrations are optional.

### Features

- **Learning content:** manage text, files and other materials; organize projects into stages and assign them to learners.
- **Practice and assessment:** create practice quizzes or formal exams, and review progress and scores.
- **Growth and administration:** show experience, badges, competency models and dashboards for different roles.
- **Optional integrations:** AI questions and content generation, DingTalk sign-in and related services require separate configuration; see the limitations below.

**Language coverage:** the login page, navigation, learner home and projects, materials, notes, incorrect-answer review, parts of assessments, and administrative pages including the dashboard, assessment filters, projects, and question banks offer partial Chinese and English switching. Names and content entered by users are preserved. Untranslated dynamic text, integration pages, and server messages remain; the English interface is not complete.

### Local trial

Node.js 22.13 or later in the 22.x series, or Node.js 24 or later, is required. When creating an empty database, set an initial administrator account and a password of at least 12 characters. The values below are examples; use your own strong password.

PowerShell:

```powershell
npm ci
$env:BOOTSTRAP_ADMIN_ACCOUNT = 'admin'
$env:BOOTSTRAP_ADMIN_PASSWORD = 'replace-with-a-strong-password'
npm start
```

macOS / Linux:

```bash
npm ci
export BOOTSTRAP_ADMIN_ACCOUNT='admin'
export BOOTSTRAP_ADMIN_PASSWORD='replace-with-a-strong-password'
npm start
```

Open `http://127.0.0.1:3001` and sign in using the account you configured. The server listens on localhost by default; configure `HOST` and appropriate access controls if network access is required. Initialization runs only when the database is empty; changing the variables later does not update an existing account. Never commit configuration, databases, secrets, uploads, or backups.

After startup, run `npm run test:smoke` in another terminal to check the home page and health endpoint. If you changed the listening port, set `SMOKE_BASE_URL` first, for example to `http://127.0.0.1:3002`.

Administrators can create users manually with passwords of at least 12 characters. Spreadsheet import currently updates existing users only; secure bulk activation of new accounts is not yet implemented. AI and DingTalk login require additional configuration and have not been comprehensively verified. Moka synchronization scripts are not included in this preparation copy. When DingTalk integration is enabled, automatic login in DingTalk loads the SDK from its official CDN. New quizzes can be created for practice or formal exams; their type cannot be changed later. Formal exam questions are available only to assigned learners without answer keys. Scores are calculated on the server, and the default attempt limit is one. Do not reuse previously exposed practice questions in an exam. Timing and multi-process behavior still need work; do not use this for high-stakes assessment.

To permanently delete a learning project or map and its related learning records, the primary administrator must confirm with their **current account password**. The password is sent in the request body rather than the URL. Repeated failures temporarily limit force deletion in the current process; this resets on restart, and multi-process deployments need a separate shared limiter. This cannot be undone; verify your backups first.

The learning-map editor shows its save status. If a network or server error occurs, changes remain in the current page and can be retried. Returning to the list waits for the save; check the status before refreshing or closing the page. Unsaved edits exist only in the current browser session and are not a backup.

### Project structure and next steps

- `public/`: browser interface and bundled fonts, icons, and PDF reader.
- `server.js`, `store.js`: application endpoints and storage; new databases prefer Node.js built-in SQLite.
- `scripts/`: account, exam, and browser regression checks; `docs/images/`: artwork and demo screenshots.
- Priorities: translate remaining dynamic and server messages, verify optional integrations, and improve exam timing, multi-process behavior, and security review.

### Development checks

`npm test` checks initialization, accounts, uploads, spreadsheet import, learning assignments, and server-side exam scoring. `npm run test:browser` uses Microsoft Edge at its default local Windows installation path to check roles, some language switching, note-save failure handling, AI conversation session cleanup, and exam submission. Run `npm run test:exam-security` for the formal-exam regression checks. The checks include PDF upload, text extraction, and browser rendering. GitHub Actions runs these checks on Linux and Windows. They are not a full security audit or end-to-end acceptance test.

### License

Project code is licensed under the MIT License. See `THIRD_PARTY_NOTICES.md` for the licenses and sources of third-party fonts, icons, and PDF.js.
