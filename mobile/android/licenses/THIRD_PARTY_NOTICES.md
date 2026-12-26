# 汇能智能 Android 客户端第三方声明

客户端使用 [ZXing Core 3.5.3](https://github.com/zxing/zxing/tree/zxing-3.5.3/core) 在设备上识别二维码，版权归 ZXing 作者及相关贡献者所有。构建脚本从 [Maven Central](https://central.sonatype.com/artifact/com.google.zxing/core/3.5.3) 获取原版 Java 类库并转为 DEX，未修改库的源码。

ZXing Core 依照 Apache License 2.0 授权。随附的 [ZXing-LICENSE.txt](ZXing-LICENSE.txt) 和 [ZXing-NOTICE.txt](ZXing-NOTICE.txt) 原样保留了上游项目的许可及声明，其中也有上游其他模块使用的组件。客户端只打包 Core。

平板三维看板使用 Three.js 0.180.0 和 OrbitControls。随应用附带上游项目的 MIT 许可和版权声明，见 APK 内的 `assets/licenses/three-LICENSE.txt`。

汇能智能自有部分的授权范围以项目根目录的 LICENSE 和 LICENSES 中对应条款为准。APK 的 `assets/licenses/` 中附有这些文件。汇能智能的 HSL 条款不改变第三方组件的许可。
