import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const header = await readFile('src/metadata.txt', 'utf8');

await build({
    entryPoints: ['src/main.js'],
    outfile: 'bili-lens.user.js',
    bundle: true,
    format: 'iife',
    target: 'es2020',
    charset: 'utf8',
    banner: { js: header.trimEnd() + '\n\n// 由 npm run build 生成，请修改 src/ 中的源码。\n"use strict";' },
    loader: { '.html': 'text', '.css': 'text' },
});
