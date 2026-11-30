-- A host's capacity is what its CPU, RAM and disk carry, not a fixed 100: a 24-core host takes
-- ~120 boxes. The ceiling left is the addressing: box N gets 10.100.0.(10+N) on the host bridge,
-- whose DHCP range starts at .200, so indexes 0..189.
alter table "public"."engine_hosts" drop constraint "engine_hosts_max_boxes_check";
alter table "public"."engine_hosts" add constraint "engine_hosts_max_boxes_check" check ("max_boxes" between 1 and 190);
