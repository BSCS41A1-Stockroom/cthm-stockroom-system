SELECT
        id,
        inventory_id,
        start_date,
        end_date,
        reason,
        created_at,
        updated_at
      FROM inventory_unavailability
      WHERE inventory_id = $1
      ORDER BY start_date, end_date, id
