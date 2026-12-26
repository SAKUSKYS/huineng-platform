# 汇能智能 · 综合企业演示项目

综合站是可单独发布的开发项目，包含园区、配电、光伏、储能、微网等场景。默认部署将它绑定到 `customer` 实例。对外演示时使用[已发布的综合站](http://127.0.0.1:18731/)，[现场值守屏](http://127.0.0.1:18731/#/display)复用本站权限。

## 开发

从汇能智能根目录执行 `npm.cmd run dev`。前端入口位于本目录的 `index.html` 和 `src/main.ts`，通用业务组件位于根目录 `src/`。Vite 代理指向本机 18731，业务写入会落到该实例。修改或重置业务数据的测试请使用隔离测试库。

## 发布

1. 在 `project.json` 中核对首页、模块顺序和版本标记。执行 `npm.cmd run build:enterprise` 生成本目录的 `build/`。首次初始化可执行 `python -B -X utf8 scripts/init_projects.py`，已选版本不会改变。
2. 对后续新版本，使用 `python -B -X utf8 project_release.py build enterprise-demo <新版本号>` 冻结。单独验证前后端、权限、数据兼容性及回退方案。
3. 备份后用 `python -B -X utf8 project_release.py activate enterprise-demo <新版本号>` 选择，再执行 `python -B -X utf8 platform_stack.py restart --only customer`。打开[汇能主平台](http://127.0.0.1:18732/#/architecture)核验运行版。
4. 只在决定让新项目采用该版时，才改变相应模板的 `sourceRelease`。已创建的其他项目不会因此更新。

详见[平台连接与项目部署](../../docs/汇能项目架构与部署.md)。
