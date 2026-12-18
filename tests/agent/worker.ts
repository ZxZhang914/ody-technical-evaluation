import { createApp } from '../../src/index'

// Test-only entry point. No production binding or HTTP parameter can select this model.
export default createApp(undefined, async ({ observations }) => observations.length
  ? { name: 'propose_settings_change', args: { patch: { deliveryFeeCents: 350 } } }
  : { name: 'get_settings', args: {} })
