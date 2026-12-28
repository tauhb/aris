import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { env: { ARIS_DEV_MODEL_ANY_PORT_HOSTS: '127.0.0.1,localhost' }, testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false } })
