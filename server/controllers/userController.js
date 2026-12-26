
"use strict";

const { createClient } = require("@supabase/supabase-js");
const pool = require("../config/db");
const { writeAuditLog } = require("../utils/auditLog");
const { studentIdError } = require("../utils/studentId");

const ROLES = new Set([
    "student",
    "professor",
    "staff",
    "department_head",
    "lab_custodian",
    "admin",
]);
const DEPARTMENT_ROLES = ["student", "professor", "staff", "department_head", "lab_custodian"];

let adminClient;

function cleanEnvironmentValue(value) {
    let cleaned = String(value ?? "").trim();

    if (
        (cleaned.startsWith('"') &&
            cleaned.endsWith('"')) ||
        (cleaned.startsWith("'") &&
            cleaned.endsWith("'"))
    ) {
        cleaned = cleaned.slice(1, -1).trim();
    }

    return cleaned.replace(/\s+/g, "");
}

function serviceRoleKey(value) {
    if (
        /^\s*["']?Bearer\s/i.test(
            String(value ?? "")
        )
    ) {
        return null;
    }

    const key = cleanEnvironmentValue(value);

    if (!key) {
        return null;
    }

    if (
        /^sb_secret_[A-Za-z0-9_-]+$/.test(key)
    ) {
        return key;
    }

    if (
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
            key
        )
    ) {
        return null;
    }

    try {
        const payload = JSON.parse(
            Buffer.from(
                key.split(".")[1],
                "base64url"
            ).toString("utf8")
        );

        return payload.role === "service_role"
            ? key
            : null;
    } catch {
        return null;
    }
}

function invitationRedirectUrl(
    clientUrl = process.env.CLIENT_URL
) {
    const origin = String(clientUrl ?? "")
        .split(",")[0]
        .trim();

    if (!origin) {
        throw new Error(
            "CLIENT_URL is required for account invitations."
        );
    }

    const url = new URL(origin);

    if (
        url.protocol !== "https:" &&
        url.hostname !== "localhost"
    ) {
        throw new Error(
            "CLIENT_URL must use HTTPS for account invitations."
        );
    }

    return new URL(
        "/set-password",
        url
    ).toString();
}

function getAdminClient() {
    if (adminClient) {
        return adminClient;
    }

    const url = cleanEnvironmentValue(
        process.env.SUPABASE_URL
    );

    const key = serviceRoleKey(
        process.env.SUPABASE_SECRET_KEY ||
            process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (!url || !key) {
        const error = new Error(
            "User invitations are not configured on the server."
        );

        error.code =
            "USER_ADMIN_NOT_CONFIGURED";

        throw error;
    }

    let parsedUrl;

    try {
        parsedUrl = new URL(url);
    } catch {
        parsedUrl = null;
    }

    if (
        !parsedUrl ||
        parsedUrl.protocol !== "https:" ||
        !parsedUrl.hostname.endsWith(
            ".supabase.co"
        )
    ) {
        const error = new Error(
            "SUPABASE_URL is invalid on the server."
        );

        error.code =
            "USER_ADMIN_NOT_CONFIGURED";

        throw error;
    }

    adminClient = createClient(
        parsedUrl
            .toString()
            .replace(/\/$/, ""),
        key,
        {
            auth: {
                autoRefreshToken: false,
                persistSession: false,
            },
        }
    );

    return adminClient;
}

function normalizeUser(body = {}) {
    return {
        email: String(
            body.email ?? ""
        )
            .trim()
            .toLowerCase(),

        fullName: String(
            body.fullName ??
                body.full_name ??
                ""
        ).trim(),

        role: String(
            body.role ?? "student"
        ).toLowerCase(),

        studentId: String(
            body.studentId ??
                body.student_id ??
                ""
        ).trim(),

        departmentId:
            body.departmentId ??
            body.department_id ??
            null,

        sectionId:
            body.sectionId ??
            body.section_id ??
            null,

        sectionIds: Array.from(new Set(
            (Array.isArray(body.sectionIds ?? body.section_ids)
                ? body.sectionIds ?? body.section_ids
                : [])
                .map((value) => String(value))
                .filter((value) => /^[1-9]\d*$/.test(value))
        )),

        academicYear: String(
            body.academicYear ?? body.academic_year ?? ""
        ).trim(),

        term: String(body.term ?? "").trim(),

        isActive:
            body.isActive ??
            body.is_active ??
            true,
    };
}

function userErrors(
    user,
    requireEmail = false
) {
    const errors = [];

    if (
        requireEmail &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
            user.email
        )
    ) {
        errors.push(
            "A valid email is required."
        );
    }

    if (
        !user.fullName ||
        user.fullName.length > 150
    ) {
        errors.push(
            "Full name is required and cannot exceed 150 characters."
        );
    }

    // New accounts need a real ID. Edits are checked against the saved ID in updateUser.
    if (
        requireEmail &&
        user.role === "student" &&
        user.studentId &&
        studentIdError(user.studentId)
    ) {
        errors.push(studentIdError(user.studentId));
    }

    if (!ROLES.has(user.role)) {
        errors.push(
            "Role must be student, professor, staff, department head, or admin."
        );
    }

    if (
        user.role === "student" &&
        (!user.studentId ||
            user.studentId.length > 100)
    ) {
        errors.push(
            "A student ID is required for Student accounts."
        );
    }

    if (
        DEPARTMENT_ROLES.includes(
            user.role
        ) &&
        !/^[1-9]\d*$/.test(
            String(user.departmentId ?? "")
        )
    ) {
        errors.push(
            "An active department is required for every account except Admin."
        );
    }

    if (
        user.role === "student" &&
        !/^[1-9]\d*$/.test(
            String(user.sectionId ?? "")
        )
    ) {
        errors.push(
            "An active section is required for Student and Professor accounts."
        );
    }

    if (
        user.role === "professor" &&
        user.sectionIds.length === 0
    ) {
        errors.push(
            "Select at least one handled section for a Professor account."
        );
    }

    if (user.role === "professor") {
        const academicYear = /^(\d{4})-(\d{4})$/.exec(user.academicYear);
        if (!academicYear || Number(academicYear[2]) !== Number(academicYear[1]) + 1) {
            errors.push(
                "Academic year must use consecutive years in YYYY-YYYY format."
            );
        }
    }

    if (
        user.role === "professor" &&
        !["First Semester", "Second Semester", "Summer Term"].includes(user.term)
    ) {
        errors.push(
            "Select a valid academic term."
        );
    }

    if (
        typeof user.isActive !== "boolean"
    ) {
        errors.push(
            "Account status is invalid."
        );
    }

    return errors;
}

