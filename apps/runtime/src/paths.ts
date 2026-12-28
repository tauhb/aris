import { fileURLToPath } from 'node:url'

export const DSH_BIN = fileURLToPath(new URL('../node_modules/.bin/dsh', import.meta.url))
export const BRIDGE_DIR = fileURLToPath(new URL('../bridge', import.meta.url))
