INSERT INTO
                    public.academic_sections
                    (
                        department_id,
                        name,
                        is_active
                    )
                VALUES
                    ($1, $2, $3)
                RETURNING *