async function professorDepartmentExists(
    user,
    database = pool
) {
    if (
        !DEPARTMENT_ROLES.includes(
            user.role
        )
    ) {
        return true;
    }

    const result = await database.query(
        `
        SELECT 1
        FROM public.academic_departments
        WHERE id = $1
          AND is_active = true
        `,
        [user.departmentId]
    );

    return result.rowCount > 0;
}

async function professorSectionExists(
    user,
    database = pool
) {
    if (!["student", "professor"].includes(user.role)) {
        return true;
    }

    const requestedSections =
        user.role === "professor"
            ? user.sectionIds
            : [user.sectionId];

    const result = await database.query(
        `
        SELECT id
        FROM public.academic_sections
        WHERE id = ANY($1::bigint[])
          AND department_id = $2
          AND is_active = true
        `,
        [
            requestedSections,
            user.departmentId,
        ]
    );

    return result.rowCount === requestedSections.length;
}

async function syncProfessorSections(
    database,
    professorId,
    user
) {
    await database.query(
        `
        UPDATE public.professor_section_assignments
        SET is_active = false,
            updated_at = now()
        WHERE professor_user_id = $1
          AND is_active = true
        `,
        [professorId]
    );

    if (user.role !== "professor" || !user.isActive) {
        return;
    }

    await database.query(
        `
        INSERT INTO public.professor_section_assignments
          (professor_user_id, section_id, academic_year, term, is_active, updated_at)
        SELECT $1, unnest($2::bigint[]), $3, $4, true, now()
        ON CONFLICT (professor_user_id, section_id, academic_year, term)
        DO UPDATE SET is_active = true,
                      updated_at = now()
        `,
        [
            professorId,
            user.sectionIds,
            user.academicYear,
            user.term,
        ]
    );
}

