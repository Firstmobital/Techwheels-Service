-- DBL-0274: public website (service.techwheels.in) - service bookings and enquiries.
-- New objects only. No existing table, function or policy is changed.
-- Rollback: supabase/sql_checks/rollback/20261231190000_website_booking_enquiries_rollback_DBL_0274.sql

create table if not exists public.website_enquiries (
  id           bigserial primary key,
  ref          text generated always as ('WEB-' || lpad(id::text, 5, '0')) stored,
  kind         text not null check (kind in ('status','parts','accident','estimate','warranty','insurance','complaint')),
  name         text,
  phone        text not null check (phone ~ '^[6-9][0-9]{9}$'),
  reg_number   text,
  message      text,
  details      jsonb not null default '{}'::jsonb,
  upload_token uuid not null default gen_random_uuid(),
  status       text not null default 'New' check (status in ('New','In progress','Closed')),
  staff_note   text,
  handled_by   text,
  handled_at   timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists website_enquiries_created_idx on public.website_enquiries (created_at desc);
create unique index if not exists website_enquiries_token_idx on public.website_enquiries (upload_token);

-- Rate limiting only. No client access.
create table if not exists public.website_submissions (
  id         bigserial primary key,
  ip_hash    text,
  phone      text not null,
  created_at timestamptz not null default now()
);
create index if not exists website_submissions_created_idx on public.website_submissions (created_at);

alter table public.website_enquiries   enable row level security;
alter table public.website_submissions enable row level security;
revoke all on public.website_enquiries, public.website_submissions from anon, authenticated;
revoke all on sequence public.website_enquiries_id_seq, public.website_submissions_id_seq from anon, authenticated;
grant select on public.website_enquiries to authenticated;
grant update (status, staff_note) on public.website_enquiries to authenticated;

create policy website_enquiries_select on public.website_enquiries
  for select to authenticated using ((select public.user_can_view_service_bookings()));
create policy website_enquiries_update on public.website_enquiries
  for update to authenticated
  using ((select public.user_can_modify_service_bookings()))
  with check ((select public.user_can_modify_service_bookings()));

create or replace function public.website_enquiries_stamp()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.handled_by := coalesce(auth.jwt() ->> 'email', new.handled_by);
  new.handled_at := now();
  return new;
end $$;
revoke all on function public.website_enquiries_stamp() from public, anon, authenticated;
create trigger trg_website_enquiries_stamp before update on public.website_enquiries
  for each row execute function public.website_enquiries_stamp();

-- Internal: checks the phone number and the submission limits, then records the attempt.
create or replace function public.website_guard(p_phone text)
returns text language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare
  v_phone text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  v_ip    text := coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'cf-connecting-ip', '');
  v_hash  text;
begin
  if v_phone !~ '^[6-9][0-9]{9}$' then
    raise exception 'Please enter a 10-digit mobile number.' using errcode = 'P0001';
  end if;
  v_hash := case when v_ip <> '' then encode(extensions.digest('tw-site:' || v_ip, 'sha256'), 'hex') end;
  perform pg_advisory_xact_lock(hashtext('website_guard'));
  delete from public.website_submissions where created_at < now() - interval '2 days';
  if (select count(*) from public.website_submissions
       where phone = v_phone and created_at > now() - interval '1 hour') >= 5
     or (v_hash is not null and (select count(*) from public.website_submissions
       where ip_hash = v_hash and created_at > now() - interval '1 hour') >= 15)
     or (select count(*) from public.website_submissions
       where created_at > now() - interval '1 hour') >= 300 then
    raise exception 'Too many requests just now. Please call us or try again later.' using errcode = 'P0001';
  end if;
  insert into public.website_submissions (ip_hash, phone) values (v_hash, v_phone);
  return v_phone;
end $$;
revoke all on function public.website_guard(text) from public, anon, authenticated;

