UPDATE borrow_requests SET status = CASE WHEN $2 THEN 'Returned' ELSE status END,
          actual_returned_at = CASE WHEN $2 THEN now() ELSE actual_returned_at END,
          overdue_resolved_at = CASE WHEN $2 AND overdue_detected_at IS NOT NULL THEN now() ELSE overdue_resolved_at END,
          updated_at = now()
        WHERE id = $1 RETURNING *
