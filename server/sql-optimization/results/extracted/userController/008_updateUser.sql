UPDATE public.profiles

                SET
                    qr_status =
                        'not_issued',

                    qr_public_id =
                        gen_random_uuid(),

                    qr_version =
                        qr_version + 1,

                    qr_issued_at = null,
                    qr_issued_by = null,
                    qr_revoked_at = null,
                    qr_revocation_reason = null,
                    updated_at = now()

                WHERE user_id = $1
