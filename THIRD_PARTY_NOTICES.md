# Third-party notices / 第三方组件说明

The project’s MIT license applies to its own code. Third-party components retain their own licenses. The following assets are distributed with this preparation copy. Full license files are in `third_party/licenses/`.

本项目 MIT 许可适用于项目自身代码。第三方组件仍使用其各自许可证；随项目分发的资产及完整许可文件如下。

| Component / 组件 | Version / 版本 | License / 许可 | Location / 位置 |
| --- | --- | --- | --- |
| Inter via Fontsource | 5.0.16 | SIL OFL 1.1 | `public/vendor/fonts/`, `third_party/licenses/Inter-OFL.txt` |
| Noto Sans SC via Fontsource | 5.0.10 | SIL OFL 1.1 | `public/vendor/fonts/`, `third_party/licenses/Noto-Sans-SC-OFL.txt` |
| Plus Jakarta Sans via Fontsource | 5.0.20 | SIL OFL 1.1 | `public/vendor/fonts/`, `third_party/licenses/Plus-Jakarta-Sans-OFL.txt` |
| Tabler Icons webfont | 3.5.0 | MIT | `public/vendor/icons/`, `public/vendor/tabler/`, `third_party/licenses/Tabler-Icons-MIT.txt` |
| Mozilla PDF.js | 6.5.438 | Apache 2.0 | `public/vendor/libs/pdf*.mjs`, `third_party/licenses/PDF.js-Apache-2.0.txt` |

Font and icon files were compared against the corresponding published packages. PDF.js browser files are taken from the `pdfjs-dist` 6.5.438 package. Server-side PDF processing also uses `pdfjs-dist` through npm. Additional npm dependencies and their licenses are included in their installed packages; consult `package-lock.json` and those packages for exact versions and notices.

字体和图标文件已与对应版本的发布包比对。PDF.js 浏览器文件来自 `pdfjs-dist` 6.5.438；服务端 PDF 处理也通过 npm 使用同一版本。其他 npm 依赖的具体版本及许可请参阅 `package-lock.json` 和安装后的依赖包。

DingTalk integration is optional. When DingTalk integration is configured and automatic login is attempted inside DingTalk, the browser loads the pinned 3.0.41 SDK from DingTalk’s official CDN; the SDK bundle is not included in this repository. The CDN operator may receive the browser’s network request. This integration still needs a dedicated connectivity and terms review before release.

钉钉集成为可选功能。启用钉钉集成且在钉钉内尝试自动登录时，浏览器从钉钉官方 CDN 加载固定版本 3.0.41 的 SDK，本仓库不分发该脚本。CDN 运营方会收到浏览器的网络请求；发布前仍需单独验证该集成及其使用条款。
