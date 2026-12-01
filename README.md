# hlomc 启动器 0.99.0

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/yuqiwang5234-wq/hlomc)

免费、开源的我的世界 Java 版启动器。离线账号、游戏本体、Java、模组、光影、整合包，一站搞定。
A free Minecraft Java Edition launcher with offline accounts, mods, shaders and modpacks. UI in 中文 / English.

## 功能

| 功能 | 说明 |
|---|---|
| 开屏动画 | 太阳升起 → 中间出现 hlomc（左黑右白）→ 从左到右化为灰烬 → 进入启动器（点击可跳过，可在设置里关闭） |
| 离线账号 | 免费，UUID 与服务器离线模式算法一致（OfflinePlayer:名字），可多账号切换 |
| 游戏本体 | 正式版 / 快照 / 远古版全列表；与 PCL2 相同，默认走 BMCLAPI 镜像，失败自动回落官方源；最多 125 线程 + SHA1 校验 + 超时自动换源重试 |
| 模组加载器 | Fabric、Quilt、Forge、NeoForge。Forge/NeoForge 先用 BMCLAPI 多线程预下载安装器所需依赖，再调用官方安装器，实测约 40 秒装完；安装器输出实时显示，无响应自动终止不再卡死 |
| Java | 按版本自动选择本机 Java；没有就自动下载 Mojang 官方运行时（经 BMCLAPI 镜像），Linux ARM 等平台回落到 Adoptium |
| 模组 / 光影 / 资源包 | Modrinth 搜索、按游戏版本和加载器筛选、一键安装并自动装必需前置；可切换 MCIM 国内镜像 |
| 中文搜索 | 搜中文自动转英文：内置常用译名 → MC 百科（mcmod.cn）中文名对照 → 通用词直译 → 机器翻译；结果同时显示中文名和英文名 |
| 版本管理 | 版本右侧「⋯」→ 管理：十字架金光开场后进入白色管理界面，可「前往下载」或「导入」模组 / 光影，启用 / 禁用 / 删除已装文件 |
| 导入整合包 | 支持 Modrinth（.mrpack）和 CurseForge（.zip）；CurseForge 文件经 MCIM 镜像获取，无需 API Key，镜像缺失的文件会列出供手动下载 |
| 整合包 | 搜索安装 Modrinth 整合包，或导入本地 .mrpack；自动装好本体 + 加载器 + 模组 + overrides |
| 版本隔离 | 装了加载器 / 整合包的版本使用独立游戏目录 versions/<名称>/（同 PCL2 默认行为） |
| 文件补全 | 每次启动前自动检查补全缺失或损坏的文件 |
| 多语言 | 简体中文 / English，标题栏一键切换 |

## 运行与打包

需要 Node.js 18+（推荐 20 LTS）。

```bash
cd hlomc
npm install                # 国内慢可先：npm config set registry https://registry.npmmirror.com
                           # 以及：set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm start                  # 开发运行
npm run test:core          # 不开窗口，自检下载 / 加载器 / Modrinth 逻辑
npm run dist               # 打包 Windows 安装版 + 便携版，输出在 dist/
```

## 目录结构

```
src/main.js            Electron 主进程，IPC 接口
src/preload.js         安全桥接
src/core/config.js     配置与路径（数据目录 %APPDATA%/hlomc）
src/core/mirror.js     BMCLAPI / MCIM 镜像替换规则
src/core/download.js   多线程下载器（校验、重试、换源）
src/core/versions.js   版本列表、安装原版、依赖库、资源、natives、版本合并与隔离
src/core/loaders.js    Fabric / Quilt / Forge / NeoForge
src/core/java.js       Java 检测与自动下载
src/core/auth.js       离线账号
src/core/launch.js     拼接启动参数并启动游戏
src/core/modrinth.js   模组 / 光影 / 资源包 / 整合包
src/renderer/          界面：index.html、style.css、app.js、splash.js（开屏动画）、i18n.js（中英文）
test/                  核心自检脚本
```

## 已知限制（0.99.0）

- CurseForge 需要官方 API Key，本版只接入 Modrinth（大部分热门模组、光影、整合包都有）。
- Forge 只支持带 `--installClient` 的新版安装器（约 1.12.2 及以上）；更老的 Forge 请用原版 + 手动安装。
- 正版（微软）登录未接入，计划在 1.0 加入。
- 光影需要先装 Iris（Fabric/NeoForge）或 OptiFine 才能生效。

## 声明

hlomc 不是 Mojang 或 Microsoft 的官方产品。请支持正版，离线账号适合单人与局域网游玩。
