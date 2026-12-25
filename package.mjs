import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packager } from '@electron/packager';
// `node package.mjs` builds the app for this Mac. `--dmg` builds an installer for Apple Silicon and Intel Macs, `--win` one for Windows.
const dmg = process.argv.includes('--dmg'), win = process.argv.includes('--win');
const work = dmg || win ? mkdtempSync(join(tmpdir(), 'profiledock-build-')) : 'release';
const ignore = [/^\/(src|test|release|assets)($|\/)/, /^\/ProfileDock\.png$/, /^\/(build|package)\.mjs$/, /^\/dist\/test\.js$/, /^\/tsconfig\.json$/];
// These are compiled for this kind of Mac. ssh2 uses its own JavaScript versions when they are missing.
if (dmg || win) ignore.push(/^\/node_modules\/(cpu-features|ssh2\/lib\/protocol\/crypto\/build)($|\/)/);
try {
  const [dir] = await packager({ dir: '.', out: work, overwrite: true, name: 'ProfileDock', icon: `assets/ProfileDock.${win ? 'ico' : 'icns'}`, appBundleId: 'local.profiledock', appCategoryType: 'public.app-category.utilities', prune: true, asar: false, ignore, ...(dmg ? { arch: 'universal' } : win ? { platform: 'win32', arch: 'x64', win32metadata: { CompanyName: 'ProfileDock', FileDescription: 'ProfileDock' } } : {}) });
  if (win) {
    const { build, Platform, Arch } = await import('electron-builder');
    await build({ prepackaged: dir, targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never', config: {
      appId: 'local.profiledock', productName: 'ProfileDock', directories: { output: join(work, 'out') }, npmRebuild: false,
      win: { icon: resolve('assets/ProfileDock.ico'), signAndEditExecutable: false },
      nsis: { artifactName: 'ProfileDock-Setup.exe', oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, differentialPackage: false },
    } });
    cpSync(join(work, 'out/ProfileDock-Setup.exe'), 'release/ProfileDock-Setup.exe');
    console.log('release/ProfileDock-Setup.exe');
  } else {
  const app = `${dir}/ProfileDock.app`;
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
  if (dmg) {
    const stage = join(work, 'stage'), out = 'release/ProfileDock-Installer.dmg';
    cpSync(app, join(stage, 'ProfileDock.app'), { recursive: true, verbatimSymlinks: true });
    symlinkSync('/Applications', join(stage, 'Applications'));
    execFileSync('hdiutil', ['create', '-volname', 'ProfileDock', '-srcfolder', stage, '-ov', '-format', 'UDZO', out], { stdio: 'ignore' });
    console.log(out);
  } else console.log(app);
  }
} finally { if (dmg || win) rmSync(work, { recursive: true, force: true }); }
