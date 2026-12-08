SELECT
                profile.user_id,
                users.email,
                profile.full_name,
                profile.student_id,
                profile.role,
                profile.is_active,
                profile.department_id,
                department.name AS department_name,
                profile.section_id,
                section.name AS section_name,
                profile.qr_status,
                profile.qr_issued_at,
                profile.qr_last_printed_at,
                profile.created_at,
                profile.updated_at
            FROM public.profiles profile

            JOIN auth.users users
                ON users.id = profile.user_id

            LEFT JOIN public.academic_departments department
                ON department.id =
                    profile.department_id

            LEFT JOIN public.academic_sections section
                ON section.id =
                    profile.section_id

            WHERE (
                $1 = ''

                OR profile.full_name
                    ILIKE '%' || $1 || '%'

                OR users.email
                    ILIKE '%' || $1 || '%'

                OR profile.student_id
                    ILIKE '%' || $1 || '%'

                OR section.name
                    ILIKE '%' || $1 || '%'
            )

            ORDER BY
                profile.full_name,
                profile.user_id

            LIMIT 200
