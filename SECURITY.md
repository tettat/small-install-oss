# Security policy

SmallInstall Community is a preview for trusted teams. It is not an anonymous public upload service. Treat APKs as untrusted even if signed. A signature identifies a signer, not the safety or ownership of the software.

## Reporting

Use GitHub private vulnerability reporting if enabled. Otherwise contact the maintainer privately via their GitHub profile. Do not include tokens, private packages, user identifiers or live exploit details in issues. Share affected version, expected boundary and a minimal example using a disposable instance.

## Operator checklist

- Bind the service to loopback or a restricted network. For remote access use HTTPS on a dedicated hostname. Do not share its origin with untrusted scripts. Disable response caching and request-body or credential logging at the proxy.
- Use a high-entropy platform secret and single-use member invites for devices. Publish keys grant release rights to **all apps in their space**. A space owner can read, publish, rotate their own credential and issue/revoke keys. There is no administrator backdoor to recover a lost owner token.
- Keep the console and SMS endpoints behind rate limits. Configure provider-side quotas and spending limits before enabling SMS. Use only an operator-controlled verifier. Do not reuse the production auth service in testing.
- Run the service and Android tooling as a non-root user. Restrict disk, process memory and CPU. Keep the host, Node, Android Build Tools and containers updated. For multi-tenant public hosting, isolate the APK parsing workload before onboarding untrusted publishers.
- SQLite stores key digests, not raw API keys. APKs, release metadata and audit entries are not encrypted by the service. Protect disks and backups. Rotate compromised keys, review audit events and investigate publisher changes. Revocation does not recall downloaded files or abort an in-flight HTTP response.
- The Android client trusts the chosen HTTPS server for initial app identity. Only join servers you trust. Do not share API keys with end users. A public space permits anonymous downloads, including future releases. Revoking a member does not prevent access to public releases.
