import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const prepareScript = resolve(import.meta.dir, 'prepare-fastlane-screenshots.sh');
const validateScript = resolve(import.meta.dir, 'validate-store-image-assets.sh');
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const pngHeader = (size) => {
  const [width, height] = size.split('x').map(Number);
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000080200000000000000', 'hex');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
};

const screenshotRoot = (images) => {
  const cwd = mkdtempSync(join(tmpdir(), 'store-images-'));
  dirs.push(cwd);
  mkdirSync(join(cwd, 'metadata', 'en-US'), { recursive: true });
  for (const [path, size] of Object.entries(images)) {
    const file = join(cwd, 'apps/mobile/screenshots', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, pngHeader(size));
  }
  return cwd;
};

const prepare = (cwd, platform = 'ios') => {
  const output = join(cwd, 'output');
  const { status, stderr } = spawnSync('bash', [prepareScript, platform, 'apps/mobile/screenshots'], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, FASTLANE_SCREENSHOTS_DIR: output, FASTLANE_METADATA_PATH: join(cwd, 'metadata') },
  });
  return { status, stderr, output: join(output, 'en-US') };
};

const validate = (cwd) =>
  spawnSync('bash', [validateScript], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH } });

const imageSet = (folder, sizes) =>
  Object.fromEntries(sizes.map((size, index) => [`${folder}/${index + 1}.png`, size]));

const acceptedSets = {
  'new iPhone': imageSet('iphone', ['1320x2868', '2868x1320']),
  'old iPhone': imageSet('iphone', ['1290x2796', '2796x1290']),
  'iPhone Duo': imageSet('iphone-duo', ['1398x2034', '2034x1398', '2007x2853', '2853x2007']),
  iPad: imageSet('ipad', ['2064x2752', '2752x2064']),
  'Apple Watch': imageSet('watch', ['422x514', '410x502', '416x496', '396x484', '368x448', '312x390']),
};

for (const [name, images] of Object.entries(acceptedSets)) {
  test(`${name} screenshots in every accepted size pass both scripts`, () => {
    const cwd = screenshotRoot(images);
    const result = prepare(cwd);
    expect(result.stderr).not.toContain('::error');
    expect(result.status).toBe(0);
    expect(readdirSync(result.output)).toHaveLength(Object.keys(images).length);
    expect(validate(cwd).status).toBe(0);
  });
}

test('macOS screenshots stay at 1440x900', () => {
  expect(prepare(screenshotRoot({ 'inbox.png': '1440x900' }), 'macos').status).toBe(0);
  const wrong = prepare(screenshotRoot({ 'inbox.png': '1280x800' }), 'macos');
  expect(wrong.status).not.toBe(0);
  expect(wrong.stderr).toContain('macOS screenshot is 1280x800; accepted sizes: 1440x900.');
});

for (const [folder, label, size, accepted] of [
  ['iphone', 'iPhone', '1398x2034', '1320x2868 2868x1320 1290x2796 2796x1290'],
  ['iphone-duo', 'iPhoneDuo', '1320x2868', '1398x2034 2034x1398 2007x2853 2853x2007'],
  ['ipad', 'iPad', '2048x2732', '2064x2752 2752x2064'],
  ['watch', 'AppleWatch', '400x500', '422x514 410x502 416x496 396x484 368x448 312x390'],
]) {
  test(`a wrong size in ${folder} fails and names the file and the accepted sizes`, () => {
    const cwd = screenshotRoot({ [`${folder}/focus.png`]: size });
    const path = `apps/mobile/screenshots/${folder}/focus.png`;
    const result = prepare(cwd);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`::error file=${path}::${label} screenshot is ${size}; accepted sizes: ${accepted}.`);
    const validation = validate(cwd);
    expect(validation.status).not.toBe(0);
    expect(validation.stderr).toContain(path);
  });
}

test('a missing iphone-duo folder is skipped', () => {
  const result = prepare(screenshotRoot({ 'iphone/focus.png': '1320x2868' }));
  expect(result.status).toBe(0);
  expect(result.stderr).toContain('Skipping iPhoneDuo screenshots (missing directory');
  expect(readdirSync(result.output)).toEqual(['iphone-01-focus.png']);
});

test('an iPhone set that mixes the old and the new size fails in both scripts', () => {
  const cwd = screenshotRoot({ 'iphone/1.png': '1320x2868', 'iphone/2.png': '1290x2796' });
  const message = 'iPhone screenshots mix 1320 and 1290 pixel sizes; use one iPhone size for the whole set.';
  const result = prepare(cwd);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(message);
  const validation = validate(cwd);
  expect(validation.status).not.toBe(0);
  expect(validation.stderr).toContain(message);
});

test('the prepared images keep the order of the source file names', () => {
  const sources = { '03-review.png': '2007x2853', '01-focus.png': '2853x2007', '02-inbox.png': '1398x2034' };
  const result = prepare(
    screenshotRoot(Object.fromEntries(Object.entries(sources).map(([name, size]) => [`iphone-duo/${name}`, size]))),
  );
  expect(result.status).toBe(0);
  const prepared = readdirSync(result.output).sort();
  expect(prepared).toEqual(['iphone-duo-01-01-focus.png', 'iphone-duo-02-02-inbox.png', 'iphone-duo-03-03-review.png']);
  for (const name of prepared) {
    const source = name.replace(/^iphone-duo-\d\d-/, '');
    expect(readFileSync(join(result.output, name))).toEqual(pngHeader(sources[source]));
  }
});
