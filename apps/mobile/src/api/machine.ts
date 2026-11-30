import { mobileApi, type MachineHealthView } from '@rerun/contracts'

import { hub } from '@/api/client'

type Caller = { accessToken: string; workspaceId: number }

export async function fetchMachineHealth(caller: Caller): Promise<MachineHealthView> {
    return hub(mobileApi.getMachineHealth, caller)
}
