import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { globalSetup: ['./test/global-setup.ts'], env: { ARIS_DEV_MODEL_ANY_PORT_HOSTS: '127.0.0.1,localhost' }, testTimeout: 180_000, hookTimeout: 180_000, fileParallelism: false } })
