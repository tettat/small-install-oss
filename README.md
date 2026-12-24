# SmallInstall · 小心安装

[![License: MIT](https://img.shields.io/badge/License-MIT-00675D.svg)](LICENSE)

**把签名 APK 从构建流水线交到测试者手里。** 一台服务器、一个数据目录，附带 Web 管理台、命令行发布工具和 Android 客户端。

[English](docs/README.en.md) · [部署指南](docs/deployment.md) · [HTTP API](docs/api.md) · [安全边界](SECURITY.md) · [参与贡献](CONTRIBUTING.md)

[![Checks](https://github.com/tettat/small-install-oss/actions/workflows/checks.yml/badge.svg)](https://github.com/tettat/small-install-oss/actions/workflows/checks.yml)

> **Community Preview** · 面向可信的开发团队与内测用户，适用于单机私有分发。没有默认云账号，不会连接托管版。当前不适合开放匿名上传，也不支持静默安装。

## 从空服务器到第一次更新

```bash
git clone https://github.com/tettat/small-install-oss.git
cd small-install-oss
# 仅在首次部署执行。保护并备份 .env，禁止提交。
(umask 077; set -C; echo "INSTALL_ROOT=$(openssl rand -hex 32)" > .env)
docker compose up --build --wait
curl -fsS http://127.0.0.1:8787/health
```

1. **管理员**打开 [本机控制台](http://127.0.0.1:8787)，在「平台管理」输入 `.env` 中的 `INSTALL_ROOT` 值，生成一次性邀请码。也可[接入自己的短信验证服务](docs/deployment.md#可选短信验证)，预授权手机号。
2. **团队负责人**用邀请码创建空间，保存仅显示一次的 Owner 密钥。进入「我的空间」→「连接空间」，用「发布签名 APK」上传第一个应用，例如 `demo`。
3. **让用户加入**：管理台 →「空间访问与成员邀请」。默认隐藏；可设为仅可搜索（需要授权）或公开（任何人均可下载）。在 [Android 客户端](#构建-android-客户端) 填入 [HTTPS 服务地址](docs/deployment.md)，唯一公开且无其他可见空间时自动进入；私有空间使用一次性成员邀请码，或管理员预先授权的手机号验证进入。普通用户不接触 API Key。
4. **发布新版**：保持包名、签名和应用 ID 不变，递增 versionCode。客户端打开或回到前台时检查当前空间，用户点击更新，校验通过后交给系统安装器确认。

<details>
<summary>查看控制台实拍 · 示例空间 Studio North</summary>

![创建、发布与管理密钥的 Web 控制台](docs/console.png)

</details>

## 自动发布

在空间内签发 `publish` 密钥，通过 CI 的秘密变量注入 `INSTALL_KEY`。发布工具只需要 Node.js 24，无需 npm install。

```bash
node publish.mjs https://apps.example.org demo ./app-release.apk
```

服务端从 APK 读取元数据，校验签名与 SHA-256。版本号不递增、包名变更、换签或制品损坏都会被拒绝。请求中断时先读 [目录](docs/api.md) 对账，不要直接重传。

## 设计取舍

| 组件 | 当前实现 | 边界 |
| --- | --- | --- |
| 服务 | Node.js、SQLite WAL、本地文件 | 一个写入进程，非多机集群 |
| 平台 | 邀请码、可选手机号预授权 | 仅授予创建空间资格 |
| 空间 | 独立目录、限时密钥、轮换、撤销、操作记录 | 权限按空间而非单个应用划分 |
| 分发 | 单 APK、签名与哈希校验、断点续传 | 不支持 AAB、拆分 APK 和多签名 |
| 客户端 | 多服务器、多空间、前台自动查更新、系统确认安装 | 不是后台常驻下载器，不自动跨来源更新 |

```mermaid
flowchart LR
    CI[CI / CLI] -->|publish| S[SmallInstall]
    W[Web console] -->|owner| S
    A[Android] -->|public or member session| S
    S --> D[(SQLite)]
    S --> F[APK files]
    S -. optional .-> G[SMS verifier]
```

单机版不需要 Cloudflare、阿里云、蒲公英或外部数据库。可选 Cloudflare Tunnel 或 ECS + Caddy **仅改变访问入口**，不是 D1、R2 或 OSS 存储驱动。详见[部署矩阵](docs/deployment.md)。

## 构建 Android 客户端

准备 JDK 17、Gradle 8.7、Android SDK Platform 34 和 Build Tools 34.0.0，设置 `ANDROID_HOME`。

```bash
gradle -p android assembleDebug lintDebug
# android/app/build/outputs/apk/debug/app-debug.apk
```

Android 9 及以上。Debug 包仅用于本机开发；正式分发请使用自己的持久签名证书。不同构建机的 debug 签名通常不同。客户端和管理台界面目前为简体中文。

## 验证

```bash
node --test test.mjs
# 构建上述 Android APK 后
ANDROID_BUILD_TOOLS="$ANDROID_HOME/build-tools/34.0.0" node --test integration.mjs
```

快速测试模拟短信与 APK 检查器。集成测试调用真实的 Android 工具，验证上传、查更新、完整下载、Range、损坏文件拒绝和密钥撤销。两者均不等同于真机安装验收。
