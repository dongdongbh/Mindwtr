import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LOCALES = ['de-DE', 'en-US', 'es-ES', 'fr-FR', 'zh-Hans'];
const PLACEMENTS = {
  'header.png': { type: 'PRODUCT_PAGE_HEADER_ASSET', width: 3840, height: 1646 },
  'search-results.png': { type: 'APP_STORE_SEARCH_RESULTS_ASSET', width: 3840, height: 2560 },
};
const CATEGORY = 'CREATIVE_ASSETS';
const EDITABLE_STATES = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
const USABLE_IMAGE_STATES = new Set(['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'ACCEPTED', 'APPROVED']);
const UNUSABLE_IMAGE_STATES = new Set(['FAILED', 'REJECTED', 'ARCHIVED']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RUN_LIMIT_MS = 15 * 60 * 1000;
const PROCESSING_LIMIT_MS = 5 * 60 * 1000;
const POLL_MS = 5000;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function readPng(bytes) {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  const colorType = bytes[25];
  let transparent = colorType === 4 || colorType === 6;
  let foundPixels = false;
  for (let offset = 8; offset + 12 <= bytes.length && !foundPixels;) {
    const chunk = bytes.toString('latin1', offset + 4, offset + 8);
    if (chunk === 'tRNS') transparent = true;
    foundPixels = chunk === 'IDAT';
    offset += 12 + bytes.readUInt32BE(offset);
  }
  return foundPixels ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), transparent } : null;
}

export function readAssets(root) {
  const assets = [];
  const problems = [];
  if (!existsSync(root)) return { assets, problems };
  const visible = dir => readdirSync(dir, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.'))
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const folder of visible(root)) {
    if (!folder.isDirectory() || !LOCALES.includes(folder.name)) {
      problems.push(`${join(root, folder.name)}: expected one folder for each App Store language: ${LOCALES.join(', ')}.`);
      continue;
    }
    for (const { name } of visible(join(root, folder.name))) {
      const path = join(root, folder.name, name);
      const placement = PLACEMENTS[name];
      if (!placement) {
        problems.push(`${path}: only ${Object.keys(PLACEMENTS).join(' and ')} belong here.`);
        continue;
      }
      const bytes = readFileSync(path);
      const png = readPng(bytes);
      if (!png) problems.push(`${path}: not a complete PNG file.`);
      else {
        if (png.width !== placement.width || png.height !== placement.height) {
          problems.push(`${path}: expected ${placement.width}x${placement.height}, found ${png.width}x${png.height}.`);
        }
        if (png.transparent) problems.push(`${path}: the image must not have transparency or an alpha channel.`);
      }
      const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
      assets.push({ locale: folder.name, name, path, bytes, ...placement, referenceName: `mindwtr-${name.replace('.png', '')}-${hash}` });
    }
  }
  for (const name of Object.keys(PLACEMENTS)) {
    const present = assets.filter(asset => asset.name === name).map(asset => asset.locale);
    const missing = LOCALES.filter(locale => !present.includes(locale));
    if (present.length && missing.length) problems.push(`${name}: missing for ${missing.join(', ')}.`);
  }
  return { assets, problems };
}

export function findTarget(catalog, { type, width, height, bytes }) {
  const fits = spec => {
    const size = spec.dimensions;
    return size && width >= size.minWidth && width <= size.maxWidth && height >= size.minHeight && height <= size.maxHeight
      && (!spec.maxFileSize || bytes.length <= spec.maxFileSize);
  };
  const fittingSpecs = new Set((catalog.imageSpecs ?? []).filter(fits).map(spec => spec.specId));
  const feature = catalog.features?.find(item => item.featureId === 'APP_STORE_VERSIONS');
  const limits = feature?.placementPolicies?.find(item => item.placementType === type)?.groupLimits ?? [];
  const allowed = new Set(limits.filter(limit => limit.maxCount > 0).flatMap(limit => limit.groupIds ?? []));
  const placementType = catalog.placementTypes?.find(item => item.placementTypeId === type);
  const accepted = placementType?.acceptsAssetCategories?.includes(CATEGORY) ? placementType.specMappings ?? [] : [];
  const targets = accepted
    .filter(mapping => allowed.has(mapping.placementGroupId))
    .map(mapping => ({ group: mapping.placementGroupId, specs: (mapping.specs ?? []).filter(id => fittingSpecs.has(id)) }))
    .filter(target => target.specs.length);
  const defaultGroups = new Set((catalog.placementProfileGroups ?? [])
    .filter(group => group.displayClassId === 'DEFAULT').map(group => group.placementProfileGroupId));
  const chosen = targets.length > 1 ? targets.filter(target => defaultGroups.has(target.group)) : targets;
  if (chosen.length !== 1) {
    throw new Error(`Apple's catalog offers ${targets.length} places for ${type} at ${width}x${height}: ${targets.map(target => target.group).join(', ') || 'none'}.`);
  }
  return chosen[0];
}

export function createClient({ token, apiUrl = 'https://api.appstoreconnect.apple.com', sleep = pause }) {
  const send = async (label, url, { retryable, timeout, ...options }) => {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
      } catch (error) {
        if (!retryable || attempt === 3) throw new Error(`${label} got no answer (${error.name}).`);
      }
      if (response?.ok) return response;
      if (response) {
        const body = await response.text();
        const repeat = response.status === 429 || (retryable && response.status >= 500);
        if (!repeat || attempt === 3) {
          let reasons = [];
          try {
            reasons = JSON.parse(body).errors.map(item => `${item.code}: ${item.detail ?? item.title}`);
          } catch {
            reasons = [];
          }
          throw new Error(`${label} failed (HTTP ${response.status}). ${reasons.join(' ')}`.trim());
        }
      }
      await sleep(2000 * attempt);
    }
  };
  return {
    async request(method, path, body) {
      const response = await send(`${method} ${path.split('?')[0]}`, `${apiUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
        retryable: method === 'GET',
        timeout: 60_000,
      });
      return response.status === 204 ? null : response.json();
    },
    async uploadPart(operation, bytes) {
      const part = bytes.subarray(operation.offset, operation.offset + operation.length);
      const headers = Object.fromEntries((operation.requestHeaders ?? []).map(({ name, value }) => [name, value]));
      await send('Image upload', operation.url, { method: operation.method, headers, body: part, retryable: true, timeout: 180_000 });
    },
  };
}

const query = values => `?${new URLSearchParams(values)}`;
const reference = (type, id) => ({ data: { type, id } });

async function prepareImage({ client, libraryId, asset, sleep }) {
  const { request, uploadPart } = client;
  const known = await request('GET', `/v1/appAssetLibraries/${libraryId}/images${query({
    'filter[referenceName]': asset.referenceName, 'filter[category]': CATEGORY, limit: 50,
  })}`);
  let image = known.data.find(({ attributes }) => attributes.referenceName === asset.referenceName
    && (USABLE_IMAGE_STATES.has(attributes.state) || attributes.state === 'UPLOAD_COMPLETE'));
  if (!image) {
    const reserved = await request('POST', '/v1/appAssetLibraryImages', { data: {
      type: 'appAssetLibraryImages',
      attributes: { fileName: asset.name, fileSize: asset.bytes.length, category: CATEGORY, referenceName: asset.referenceName },
      relationships: { assetLibrary: reference('appAssetLibraries', libraryId) },
    } });
    for (const operation of reserved.data.attributes.uploadOperations) await uploadPart(operation, asset.bytes);
    image = (await request('PATCH', `/v1/appAssetLibraryImages/${reserved.data.id}`, { data: {
      type: 'appAssetLibraryImages', id: reserved.data.id, attributes: { uploaded: true },
    } })).data;
  }
  for (let waited = 0; !USABLE_IMAGE_STATES.has(image.attributes.state); waited += POLL_MS) {
    if (UNUSABLE_IMAGE_STATES.has(image.attributes.state)) {
      throw new Error(`Apple refused ${asset.path} (${image.attributes.state}). ${JSON.stringify(image.attributes.stateDetails ?? '')}`);
    }
    if (waited >= PROCESSING_LIMIT_MS) throw new Error(`Apple did not finish processing ${asset.path} in time.`);
    await sleep(POLL_MS);
    image = (await request('GET', `/v1/appAssetLibraryImages/${image.id}`)).data;
  }
  return image;
}

export async function publishAssets({ client, assets, bundleId, version, planOnly = false, sleep = pause, log = console.log }) {
  const { request } = client;
  const apps = await request('GET', `/v1/apps${query({ 'filter[bundleId]': bundleId, limit: 10 })}`);
  const app = apps.data.find(item => item.attributes.bundleId === bundleId);
  if (!app) throw new Error('App Store Connect does not know this app.');
  const versions = await request('GET', `/v1/apps/${app.id}/appStoreVersions${query({ 'filter[versionString]': version, 'filter[platform]': 'IOS', limit: 1 })}`);
  const release = versions.data[0];
  const state = release?.attributes.appVersionState ?? release?.attributes.appStoreState;
  const editable = EDITABLE_STATES.has(state);
  const refusal = `iOS version ${version} cannot be edited (${state ?? 'not created yet'}).`;
  if (!editable && !planOnly) throw new Error(refusal);

  const catalog = (await request('GET', '/v1/appAssetLibraryRefData')).data[0]?.attributes ?? {};
  const library = (await request('GET', `/v1/apps/${app.id}/assetLibrary`)).data;
  if (!editable) {
    for (const asset of assets) log(`${asset.locale} ${asset.name}: Apple accepts it (${findTarget(catalog, asset).group}).`);
    log(refusal);
    return { changed: 0, planned: assets.length };
  }

  const localizations = await request('GET', `/v1/appStoreVersions/${release.id}/appStoreVersionLocalizations${query({ limit: 50 })}`);
  const changes = [];
  for (const asset of assets) {
    const localization = localizations.data.find(item => item.attributes.locale === asset.locale);
    if (!localization) throw new Error(`iOS version ${version} has no ${asset.locale} page.`);
    const target = findTarget(catalog, asset);
    const placed = await request('GET', `/v1/appStoreVersionLocalizations/${localization.id}/placements${query({
      'filter[placementType]': asset.type, 'filter[placementGroup]': target.group, include: 'image', limit: 50,
    })}`);
    const current = (placed.included ?? []).filter(item => item.type === 'appAssetLibraryImages').map(item => item.attributes.referenceName);
    const unchanged = placed.data.length === 1 && current[0] === asset.referenceName;
    log(`${asset.locale} ${asset.name}: ${unchanged ? 'already in place' : placed.data.length ? 'replace' : 'add'} (${target.group}).`);
    if (!unchanged) changes.push({ asset, target, localizationId: localization.id, oldPlacements: placed.data });
  }
  if (planOnly || !changes.length) return { changed: 0, planned: changes.length };

  const images = new Map();
  for (const { asset, target } of changes) {
    if (!images.has(asset.referenceName)) {
      images.set(asset.referenceName, await prepareImage({ client, libraryId: library.id, asset, sleep }));
    }
    const { specId } = images.get(asset.referenceName).attributes;
    if (!target.specs.includes(specId)) throw new Error(`Apple matched ${asset.path} to another image type (${specId}); nothing was replaced.`);
  }

  const failures = [];
  for (const { asset, target, localizationId, oldPlacements } of changes) {
    try {
      for (const { id } of oldPlacements) await request('DELETE', `/v1/appAssetLibraryPlacements/${id}`);
      await request('POST', '/v1/appAssetLibraryPlacements', { data: {
        type: 'appAssetLibraryPlacements',
        attributes: { placementType: asset.type, placementGroup: target.group },
        relationships: {
          image: reference('appAssetLibraryImages', images.get(asset.referenceName).id),
          appStoreVersionLocalization: reference('appStoreVersionLocalizations', localizationId),
        },
      } });
    } catch (error) {
      failures.push(`${asset.locale} ${asset.name}: ${error.message}`);
    }
  }
  if (failures.length) throw new Error(`These places may be empty now: ${failures.join(' ')}`);
  return { changed: changes.length, planned: changes.length };
}

function createToken(env) {
  const script = join(dirname(fileURLToPath(import.meta.url)), 'generate-asc-jwt.js');
  return execFileSync(process.execPath, [script, env.FASTLANE_ASC_KEY_ID, env.FASTLANE_ASC_ISSUER_ID, env.ASC_KEY_PATH], { encoding: 'utf8' });
}

function changedSinceLastStable(root) {
  const script = join(dirname(fileURLToPath(import.meta.url)), 'should-upload-fastlane-screenshots.sh');
  return execFileSync('bash', [script, root], { encoding: 'utf8' }).trim() === 'true';
}

export async function run({ mode, root, env, log = console.log, clientFor = token => createClient({ token }) }) {
  if (mode === 'upload' && !/^v\d+\.\d+\.\d+$/.test(env.RELEASE_TAG ?? '')) {
    log('App Store header and search images: only a stable release uploads them.');
    return;
  }
  const { assets, problems } = readAssets(root);
  if (problems.length) throw new Error(problems.join('\n'));
  if (!assets.length) {
    log(`App Store header and search images: no files in ${root}.`);
    return;
  }
  if (mode === 'check') {
    log(`App Store header and search images: ${assets.length} files are correct.`);
    return;
  }
  if (mode === 'upload' && !changedSinceLastStable(root)) {
    log('App Store header and search images: no change since the last stable release.');
    return;
  }
  const result = await publishAssets({
    client: clientFor(createToken(env)), assets, bundleId: env.EXPECTED_BUNDLE_ID, version: env.APP_VERSION, planOnly: mode === 'plan', log,
  });
  log(`App Store header and search images: ${mode === 'plan' ? `${result.planned} to change, nothing was sent` : `${result.changed} changed`}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [option = '--upload', root = 'apps/mobile/app-store-images'] = process.argv.slice(2);
  const mode = option.replace(/^--/, '');
  if (!['upload', 'plan', 'check'].includes(mode)) {
    console.error('Usage: node scripts/ci/upload-store-creative-assets.mjs [--upload|--plan|--check] [folder]');
    process.exit(2);
  }
  const fail = message => {
    for (const line of message.split('\n')) console.error(`::error title=App Store header and search images::${line}`);
    process.exit(1);
  };
  setTimeout(() => fail('Stopped after 15 minutes.'), RUN_LIMIT_MS).unref();
  await run({ mode, root, env: process.env }).catch(error => fail(error.message));
}
