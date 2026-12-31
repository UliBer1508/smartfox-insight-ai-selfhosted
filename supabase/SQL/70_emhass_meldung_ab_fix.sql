-- 70 · EMHASS-Meldung zählt erst ab dem Fix (31.12.2026) – doc/FIX-EMHASS-ZEITGRENZE-UND-NETZGRENZE-2026-12-31.md
-- Anlass: „EMHASS findet seit 2 Tagen keine Lösung“ blieb nach dem Fix (PR #119) stehen, weil 29./30.12. ohne Ergebnis bleiben.
-- Ändert nur diese eine Bedingung in system_problems() (Stand SQL 69). Wiederholbar. Nach SQL 69 ausführen.
do $do$
declare
  d text := pg_get_functiondef('public.system_problems()'::regprocedure);
  alt text := 'elsif not exists (select 1 from heizplan_vergleich';
  neu text := 'elsif (now() at time zone ''Europe/Vienna'')::date - 2 >= date ''2026-12-31'' -- 31.12.2026: Tage vor dem EMHASS-Fix (PR #119) zaehlen nicht
       and not exists (select 1 from heizplan_vergleich';
begin
  if position('Tage vor dem EMHASS-Fix (PR #119)' in d) > 0 then
    raise notice 'SQL 70 ist schon eingespielt';
    return;
  end if;
  if (length(d) - length(replace(d, alt, ''))) / length(alt) <> 1 then
    raise exception 'Textstelle nicht genau einmal gefunden';
  end if;
  execute replace(d, alt, neu);
end $do$;
