import { logger, queue, schedules } from '@trigger.dev/sdk/v3'
import { sweepMachineDisks } from '@/app/api/_services/machine-disk-alert.service'
import { createServiceRoleClient } from '@/supabase/serviceRole'

const machineDiskQueue = queue({ name: 'machine-disk-alerts', concurrencyLimit: 1 })

// The machines report their disk every minute; a disk takes hours to fill, half an hour late is soon enough.
export const machineDiskAlerts = schedules.task({
    id: 'machine-disk-alerts',
    cron: '*/30 * * * *',
    queue: machineDiskQueue,
    maxDuration: 600,
    // The next sweep is the retry.
    retry: { maxAttempts: 1 },
    run: async () => {
        const sweep = await sweepMachineDisks(createServiceRoleClient())
        logger.log('machine disks swept', sweep)
        return sweep
    },
})
