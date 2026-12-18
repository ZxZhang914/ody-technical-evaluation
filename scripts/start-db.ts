import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

if (existsSync('.env')) process.loadEnvFile()

if (process.env.DATABASE_URL || process.env.TEST_DATABASE_URL) {
  if (!process.env.DATABASE_URL || !process.env.TEST_DATABASE_URL) {
    throw new Error('For external PostgreSQL, set both DATABASE_URL and TEST_DATABASE_URL.')
  }
  console.log('Using the two supplied PostgreSQL connections.')
} else {
  if (!existsSync('.env')) {
    const password = () => randomBytes(24).toString('hex')
    writeFileSync('.env', `ODY_DEV_PASSWORD=${password()}\nODY_TEST_PASSWORD=${password()}\n`, {
      mode: 0o600, flag: 'wx',
    })
  }
  execFileSync('docker', ['compose', 'up', '-d', '--wait'], { stdio: 'inherit' })
}
