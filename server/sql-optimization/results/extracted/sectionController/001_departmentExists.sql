SELECT 1
        FROM public.academic_departments
        WHERE id = $1
          AND is_active = true
