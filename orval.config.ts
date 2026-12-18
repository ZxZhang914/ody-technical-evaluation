import { defineConfig } from 'orval'

export default defineConfig({
  ordering: {
    input: './contracts/openapi.json',
    output: {
      target: './web/src/generated/ordering.ts',
      client: 'fetch',
      mode: 'single',
    },
  },
})
