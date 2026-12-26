# 汇能智能综合能源监测平台 · 第三方声明

下列文件、依赖和服务保留各自的许可及使用条件。HSL-NC 和 HSL-Commercial 不改变接收人依上游许可取得的权利，也不授予第三方服务的使用资格。

本文的文件路径相对于 `huineng-platform` 源码根目录，离线还原后相对于 `汇能智能/`。安装包可能仅含部分文件，具体以所部署的组件为准。

## 公安备案图标

登录页的 `public/gongan.png` 与内嵌官网的 `website/site/assets/img/gongan.png` 沿用独立官网的公安备案图标，链接至[浙公网安备 33038202005207 号](https://beian.mps.gov.cn/#/query/webSearch?code=33038202005207)。按[独立官网声明](https://github.com/SAKUSKYS/huineng-site/blob/main/THIRD_PARTY_NOTICES.md)，图标来源为[中国政府网](https://www.gov.cn/images/2018guohui03.png)。仓库未附图标的独立再许可文件。HSL-NC 和 HSL-Commercial 均不授予将图标或备案信息挪作其他用途的权利。

## 一次接线图

图元渲染组件 `src/ElectricalGlyph.vue` 使用下列素材。分发图元或包含它们的前端时，请一并保留对应的署名、许可和修改说明。

| 素材及来源 | 本地文件与修改 |
| --- | --- |
| [PowSyBl ConvergenceLibrary](https://github.com/powsybl/powsybl-diagram/tree/a4de60d46d33839ade5fcf1297ff9dd1292eaff6/single-line-diagram/single-line-diagram-core/src/main/resources/ConvergenceLibrary) · MPL 2.0 `src/symbols/powsybl/LICENSE-MPL-2.0.txt` | `src/symbols/powsybl` 下的 8 个 SVG 涵盖断路器、负荷开关、双绕组变压器、接地和馈线箭头。组件适配尺寸、颜色和引线，旋转接地图形，未知开关状态用问号代替位置指示。母线画法参考 `DefaultSVGWriter.drawBus`（Copyright © 2019, RTE）。 |
| The QElectroTech team · [电流互感器](https://github.com/qelectrotech/qelectrotech-elements/blob/661f5e9ce5caa76277cafd3ebf0e0320fc4af229/10_electric/91_en_60617/en_60617_06/en_60617_06_09/en_60617_06_09_10.elmt) | 将 `src/symbols/qelectrotech/en_60617_06_09_10.elmt` 中的圆和线转为 SVG，居中并延长一次引线。 |
| The QElectroTech team and contributors · [Synergy Codes 转换的电压互感器](https://github.com/synergycodes/ng-diagram-single-line-diagram/blob/449df49147f8095143351139ab9d3bdac0e4cc96/src/assets/symbols/vt.svg) | 上游从 QElectroTech 元素转换为 SVG。组件对 `src/symbols/qelectrotech/vt.svg` 平移、缩放并适配引线与颜色。保留上游声明 `src/symbols/qelectrotech/NOTICE.md`，其中 MIT 条目指该上游项目的代码，图形另列为 CC BY 3.0。 |
| Rob Kam · [IEC style fuse.svg](https://commons.wikimedia.org/wiki/File:IEC_style_fuse.svg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 从 `src/symbols/wikimedia/IEC_style_fuse.svg` 提取主体，旋转 90°、缩放并重新定位引线。 |

**PowSyBl 相关源码。** `src/symbols/artwork.ts` 已标明 `MPL-2.0`。按 [MPL 2.0 第 3 节](https://www.mozilla.org/en-US/MPL/2.0/)，分发受其覆盖的源码及修改时保留原许可与声明。分发含这些内容的构建产物时，向接收人提供相应版本的受许可源码，并说明取得方式。新版客户站安装包在原相对路径附有 `src/symbols/artwork.ts`、`src/symbols/powsybl/` 下的 8 份 SVG 及同目录的 `LICENSE-MPL-2.0.txt`。

**QElectroTech 图元。** 元素库随附条款 `src/symbols/qelectrotech/ELEMENTS.LICENSE` 允许在电气图内使用、修改及集成元素。脱离电气图再分发全部或部分元素时，按 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 保留作者、来源、许可及修改说明。随附条款还明确未授予使用该软件或相关文件作为构建机器学习模型样本数据的权限。

## 报表字体

PDF 报表 `src/reportPdf.ts` 嵌入 Noto Sans SC 字体 `src/fonts/NotoSansSC-Regular.ttf` 的子集。随附的 SIL Open Font License 1.1 全文 `public/noto-sans-sc-license.html` 列有 Google Inc.，本仓库字体文件的版权字段另载明下列内容。

> (c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.

分发字体文件时保留上述版权信息和许可全文。依 [OFL 1.1](https://openfontlicense.org/open-font-license-official-text/)，字体不得单独出售，修改版须遵守保留字体名称条款。仅使用该字体生成的报表无须因此采用 OFL。

## 软件依赖

以下为 `package.json` 声明的直接依赖，版本及许可标识取自 `package-lock.json`。依赖由 npm 安装。表中不含所有传递依赖。

| 用途 | 软件包及锁定版本 | 许可 |
| --- | --- | --- |
| 界面与三维显示 | `vue` 3.5.47、`three` 0.180.0 | MIT |
| 图标 | `lucide-vue-next` 0.468.0 | ISC，含 Feather 的 MIT 部分 |
| 站点二维码 | `uqr` 0.1.3 | MIT，Project Nayuki、Anthony Fu |
| PDF 和字体处理 | `pdf-lib` 1.17.1、`@pdf-lib/fontkit` 1.1.1 | MIT |
| 构建和类型检查 | `vite` 6.4.6、`@vitejs/plugin-vue` 5.2.4、`vue-tsc` 2.2.12、`@types/three` 0.180.0 | MIT |
| 编译与浏览器自动化 | `typescript` 5.7.3、`playwright-core` 1.66.0 | Apache-2.0 |

网关测试 `tests/test_field_gateway.py` 可选用 Python 包 `cryptography` 生成临时测试证书。仓库未锁定该包版本，缺包时跳过该项测试。

交付前按构建包实际包含的代码收集版权、许可和上游声明，包括传递依赖。例如，`pako` 1.0.11 在锁文件中标为 `MIT AND Zlib`。保留 [MIT](https://opensource.org/license/mit) 的版权及许可文本和 [Lucide、Feather](https://lucide.dev/license) 的适用声明。若分发 Apache 组件，附 [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) 全文及适用的 NOTICE，并标注修改。本清单不能替代交付包中的许可全文。

## 按配置接入的服务

- 地图组件 `src/assetMapSdk.ts` 在线加载高德地图 JS API 2.0。部署时按[高德开放平台服务协议](https://lbs.amap.com/pages/terms/)核对应用、密钥和使用范围。
- 气象接口 `qweather.py` 获取和风天气实况及太阳辐射预报。展示服务数据时保留服务方返回的来源和[归因信息](https://developer.qweather.com/attribution.html)。
