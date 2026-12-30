import path from 'node:path';
import { defineConfig } from 'vitest/config';
import gasPlugin from '@gas-plugin/unplugin/vite';

export default defineConfig({
	plugins: [
		gasPlugin({
			manifest: 'appsscript.json',
			include: [],
		}),
	],
	build: {
		// Apps Script parser ceiling: ES2020 without BigInt literals (ES2021+ syntax is rejected).
		target: 'es2020',
		outDir: 'dist',
		lib: {
			entry: path.resolve(import.meta.dirname, 'src/index.ts'),
			formats: ['es'],
			fileName: () => 'Code.js',
		},
		minify: false,
	},
	test: {
		include: ['tests/**/*.test.ts'],
		exclude: ['**/node_modules/**', '**/.direnv/**'],
	},
});
