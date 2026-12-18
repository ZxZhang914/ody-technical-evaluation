import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Integration suites share a dedicated database. Race tests use separate connections within a test.
  test: {
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    unstubEnvs: true,
  },
})
