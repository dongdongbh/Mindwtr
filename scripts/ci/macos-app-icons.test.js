import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const tauriDir = 'apps/desktop/src-tauri';
const iconDir = join(tauriDir, 'icons/macos');
const iconDocument = join(iconDir, 'Mindwtr.icon');
const iosIconSet = 'apps/ios-native/App/Assets.xcassets/AppIcon.appiconset';

test('the macOS app bundles the compiled Icon Composer catalog by name and keeps the .icns', () => {
  const { bundle } = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8'));
  expect(bundle.icon).toEqual(expect.arrayContaining(['icons/icon.icns', 'icons/macos/Assets.car']));
  expect(readFileSync(join(iconDir, 'Assets.car')).subarray(0, 8).toString('latin1')).toBe('BOMStore');
  for (const plist of ['Info.plist', 'Info.appstore.plist']) {
    expect({ plist, named: /<key>CFBundleIconName<\/key>\s*<string>Mindwtr<\/string>/.test(readFileSync(join(tauriDir, plist), 'utf8')) }).toEqual({ plist, named: true });
  }
});

test('the committed Assets.car was compiled from the current Mindwtr.icon document', () => {
  const stamped = readFileSync(join(iconDir, 'Assets.car.sources.sha256'), 'utf8').trim().split('\n').map((line) => line.split(/\s+/));
  const files = ['icon.json', ...readdirSync(join(iconDocument, 'Assets')).map((name) => `Assets/${name}`)].map((name) => `Mindwtr.icon/${name}`).sort();
  expect(stamped.map(([, path]) => path).sort()).toEqual(files);
  for (const [hash, path] of stamped) expect({ path, hash: createHash('sha256').update(readFileSync(join(iconDir, path))).digest('hex') }).toEqual({ path, hash });
});

test('the macOS dark and tinted icons are the same artwork the iPhone ships', () => {
  const { groups } = JSON.parse(readFileSync(join(iconDocument, 'icon.json'), 'utf8'));
  const images = Object.fromEntries(groups[0].layers[0]['image-name-specializations'].map(({ appearance, value }) => [appearance ?? 'light', value]));
  expect(readFileSync(join(iconDocument, 'Assets', images.dark))).toEqual(readFileSync(join(iosIconSet, 'icon-dark.png')));
  expect(readFileSync(join(iconDocument, 'Assets', images.tinted))).toEqual(readFileSync(join(iosIconSet, 'icon-tinted.png')));
  const light = readFileSync(join(iconDocument, 'Assets', images.light));
  expect([light.readUInt32BE(16), light.readUInt32BE(20), light[25]]).toEqual([1024, 1024, 2]);
});