async function listUsers(req, res, next) {
    const search = String(
        req.query.search ?? ""
    )
        .trim()
        .slice(0, 100);

    try {
        const result = await pool.query(
            `
            SELECT
                profile.user_id,
                users.email,
                profile.full_name,
                profile.student_id,
                profile.role,
                profile.is_active,
                profile.department_id,
                department.name AS department_name,
                profile.section_id,
                section.name AS section_name,
                ARRAY(
                    SELECT assignment.section_id::text
                    FROM public.professor_section_assignments assignment
                    WHERE assignment.professor_user_id = profile.user_id
                      AND assignment.is_active = true
                    ORDER BY assignment.section_id
                ) AS section_ids,
                ARRAY(
                    SELECT assigned_section.name
                    FROM public.professor_section_assignments assignment
                    JOIN public.academic_sections assigned_section
                      ON assigned_section.id = assignment.section_id
                    WHERE assignment.professor_user_id = profile.user_id
                      AND assignment.is_active = true
                    ORDER BY assigned_section.name
                ) AS section_names,
                (
                    SELECT assignment.academic_year
                    FROM public.professor_section_assignments assignment
                    WHERE assignment.professor_user_id = profile.user_id
                      AND assignment.is_active = true
                    ORDER BY assignment.updated_at DESC, assignment.id DESC
                    LIMIT 1
                ) AS academic_year,
                (
                    SELECT assignment.term
                    FROM public.professor_section_assignments assignment
                    WHERE assignment.professor_user_id = profile.user_id
                      AND assignment.is_active = true
                    ORDER BY assignment.updated_at DESC, assignment.id DESC
                    LIMIT 1
                ) AS term,
                profile.qr_status,
                profile.qr_issued_at,
                profile.qr_last_printed_at,
                profile.created_at,
                profile.updated_at
            FROM public.profiles profile

            JOIN auth.users users
                ON users.id = profile.user_id

            LEFT JOIN public.academic_departments department
                ON department.id =
                    profile.department_id

            LEFT JOIN public.academic_sections section
                ON section.id =
                    profile.section_id

            WHERE (
                $1 = ''

                OR profile.full_name
                    ILIKE '%' || $1 || '%'

                OR users.email
                    ILIKE '%' || $1 || '%'

                OR profile.student_id
                    ILIKE '%' || $1 || '%'

                OR section.name
                    ILIKE '%' || $1 || '%'
            )

            ORDER BY
                profile.full_name,
                profile.user_id

            LIMIT 200
            `,
            [search]
        );

        return res.json({
            users: result.rows,
        });
    } catch (error) {
        return next(error);
    }
}

async function inviteUser(req, res, next) {
    const user = normalizeUser(
        req.body
    );

    const errors = userErrors(
        user,
        true
    );

    if (errors.length) {
        return res.status(422).json({
            error: "INVALID_USER",
            reasons: errors,
        });
    }

    let invitedId;

    try {
        if (
            !(await professorDepartmentExists(
                user
            ))
        ) {
            return res.status(422).json({
                error: "INVALID_DEPARTMENT",
                message:
                    "Select an active department for this account.",
            });
        }

        if (
            !(await professorSectionExists(
                user
            ))
        ) {
            return res.status(422).json({
                error: "INVALID_SECTION",
                message:
                    "Select an active section belonging to the selected department.",
            });
        }

        const {
            data,
            error,
        } =
            await getAdminClient()
                .auth.admin.inviteUserByEmail(
                    user.email,
                    {
                        data: {
                            full_name:
                                user.fullName,

                            student_id:
                                user.studentId ||
                                undefined,
                        },

                        redirectTo:
                            invitationRedirectUrl(),
                    }
                );

        if (error) {
            return res.status(409).json({
                error:
                    "INVITATION_FAILED",
                message: error.message,
            });
        }

        invitedId = data.user.id;

        const result = await pool.query(
            `
            UPDATE public.profiles

            SET
                full_name = $2,
                role = $3,
                student_id = $4,
                is_active = $5,
                department_id = $6,
                section_id = $7,
                updated_at = now()

            WHERE user_id = $1

            RETURNING *
            `,
            [
                invitedId,
                user.fullName,
                user.role,

                user.role === "student"
                    ? user.studentId
                    : null,

                user.isActive,

                DEPARTMENT_ROLES.includes(
                    user.role
                )
                    ? user.departmentId
                    : null,

                user.role === "student"
                    ? user.sectionId
                    : null,
            ]
        );

        if (!result.rowCount) {
            throw new Error(
                "The invited user profile was not created."
            );
        }

        await syncProfessorSections(
            pool,
            invitedId,
            user
        );

        await writeAuditLog(
            pool,
            req.user,
            {
                action: "user_invited",
                entityType:
                    "user_profile",
                entityId: invitedId,

                newValues: {
                    email: user.email,
                    ...result.rows[0],
                },
            }
        );

        return res.status(201).json({
            user: {
                email: user.email,
                ...result.rows[0],
            },
        });
    } catch (error) {
        if (invitedId) {
            await getAdminClient()
                .auth.admin
                .deleteUser(invitedId)
                .catch(() => {});
        }

        if (
            error.code ===
                "USER_ADMIN_NOT_CONFIGURED" ||
            /invalid header value/i.test(
                String(error.message)
            )
        ) {
            return res.status(503).json({
                error:
                    "USER_ADMIN_NOT_CONFIGURED",
                message:
                    "User invitations are unavailable because the server's Supabase Admin credentials are invalid. Ask an administrator to update SUPABASE_SECRET_KEY.",
            });
        }

        if (
            error.message ===
                "CLIENT_URL is required for account invitations." ||
            error.message ===
                "CLIENT_URL must use HTTPS for account invitations."
        ) {
            return res.status(503).json({
                error:
                    "INVITATION_REDIRECT_NOT_CONFIGURED",
                message: error.message,
            });
        }

        if (
            error.code === "23505"
        ) {
            return res.status(409).json({
                error:
                    "STUDENT_ID_IN_USE",
                message:
                    "That student ID is already assigned to another account.",
            });
        }

        return next(error);
    }
}

