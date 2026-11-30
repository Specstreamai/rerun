-- What each box has left, seen from inside the VM, added to the minute sample its host sends
-- (collect-metrics.py). It tells a saturated machine from an unreachable one when the engine itself
-- no longer answers: memory still available, the memory and processor pressure (PSI `some avg10`, the
-- share of the last 10 s some task waited) and the load. Null when the box is stopped or the read failed.
alter table "public"."engine_box_metrics"
    add column if not exists "mem_total_mb" integer,
    add column if not exists "mem_available_mb" integer,
    add column if not exists "psi_memory_some_avg10" real,
    add column if not exists "psi_cpu_some_avg10" real,
    add column if not exists "load1" real;
