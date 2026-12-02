SELECT id
        FROM inventory_unavailability
        WHERE inventory_id = $1
          AND start_date <= $2::date
          AND end_date >= $3::date
          AND (
            $4::bigint IS NULL
            OR id <> $4::bigint
          )
        FOR UPDATE
