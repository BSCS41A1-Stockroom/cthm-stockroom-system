SELECT
                section.id,
                section.department_id,
                department.code AS department_code,
                department.name AS department_name,
                section.name,
                section.is_active,
                section.created_at,
                section.updated_at

            FROM public.academic_sections section

            JOIN public.academic_departments department
                ON department.id =
                    section.department_id

            ORDER BY
                department.name,
                section.name
