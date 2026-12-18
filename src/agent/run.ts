import { DomainError } from '../domain/errors'
import type { ServiceContext } from '../services/context'
import { ProviderError, type Model } from './provider'
import { tools, toolSession, type Observation, type ToolCall, type ToolName } from './tools'

const maxSteps = 4
const timeoutMs = 30_000
type Trace = (Observation | {
  name: string; args?: Record<string, unknown>; error: { code: string; message: string }
})[]

export async function runAgent(ctx: ServiceContext, message: string, model: Model) {
  const invoke = toolSession(ctx, message)
  const observations: Observation[] = []
  const trace: Trace = []
  const fail = (code: string, message: string, name?: string, args?: Record<string, unknown>) => {
    if (name) trace.push({ name, args, error: { code, message } })
    return { outcome: 'failed' as const, code, message, trace }
  }
  const controller = new AbortController()
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('Model timeout')), { once: true })
  })
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    for (let step = 0; step < maxSteps; step++) {
      let call: Awaited<ReturnType<Model>>
      try {
        controller.signal.throwIfAborted()
        call = await Promise.race([
          model({ message, observations: [...observations], signal: controller.signal }),
          deadline,
        ])
      } catch (error) {
        if (controller.signal.aborted) return fail('MODEL_TIMEOUT', 'The model timed out.')
        return fail('MODEL_FAILURE', error instanceof ProviderError ? error.message : 'No valid model call was received.')
      }
      if (!Object.hasOwn(tools, call.name)) {
        return fail('UNKNOWN_TOOL', 'The requested tool is unavailable.', 'unknown')
      }
      const name = call.name as ToolName
      const parsed = tools[name].schema.safeParse(call.args)
      if (!parsed.success) return fail('INVALID_ARGUMENTS', 'Invalid tool arguments.', name)
      // The selected schema validates the arguments for this exact tool name.
      const request = { name, args: parsed.data } as ToolCall
      if (observations.some(o => o.name === name && JSON.stringify(o.args) === JSON.stringify(request.args))) {
        return fail('REPEATED_CALL', 'Stopped a repeated tool call.', name, request.args)
      }

      try {
        const { result, ...response } = await invoke(request)
        const observation = { ...request, result }
        trace.push(observation)
        if (response.outcome !== 'read') return { ...response, trace }
        observations.push(observation)
      } catch (error) {
        if (error instanceof DomainError) return fail(error.code, error.message, name, request.args)
        return fail('TOOL_FAILURE', 'The tool failed. No operation was confirmed.', name, request.args)
      }
    }
    return fail('STEP_LIMIT', 'The assistant reached its step limit.')
  } finally {
    clearTimeout(timeout)
  }
}
