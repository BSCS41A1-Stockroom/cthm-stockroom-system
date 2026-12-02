SELECT closure.id, closure.title, closure.start_date, closure.end_date, closure.start_time, closure.end_time,
              closure.department_id, closure.source_kind, closure.source_url, closure.source_key,
              closure.is_active, department.name AS department_name
         FROM public.calendar_closures closure
         LEFT JOIN public.academic_departments department ON department.id=closure.department_id
        WHERE closure.is_active=true
          AND ($1::boolean=false OR closure.department_id IS NULL OR closure.department_id=$2::bigint)
        ORDER BY closure.start_date, closure.id
