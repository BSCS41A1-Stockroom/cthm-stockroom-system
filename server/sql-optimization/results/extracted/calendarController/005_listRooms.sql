SELECT * FROM laboratory_rooms WHERE is_active = true
        AND ($1::boolean=false OR department_id=$2::bigint) ORDER BY name