async function updateUser(
    req,
    res,
    next
) {
    if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            req.params.id
        )
    ) {
        return res.status(400).json({
            error: "INVALID_USER_ID",
            message:
                "User ID is invalid.",
        });
    }

    const user = normalizeUser(
        req.body
    );

    const errors = userErrors(user);

    if (errors.length) {
        return res.status(422).json({
            error: "INVALID_USER",
            reasons: errors,
        });
    }

    if (
        req.params.id === req.user.id &&
        (user.role !== "admin" ||
            !user.isActive)
    ) {
        return res.status(409).json({
            error: "SELF_LOCKOUT",
            message:
                "You cannot demote or deactivate your own account.",
        });
    }

    const client =
        await pool.connect();

    try {
        if (
            !(await professorDepartmentExists(
                user,
                client
            ))
        ) {
            return res.status(422).json({
                error:
                    "INVALID_DEPARTMENT",
                message:
                    "Select an active department for this account.",
            });
        }

        if (
            !(await professorSectionExists(
                user,
                client
            ))
        ) {
            return res.status(422).json({
                error:
                    "INVALID_SECTION",
                message:
                    "Select an active section belonging to the selected department.",
            });
        }

        await client.query("BEGIN");

        await client.query(
            `
            SELECT pg_advisory_xact_lock(
                hashtextextended(
                    'user-management',
                    0
                )
            )
            `
        );

        const currentResult =
            await client.query(
                `
                SELECT *
                FROM public.profiles
                WHERE user_id = $1
                FOR UPDATE
                `,
                [req.params.id]
            );

        if (!currentResult.rowCount) {
            await client.query(
                "ROLLBACK"
            );

            return res.status(404).json({
                error:
                    "USER_NOT_FOUND",
                message:
                    "User profile was not found.",
            });
        }

        const current =
            currentResult.rows[0];

        // An ID left as it was stays editable, so an account that still holds its email as an ID
        // can be deactivated without knowing the real one.
        const invalidStudentId =
            user.role === "student" &&
            user.studentId !== current.student_id &&
            studentIdError(user.studentId);

        if (invalidStudentId) {
            await client.query("ROLLBACK");

            return res.status(422).json({
                error: "INVALID_USER",
                reasons: [invalidStudentId],
            });
        }

        if (
            current.role === "admin" &&
            current.is_active &&
            (user.role !== "admin" ||
                !user.isActive)
        ) {
            const activeAdmins =
                await client.query(
                    `
                    SELECT user_id
                    FROM public.profiles
                    WHERE role = 'admin'
                      AND is_active = true
                    ORDER BY user_id
                    FOR UPDATE
                    `
                );

            if (
                activeAdmins.rowCount <= 1
            ) {
                await client.query(
                    "ROLLBACK"
                );

                return res.status(409).json({
                    error: "LAST_ADMIN",
                    message:
                        "The last active Admin cannot be demoted or deactivated.",
                });
            }
        }

        // Do not strand requests: a professor's waiting requests need that professor (teaching the
        // section) to authorize them, and a department's professor-authorized requests need one of
        // its custodians to verify them. Cancel or finish that work first.
        const stillProfessor = user.role === "professor" && user.isActive;
        if (current.role === "professor" && current.is_active) {
            const waiting = await client.query(
                `SELECT id FROM public.borrow_requests
                  WHERE assigned_professor_user_id = $1 AND status = 'Pending'
                    AND ($2::boolean = false OR (section_id IS NOT NULL AND NOT (section_id = ANY($3::bigint[]))))
                  ORDER BY id`,
                [req.params.id, stillProfessor, user.sectionIds]
            );
            if (waiting.rowCount) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    error: "PROFESSOR_HAS_PENDING_REQUESTS",
                    message: `This professor still has ${waiting.rowCount} request(s) waiting for their authorization (${waiting.rows.map((row) => `BR-${String(row.id).padStart(3, "0")}`).join(", ")}). Cancel those requests or wait until they are reviewed before deactivating the account, changing its role, or removing the section.`,
                });
            }
            const roomRequests = stillProfessor ? { rowCount: 0 } : await client.query(
                `SELECT 1 FROM public.room_reservations
                  WHERE professor_user_id = $1 AND status = 'awaiting_professor'
                    AND (reservation_date + start_time) AT TIME ZONE 'Asia/Manila' > now()`,
                [req.params.id]
            );
            if (roomRequests.rowCount) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    error: "PROFESSOR_HAS_ROOM_REQUESTS",
                    message: `This professor still has ${roomRequests.rowCount} room request(s) to review. Wait until they are reviewed or cancelled before deactivating the account or changing its role.`,
                });
            }
        }
        if (
            current.role === "staff" && current.is_active && current.department_id
            && (user.role !== "staff" || !user.isActive || String(user.departmentId) !== String(current.department_id))
        ) {
            const otherStaff = await client.query(
                `SELECT 1 FROM public.profiles
                  WHERE role = 'staff' AND is_active = true AND department_id = $1 AND user_id <> $2
                  LIMIT 1`,
                [current.department_id, req.params.id]
            );
            if (!otherStaff.rowCount) {
                const unverified = await client.query(
                    `SELECT count(*)::int AS waiting FROM public.borrow_requests request
                      WHERE request.department_id = $1 AND request.status = 'Validated'
                        AND NOT EXISTS (SELECT 1 FROM public.borrow_request_custodian_authorizations custodian
                                         WHERE custodian.request_id = request.id AND custodian.verified_at IS NOT NULL)`,
                    [current.department_id]
                );
                if (unverified.rows[0].waiting) {
                    await client.query("ROLLBACK");
                    return res.status(409).json({
                        error: "LAST_CUSTODIAN",
                        message: `This is the department's only active custodian and ${unverified.rows[0].waiting} request(s) are waiting for custodian verification. Add another custodian to the department, or cancel those requests, first.`,
                    });
                }
            }
        }

        const result =
            await client.query(
                `
                UPDATE public.profiles

                SET
                    full_name = $2,
                    role = $3,
                    student_id = $4,
                    is_active = $5,
                    department_id = $6,
                    section_id = $7,
                    updated_at = now()

                WHERE user_id = $1

                RETURNING *
                `,
                [
                    req.params.id,
                    user.fullName,

                    user.role,

                    user.role ===
                    "student"
                        ? user.studentId
                        : null,

                    user.isActive,

                    DEPARTMENT_ROLES.includes(
                        user.role
                    )
                        ? user.departmentId
                        : null,

                    user.role === "student"
                        ? user.sectionId
                        : null,
                ]
            );

        await syncProfessorSections(
            client,
            req.params.id,
            user
        );

        if (
            current.role === "student" &&
            user.role !== "student"
        ) {
            await client.query(
                `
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
                `,
                [req.params.id]
            );
        } else if (
            current.role !== "student" &&
            user.role === "student"
        ) {
            await client.query(
                `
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
                `,
                [req.params.id]
            );
        }

        await writeAuditLog(
            client,
            req.user,
            {
                action:
                    "user_profile_updated",

                entityType:
                    "user_profile",

                entityId:
                    req.params.id,

                oldValues: current,

                newValues:
                    result.rows[0],
            }
        );

        await client.query(
            "COMMIT"
        );

        return res.json({
            user: result.rows[0],
        });
    } catch (error) {
        await client.query(
            "ROLLBACK"
        );

        if (
            error.code === "23505"
        ) {
            return res.status(409).json({
                error:
                    "STUDENT_ID_IN_USE",
                message:
                    "That student ID is already assigned to another account.",
            });
        }

        return next(error);
    } finally {
        client.release();
    }
}

module.exports = {
    cleanEnvironmentValue,
    inviteUser,
    invitationRedirectUrl,
    listUsers,
    normalizeUser,
    serviceRoleKey,
    syncProfessorSections,
    updateUser,
    userErrors,
};
