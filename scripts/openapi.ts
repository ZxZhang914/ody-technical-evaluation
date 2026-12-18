import { mkdir, writeFile } from 'node:fs/promises'
import app, { apiSpec } from '../src/index'

await mkdir('contracts', { recursive: true })
await writeFile('contracts/openapi.json', JSON.stringify(app.getOpenAPIDocument(apiSpec), null, 2) + '\n')
