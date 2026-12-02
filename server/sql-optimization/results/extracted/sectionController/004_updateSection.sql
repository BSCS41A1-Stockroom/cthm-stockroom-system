UPDATE
                    public.academic_sections

                SET
                    department_id = $2,
                    name = $3,
                    is_active = $4,
                    updated_at = now()

                WHERE id = $1

                RETURNING *
