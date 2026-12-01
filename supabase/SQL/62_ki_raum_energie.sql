-- 62 · Daten für Haiku v2 (01.12.2026) – doc/FIX-HAIKU-V2-BELEGUNG-2026-12-01.md
-- Uli (01.12.2026): „Haiku hat seinen Job zu machen und zu prüfen, was man besser machen kann, und dazu alle Daten
-- lesen können.“ – „Unsere KI sollte daraus lernen, wenn ich da bin und nicht da bin.“
--
-- 1) rooms.zweck – wofür der Raum da ist (Haiku muss das beachten, z. B. Pflanzen im Wirtschaftsraum).
-- 2) ki_raum_energie(von, bis) – je Raum und Wiener Kalendertag (0–24 Uhr, nicht nur 08–22 wie ki_raum_tag):
--      heiz_h, kwh (Heizstunden × gemessene Raumleistung), t_min/t_mittel/t_max,
--      abwesend_h (Stunden laut Abwesenheits-Kalender presence_periods),
--      waerme_ohne_heizen_c: Temperaturanstieg 17–24 Uhr ohne Heizen (seit ≥ 60 min kein Heizen, keine Sonne auf
--      dem Fühler) – im Wohnzimmer ein Zeichen für den Kamin, in anderen Räumen für Nutzung/Nachbarräume.
-- Nur lesen, ändert nichts an der Steuerung. Wiederholbar.

alter table public.rooms add column if not exists zweck text;
comment on column public.rooms.zweck is 'Wofür der Raum da ist / wer ihn nutzt – Vorgabe für KI und Haiku (SQL 62).';

update public.rooms set zweck = 'Abstellraum mit Pflanzen (Zitronenbaum, Kaffeepflanzen). Darf nicht stark abkühlen, sonst Feuchtigkeitsprobleme. Min nicht senken.'
  where name = 'Wirtschaftsraum' and zweck is null;
update public.rooms set zweck = 'Hauptraum, Uli heizt zeitweise mit dem Kamin (Wärme kommt dann nicht von der Heizung). Thermostat bekommt an Sonnenmorgen Sonne auf den Fühler.'
  where name = 'Wohnzimmer' and zweck is null;
update public.rooms set zweck = 'Zimmer von Luis – nur genutzt, wenn Luis im Haus ist.'
  where name = 'Zimmer Luis' and zweck is null;
update public.rooms set zweck = 'Zimmer von Luca – nur genutzt, wenn Luca im Haus ist.'
  where name = 'Zimmer Luca' and zweck is null;
update public.rooms set zweck = 'Kein Fenster, keine Sonne.'
  where name in ('Flur', 'Kinder Bad', 'Waschraum') and zweck is null;
update public.rooms set zweck = 'Sehr kleiner Raum, Thermostat hängt versteckt oben (schwaches WLAN).'
  where name = 'Toilette Eingang' and zweck is null;

create or replace function public.ki_raum_energie(p_von date, p_bis date)
returns table(tag date, room_id uuid, raum text, heiz_h numeric, kwh numeric, t_min numeric, t_mittel numeric,
              t_max numeric, abwesend_h numeric, waerme_ohne_heizen_c numeric, messwerte integer)
language sql stable security definer set search_path to 'public'
as $$
  with s as (
    select x.room_id, x.timestamp, x.temperature, x.is_heating, coalesce(x.fuehler_sonne, false) as sonne,
           (x.timestamp at time zone 'Europe/Vienna') as lokal,
           least(extract(epoch from lead(x.timestamp) over w - x.timestamp), 900) as dt,
           x.temperature - lag(x.temperature) over w as dtemp,
           max(case when x.is_heating then x.timestamp end) over (w rows between unbounded preceding and current row) as zuletzt_heizen
    from room_temperature_samples x
    where x.timestamp >= ((p_von - 1)::timestamp at time zone 'Europe/Vienna')
      and x.timestamp <  ((p_bis + 1)::timestamp at time zone 'Europe/Vienna')
    window w as (partition by x.room_id order by x.timestamp)
  ),
  d as (
    select s.room_id, s.lokal::date as tag,
           sum(s.dt) filter (where s.is_heating) / 3600.0 as heiz_h,
           min(s.temperature) as t_min, avg(s.temperature) as t_mittel, max(s.temperature) as t_max,
           coalesce(sum(greatest(s.dtemp, 0)) filter (
             where extract(hour from s.lokal) >= 17 and not s.is_heating and not s.sonne
               and (s.zuletzt_heizen is null or s.timestamp - s.zuletzt_heizen >= interval '60 minutes')), 0) as waerme,
           count(*)::int as n
    from s
    where s.lokal::date between p_von and p_bis
    group by s.room_id, s.lokal::date
  ),
  ab as (
    select g.tag::date as tag,
           coalesce(sum(extract(epoch from (
             least(p.end_at, ((g.tag::date + 1)::timestamp at time zone 'Europe/Vienna'))
             - greatest(p.start_at, (g.tag::date::timestamp at time zone 'Europe/Vienna')))) / 3600.0)
             filter (where p.id is not null), 0) as h
    from generate_series(p_von, p_bis, interval '1 day') g(tag)
    left join presence_periods p
      on p.start_at < ((g.tag::date + 1)::timestamp at time zone 'Europe/Vienna')
     and p.end_at   > (g.tag::date::timestamp at time zone 'Europe/Vienna')
    group by g.tag
  )
  select d.tag, d.room_id, r.name::text,
         round(coalesce(d.heiz_h, 0)::numeric, 2),
         round((coalesce(d.heiz_h, 0) * coalesce(r.heating_power_w, 0) / 1000.0)::numeric, 2),
         round(d.t_min::numeric, 1), round(d.t_mittel::numeric, 1), round(d.t_max::numeric, 1),
         round(least(24, ab.h)::numeric, 1), round(d.waerme::numeric, 1), d.n
  from d
  join rooms r on r.id = d.room_id
  left join ab on ab.tag = d.tag
  where r.automation_enabled is not false
  order by d.tag, r.priority nulls last;
$$;

grant execute on function public.ki_raum_energie(date, date) to service_role, authenticated;

-- Prüfung: select * from ki_raum_energie(current_date - 7, current_date - 1) where raum = 'Wohnzimmer';
