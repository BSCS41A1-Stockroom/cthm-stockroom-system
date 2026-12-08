UPDATE public.profiles

                SET
                    qr_status = 'revoked',
                    qr_version =
                        qr_version + 1,
                    qr_revoked_at = now(),
                    qr_revocation_reason =
                        'Account role changed from Student',
                    updated_at = now()

                WHERE user_id = $1
