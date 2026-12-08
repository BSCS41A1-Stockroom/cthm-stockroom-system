SELECT COUNT(*)::int AS count
                FROM public.profiles
                WHERE section_id = $1
