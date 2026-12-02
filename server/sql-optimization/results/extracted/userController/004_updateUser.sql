SELECT *
                FROM public.profiles
                WHERE user_id = $1
                FOR UPDATE
