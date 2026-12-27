-- 69 · Datenbank klein halten (27.12.2026) – doc/FIX-DB-GROESSE-2026-12-27.md
-- Anlass: Supabase-Mail zum Disk-IO; beim Messen gefunden: 452 von 500 MB (Free-Plan), +6 MB am Tag.
-- Ursache: muc_room_readings (Minutenwerte München, 247 MB, bisher 90 Tage). Keine Änderung an einer Steuerung. Wiederholbar.

-- 1) Minutenwerte der Räume München: 35 Tage. Tageswerte (muc_room_daily_stats, muc_room_nights) bleiben.
create or replace function public.muc_messwerte_aufraeumen()
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  delete from muc_room_readings where ts < now() - interval '35 days';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.muc_messwerte_aufraeumen() from public, anon, authenticated;

select cron.schedule('muc-messwerte-aufraeumen', '35 3 * * *', 'select public.muc_messwerte_aufraeumen()');

-- Frei gewordenen Platz täglich wiederverwenden (Standard wäre erst ab 20 % gelöschter Zeilen)
alter table public.muc_room_readings set (autovacuum_vacuum_scale_factor = 0.02);

-- 2) Doppelte Indizes (gleiche Spalten wie ein anderer Index) – kosten Platz und bei jedem Schreiben Plattenzugriffe
--    bleibt: room_temperature_samples_room_ts_idx, idx_room_temperature_samples_timestamp, idx_learning_events_created
drop index if exists public.idx_room_temp_samples_room_timestamp;
drop index if exists public.idx_room_temp_samples_timestamp;
drop index if exists public.idx_learning_events_created_at;

-- 3) Auswertungen München/Venediger: genug Arbeitsspeicher, damit nichts auf die Platte ausgelagert wird
alter function public.muc_raum_messwerte(integer) set work_mem = '32MB';
alter function public.raum_messwerte(integer) set work_mem = '16MB';

-- 4) Warnung per Mail und im Systemstatus ab 425 MB (system_problems → system-alert, je Problem zwei Mails)
do $do$
declare d text := pg_get_functiondef('public.system_problems()'::regprocedure); neu text;
begin
  if position('cloud:db_groesse' in d) > 0 then return; end if;
  neu := regexp_replace(d, '\n  return res;\s*\nend;', $r$

  -- 27.12.2026 (SQL 69): Datenbankgröße – Free-Plan endet bei 500 MB
  if pg_database_size(current_database()) > 425 * 1048576::bigint then
    res := res || jsonb_build_object('key', 'cloud:db_groesse', 'area', 'Cloud',
      'text', 'Datenbank ist fast voll: über 425 von 500 MB. Große Tabellen prüfen, siehe doc/FIX-DB-GROESSE-2026-12-27.md');
  end if;

  return res;
end;$r$);
  if neu = d then raise exception 'system_problems: Stelle zum Einfügen nicht gefunden'; end if;
  execute neu;
end $do$;

-- 5) Einmalig, außerhalb einer Transaktion (sperrt die Tabelle kurz):
--    select public.muc_messwerte_aufraeumen();
--    vacuum full analyze public.muc_room_readings;
