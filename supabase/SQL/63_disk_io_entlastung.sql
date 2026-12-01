-- 63 · Disk-IO-Entlastung (01.12.2026) – doc/FIX-DISK-IO-2026-12-01.md
-- Anlass: Supabase-Mail „Your project is depleting its Disk IO Budget“ (Projekt pflnniklvqbwjwrjswaz, Free-Plan).
-- Ursache: ständiges Schreiben (WAL), nicht die Größe der DB. Zusätzlich drei sehr schwere Abfragen.
-- Live eingespielt am 01.12.2026 als Migrationen disk_io_entlastung_1 … _5. Wiederholbar.
-- Nur Entlastung, keine Änderung an der Steuerlogik. Ergebnisse der beiden Messwerte-Funktionen identisch geprüft.

-- 1) Unveränderte UPDATEs auf rooms verwerfen (vor allem heating_paused_reason mit gleichem Wert, ~930.000 Aufrufe).
--    Name „a00_“ => feuert als ERSTER BEFORE-Trigger, also bevor update_rooms_updated_at den Zeitstempel ändert.
--    Rückbau: drop trigger a00_skip_unveraenderte_updates on public.rooms;
drop trigger if exists a00_skip_unveraenderte_updates on public.rooms;
create trigger a00_skip_unveraenderte_updates
  before update on public.rooms
  for each row execute function suppress_redundant_updates_trigger();

-- 2) Index für „status = ? order by executed_at desc limit ?“ (Protokoll/Befehlsliste in der App)
create index if not exists idx_thermostat_commands_status_executed
  on public.thermostat_commands (status, executed_at desc);

-- 3) Letzter ausgeführter set_temp-Befehl je Raum (protokoll_schaltpunkte: 7 s -> 0,1 s; auch thermostat_state_upsert)
create index if not exists idx_thermostat_commands_room_settemp_exec
  on public.thermostat_commands (room_id, executed_at desc)
  where command = 'set_temp' and status = 'executed';

-- 4) system_agent_report: system_services nur schreiben, wenn sich etwas ändert, sonst höchstens alle 10 Minuten.
--    Die Lebendmeldung je PC bleibt minütlich in system_hosts.last_seen.
CREATE OR REPLACE FUNCTION public.system_agent_report(p_host text, p_label text, p_version text, p_info jsonb, p_services jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_cmds jsonb;
begin
  if p_host = 'cloud' then raise exception 'host cloud ist reserviert'; end if;

  insert into system_hosts (host, label, last_seen, agent_version, info)
  values (p_host, coalesce(p_label, p_host), now(), p_version, coalesce(p_info, '{}'::jsonb))
  on conflict (host) do update
     set label = excluded.label, last_seen = now(), agent_version = excluded.agent_version, info = excluded.info;

  insert into system_services as s (host, name, label, url, kind, control, status, status_since, detail, updated_at)
  select p_host, e->>'name', coalesce(e->>'label', e->>'name'), e->>'url', e->>'kind',
         coalesce(e->>'control', 'none'), coalesce(e->>'status', 'unknown'), now(), e->>'detail', now()
    from jsonb_array_elements(coalesce(p_services, '[]'::jsonb)) e
   where e->>'kind' in ('nssm', 'extra')
  on conflict (host, name) do update
     set label = excluded.label, url = excluded.url, kind = excluded.kind, control = excluded.control,
         status_since = case when s.status <> excluded.status then now() else s.status_since end,
         status = excluded.status, detail = excluded.detail, updated_at = now(),
         intended_stop = case when excluded.status = 'running' then false else s.intended_stop end
   where s.status is distinct from excluded.status
      or s.detail is distinct from excluded.detail
      or s.label  is distinct from excluded.label
      or s.url    is distinct from excluded.url
      or s.kind   is distinct from excluded.kind
      or s.control is distinct from excluded.control
      or (excluded.status = 'running' and s.intended_stop)
      or s.updated_at < now() - interval '10 minutes';

  delete from system_services
   where host = p_host
     and name not in (select e->>'name' from jsonb_array_elements(coalesce(p_services, '[]'::jsonb)) e);

  update service_commands set status = 'expired', executed_at = now(),
         result = case when status = 'pending' then 'nicht abgeholt' else 'keine Rückmeldung' end
   where status in ('pending', 'running') and created_at < now() - interval '15 minutes';

  with c as (
    update service_commands set status = 'running'
     where host = p_host and status = 'pending'
    returning id, service_name, action, param
  )
  select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) into v_cmds from c;
  return v_cmds;
end;
$function$;

