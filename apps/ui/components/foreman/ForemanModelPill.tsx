'use client'

import { FOREMAN_AGENT_ID } from '@rerun/contracts'

import { ModelSelector } from '@/components/agent/ModelSelector'
import { useForemanStore } from '@/stores/foreman.store'

// The Chief of Staff picks its model like any coworker. The column stays mounted while closed, and a
// picker reads the machine's connections on mount: nothing to read for a pill nobody can see.
export function ForemanModelPill() {
    const open = useForemanStore(state => state.open)
    return open === true ? <ModelSelector agentId={FOREMAN_AGENT_ID} /> : null
}
