UPDATE public.calendar_closures SET is_active=false,updated_at=now() WHERE id=$1 RETURNING *
