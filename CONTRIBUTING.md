# Contributing

Keep a clean checkout. Do not copy internal Android projects, signing configurations, production app catalogs, user accounts or release artifacts into this repository.

1. Use Node 24 and run `node --test test.mjs`. The fast suite uses simulated SMS and APK inspection with a temporary SQLite database.
2. Use JDK 17, Gradle 8.7 and Android SDK 34. Run `gradle -p android assembleDebug lintDebug`, then set `ANDROID_BUILD_TOOLS` to the absolute Build Tools 34.0.0 directory and run `node --test integration.mjs`.
3. For a browser change, test at narrow and wide viewport widths. Check that switching tabs clears credentials. Use fictional spaces for screenshots.
4. For a protocol change, add a negative test as well as a successful request. Check cross-space requests, revocation, stale downloads and interruption. Do not weaken the Android origin, package or signing checks.
5. Keep formatting consistent: Prettier for JS/HTML/CSS; Java 17 with four spaces for Android. No runtime npm dependencies.

Pull requests should describe who benefits, the deployment or migration impact, tests run and anything that still requires a physical device. See [SECURITY.md](SECURITY.md) for confidential reports.
