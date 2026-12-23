# Contributing / 参与贡献

Thanks for helping improve the project. Please open an issue before a large change to discuss its scope. Keep personal information, business data, credentials, and generated files out of issues and pull requests.

1. Fork the repository and create a branch.
2. Use Node.js 22.13+ in the 22.x series, or Node.js 24+; run `npm ci`.
3. Make a focused change and run `npm test` and `npm run test:exam-security`.
4. For user interface or PDF changes, run `npm run test:browser` on Windows with Microsoft Edge at its default path.
5. Explain the change, limitations, and test results in your pull request. Translations should preserve user-entered content and data values.

感谢参与。较大的改动请先通过 issue 讨论范围。请勿在 issue 或拉取请求中提交个人信息、业务数据、凭据或运行生成的文件。

1. Fork 仓库并创建分支。
2. 使用 Node.js 22.13 及以上的 22.x 版本，或 Node.js 24 及以上版本，执行 `npm ci`。
3. 完成聚焦的修改，并运行 `npm test` 和 `npm run test:exam-security`。
4. 界面或 PDF 修改还应在 Windows 默认安装路径的 Microsoft Edge 上运行 `npm run test:browser`。
5. 在拉取请求中说明改动、限制及测试结果。翻译不应改变用户输入或业务数据的值。