-- 5) raum_messwerte (Venediger, Cache alle 30 min): Unterabfragen je Heizphase direkt auf room_temperature_samples
--    (Index room_id, timestamp) statt über die CTE s. 34 s -> 2,1 s, Ergebnis identisch.
CREATE OR REPLACE FUNCTION public.raum_messwerte(p_tage integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with s0 as (
    select room_id, timestamp ts, temperature t, coalesce(is_heating, false) h,
           lag(coalesce(is_heating, false)) over (partition by room_id order by timestamp) hv
    from room_temperature_samples
    where timestamp > now() - make_interval(days => p_tage) and fuehler_sonne is not true and temperature is not null
  ), s as (
    select *, sum(case when h <> coalesce(hv, not h) then 1 else 0 end) over (partition by room_id order by ts) seg from s0
  ), seg as (
    select room_id, seg, min(ts) t0, max(ts) t1, (array_agg(t order by ts))[1] ta
    from s where h group by 1, 2
  ), heiz as (
    -- Unterabfragen direkt auf der Tabelle (Index room_id, timestamp) statt über die CTE s
    select g.room_id, extract(epoch from g.t1 - g.t0) / 3600 + 1 / 12.0 dauer,
           (select max(x.temperature) from room_temperature_samples x
             where x.room_id = g.room_id and x.timestamp between g.t0 and g.t1 + interval '90 min'
               and x.timestamp > now() - make_interval(days => p_tage) and x.fuehler_sonne is not true and x.temperature is not null) - g.ta anstieg,
           (select avg(x.temperature) from room_temperature_samples x
             where x.room_id = g.room_id and x.timestamp between g.t1 + interval '100 min' and g.t1 + interval '140 min'
               and x.timestamp > now() - make_interval(days => p_tage) and x.fuehler_sonne is not true and x.temperature is not null) - g.ta bleibt,
           not coalesce((select bool_or(coalesce(x.is_heating, false)) from room_temperature_samples x
             where x.room_id = g.room_id and x.timestamp > g.t1 + interval '6 min' and x.timestamp < g.t1 + interval '4 hours'
               and x.timestamp > now() - make_interval(days => p_tage) and x.fuehler_sonne is not true and x.temperature is not null), true) allein
    from seg g where g.t1 > g.t0
  ), tag as (
    select room_id, (ts at time zone 'Europe/Vienna')::date d, avg(h::int) * 24 heiz_h, avg(t) tin
    from s group by 1, 2
  ), aussen as (
    select (timestamp)::date d, avg(temperature_c) tout from weather_data
    where timestamp > (now() at time zone 'Europe/Vienna') - make_interval(days => p_tage + 1) group by 1
  ), voll as (
    select t.room_id, avg(t.heiz_h) heiz_h, avg(t.tin) tin, avg(a.tout) tout
    from tag t left join aussen a on a.d = t.d
    where t.d < (now() at time zone 'Europe/Vienna')::date group by 1
  ), drei as (
    select x.room_id,
           avg(case when x.t < r.eco_temp - 0.3 then 1.0 else 0.0 end)
             filter (where extract(hour from x.ts at time zone 'Europe/Vienna') between 8 and 21) unter_eco,
           avg(x.h::int) * 24 heiz_h
    from s x join rooms r on r.id = x.room_id
    where x.ts > now() - interval '3 days' group by 1
  ), manuell as (
    select room_id, count(*) n from protokoll_events
    where ts > now() - interval '24 hours' and kind = 'einstellung' and detail = 'Übersteuern' group by 1
  )
  select coalesce(jsonb_object_agg(r.id, jsonb_build_object(
      'n_heiz', (select count(*) from heiz h where h.room_id = r.id and h.dauer >= 0.2),
      'auf_k_h', (select round((percentile_cont(0.5) within group (order by h.anstieg / h.dauer))::numeric, 2)
                    from heiz h where h.room_id = r.id and h.dauer >= 0.2),
      'auf_dauer_k_h', (select round((percentile_cont(0.5) within group (order by h.bleibt / h.dauer))::numeric, 2)
                          from heiz h where h.room_id = r.id and h.dauer >= 0.2 and h.allein and h.bleibt is not null),
      'n_dauer', (select count(*) from heiz h where h.room_id = r.id and h.dauer >= 0.2 and h.allein and h.bleibt is not null),
      'heiz_dauer', (select round((percentile_cont(0.5) within group (order by h.dauer))::numeric, 2)
                       from heiz h where h.room_id = r.id and h.dauer >= 0.2),
      'heiz_h_tag', round(v.heiz_h::numeric, 2), 'tin', round(v.tin::numeric, 1), 'tout', round(v.tout::numeric, 1),
      'unter_eco', round(d.unter_eco::numeric, 2), 'heiz_h_3t', round(d.heiz_h::numeric, 2),
      'uebersteuert', coalesce(m.n, 0))), '{}'::jsonb)
  from rooms r
  left join voll v on v.room_id = r.id
  left join drei d on d.room_id = r.id
  left join manuell m on m.room_id = r.id
  where r.tuya_device_id is not null;
$function$;

-- 6) muc_raum_messwerte (München, stündlich): Unterabfragen je Heizphase durch Fensterfunktionen über die
--    5-min-Blöcke ersetzt (Blöcke liegen auf vollen 5 min, daher 6 min = nächster Block, 239 min = vor 4 h).
--    23 s -> 1,8 s, Ergebnis identisch.
CREATE OR REPLACE FUNCTION public.muc_raum_messwerte(p_tage integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with roh as (
    select room_id, to_timestamp(floor(extract(epoch from ts) / 300) * 300) ts,
           avg(temp) t, bool_or(coalesce(valve, 0) > 0) h, bool_or(mode = 'OVERRIDE') ov
    from muc_room_readings
    where ts > now() - make_interval(days => p_tage) and temp is not null
    group by 1, 2
  ), s0 as (
    select *, lag(h) over (partition by room_id order by ts) hv, lag(ov) over (partition by room_id order by ts) ovv from roh
  ), s as (
    select *, sum(case when h <> coalesce(hv, not h) then 1 else 0 end) over (partition by room_id order by ts) seg,
           max(t) over (partition by room_id order by ts range between current row and interval '90 min' following) w_max90,
           avg(t) over (partition by room_id order by ts range between interval '100 min' following and interval '140 min' following) w_avg100_140,
           bool_or(h) over (partition by room_id order by ts range between interval '6 min' following and interval '239 min' following) w_h_6_240
    from s0
  ), seg as (
    select room_id, seg, min(ts) t0, max(ts) t1, (array_agg(t order by ts))[1] ta, max(t) seg_max,
           (array_agg(w_max90 order by ts desc))[1] e_max90, (array_agg(w_avg100_140 order by ts desc))[1] e_avg,
           (array_agg(w_h_6_240 order by ts desc))[1] e_h
    from s where h group by 1, 2
  ), heiz as (
    select g.room_id, extract(epoch from g.t1 - g.t0) / 3600 + 1 / 12.0 dauer,
           greatest(g.seg_max, g.e_max90) - g.ta anstieg,
           g.e_avg - g.ta bleibt,
           not coalesce(g.e_h, true) allein
    from seg g where g.t1 > g.t0
  ), tag as (
    select room_id, (ts at time zone 'Europe/Berlin')::date d, avg(h::int) * 24 heiz_h, avg(t) tin
    from s group by 1, 2
  ), aussen as (
    select (ts at time zone 'Europe/Berlin')::date d, avg(outdoor_c) tout from muc_energy_readings
    where ts > now() - make_interval(days => p_tage + 1) and outdoor_c is not null group by 1
  ), voll as (
    select t.room_id, avg(t.heiz_h) heiz_h, avg(t.tin) tin, avg(a.tout) tout
    from tag t left join aussen a on a.d = t.d
    where t.d < (now() at time zone 'Europe/Berlin')::date group by 1
  ), drei as (
    select x.room_id,
           avg(case when x.t < (case when coalesce(r.heat_day, true) then greatest(r.temp_normal, r.temp_night) else r.temp_night end) - 0.3
                    then 1.0 else 0.0 end)
             filter (where extract(hour from x.ts at time zone 'Europe/Berlin') between 8 and 21) unter_eco,
           avg(x.h::int) * 24 heiz_h
    from s x join muc_rooms r on r.id = x.room_id
    where x.ts > now() - interval '3 days' group by 1
  ), manuell as (
    select room_id, count(*) n from s where ts > now() - interval '24 hours' and ov and not coalesce(ovv, false) group by 1
  )
  select coalesce(jsonb_object_agg(r.id, jsonb_build_object(
      'n_heiz', (select count(*) from heiz h where h.room_id = r.id and h.dauer >= 0.2),
      'auf_k_h', (select round((percentile_cont(0.5) within group (order by h.anstieg / h.dauer))::numeric, 2)
                    from heiz h where h.room_id = r.id and h.dauer >= 0.2),
      'auf_dauer_k_h', (select round((percentile_cont(0.5) within group (order by h.bleibt / h.dauer))::numeric, 2)
                          from heiz h where h.room_id = r.id and h.dauer >= 0.2 and h.allein and h.bleibt is not null),
      'n_dauer', (select count(*) from heiz h where h.room_id = r.id and h.dauer >= 0.2 and h.allein and h.bleibt is not null),
      'heiz_dauer', (select round((percentile_cont(0.5) within group (order by h.dauer))::numeric, 2)
                       from heiz h where h.room_id = r.id and h.dauer >= 0.2),
      'heiz_h_tag', round(v.heiz_h::numeric, 2), 'tin', round(v.tin::numeric, 1), 'tout', round(v.tout::numeric, 1),
      'unter_eco', round(d.unter_eco::numeric, 2), 'heiz_h_3t', round(d.heiz_h::numeric, 2),
      'uebersteuert', coalesce(m.n, 0))), '{}'::jsonb)
  from muc_rooms r
  left join voll v on v.room_id = r.id
  left join drei d on d.room_id = r.id
  left join manuell m on m.room_id = r.id
  where r.enabled;
$function$;
