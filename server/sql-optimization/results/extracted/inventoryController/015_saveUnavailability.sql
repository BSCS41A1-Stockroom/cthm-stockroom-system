UPDATE inventory_unavailability
          SET
            start_date = $2::date,
            end_date = $3::date,
            reason = $4,
            updated_at = now()
          WHERE id = $5
            AND inventory_id = $1
          RETURNING *
