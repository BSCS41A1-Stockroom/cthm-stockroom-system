UPDATE calendar_events
            SET title=$1, event_date=$2::date, start_time=$3::time,
                end_time=$4::time, event_type=$5, description=$6,
                room_id=$7, updated_at=now()
          WHERE id=$8 RETURNING *
