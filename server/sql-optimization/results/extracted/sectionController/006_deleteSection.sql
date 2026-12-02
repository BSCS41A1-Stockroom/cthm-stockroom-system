DELETE FROM
                    public.academic_sections

                WHERE id = $1

                RETURNING id
