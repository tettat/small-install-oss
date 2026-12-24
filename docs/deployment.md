# 部署与运维

[返回首页](../README.md)

| 场景 | 运行方式 | 必需外部服务 |
| --- | --- | --- |
| 本机开发、内网服务器 | Node 24 + Android Build Tools，或单容器 | 无 |
| 阿里云 ECS 或其他 VPS | Compose + Caddy + 持久磁盘 | 域名、入站 80/443 |
| NAS 无公网 IP | Compose + Cloudflare Tunnel | 自有隧道与域名 |

三条路径共用同一个服务和数据模型。没有默认托管端点，也不读取外部 D1、R2、OSS、RDS 或蒲公英。不要在网络共享盘上并发启动多个进程。

## 原生运行

安装 Node 24、JDK 17、Android Build Tools 34.0.0。在 shell 中设置以下变量后运行 `node server.mjs`。原生 Node 启动不会自动读取 Compose 的 .env；需要时使用 `node --env-file=.env server.mjs`。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| INSTALL_ROOT | 必填 | 32–256 个可打印非空格 ASCII 字符，建议 32 随机字节的十六进制编码 |
| DATA_DIR | ./data | SQLite、WAL 与 APK。容器固定为 /data |
| HOST / PORT | 127.0.0.1 / 8787 | 容器内绑定所有接口，仅映射宿主机回环 |
| ANDROID_BUILD_TOOLS | PATH | 指向包含 aapt 与 lib/apksigner.jar 的绝对目录；容器使用 PATH |
| SPACE_BYTES | 5368709120 | 单空间所有历史 APK 字节总配额 |
| INSTALL_SMS_ORIGIN | 关闭 | 自管的 HTTPS 短信服务前缀 |

健康检查只表示 HTTP 服务可访问。无法发布时检查 aapt、apksigner、Java 和数据目录写权限。首次部署前用测试包验证签名工具兼容性。

## HTTPS

推荐独立 HTTPS 根域名，也支持路径前缀（仅字母、数字、短横线、下划线和斜杠）。反代需去掉前缀转发，并让控制台地址以 / 结尾。客户端不跟随重定向、不接受明文 HTTP。反向代理必须保留 Host、X-Space、Authorization、Content-Length、Range 和 Content-Range，禁止缓存认证响应。请在入口限制请求频率、上传体积和连接数。

**ECS / VPS**：将域名解析到服务器，放行 80/443，不开放 8787。在 .env 添加 `SITE=apps.example.org`，执行：

```bash
docker compose -f compose.yaml -f compose.https.yaml up --build -d
```

**Cloudflare Tunnel**：创建命名隧道，配置公共主机名指向同一 Compose 网络的 `http://install:8787`，保留外部 Host，在 .env 加入 `TUNNEL_TOKEN`。

```bash
docker compose -f compose.yaml -f compose.tunnel.yaml up --build -d
```

隧道和代理可能有独立的上传大小与超时上限。不要将需要浏览器跳转的登录页放在移动端 API 前面。云入口示例未经实际域名上线验证。生产请固定镜像摘要、监控剩余磁盘并按需配置 WAF。

## 可选短信验证

只接入自己运营的短信验证服务。设置 `INSTALL_SMS_ORIGIN=https://sms.example.org` 后重启。平台预授权手机号不是登录凭据；仍需短信验证成功。接口必须接受 JSON：

- POST /auth/sms/send，输入 phone，返回 `{"ok":true,"cooldownSec":60}`。
- POST /auth/sms/verify，输入 phone 和六位字符串 code，返回 `{"ok":true,"phone":"与请求相同的手机号"}`。

服务端执行 60 秒发送间隔、5 分钟窗口与每轮 5 次验证限制。短信服务必须独立校验有效期、一次性、号码绑定、防刷和费用额度。若使用阿里云短信，由运营者的适配服务保存凭据；本项目不包含云厂商密钥，不会向客户端透传上游会话。轮换 INSTALL_ROOT 会令手机号预授权及新设备的手机号匹配失效，不会替换空间密钥。

## 升级、备份与恢复

先停机，备份完整数据卷、.env 和域名配置，再按原 Compose 参数升级。不要只复制 SQLite 主文件或删除历史 APK；旧版本计入配额。恢复时停机还原同一快照的数据库和所有文件，再核对目录、完整下载哈希与 Range。切勿在保留数据的部署执行 docker compose down -v。

密钥只在创建时返回一次。普通用户只需服务地址。私有空间通过成员邀请码或手机号授权，离开团队时移除成员。丢失 Owner 时没有自助恢复路径。预览版暂不提供旧版本垃圾回收，建议为测试环境设独立磁盘配额。异常断电可能留下未被数据库引用的上传文件。
