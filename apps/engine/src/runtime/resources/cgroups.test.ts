import { describe, expect, it } from 'vitest'
import { type CgroupIo, ENGINE_MEMORY_LOW, serviceCgroupPath, setupWorkCgroup, sweepIntoWork, WORK_PIDS_MAX, WORK_SWAP_MAX, workMemoryMax } from './cgroups.js'

const GIB = 1024 ** 3
const FS = '/cg'
const SERVICE = '/cg/system.slice/rerun.service'

// A cgroup tree in memory: writing a pid to cgroup.procs moves it, as the kernel does.
function fakeTree({ delegated = true, controllers = 'cpuset cpu io memory pids', pids = [100, 101], refuse = [] as string[] } = {}) {
    const files = new Map<string, string>([
        [`${FS}/cgroup.controllers`, 'cpuset cpu io memory pids'],
        [`${SERVICE}/cgroup.controllers`, controllers],
        [`${SERVICE}/cgroup.subtree_control`, ''],
    ])
    const procs = new Map<string, Set<number>>([[SERVICE, new Set(pids)]])
    const writes: string[] = []
    const io: CgroupIo = {
        read: path => {
            if (path.endsWith('/cgroup.procs')) {
                const set = procs.get(path.slice(0, -'/cgroup.procs'.length))
                return set ? [...set].join('\n') : null
            }
            return files.get(path) ?? null
        },
        write: (path, value) => {
            writes.push(`${path.replace(`${SERVICE}/`, '')}=${value}`)
            if (refuse.some(knob => path.endsWith(knob))) throw new Error('EINVAL')
            if (path.endsWith('/cgroup.procs')) {
                const pid = Number(value)
                if (pid === 999) throw new Error('ESRCH')
                for (const set of procs.values()) set.delete(pid)
                procs.get(path.slice(0, -'/cgroup.procs'.length))!.add(pid)
                return
            }
            files.set(path, value)
        },
        mkdir: path => {
            if (!procs.has(path)) procs.set(path, new Set())
        },
        writable: () => delegated,
    }
    return { io, files, procs, writes, spawn: (pid: number) => procs.get(`${SERVICE}/engine`)!.add(pid) }
}

describe('serviceCgroupPath', () => {
    it('reads the cgroup v2 line, and the service of an engine already in its own child', () => {
        expect(serviceCgroupPath('0::/system.slice/rerun.service\n')).toBe('/system.slice/rerun.service')
        expect(serviceCgroupPath('0::/system.slice/rerun.service/engine\n')).toBe('/system.slice/rerun.service')
        expect(serviceCgroupPath('12:memory:/docker/abc\n0::/\n')).toBeNull()
        expect(serviceCgroupPath(null)).toBeNull()
    })
})

describe('setupWorkCgroup', () => {
    it('moves every process down to engine/, hands the controllers over, and sets the limits of both halves', () => {
        const tree = fakeTree()
        const setup = setupWorkCgroup({ io: tree.io, fs: FS, selfCgroup: '0::/system.slice/rerun.service', totalMemory: 8 * GIB })

        expect(setup).toEqual({ ok: true, cgroup: { service: SERVICE, engine: `${SERVICE}/engine`, work: `${SERVICE}/work`, memoryMax: 8 * GIB - 1.25 * GIB }, skipped: [] })
        expect([...tree.procs.get(SERVICE)!]).toEqual([])
        expect([...tree.procs.get(`${SERVICE}/engine`)!]).toEqual([100, 101])
        expect(tree.files.get(`${SERVICE}/cgroup.subtree_control`)).toBe('+cpu +memory +pids')
        expect(tree.files.get(`${SERVICE}/engine/memory.low`)).toBe(String(ENGINE_MEMORY_LOW))
        expect(tree.files.get(`${SERVICE}/engine/cpu.weight`)).toBe('1000')
        expect(tree.files.get(`${SERVICE}/work/memory.max`)).toBe(String(8 * GIB - 1.25 * GIB))
        expect(tree.files.has(`${SERVICE}/work/memory.high`)).toBe(false)
        expect(tree.files.get(`${SERVICE}/work/memory.swap.max`)).toBe(String(WORK_SWAP_MAX))
        expect(tree.files.get(`${SERVICE}/work/memory.oom.group`)).toBe('0')
        expect(tree.files.get(`${SERVICE}/work/pids.max`)).toBe(String(WORK_PIDS_MAX))
        expect(tree.files.get(`${SERVICE}/work/cpu.weight`)).toBe('100')
        // The processes leave the service before its controllers are enabled, or the kernel refuses.
        expect(tree.writes.indexOf('engine/cgroup.procs=101')).toBeLessThan(tree.writes.indexOf('cgroup.subtree_control=+cpu +memory +pids'))
    })

    it('follows the size of the machine: Medium and Large give the coworkers more', () => {
        expect(workMemoryMax(16 * GIB)).toBe(16 * GIB - 1.25 * GIB)
        expect(workMemoryMax(32 * GIB)).toBe(32 * GIB - 1.25 * GIB)
        expect(workMemoryMax(1 * GIB)).toBe(512 * 1024 ** 2)
    })

    it('keeps going without a knob the kernel lacks, and says which', () => {
        const tree = fakeTree({ refuse: ['memory.swap.max'] })
        expect(setupWorkCgroup({ io: tree.io, fs: FS, selfCgroup: '0::/system.slice/rerun.service', totalMemory: 8 * GIB })).toMatchObject({ ok: true, skipped: ['memory.swap.max'] })
    })

    it('changes nothing without a cgroup v2, a service cgroup, the delegation or its controllers', () => {
        const noV2 = fakeTree()
        noV2.files.delete(`${FS}/cgroup.controllers`)
        expect(setupWorkCgroup({ io: noV2.io, fs: FS, selfCgroup: '0::/system.slice/rerun.service' })).toEqual({ ok: false, reason: 'no cgroup v2' })
        expect(setupWorkCgroup({ io: fakeTree().io, fs: FS, selfCgroup: '0::/' })).toEqual({ ok: false, reason: 'not in a service cgroup' })
        const undelegated = fakeTree({ delegated: false })
        expect(setupWorkCgroup({ io: undelegated.io, fs: FS, selfCgroup: '0::/system.slice/rerun.service' })).toMatchObject({ ok: false, reason: expect.stringContaining('Delegate=') })
        expect(undelegated.writes).toEqual([])
        expect(setupWorkCgroup({ io: fakeTree({ controllers: 'pids' }).io, fs: FS, selfCgroup: '0::/system.slice/rerun.service' })).toEqual({ ok: false, reason: 'controllers not delegated: cpu, memory' })
    })
})

describe('sweepIntoWork', () => {
    it('moves every process but the engine from engine/ to work/, and skips one already gone', () => {
        const tree = fakeTree({ pids: [100] })
        const setup = setupWorkCgroup({ io: tree.io, fs: FS, selfCgroup: '0::/system.slice/rerun.service', totalMemory: 8 * GIB })
        if (!setup.ok) throw new Error(setup.reason)
        tree.spawn(200)
        tree.spawn(201)
        tree.spawn(999)

        expect(sweepIntoWork(setup.cgroup, 100, tree.io)).toEqual([200, 201])
        expect([...tree.procs.get(`${SERVICE}/engine`)!]).toEqual([100, 999])
        expect([...tree.procs.get(`${SERVICE}/work`)!]).toEqual([200, 201])
        expect(sweepIntoWork(setup.cgroup, 100, tree.io)).toEqual([])
    })
})
