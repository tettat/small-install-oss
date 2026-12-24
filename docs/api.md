# HTTP API · Community preview

[首页](../README.md) · [部署](deployment.md)

服务使用根路径。JSON 请求设置 `Content-Type: application/json`，最大 8 KiB。管理 API 认证使用 `Authorization: Bearer <token>`，不要把密钥放在查询参数中。除上传下载外均为 JSON；成功默认 HTTP 200，错误形如 `{"error":"invalid_key"}`。无浏览器 Cookie 登录。

## 开通与管理

| Method | Path | 权限 | 请求 / 响应 |
| --- | --- | --- | --- |
| GET | /health | — | ok、sms |
| POST | /invites | platform | {} → invite、expires；或 {phone} → approved、expires |
| POST | /sms/send | 预授权号码 | {phone} → ok、cooldownSec |
| POST | /spaces | 一次性授权 | {name,invite} 或 {name,phone,code} → 201 Owner |
| GET | /keys | owner | 子密钥数组，仅含 id、label、scope、expires |
| POST | /keys | owner | {label,scope,days} → 201 新密钥；read 或 publish，1–365 天，默认 30 |
| DELETE | /keys/{id} | owner | 撤销当前空间的子密钥 |
| POST | /rotate | owner | {} → 新 Owner；旧密钥立即失效，子密钥不变 |
| GET | /audit | owner | 最近 100 条密钥与发布事件，actor 为密钥 ID |

新密钥对象：id、space、label、scope、expires、token。时间戳单位毫秒，Owner 的 expires=0。创建响应丢失时不要自动重试轮换。空间由密钥决定，不能通过传入 space 切换。

## 客户端发现与成员权限

普通用户不需要 API Key。以下路径相对所填 HTTPS 服务地址。成员会话不能用于管理 API 或发布。客户端不内置任何运营方网址。

| Method | Path | 说明 |
| --- | --- | --- |
| GET | /discover | protocol=1、sms、multiSpace、spaces 数组。仅列出可搜索和公开空间，multiSpace 只统计可见项 |
| POST | /join | {invite,space?}，一次性成员邀请码，24 小时内使用；可选 space 限定所选空间 |
| POST | /member/send | {phone}，仅已授权号码可收取验证码，需启用 SMS |
| POST | /member/verify | {phone,code}，获取该号码有权访问的空间 |
| GET | /client/catalog | X-Space 指定空间；私有空间还需 Authorization: Bearer 成员会话 |
| GET | /client/download/{app}?sha256={digest} | 同上，支持 Range，逐次复查授权 |
| GET | /members | Owner 查询空间可见性和已授权成员 |
| POST | /members/visibility | Owner 设置 {mode}：hidden 隐藏（默认）、listed 仅列名称及 ID、public 公开下载所有现有及未来应用 |
| POST | /members | Owner 传 {label,phone?}，有手机号时预授权，否则返回一次性成员邀请码 |
| DELETE | /members/{id} | Owner 撤销该授权及关联设备会话；已下载的包不会被远程删除 |

加入或手机验证返回 {spaces:[{id,name,token,expires}]}。会话有效期 90 天，到期需手机号重新验证或申请新邀请。平台建空间邀请码与成员邀请码互不通用。公开访问不发送 Authorization。

## 发布与更新

| Method | Path | 权限 | 结果 |
| --- | --- | --- | --- |
| PUT | /releases/{app} | publish / owner | 原始 APK 字节，成功 201 返回 release |
| GET | /catalog | read 及以上 | {space,name,scope,apps:[{id,release}]} |
| GET | /updates/{app}?installed=12 | read 及以上 | {available,release}；按 versionCode 比较 |
| GET | /download/{app}?sha256={digest} | read 及以上 | 完整 200，单段 Range 206，非法范围 416 |

app 必须匹配 `^[a-z][a-z0-9-]{0,63}$`。上传须提供 Content-Length，最大 512 MiB。建议发送 X-Sha256（小写十六进制）；服务器始终重新计算哈希，调用 aapt 和 apksigner 核验包身份。如额外提供 X-Package、X-Version-Code、X-Version、X-Cert-Sha256 则必须与工具输出一致。

release 包含 app、package、version、versionCode、certSha256、sha256、bytes。后续发布必须保持包名和证书不变且严格递增 versionCode。上传超时先读目录核对 sha256。下载必须指定当前摘要；发布新版后旧摘要收到 409，应丢弃旧断点重新读目录。续传仅支持 `Range: bytes=N-` 或 `bytes=N-M`。校验 Content-Range 和最终完整文件的 SHA-256；安装前再次核验清单、实际签名与本机版本。

```bash
# 令牌通过本机秘密变量提供，避免写在仓库或命令历史里
node publish.mjs https://apps.example.org example ./app.apk
curl -fsS -H "Authorization: Bearer $READ_KEY" https://apps.example.org/catalog
curl -fsS -H "Authorization: Bearer $READ_KEY" 'https://apps.example.org/updates/example?installed=1'
```

常见错误：401 密钥无效或过期；403 权限不足或授权失效；409 版本或身份冲突、需要刷新目录；413 制品或配额超限；422 摘要、签名或清单校验失败；429 限流；503 缺少 Android 工具。不要向不受信的服务发送密钥。
