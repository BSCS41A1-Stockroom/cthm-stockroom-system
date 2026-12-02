SELECT profile.user_id,profile.department_id,profile.full_name,
          array_agg(distinct assignment.section_id order by assignment.section_id) AS section_ids,
          jsonb_agg(jsonb_build_object(
            'sectionId',assignment.section_id,
            'academicYear',assignment.academic_year,
            'term',assignment.term
          ) ORDER BY assignment.section_id,assignment.academic_year,assignment.term) AS assignments
        FROM public.profiles profile
        JOIN public.professor_section_assignments assignment
          ON assignment.professor_user_id=profile.user_id AND assignment.is_active=true
        WHERE profile.role='professor' AND profile.is_active=true AND profile.department_id IS NOT NULL
        GROUP BY profile.user_id,profile.department_id,profile.full_name
        ORDER BY profile.full_name,profile.user_id
