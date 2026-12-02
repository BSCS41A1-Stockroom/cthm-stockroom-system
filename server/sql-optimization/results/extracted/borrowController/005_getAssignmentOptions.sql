SELECT id,department_id,name,room_type FROM public.laboratory_rooms
        WHERE is_active=true AND ($1::boolean=false OR department_id=$2) ORDER BY department_id,name,id
