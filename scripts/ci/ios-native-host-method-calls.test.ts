import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const nativeRoot = join(import.meta.dir, '../../apps/ios-native');
const read = (path: string) => readFileSync(join(nativeRoot, path), 'utf8');
const registry = read('Sources/MindwtrNativeCore/HostMethod.swift').split('static let registry')[1];
const registered = new Set([...registry.matchAll(/"(\w+)":\s*\./g)].map((match) => match[1]));
const unregisteredCalls = (source: string) => [...source.matchAll(/\.call\(\s*"(\w+)"/g)]
    .map((match) => match[1]).filter((method) => !registered.has(method));

describe('core methods that the iOS app calls by name', () => {
    it('finds a method that the core host refuses because it is not registered', () => {
        expect(unregisteredCalls('host.call("logLine", argumentsJSON: line); host.call("notRegistered")')).toEqual(['notRegistered']);
    });

    it.each(['App', 'Sources/MindwtrNativeCore'].flatMap((folder) => readdirSync(join(nativeRoot, folder))
        .filter((name) => name.endsWith('.swift')).map((name) => `${folder}/${name}`)))('%s calls only registered methods', (path) => {
        expect(unregisteredCalls(read(path))).toEqual([]);
    });
});
