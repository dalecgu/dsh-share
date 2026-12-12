import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const primitivesStub = fileURLToPath(
  new URL('./tests/stubs/dsh-client-ui-primitives.ts', import.meta.url),
)

export default defineConfig({
  resolve: {
    alias: {
      '@deepseek-ai/dsh-client-ui-primitives/client': primitivesStub,
      '@deepseek-ai/dsh-client-ui-primitives': primitivesStub,
    },
  },
})
