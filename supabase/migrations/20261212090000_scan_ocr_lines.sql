-- Text read on the phone by Apple's text recognition, stored with the shelf photo
-- (packages/shared/src/scan-ocr.ts). The app sends the photo whole (no tiles) with these lines;
-- scan-shelf gives both to the vision model. Null: no text recognition (older app, Android).

-- An array (at most 400) of {text, confidence, box}: text 1..200 characters, confidence 0..1,
-- box [x, y, width, height] in fractions of the photo. Missing keys fail the check.
create function private.is_valid_ocr_lines(p_lines jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_lines) = 'array'
    and jsonb_array_length(p_lines) <= 400
    and not exists (
      select 1
      from jsonb_array_elements(p_lines) l
      where coalesce(jsonb_typeof(l), '') <> 'object'
        or coalesce(jsonb_typeof(l -> 'text'), '') <> 'string'
        or coalesce(char_length(l ->> 'text'), 0) not between 1 and 200
        or coalesce(jsonb_typeof(l -> 'confidence'), '') <> 'number'
        or (l ->> 'confidence')::numeric not between 0 and 1
        or coalesce(jsonb_typeof(l -> 'box'), '') <> 'array'
        or jsonb_array_length(l -> 'box') <> 4
        or exists (
          select 1 from jsonb_array_elements(l -> 'box') v
          where jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 0 and 1
        )
        or (l -> 'box' ->> 0)::numeric + (l -> 'box' ->> 2)::numeric > 1.0001
        or (l -> 'box' ->> 1)::numeric + (l -> 'box' ->> 3)::numeric > 1.0001
    )
$$;

alter table public.scan_photos
  add column ocr_lines jsonb,
  add constraint scan_photos_ocr_lines_valid
    check (ocr_lines is null or private.is_valid_ocr_lines(ocr_lines));

grant insert (ocr_lines) on public.scan_photos to authenticated;
grant update (ocr_lines) on public.scan_photos to authenticated;
