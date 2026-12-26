# 汇能智能 Android 客户端

0.4.0 为内部调试版，应用标识 `cn.huinengkj.monitor`，最低 Android 8.0。原生部分负责站点请求、会话、站点绑定、扫码和返回手势。WebView 只加载随包发布的手机界面。手机直接访问客户站，官网提供安装包。

## 首次使用

1. 输入站点的 HTTPS 地址，或选「选择服务器」「扫码绑定」「从相册选」。扫码只在本机识别，拒绝相机权限仍可手填。
2. 向管理员核对域名，点击「确认连接」。站点响应有效后，本机记住站点名和地址。二维码只负责提供连接信息，无账号或授权。
3. 使用站点账号登录。需要改初始密码时按页面提示操作。未认领的站点须先由管理员在站点服务器上完成首次设置。演示站按既有策略免登录。
4. 再次启动时直接连接已绑定站点。退出登录会保留绑定。选择「切换站点」可改连其他站点，选择「解绑」并确认后移除本机记录。

概览、测点和告警仅供查看。测点可按设备、质量和关键词筛选。「我的」可调整刷新周期。断线保留本次会话中最后一次成功读取的结果和时间，退出、切站或结束进程后不保留。没有后台告警推送或分合闸控制。

## 常用测点和趋势

- 测点详情右上角可加入常用。每个站点、账号最多保存 8 个测点编号，概览显示最近加入的 4 个，点「全部」进入完整列表。退出登录保留编号，重新登录并获取权限后显示。解绑会清除本机所有站点和账号的收藏。离线样例的星标只在本次查看期间有效。
- 在趋势图上点按或拖动可读出对应时刻的值，左右按钮逐条切换。缺测时段显示间隔，点关闭恢复峰谷统计。
- 告警列表可组合筛选级别、状态，搜索内容、设备、测点或告警编号。

## 在 Windows 打开安卓窗口

安装 Android SDK 的 Emulator 和 Platform-Tools，并准备好名为 Huineng_15 的安卓虚拟设备。先构建一次调试包，再从项目根目录双击「打开安卓客户端.bat」。脚本只对指定的模拟器执行覆盖安装，保留原有站点和常用测点。已启动的虚拟设备会被复用。

可用以下命令指定现有 AVD 或重新构建。脚本从本机 SDK 和环境变量查找模拟器，无需修改全局环境。

```powershell
.\mobile\android\start-emulator.ps1 -Avd Huineng_15 -Rebuild
```

## 本机试用

- 没有服务器时，选「查看离线样例」。148 个测点及 4 条告警取自配电房仿真网关在 2026-12-26 的一次采样，数据固定。连接失败时不会自动切换到样例。
- 电脑上的配电房演示站正常运行后，安卓模拟器可在「选择服务器」的「模拟器」一栏选择综合能源、配电房、光伏或储能站点。真机使用 USB 反向端口转发，保持电脑上的服务只监听本机。正式账号请使用 HTTPS。
- 以下命令从项目根目录运行。USB 需要 [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) 和一台已授权此电脑调试的手机。脚本每次只映射指定的仿真项目。默认配电房 18741，也可用 `-Project solar-station` 连接光伏 18751 或 `-Project storage-station` 连接储能 18761。解除对应映射时传入相同的项目名。找不到 adb 时可指定 `-Adb` 路径。

```powershell
# 已安装时省略 -Install，然后在应用中选择「配电房 · USB」并确认连接
.\mobile\android\connect-usb.ps1 -Install
# 测试结束后解除转发
.\mobile\android\connect-usb.ps1 -Disconnect
```

## 项目接口

| 操作 | 客户站 API |
| --- | --- |
| 检查会话 | `GET /api/session` |
| 登录、改密、退出 | `POST /api/session/login`、`/api/session/password`、`/api/session/logout` |
| 实时读数和采集状态 | `GET /api/telemetry` |
| 告警记录 | `GET /api/alarms` |
| 单测点趋势 | `GET /api/history?point=in1.p&hours=1`，支持 1、6、24 小时 |

原生层只访问选定站点和白名单接口。设备列表按本次可见测点分组，曲线沿用项目历史数据，缺测段保留空白。调试样例中部分测点附有同一采样时刻向前的历史片段，未附历史的测点不能在样例中查曲线。

## 构建与站点码

Windows PowerShell 5.1 或 PowerShell 7，JDK 17 或更高。脚本可使用 Android SDK 35，也可在没有完整 SDK 时下载校验过的独立编译工具。首次联网获取依赖后可重复离线构建。调试密钥、密码保护文件和工具留在本机 `.qa/android-tools` 中，不随源码发布。清空这个目录会失去原调试签名。

```powershell
.\mobile\android\build-debug.ps1 -FetchTools
.\mobile\android\build-debug.ps1 -VerifyOnly
# 生成不含员工信息的站点码。将示例域名改为客户实际域名
.\mobile\android\create-station-qr.ps1 -Name "一号配电房" -Origin "https://station.example.com" -OutFile ".\station.png"
# 依赖平台项目的 playwright-core 和本机 Edge
node mobile/test-ui.mjs
node mobile/test-ui.mjs --live
```

产物为 `.qa/android/huineng-debug.apk`。第二条命令核验已有包的签名和资源，改动原生代码后需重新构建。`--live` 会从本机配电房、光伏和储能站点读取数据。界面测试使用模拟的原生回调，不涵盖实体摄像头、系统授权弹窗和 USB 设备。

`www/stations.json` 中 `stations` 存放经许可可随应用公开的站点名与 HTTPS 地址，默认留空。调试环境另读 `debugStations`。没有列出的客户可手动输入或使用站点码。安装包内的地址清单可被读取，禁止写入私有客户目录、密钥和登录凭据。

## 发布前检查

本项目当前提供调试构建。正式发布需独立保管发行密钥，关闭调试和明文访问，移除调试站点及样例资源，验证真机相机、图片选择、系统返回、权限拒绝、掉线重连及覆盖升级。确认正式包签名后，再按独立官网的下载配置发布。详见 [ZXing 第三方声明](android/licenses/THIRD_PARTY_NOTICES.md)。
