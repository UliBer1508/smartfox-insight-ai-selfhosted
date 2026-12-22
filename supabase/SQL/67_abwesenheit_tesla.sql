-- 67_abwesenheit_tesla.sql
-- Abwesenheit Venediger automatisch: Tesla in München angesteckt (evcc) → „abwesend“, danach in Neukirchen (Wallbox Manager) → „anwesend“.
-- Entscheidung Uli 22.12.2026, doc/KONZEPT-ANWESENHEIT-2026-10-28.md §11. Wiederholbar.
-- Schreibt nur in presence_periods (source = 'tesla'). Keine Temperaturen, keine Heizregeln.
-- Ausschalten: update system_settings set value = '{"aktiv": false, "tage": 14}' where key = 'abwesenheit_tesla';

insert into public.system_settings (key, value)
select 'abwesenheit_tesla', '{"aktiv": true, "tage": 14}'::jsonb
where not exists (select 1 from public.system_settings where key = 'abwesenheit_tesla');

create or replace function public.abwesenheit_tesla_pruefen(p_ort text, p_beginn timestamptz, p_jetzt timestamptz default now())
returns text language plpgsql security definer set search_path = public as $$
declare v jsonb; v_tage numeric; v_vorher text; v_nk timestamptz; n int;
begin
  select value::jsonb into v from system_settings where key = 'abwesenheit_tesla';
  if coalesce((v->>'aktiv')::boolean, false) is not true then return 'aus'; end if;
  v_tage := least(60, greatest(1, coalesce((v->>'tage')::numeric, 14)));

  -- Nachträge alter Ladungen und überholte Meldungen ändern nichts
  if p_beginn < p_jetzt - interval '24 hours' then return 'zu alt'; end if;
  if exists (select 1 from tesla_ladung where ort <> p_ort and beginn > p_beginn and beginn <= p_jetzt) then return 'ueberholt'; end if;

  if p_ort = 'neukirchen' then
    -- nur bei Ankunft (Ladung davor war München), nicht wenn die Wallbox eine Ladung teilt
    select ort into v_vorher from tesla_ladung where beginn < p_beginn order by beginn desc limit 1;
    if v_vorher is distinct from 'muenchen'
       and not exists (select 1 from presence_periods where source = 'tesla' and start_at < p_beginn and end_at > p_beginn) then return 'schon da'; end if;
    update presence_periods set end_at = p_beginn, updated_at = p_jetzt where start_at < p_beginn and end_at > p_beginn;
    get diagnostics n = row_count;
    return case when n > 0 then 'anwesend' else 'war anwesend' end;
  end if;

  -- München: ein laufender Eintrag (auch von Hand, mit geplanter Rückkehr) gilt weiter
  if exists (select 1 from presence_periods where start_at <= p_jetzt and end_at > p_jetzt) then return 'schon abwesend'; end if;
  -- „Ich komme“ gedrückt und vor der Abfahrt in München noch einmal angesteckt: bleibt anwesend.
  -- Gilt 6 h (hin und zurück je 3 h) – danach heißt Anstecken in München wieder: nicht im Haus.
  select max(beginn) into v_nk from tesla_ladung where ort = 'neukirchen' and beginn < p_beginn;
  if exists (select 1 from presence_periods where end_at > coalesce(v_nk, '-infinity') and end_at <= p_jetzt and end_at > p_beginn - interval '6 hours'
             and end_at <= updated_at + interval '1 minute') then return 'von Hand zurueck'; end if;
  insert into presence_periods (start_at, end_at, note, source)
  values (p_beginn, p_jetzt + v_tage * interval '1 day', 'Tesla in München angesteckt', 'tesla');
  return 'abwesend';
end $$;

create or replace function public.trg_abwesenheit_tesla() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform abwesenheit_tesla_pruefen(new.ort, new.beginn);
  return null;
exception when others then
  raise warning 'trg_abwesenheit_tesla: %', sqlerrm; return null;   -- Ladung wird trotzdem gespeichert
end $$;

drop trigger if exists trg_abwesenheit_tesla on public.tesla_ladung;
create trigger trg_abwesenheit_tesla after insert on public.tesla_ladung
  for each row execute function public.trg_abwesenheit_tesla();

-- München: schon das Anstecken zählt (evcc → tesla_status), nicht erst die gemeldete Ladung
create or replace function public.trg_abwesenheit_tesla_angesteckt() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.ort = 'muenchen' and new.angesteckt is true and old.angesteckt is distinct from true then
    perform abwesenheit_tesla_pruefen('muenchen', now());
  end if;
  return null;
exception when others then
  raise warning 'trg_abwesenheit_tesla_angesteckt: %', sqlerrm; return null;
end $$;

drop trigger if exists trg_abwesenheit_tesla_angesteckt on public.tesla_status;
create trigger trg_abwesenheit_tesla_angesteckt after update on public.tesla_status
  for each row execute function public.trg_abwesenheit_tesla_angesteckt();

-- Trägt Uli selbst „weg bis …“ ein, zählt seine Rückkehr statt der 14 Tage
create or replace function public.trg_abwesenheit_hand_vor_tesla() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.source <> 'tesla' and new.start_at <= now() + interval '1 minute' and new.end_at > now() then
    delete from presence_periods where source = 'tesla' and end_at > now() and start_at >= new.start_at;
    -- updated_at bewusst nicht ändern: sonst sähe es später wie „Ich bin zurück“ aus
    update presence_periods set end_at = new.start_at
     where source = 'tesla' and end_at > new.start_at and start_at < new.start_at;
  end if;
  return null;
exception when others then
  raise warning 'trg_abwesenheit_hand_vor_tesla: %', sqlerrm; return null;
end $$;

drop trigger if exists trg_abwesenheit_hand_vor_tesla on public.presence_periods;
create trigger trg_abwesenheit_hand_vor_tesla after insert on public.presence_periods
  for each row execute function public.trg_abwesenheit_hand_vor_tesla();

revoke all on function public.abwesenheit_tesla_pruefen(text, timestamptz, timestamptz) from public, anon, authenticated;

comment on table public.presence_periods is
  'Abwesenheit: Zeiträume, in denen das Haus leer ist. Außerhalb gilt anwesend (umgedreht 01.11.2026). source = tesla: automatisch (SQL 67).';
