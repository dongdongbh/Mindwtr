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
