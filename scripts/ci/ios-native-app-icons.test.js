import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const iconSets = ['apps/ios-native/App/Assets.xcassets/AppIcon.appiconset', 'apps/ios-native/Watch/Assets.xcassets/AppIcon.appiconset'];
const pngColorType = (path) => {
  const bytes = readFileSync(path);
  expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR');
  return bytes[25];
};

test('every native app icon is opaque, since App Store Connect rejects a large icon with an alpha channel', () => {
  const icons = iconSets.flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith('.png')).map((name) => join(dir, name)));
  expect(icons.length).toBeGreaterThanOrEqual(2);
  for (const icon of icons) expect({ icon, colorType: pngColorType(icon) }).toEqual({ icon, colorType: 2 });
});

test('the iPhone app icon ships dark and tinted variants of the same 1024 px opaque mark for dark Home Screens', () => {
  const dir = 'apps/ios-native/App/Assets.xcassets/AppIcon.appiconset';
  const { images } = JSON.parse(readFileSync(join(dir, 'Contents.json'), 'utf8'));
  const variant = (value) => images.find((image) => image.appearances?.some((a) => a.appearance === 'luminosity' && a.value === value));
  for (const value of ['dark', 'tinted']) {
    const image = variant(value);
    expect({ value, size: image?.size, platform: image?.platform }).toEqual({ value, size: '1024x1024', platform: 'ios' });
    const bytes = readFileSync(join(dir, image.filename));
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20), pngColorType(join(dir, image.filename))]).toEqual([1024, 1024, 2]);
  }
});
