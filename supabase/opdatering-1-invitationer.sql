-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 1: invitationer, status og adgangsanmodninger (admin)
--  Kør hele filen i Supabase → SQL Editor → New query → Run.
--  Kan køres igen uden at miste data.
-- ═══════════════════════════════════════════════════════════════════

alter table medlemmer add column if not exists inviteret timestamptz;

-- Admin markerer, at der er sendt en invitation.
create or replace function marker_inviteret(p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  update medlemmer set inviteret = now() where email = lower(trim(p_email));
end $$;

-- Admin ser for hver forælder: hvornår der sidst er sendt en login-mail,
-- og hvornår de sidst har været logget ind.
create or replace function medlem_status()
returns table (email text, navn text, familie_id smallint, admin boolean,
               inviteret timestamptz, mail_sendt timestamptz, sidst_inde timestamptz)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  return query
    select m.email, m.navn, m.familie_id, m.admin, m.inviteret,
           greatest(u.confirmation_sent_at, u.recovery_sent_at),
           u.last_sign_in_at
      from medlemmer m
      left join auth.users u on lower(u.email) = m.email
     order by m.familie_id, m.navn;
end $$;

-- Admin ser, hvem der har prøvet at logge ind uden at være tilføjet.
create or replace function adgangsanmodninger()
returns table (email text, foerste timestamptz, seneste timestamptz)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  return query
    select lower(u.email)::text, u.created_at,
           greatest(u.created_at, u.confirmation_sent_at, u.recovery_sent_at, u.last_sign_in_at)
      from auth.users u
     where u.email is not null
       and not exists (select 1 from medlemmer m where m.email = lower(u.email))
     order by 3 desc;
end $$;

revoke execute on function marker_inviteret, medlem_status, adgangsanmodninger from anon, public;
grant execute on function marker_inviteret, medlem_status, adgangsanmodninger to authenticated;
