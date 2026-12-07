import { execFileSync } from 'node:child_process';
import path from 'node:path';

const version = process.argv[2];

if (!version) {
    console.error('Usage: bun set-version <version>');
    process.exit(1);
}

const scriptPath = path.resolve(__dirname, 'update-versions.js');
execFileSync('node', [scriptPath, version], { stdio: 'inherit' });
