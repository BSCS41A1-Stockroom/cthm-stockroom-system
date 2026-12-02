INSERT INTO inventory_unavailability
          (
            inventory_id,
            start_date,
            end_date,
            reason,
            created_by
          )
          VALUES
          (
            $1,
            $2::date,
            $3::date,
            $4,
            $5
          )
          RETURNING *
