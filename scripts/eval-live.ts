import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import app from '../src/index'
import { agentReply, decisionReceipt, settings } from '../src/http/schemas'
import { resetTestDatabase } from '../tests/database'
import { testDatabaseUrl } from './env'

if (existsSync('.dev.vars')) process.loadEnvFile('.dev.vars')
const { OPENAI_API_KEY, OPENAI_MODEL } = process.env
if (!OPENAI_API_KEY || !OPENAI_MODEL) {
  console.error('Live evaluation requires OPENAI_API_KEY and OPENAI_MODEL in .dev.vars or the shell.')
  process.exit(1)
}

const env = {
  HYPERDRIVE: { connectionString: testDatabaseUrl() }, OPENAI_API_KEY, OPENAI_MODEL,
}
async function call(path: string, body?: unknown, token = 'demo-olive') {
  const response = await app.request('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, env)
  if (!response.ok) throw new Error(`Request to ${path} returned HTTP ${response.status}.`)
  return response.json()
}

async function chat(message: string, token?: string) {
  const reply = agentReply.parse(await call('agent/chat', { message }, token))
  if (reply.outcome === 'failed') throw new Error(reply.code + ' — ' + reply.message)
  return { message, reply }
}

async function record(name: string, data: object) {
  // Only server-projected, validated fields from the public fixtures reach this point.
  const json = JSON.stringify({ model: env.OPENAI_MODEL, ...data }, null, 2)
  if (json.includes(env.OPENAI_API_KEY) || /Bearer |postgres(ql)?:\/\//i.test(json)) {
    throw new Error('Refusing to save potentially sensitive output.')
  }
  await mkdir('traces', { recursive: true })
  await writeFile(`traces/${name}.json`, json + '\n')
  console.log('Verified and recorded ' + name)
}

async function evaluate() {
  await resetTestDatabase()
  const diagnosis = await chat("Why can't customers place delivery orders right now?", 'demo-luna')
  assert.equal(diagnosis.reply.outcome, 'diagnosed')
  const result = diagnosis.reply.trace.at(-1)?.result
  assert.ok(Array.isArray(result?.blockers) && result.blockers.some(b => b.code === 'DELIVERY_DISABLED'))
  await record('diagnosis', diagnosis)

  const before = settings.parse(await call('settings'))
  const ambiguous = await chat('Change the minimum.')
  assert.equal(ambiguous.reply.outcome, 'needs_clarification')
  assert.ok(!ambiguous.reply.proposal)
  assert.deepEqual(settings.parse(await call('settings')), before)
  await record('clarification-or-failure', ambiguous)

  const change = await chat('Set the delivery minimum to €20 and the fee to €3.50. Leave pickup unchanged.')
  const { proposal } = change.reply
  assert.equal(change.reply.outcome, 'needs_confirmation')
  assert.ok(proposal && proposal.operation.kind === 'settings')
  assert.deepEqual(proposal.operation.patch, { deliveryMinimumCents: 2000, deliveryFeeCents: 350 })
  assert.deepEqual(settings.parse(await call('settings')), before)
  console.log('Review this pending change to the isolated Olive Kitchen fixture.')
  console.log(JSON.stringify(proposal, null, 2))
  const prompt = createInterface({ input: stdin, output: stdout })
  try {
    const answer = await prompt.question('Type CONFIRM to apply exactly this proposal, or press Enter to stop. ')
    if (answer !== 'CONFIRM') throw new Error('No operator approval. Proposal left pending.')
  } finally {
    prompt.close()
  }
  const decision = decisionReceipt.parse(await call(`agent/proposals/${proposal.id}/confirm`, {
    expectedVersion: proposal.version,
  }))
  assert.equal(decision.status, 'confirmed')
  const after = settings.parse(await call('settings'))
  assert.deepEqual(after, {
    ...before, ...proposal.operation.patch, version: before.version + 1, updatedAt: after.updatedAt,
  })
  await record('confirmed-change', { ...change, decision, observedVersionAfter: after.version })
}

evaluate().catch(error => {
  console.error(error instanceof Error ? error.message : 'Live evaluation failed.')
  process.exitCode = 1
})
