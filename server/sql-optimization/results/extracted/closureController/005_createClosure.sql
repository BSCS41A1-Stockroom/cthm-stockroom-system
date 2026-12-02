INSERT INTO public.calendar_closures
        (title,start_date,end_date,start_time,end_time,department_id,source_kind,source_url,confirmed_by)
       VALUES ($1,$2::date,$3::date,$4::time,$5::time,$6::bigint,$7,$8,$9) RETURNING *
