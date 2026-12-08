UPDATE public.profiles

                SET
                    full_name = $2,
                    role = $3,
                    student_id = $4,
                    is_active = $5,
                    department_id = $6,
                    section_id = $7,
                    updated_at = now()

                WHERE user_id = $1

                RETURNING *
