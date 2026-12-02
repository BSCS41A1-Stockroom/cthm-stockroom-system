SELECT id, room_type, capacity, features
       FROM laboratory_rooms
      WHERE id = $1 AND is_active = true
