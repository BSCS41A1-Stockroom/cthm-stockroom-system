UPDATE public.borrow_requests
            SET overdue_detected_at = COALESCE(overdue_detected_at, now()),
                last_overdue_notified_on = (now() AT TIME ZONE 'Asia/Manila')::date,
                overdue_resolved_at = null,
                updated_at = now()
          WHERE id = $1
