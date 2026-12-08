INSERT INTO public.notifications (recipient_user_id,type,title,message,related_path,entity_type,entity_id,notification_key)
         SELECT profile.user_id,'asset_inspection_due',$1,$2,'/admin/inventory','inventory_asset',$3,
                'inspection:' || $3 || ':' || $4 || ':' || profile.user_id
           FROM public.profiles profile WHERE profile.role='admin' AND profile.is_active=true
         ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING RETURNING id
