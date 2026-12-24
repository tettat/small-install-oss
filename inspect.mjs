import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { requireThat as check } from './store.mjs';

const exec = promisify(execFile);
export async function inspect(file) {
  const tools = process.env.ANDROID_BUILD_TOOLS;
  const env = Object.fromEntries(
    ['PATH', 'JAVA_HOME', 'SystemRoot', 'TEMP', 'TMP', 'HOME']
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  const options = {
    timeout: 60000,
    maxBuffer: 2097152,
    windowsHide: true,
    env: { ...env, LC_ALL: 'C' },
  };
  try {
    const verify = ['verify', '--print-certs', file];
    const signed = tools
      ? await exec(
          'java',
          ['-jar', join(tools, 'lib', 'apksigner.jar'), ...verify],
          options,
        )
      : await exec('apksigner', verify, options);
    const certs = [
      ...signed.stdout.matchAll(
        /^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})\r?$/gm,
      ),
    ];
    check(certs.length === 1, 422, 'single_signer_required');
    const manifest = await exec(
      tools
        ? join(tools, process.platform === 'win32' ? 'aapt.exe' : 'aapt')
        : 'aapt',
      ['dump', 'badging', file],
      options,
    );
    const pkg =
      /^package: name='([a-zA-Z][\w.]*)' versionCode='(\d+)' versionName='([^'\r\n]{1,100})'/.exec(
        manifest.stdout,
      );
    check(
      pkg &&
        pkg[1].includes('.') &&
        pkg[1].length <= 255 &&
        Number.isSafeInteger(+pkg[2]) &&
        +pkg[2] > 0,
      422,
      'invalid_manifest',
    );
    return {
      package: pkg[1],
      versionCode: +pkg[2],
      version: pkg[3],
      certSha256: certs[0][1],
    };
  } catch (e) {
    if (e.status) throw e;
    check(e.code !== 'ENOENT', 503, 'missing_android_tools');
    check(false, 422, 'invalid_signed_apk');
  }
}
