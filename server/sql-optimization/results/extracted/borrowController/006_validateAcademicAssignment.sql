SELECT department.id
    FROM public.academic_departments AS department
    JOIN public.academic_sections AS section ON section.department_id=department.id AND section.id=$2 AND section.is_active=true
    JOIN public.profiles AS professor ON professor.department_id=department.id AND professor.user_id=$3::uuid
      AND professor.role='professor' AND professor.is_active=true
    JOIN public.professor_section_assignments AS assignment ON assignment.professor_user_id=professor.user_id
      AND assignment.section_id=section.id AND assignment.is_active=true
    WHERE department.id=$1 AND department.is_active=true
    FOR KEY SHARE OF department,section,professor