create or replace function public.website_submit_booking(p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_phone  text;
  v_reg    text := upper(regexp_replace(coalesce(p ->> 'reg_number', ''), '[^A-Za-z0-9]', '', 'g'));
  v_name   text := left(btrim(regexp_replace(coalesce(p ->> 'name', ''), '\s+', ' ', 'g')), 80);
  v_model  text := nullif(left(btrim(coalesce(p ->> 'model', '')), 40), '');
  v_type   text := p ->> 'service_type';
  v_branch text := p ->> 'branch';
  v_slot   text := p ->> 'slot';
  v_pickup boolean := coalesce((p ->> 'pickup')::boolean, false);
  v_addr   text := nullif(left(btrim(coalesce(p ->> 'pickup_address', '')), 300), '');
  v_note   text := nullif(left(btrim(coalesce(p ->> 'note', '')), 1000), '');
  v_today  date := (now() at time zone 'Asia/Kolkata')::date;
  v_date   date;
  v_number text;
begin
  if coalesce(p ->> 'website', '') <> '' then
    raise exception 'Could not send this request.' using errcode = 'P0001';
  end if;
  if v_reg !~ '^[A-Z0-9]{5,12}$' then
    raise exception 'Please check the car number.' using errcode = 'P0001';
  end if;
  if length(v_name) < 2 then
    raise exception 'Please enter your name.' using errcode = 'P0001';
  end if;
  if v_type is null or v_type not in ('First Free Service','Second Free Service','Third Free Service',
       'Paid Service','Mini Paid Service','Running Repairs','Accident','Updation','Campaign') then
    raise exception 'Please choose the work needed.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.service_branches b where b.name = v_branch and b.is_active) then
    raise exception 'Please choose a branch.' using errcode = 'P0001';
  end if;
  if v_slot is null or v_slot not in ('9:00 – 10:00','10:00 – 11:00','11:00 – 12:00','12:00 – 13:00',
       '14:00 – 15:00','15:00 – 16:00','16:00 – 17:00') then
    raise exception 'Please choose a time.' using errcode = 'P0001';
  end if;
  begin
    v_date := (p ->> 'date')::date;
  exception when others then v_date := null;
  end;
  if v_date is null or v_date <= v_today or v_date > v_today + 30 or extract(isodow from v_date) = 7 then
    raise exception 'Please choose another day.' using errcode = 'P0001';
  end if;
  if v_pickup and v_addr is null then
    raise exception 'Please enter the pick-up address.' using errcode = 'P0001';
  end if;

  v_phone := public.website_guard(p ->> 'phone');

  -- The same request sent twice returns the first booking.
  select lead_number into v_number from public.service_bookings
   where booking_source = 'Website' and reg_number = v_reg and customer_phone = v_phone
     and appointment_date = v_date and status <> 'Cancelled'
   order by id desc limit 1;

  if v_number is null then
    insert into public.service_bookings (
      booking_source, status, booking_date, appointment_date, booking_time, reg_number, model, fuel_type,
      customer_name, customer_phone, service_type, branch, complaint_description,
      pickup_required, drop_required, pickup_address)
    values (
      'Website', 'New', v_today, v_date, v_slot, v_reg, v_model,
      case when v_model is null then null when v_model ~* '\mEV\M' then 'EV' else 'PV' end,
      v_name, v_phone, v_type, v_branch, v_note, v_pickup, false, case when v_pickup then v_addr end)
    returning lead_number into v_number;
  end if;
  return jsonb_build_object('ref', v_number);
end $$;

create or replace function public.website_submit_enquiry(p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_phone text;
  v_kind  text := p ->> 'kind';
  v_reg   text := nullif(left(upper(regexp_replace(coalesce(p ->> 'reg_number', ''), '[^A-Za-z0-9]', '', 'g')), 12), '');
  v_det   jsonb;
  v_row   public.website_enquiries;
begin
  if coalesce(p ->> 'website', '') <> '' then
    raise exception 'Could not send this request.' using errcode = 'P0001';
  end if;
  if v_kind is null or v_kind not in ('status','parts','accident','estimate','warranty','insurance','complaint') then
    raise exception 'Could not send this request.' using errcode = 'P0001';
  end if;
  if v_kind in ('status','accident','warranty','insurance') and v_reg is null then
    raise exception 'Please enter the car number.' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_object_agg(k, left(v, 120)), '{}'::jsonb) into v_det
    from (select key k, btrim(value) v from jsonb_each_text(
            case when jsonb_typeof(p -> 'details') = 'object' then p -> 'details' else '{}'::jsonb end)
          where key in ('part_number','model','fuel','service','insurer','date','about')) d
   where v <> '';

  v_phone := public.website_guard(p ->> 'phone');

  insert into public.website_enquiries (kind, name, phone, reg_number, message, details)
  values (v_kind, nullif(left(btrim(coalesce(p ->> 'name', '')), 80), ''), v_phone, v_reg,
          nullif(left(btrim(coalesce(p ->> 'message', '')), 2000), ''), v_det)
  returning * into v_row;
  return jsonb_build_object('ref', v_row.ref, 'upload', v_row.upload_token);
end $$;

revoke all on function public.website_submit_booking(jsonb), public.website_submit_enquiry(jsonb) from public;
grant execute on function public.website_submit_booking(jsonb), public.website_submit_enquiry(jsonb) to anon, authenticated;

-- Photos: private bucket. A visitor can only add up to 6 images, within an hour, under the token of their own enquiry.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('website-enquiries', 'website-enquiries', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create or replace function public.website_upload_allowed(p_name text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select p_name ~ '^[0-9a-f-]{36}/[1-6]\.(jpg|png|webp)$'
     and exists (select 1 from public.website_enquiries e
                  where e.upload_token::text = split_part(p_name, '/', 1)
                    and e.created_at > now() - interval '1 hour')
$$;
revoke all on function public.website_upload_allowed(text) from public;
grant execute on function public.website_upload_allowed(text) to anon, authenticated;

create policy website_enquiry_photos_insert on storage.objects
  for insert to anon with check (bucket_id = 'website-enquiries' and public.website_upload_allowed(name));
create policy website_enquiry_photos_select on storage.objects
  for select to authenticated
  using (bucket_id = 'website-enquiries' and (select public.user_can_view_service_bookings()));
