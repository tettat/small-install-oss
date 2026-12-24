# SmallInstall Community

[![License: MIT](https://img.shields.io/badge/License-MIT-00675D.svg)](../LICENSE)

Self-host signed Android APK distribution for trusted teams. One Node process serves the management console, API and artifacts. SQLite and a local directory are the only persistent state. No hosted account or npm dependencies are required.

[中文](../README.md) · [HTTP API](api.md) · [Security](../SECURITY.md) · [Contributing](../CONTRIBUTING.md)

**Preview.** The console and Android client are currently in Simplified Chinese. Do not expose the upload service to untrusted publishers. This is not a managed device installer: Android always asks for confirmation.

## Quick start

```sh
git clone https://github.com/tettat/small-install-oss.git
cd small-install-oss
(umask 077; set -C; echo "INSTALL_ROOT=$(openssl rand -hex 32)" > .env)
docker compose up --build --wait
curl -fsS http://127.0.0.1:8787/health
```

1. Open the [local console](http://127.0.0.1:8787). Under 平台管理, use the platform secret from your local .env to issue a single-use, 24-hour invite.
2. Under 创建空间, enter a name and the invite. Save the returned owner secret immediately. There is no recovery endpoint.
3. Under 我的空间, use that secret to upload a signed APK or issue a publish key for automation. Supply the latter as a masked `INSTALL_KEY` environment variable and run `node publish.mjs https://apps.example.org demo ./app-release.apk` with Node 24.
4. Choose visibility under 空间访问与成员邀请. Spaces start hidden. Invite members with one-time codes or authorize phone numbers if SMS is configured. Build the Android client with JDK 17, Gradle 8.7 and SDK 34: `gradle -p android assembleDebug lintDebug`. The development APK is at `android/app/build/outputs/apk/debug/app-debug.apk`.
5. Configure a dedicated HTTPS origin before connecting a phone. For a server with DNS and ports 80/443, set `SITE=apps.example.org` in .env and run `docker compose -f compose.yaml -f compose.https.yaml up --build -d`. Enter the HTTPS service URL in the client. Select a visible space or use a member invite. Public spaces allow anonymous downloads. Returning to the foreground checks the selected space for newer versions.

Single-signer APKs only, 512 MiB per upload and 5 GiB of stored release bytes per space by default. Each app ID pins its initial package and signer. Multiple servers may be saved but the client never tries another server's key. Member access covers the entire space; reserve API keys for automation. Use separate spaces for distinct audiences.

![Web console showing a demo space](console.png)
