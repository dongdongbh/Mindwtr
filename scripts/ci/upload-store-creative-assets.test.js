import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { LOCALES, createClient, findTarget, publishAssets, readAssets, run } from './upload-store-creative-assets.mjs';

const script = resolve(import.meta.dir, 'upload-store-creative-assets.mjs');
const validator = resolve(import.meta.dir, 'validate-store-image-assets.sh');
const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const chunk = (name, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(name), data, Buffer.alloc(4)]);
};
const png = ({ width = 3840, height = 1646, colorType = 2, palette = false, art = 'art' } = {}) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, colorType], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    ...(palette ? [chunk('tRNS', Buffer.from([0]))] : []), chunk('IDAT', Buffer.from(art)), chunk('IEND', Buffer.alloc(0)),
  ]);
};
const header = art => png({ art });
const search = art => png({ height: 2560, art });

const folder = files => {
  const root = mkdtempSync(join(tmpdir(), 'creative-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
  return root;
};
const everyLocale = make => Object.fromEntries(LOCALES.flatMap(locale => Object.entries(make(locale)).map(([name, bytes]) => [`${locale}/${name}`, bytes])));
const fullSet = () => folder(everyLocale(locale => ({ 'header.png': header(`header ${locale}`), 'search-results.png': search('search') })));

const spec = (specId, width, height) => ({ specId, dimensions: { minWidth: width, maxWidth: width, minHeight: height, maxHeight: height }, maxFileSize: 1000 });
const catalog = {
  imageSpecs: [spec('header-spec', 3840, 1646), spec('search-spec', 3840, 2560), spec('phone-spec', 1320, 2868)],
  placementProfileGroups: [{ placementProfileGroupId: 'DEFAULT_PROFILE', displayClassId: 'DEFAULT' }, { placementProfileGroupId: 'IPAD_PROFILE', displayClassId: 'IPAD_13_DISPLAY' }],
  features: [{ featureId: 'APP_STORE_VERSIONS', placementPolicies: ['PRODUCT_PAGE_HEADER_ASSET', 'APP_STORE_SEARCH_RESULTS_ASSET']
    .map(placementType => ({ placementType, groupLimits: [{ groupIds: ['DEFAULT_PROFILE'], maxCount: 1 }] })) }],
  placementTypes: [['PRODUCT_PAGE_HEADER_ASSET', 'header-spec'], ['APP_STORE_SEARCH_RESULTS_ASSET', 'search-spec']]
    .map(([placementTypeId, id]) => ({ placementTypeId, acceptsAssetCategories: ['CREATIVE_ASSETS'], specMappings: [{ placementGroupId: 'DEFAULT_PROFILE', specs: [id] }] })),
};

const fakeApple = async ({ state = 'PREPARE_FOR_SUBMISSION', processed = 'PREPARE_FOR_SUBMISSION', specFor, failOnce = {}, failAlways = {}, placements = [] } = {}) => {
  const images = new Map();
  const calls = [];
  const placed = new Map(placements.map(item => [item.id, item]));
  const failures = { ...failOnce };
  let url;
  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = Buffer.concat(parts);
    const { pathname, searchParams } = new URL(request.url, url);
    const call = `${request.method} ${pathname}`;
    calls.push({ call, authorization: request.headers.authorization, body, query: searchParams });
    const reply = (status, data) => response.writeHead(status).end(data === undefined ? '' : JSON.stringify(data));
    const broken = Object.keys(failAlways).find(item => call.startsWith(item)) ? failAlways : failures;
    const failing = Object.keys(broken).find(item => call.startsWith(item));
    if (failing) {
      const status = broken[failing];
      if (broken === failures) delete failures[failing];
      return reply(status, { errors: [{ code: 'STATE_ERROR.INVALID_STATE', title: 'Refused', detail: 'Not permitted now.' }] });
    }
    if (call === 'GET /v1/apps') return reply(200, { data: [{ id: 'other', attributes: { bundleId: 'app.test.more' } }, { id: 'app', attributes: { bundleId: 'app.test' } }] });
    if (call === 'GET /v1/apps/app/appStoreVersions') return reply(200, { data: state ? [{ id: 'version', attributes: { appVersionState: state } }] : [] });
    if (call === 'GET /v1/appStoreVersions/version/appStoreVersionLocalizations') return reply(200, { data: LOCALES.map(locale => ({ id: `page-${locale}`, attributes: { locale } })) });
    if (call === 'GET /v1/appAssetLibraryRefData') return reply(200, { data: [{ attributes: catalog }] });
    if (call === 'GET /v1/apps/app/assetLibrary') return reply(200, { data: { id: 'library' } });
    if (call === 'GET /v1/appAssetLibraries/library/images') {
      return reply(200, { data: [...images.values()].filter(image => image.attributes.referenceName === searchParams.get('filter[referenceName]')) });
    }
    if (request.method === 'GET' && pathname.endsWith('/placements')) {
      const page = pathname.split('/')[3];
      const data = [...placed.values()].filter(item => item.page === page && item.type === searchParams.get('filter[placementType]'));
      return reply(200, { data: data.map(({ id }) => ({ id })), included: data.map(item => ({ type: 'appAssetLibraryImages', id: item.image, attributes: images.get(item.image)?.attributes ?? { referenceName: 'old' } })) });
    }
    if (call === 'POST /v1/appAssetLibraryImages') {
      const { attributes } = JSON.parse(body).data;
      const id = `image-${images.size + 1}`;
      const half = Math.ceil(attributes.fileSize / 2);
      const operation = (offset, length) => ({ method: 'PUT', url: `${url}/blob/${id}?signature=secret`, offset, length, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }] });
      images.set(id, { id, attributes: { ...attributes, state: 'AWAITING_UPLOAD', received: 0, uploadOperations: [operation(0, half), operation(half, attributes.fileSize - half)] } });
      return reply(201, { data: images.get(id) });
    }
    if (pathname.startsWith('/blob/')) {
      images.get(pathname.split('/')[2]).attributes.received += body.length;
      return reply(200);
    }
    if (pathname.startsWith('/v1/appAssetLibraryImages/')) {
      const image = images.get(pathname.split('/')[3]);
      if (request.method === 'PATCH') {
        image.attributes.state = image.attributes.received === image.attributes.fileSize ? 'UPLOAD_COMPLETE' : 'FAILED';
      } else {
        image.attributes.state = processed;
        image.attributes.specId = specFor ?? (image.attributes.fileName === 'header.png' ? 'header-spec' : 'search-spec');
      }
      return reply(200, { data: image });
    }
    if (request.method === 'DELETE') {
      placed.delete(pathname.split('/')[3]);
      return reply(204);
    }
    if (call === 'POST /v1/appAssetLibraryPlacements') {
      const { attributes, relationships } = JSON.parse(body).data;
      const page = relationships.appStoreVersionLocalization.data.id;
      if ([...placed.values()].some(item => item.page === page && item.type === attributes.placementType)) return reply(409, { errors: [{ code: 'LIMIT', title: 'Only one' }] });
      const id = `placement-${calls.length}`;
      placed.set(id, { id, page, type: attributes.placementType, group: attributes.placementGroup, image: relationships.image.data.id });
      return reply(201, { data: { id } });
    }
    return reply(404, { errors: [] });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}`;
  cleanups.push(() => new Promise(done => server.close(done)));
  const sleep = async () => {};
  const publish = (root, options = {}) => publishAssets({
    client: createClient({ token: 'jwt', apiUrl: url, sleep }), assets: readAssets(root).assets, bundleId: 'app.test', version: '1.4.2', sleep, log: () => {}, ...options,
  });
  return { url, calls, images, placed, publish, count: prefix => calls.filter(item => item.call.startsWith(prefix)).length, writes: () => calls.filter(item => !item.call.startsWith('GET')) };
};
const oldHeader = { id: 'old-placement', page: 'page-en-US', type: 'PRODUCT_PAGE_HEADER_ASSET', image: 'old-image' };

test('the App Store languages are the languages of the store texts', () => {
  const mapped = [...readFileSync(resolve(import.meta.dir, 'prepare-fastlane-metadata.sh'), 'utf8').matchAll(/^map_metadata "[^"]+" "([^"]+)"/gm)];
  expect(mapped.map(match => match[1]).sort()).toEqual([...LOCALES].sort());
});

test('a complete set passes, and a missing folder means there is nothing to upload', () => {
  const { assets, problems } = readAssets(fullSet());
  expect(problems).toEqual([]);
  expect(assets).toHaveLength(LOCALES.length * 2);
  expect(readAssets('/nowhere/at/all')).toEqual({ assets: [], problems: [] });
});

test('wrong size, transparency, format, language and file name are refused', () => {
  const problemsWith = files => readAssets(folder({ ...everyLocale(() => ({ 'header.png': header() })), ...files })).problems;
  expect(problemsWith({ 'en-US/header.png': png({ height: 1645 }) })).toEqual([expect.stringContaining('expected 3840x1646, found 3840x1645')]);
  expect(problemsWith({ 'en-US/header.png': png({ colorType: 6 }) })).toEqual([expect.stringContaining('transparency')]);
  expect(problemsWith({ 'en-US/header.png': png({ colorType: 3, palette: true }) })).toEqual([expect.stringContaining('transparency')]);
  expect(problemsWith({ 'en-US/header.png': Buffer.from('\xff\xd8\xff jpeg with a wrong name, long enough to read') })).toEqual([expect.stringContaining('not a complete PNG')]);
  expect(problemsWith({ 'en-US/header.png': header().subarray(0, 40) })).toEqual([expect.stringContaining('not a complete PNG')]);
  expect(problemsWith({ 'zh-CN/header.png': header() })).toEqual([expect.stringContaining('one folder for each App Store language')]);
  expect(problemsWith({ 'en-US/banner.png': header() })).toEqual([expect.stringContaining('only header.png and search-results.png')]);
  expect(problemsWith({ 'en-US/search-results.png': search() })).toEqual(['search-results.png: missing for de-DE, es-ES, fr-FR, zh-Hans.']);
});

test('a first upload places every image, sends shared art once, and keeps the token away from the file server', async () => {
  const apple = await fakeApple();
  expect(await apple.publish(fullSet())).toEqual({ changed: 10, planned: 10 });
  expect(apple.placed.size).toBe(10);
  expect(apple.images.size).toBe(LOCALES.length + 1);
  expect(apple.count('PUT /blob/')).toBe(12);
  for (const { call, authorization } of apple.calls) expect(authorization).toBe(call.startsWith('PUT /blob/') ? undefined : 'Bearer jwt');
  expect(apple.writes().find(item => item.call.startsWith('PATCH')).body.toString()).not.toContain('Checksum');
});

test('a second run for the same images changes nothing', async () => {
  const apple = await fakeApple();
  const root = fullSet();
  await apple.publish(root);
  const before = apple.writes().length;
  expect(await apple.publish(root)).toEqual({ changed: 0, planned: 0 });
  expect(apple.writes()).toHaveLength(before);
});

test('an old image is removed only after every new image is ready', async () => {
  const apple = await fakeApple({ placements: [oldHeader] });
  await apple.publish(fullSet());
  const order = apple.calls.map(item => item.call);
  expect(order.indexOf('DELETE /v1/appAssetLibraryPlacements/old-placement')).toBeGreaterThan(order.findLastIndex(call => call.startsWith('GET /v1/appAssetLibraryImages/')));
  expect(apple.placed.has('old-placement')).toBe(false);
  expect(apple.placed.size).toBe(10);
});

test('the old images stay when Apple refuses a new one or matches it to another type', async () => {
  for (const [options, message] of [[{ processed: 'FAILED' }, /refused/], [{ processed: 'UPLOAD_COMPLETE' }, /in time/], [{ specFor: 'phone-spec' }, /nothing was replaced/]]) {
    const apple = await fakeApple({ ...options, placements: [oldHeader] });
    await expect(apple.publish(fullSet())).rejects.toThrow(message);
    expect([...apple.placed.keys()]).toEqual(['old-placement']);
  }
});

test('a version that is missing or already in review is left alone', async () => {
  for (const [state, message] of [['WAITING_FOR_REVIEW', /cannot be edited \(WAITING_FOR_REVIEW\)/], [null, /not created yet/]]) {
    const apple = await fakeApple({ state });
    await expect(apple.publish(fullSet())).rejects.toThrow(message);
    expect(apple.writes()).toEqual([]);
  }
});

test('one refused place does not stop the others, and the report names it', async () => {
  const apple = await fakeApple({ failOnce: { 'POST /v1/appAssetLibraryPlacements': 409 } });
  await expect(apple.publish(fullSet())).rejects.toThrow(/may be empty now: de-DE header\.png: POST .*HTTP 409.*STATE_ERROR\.INVALID_STATE: Not permitted now/);
  expect(apple.placed.size).toBe(9);
  await apple.publish(fullSet());
  expect(apple.placed.size).toBe(10);
});

test('reads and file parts are tried again after a server error, but a write is not repeated', async () => {
  const recovered = await fakeApple({ failOnce: { 'GET /v1/appAssetLibraryRefData': 503, 'PUT /blob/': 500 } });
  expect((await recovered.publish(fullSet())).changed).toBe(10);
  const refused = await fakeApple({ failAlways: { 'POST /v1/appAssetLibraryImages': 500 } });
  await expect(refused.publish(fullSet())).rejects.toThrow(/HTTP 500/);
  expect(refused.count('POST')).toBe(1);
});

test('a failed file upload does not print its signed address', async () => {
  const apple = await fakeApple({ failAlways: { 'PUT /blob/': 403 } });
  const error = await apple.publish(fullSet()).catch(item => item);
  expect(error.message).toContain('Image upload failed (HTTP 403)');
  expect(error.message).not.toContain('signature');
});

test('the plan only reads', async () => {
  const apple = await fakeApple();
  expect(await apple.publish(fullSet(), { planOnly: true })).toEqual({ changed: 0, planned: 10 });
  expect(apple.writes()).toEqual([]);
});

test('before the new version exists, the plan still checks every image against the catalog', async () => {
  const apple = await fakeApple({ state: null });
  const lines = [];
  expect(await apple.publish(fullSet(), { planOnly: true, log: line => lines.push(line) })).toEqual({ changed: 0, planned: 10 });
  expect(lines).toHaveLength(11);
  expect(lines[0]).toBe('de-DE header.png: Apple accepts it (DEFAULT_PROFILE).');
  expect(lines.at(-1)).toContain('not created yet');
  expect(apple.writes()).toEqual([]);
});

test('the place comes from the catalog of Apple, and an unclear catalog stops the upload', () => {
  const asset = { type: 'PRODUCT_PAGE_HEADER_ASSET', width: 3840, height: 1646, bytes: Buffer.alloc(10) };
  expect(findTarget(catalog, asset)).toEqual({ group: 'DEFAULT_PROFILE', specs: ['header-spec'] });
  const withGroups = (...groups) => ({
    ...catalog,
    features: [{ featureId: 'APP_STORE_VERSIONS', placementPolicies: [{ placementType: asset.type, groupLimits: [{ groupIds: groups, maxCount: 1 }] }] }],
    placementTypes: [{ ...catalog.placementTypes[0], specMappings: groups.map(placementGroupId => ({ placementGroupId, specs: ['header-spec'] })) }],
  });
  expect(findTarget(withGroups('IPAD_PROFILE', 'DEFAULT_PROFILE'), asset).group).toBe('DEFAULT_PROFILE');
  expect(findTarget(withGroups('NEW_NAME'), asset).group).toBe('NEW_NAME');
  expect(() => findTarget(withGroups('IPAD_PROFILE', 'MAC_PROFILE'), asset)).toThrow('2 places');
  expect(() => findTarget({}, asset)).toThrow('0 places');
  expect(() => findTarget(catalog, { ...asset, bytes: Buffer.alloc(1001) })).toThrow('0 places');
});

test('the plan command signs in with the release key', async () => {
  const apple = await fakeApple();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const keys = folder({ 'key.p8': privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const lines = [];
  await run({
    mode: 'plan', root: fullSet(), log: line => lines.push(line), clientFor: token => createClient({ token, apiUrl: apple.url }),
    env: { FASTLANE_ASC_KEY_ID: 'KEY', FASTLANE_ASC_ISSUER_ID: 'ISSUER', ASC_KEY_PATH: join(keys, 'key.p8'), EXPECTED_BUNDLE_ID: 'app.test', APP_VERSION: '1.4.2' },
  });
  expect(lines.at(-1)).toBe('App Store header and search images: 10 to change, nothing was sent.');
  expect(apple.calls[0].authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
});

const command = (cwd, args, env = {}) => spawnSync('node', [script, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });

test('a release candidate never uploads, and neither does a run without a tag', () => {
  const broken = folder({ 'en-US/header.png': Buffer.from('not an image') });
  for (const RELEASE_TAG of ['v1.4.2-rc.1', 'main', '']) {
    const result = command(broken, ['--upload', broken], { RELEASE_TAG });
    expect([result.status, result.stdout.trim()]).toEqual([0, 'App Store header and search images: only a stable release uploads them.']);
  }
});

test('images that did not change since the last stable release are not uploaded', () => {
  const root = folder(Object.fromEntries(Object.entries(everyLocale(() => ({ 'header.png': header('one') }))).map(([path, bytes]) => [`art/${path}`, bytes])));
  const git = (...args) => expect(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root }).status).toBe(0);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'images');
  git('tag', 'v1.4.1');
  git('commit', '-q', '--allow-empty', '-m', 'code');
  git('tag', 'v1.4.2');
  const env = { RELEASE_TAG: 'v1.4.2', GITHUB_REF_NAME: 'v1.4.2' };
  expect(command(root, ['--upload', 'art'], env).stdout).toContain('no change since the last stable release');
  const forced = command(root, ['--upload', 'art'], { ...env, FORCE_FASTLANE_SCREENSHOTS: 'true' });
  expect(forced.status).toBe(1);
  expect(forced.stdout).not.toContain('no change');
});

test('the governance check refuses a wrong header image and accepts a repository without images', () => {
  const check = files => spawnSync('bash', [validator], { cwd: folder(files), encoding: 'utf8' });
  expect(check({}).status).toBe(0);
  const wrong = check(Object.fromEntries(Object.entries(everyLocale(() => ({ 'header.png': png({ colorType: 6 }) }))).map(([path, bytes]) => [`apps/mobile/app-store-images/${path}`, bytes])));
  expect(wrong.status).toBe(1);
  expect(wrong.stderr).toContain('::error title=App Store header and search images::');
});
