SELECT user_id
                    FROM public.profiles
                    WHERE role = 'admin'
                      AND is_active = true
                    ORDER BY user_id
                    FOR UPDATE
