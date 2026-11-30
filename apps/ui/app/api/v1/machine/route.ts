import { readMachineHealthView } from '@/app/api/_services/machine-health.service'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const GET = apiRoute(mobileApi.getMachineHealth, { auth: 'member' }, async ({ ctx }) => readMachineHealthView(ctx))
