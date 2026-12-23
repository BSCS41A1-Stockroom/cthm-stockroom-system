
"use strict";

const pool = require("../config/db");
const { writeAuditLog } = require("../utils/auditLog");

function normalizeSection(body = {}) {
    return {
        departmentId:
            body.departmentId ??
            body.department_id ??
            null,

        name: String(
            body.name ?? ""
        ).trim(),

        isActive:
            body.isActive ??
            body.is_active ??
            true,
    };
}

function validateSection(section) {
    const errors = [];

    if (
        !/^[1-9]\d*$/.test(
            String(section.departmentId ?? "")
        )
    ) {
        errors.push(
            "An active department is required."
        );
    }

    if (!section.name) {
        errors.push(
            "Section name is required."
        );
    }

    if (section.name.length > 100) {
        errors.push(
            "Section name cannot exceed 100 characters."
        );
    }

    if (
        typeof section.isActive !==
        "boolean"
    ) {
        errors.push(
            "Section status is invalid."
        );
    }

    return errors;
}

async function departmentExists(
    departmentId
) {
    const result = await pool.query(
        `
        SELECT 1
        FROM public.academic_departments
        WHERE id = $1
          AND is_active = true
        `,
        [departmentId]
    );

    return result.rowCount > 0;
}

async function listSections(
    req,
    res,
    next
) {
    try {
        const result = await pool.query(
            `
            SELECT
                section.id,
                section.department_id,
                department.code AS department_code,
                department.name AS department_name,
                section.name,
                section.is_active,
                section.created_at,
                section.updated_at

            FROM public.academic_sections section

            JOIN public.academic_departments department
                ON department.id =
                    section.department_id

            ORDER BY
                department.name,
                section.name
            `
        );

        return res.json({
            sections: result.rows,
        });
    } catch (error) {
        return next(error);
    }
}

async function createSection(
    req,
    res,
    next
) {
    const section =
        normalizeSection(req.body);

    const errors =
        validateSection(section);

    if (errors.length) {
        return res.status(422).json({
            error: "INVALID_SECTION",
            reasons: errors,
        });
    }

    try {
        if (
            !(await departmentExists(
                section.departmentId
            ))
        ) {
            return res.status(422).json({
                error:
                    "INVALID_DEPARTMENT",
                message:
                    "Select an active department.",
            });
        }

        const result =
            await pool.query(
                `
                INSERT INTO
                    public.academic_sections
                    (
                        department_id,
                        name,
                        is_active
                    )
                VALUES
                    ($1, $2, $3)
                RETURNING *
                `,
                [
                    section.departmentId,
                    section.name,
                    section.isActive,
                ]
            );

        return res.status(201).json({
            section:
                result.rows[0],
        });
    } catch (error) {
        if (
            error.code === "23505"
        ) {
            return res.status(409).json({
                error:
                    "SECTION_EXISTS",
                message:
                    "That section already exists under the selected department.",
            });
        }

        return next(error);
    }
}

async function updateSection(
    req,
    res,
    next
) {
    if (
        !/^[1-9]\d*$/.test(
            req.params.id
        )
    ) {
        return res.status(400).json({
            error:
                "INVALID_SECTION_ID",
            message:
                "Section ID is invalid.",
        });
    }

    const section =
        normalizeSection(req.body);

    const errors =
        validateSection(section);

    if (errors.length) {
        return res.status(422).json({
            error: "INVALID_SECTION",
            reasons: errors,
        });
    }

    let client = null;

    try {
        if (
            !(await departmentExists(
                section.departmentId
            ))
        ) {
            return res.status(422).json({
                error:
                    "INVALID_DEPARTMENT",
                message:
                    "Select an active department.",
            });
        }

        client = await pool.connect();
        await client.query("BEGIN");

        const current = await client.query(
            "SELECT * FROM public.academic_sections WHERE id = $1 FOR UPDATE",
            [req.params.id]
        );

        if (!current.rowCount) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                error:
                    "SECTION_NOT_FOUND",
                message:
                    "Section was not found.",
            });
        }

        // Students, teaching assignments and requests carry the section's department with them;
        // moving a section that still has any of these would leave them pointing at two departments.
        if (String(current.rows[0].department_id) !== String(section.departmentId)) {
            const usage = await client.query(
                `SELECT
                    (SELECT count(*) FROM public.profiles WHERE section_id = $1)::int AS members,
                    (SELECT count(*) FROM public.professor_section_assignments WHERE section_id = $1 AND is_active = true)::int AS assignments,
                    (SELECT count(*) FROM public.borrow_requests WHERE section_id = $1
                        AND status IN ('Pending', 'Validated', 'Approved', 'Borrowed'))::int AS open_requests`,
                [req.params.id]
            );
            const { members, assignments, open_requests: openRequests } = usage.rows[0];
            if (members || assignments || openRequests) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    error:
                        "SECTION_IN_USE",
                    message:
                        `This section still has ${members} student account(s), ${assignments} active professor assignment(s) and ${openRequests} open request(s). Create the section under the other department instead.`,
                });
            }
        }

        const result =
            await client.query(
                `
                UPDATE
                    public.academic_sections

                SET
                    department_id = $2,
                    name = $3,
                    is_active = $4,
                    updated_at = now()

                WHERE id = $1

                RETURNING *
                `,
                [
                    req.params.id,
                    section.departmentId,
                    section.name,
                    section.isActive,
                ]
            );

        await writeAuditLog(client, req.user, {
            action: "academic_section_updated",
            entityType: "academic_section",
            entityId: req.params.id,
            oldValues: current.rows[0],
            newValues: result.rows[0],
        });

        await client.query("COMMIT");

        return res.json({
            section:
                result.rows[0],
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});

        if (
            error.code === "23505"
        ) {
            return res.status(409).json({
                error:
                    "SECTION_EXISTS",
                message:
                    "That section already exists under the selected department.",
            });
        }

        return next(error);
    } finally {
        if (client) client.release();
    }
}

async function deleteSection(
    req,
    res,
    next
) {
    if (
        !/^[1-9]\d*$/.test(
            req.params.id
        )
    ) {
        return res.status(400).json({
            error:
                "INVALID_SECTION_ID",
            message:
                "Section ID is invalid.",
        });
    }

    try {
        /*
         * First check if a professor or
         * another profile is currently
         * assigned to this section.
         */
        const assigned =
            await pool.query(
                `
                SELECT COUNT(*)::int AS count
                FROM public.profiles
                WHERE section_id = $1
                `,
                [req.params.id]
            );

        if (
            assigned.rows[0].count > 0
        ) {
            return res.status(409).json({
                error:
                    "SECTION_IN_USE",
                message:
                    "This section cannot be deleted because it is currently assigned to one or more users. Deactivate it instead.",
            });
        }

        const result =
            await pool.query(
                `
                DELETE FROM
                    public.academic_sections

                WHERE id = $1

                RETURNING id
                `,
                [req.params.id]
            );

        if (!result.rowCount) {
            return res.status(404).json({
                error:
                    "SECTION_NOT_FOUND",
                message:
                    "Section was not found.",
            });
        }

        return res.json({
            message:
                "Section deleted successfully.",
            id: result.rows[0].id,
        });
    } catch (error) {
        if (
            error.code === "23503"
        ) {
            return res.status(409).json({
                error:
                    "SECTION_IN_USE",
                message:
                    "This section is currently referenced by another record. Deactivate it instead of deleting it.",
            });
        }

        return next(error);
    }
}

module.exports = {
    listSections,
    createSection,
    updateSection,
    deleteSection,
};

