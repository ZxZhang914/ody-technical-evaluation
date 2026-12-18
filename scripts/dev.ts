import { execFileSync } from 'node:child_process'
import { databaseUrl } from './env'

execFileSync('wrangler', ['dev', '--local'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl(),
  },
})
