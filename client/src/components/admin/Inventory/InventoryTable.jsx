import {
    FaBarcode,
    FaBoxOpen,
    FaCalendarTimes,
    FaEdit,
    FaEye,
    FaSort,
    FaSortUp,
    FaSortDown,
} from "react-icons/fa";

import { inventoryStockStatus, inventoryTotals } from "../../../utils/inventoryAvailability";

import { useMemo, useState } from "react";


/* =========================================================
   HELPERS
   ========================================================= */

const getTotals = (item) => inventoryTotals(item);

const getTotalInventory = (item) =>
    getTotals(item)?.total ?? 0;

const getAvailable = (item) =>
    getTotals(item)?.available ?? 0;

/* Class, label and sort position for each stock level. Low stock uses the
   item's own alert threshold, as the dashboard and Full Inventory do. */
const STOCK_STATUS = {
    "in-stock": { className: "available", label: "Available", order: 1 },
    "low-stock": { className: "warning", label: "Low stock", order: 2 },
    "out-of-stock": { className: "danger", label: "Unavailable", order: 3 },
};

const getStatus = (item) =>
    STOCK_STATUS[inventoryStockStatus(item)];

const getImage = (item) =>
    item.image_url ||
    item.image ||
    item.image_path ||
    null;


/* =========================================================
   COMPONENT
   ========================================================= */

export default function InventoryTable({
    inventory,
    selectedIds = [],
    onToggleSelection,
    onToggleSelectAll,
    onDetails,
    onEdit,
    onAvailability,
    onAssets,
}) {
    const [sortConfig, setSortConfig] = useState({
        key: null,
        direction: "asc",
    });


    /* =====================================================
       SORTING
       ===================================================== */

    const handleSort = (key) => {
        setSortConfig((current) => {
            if (current.key === key) {
                return {
                    key,
                    direction:
                        current.direction === "asc"
                            ? "desc"
                            : "asc",
                };
            }

            return {
                key,
                direction: "asc",
            };
        });
    };


    const sortedInventory = useMemo(() => {
        const items = [...(inventory || [])];

        if (!sortConfig.key) {
            return items;
        }

        return items.sort((a, b) => {
            let aValue;
            let bValue;

            switch (sortConfig.key) {
                case "item_name":
                    aValue = (a.item_name || "").toLowerCase();
                    bValue = (b.item_name || "").toLowerCase();
                    break;

                case "quantity":
                    aValue = getTotalInventory(a);
                    bValue = getTotalInventory(b);
                    break;

                case "available":
                    aValue = getAvailable(a);
                    bValue = getAvailable(b);
                    break;

                case "status":
                    aValue = getStatus(a).order;
                    bValue = getStatus(b).order;
                    break;

                default:
                    return 0;
            }

            let result;

            if (
                typeof aValue === "number" &&
                typeof bValue === "number"
            ) {
                result = aValue - bValue;
            } else {
                result = String(aValue).localeCompare(
                    String(bValue)
                );
            }

            return sortConfig.direction === "asc"
                ? result
                : -result;
        });
    }, [inventory, sortConfig]);


    /* =====================================================
       EMPTY STATE
       ===================================================== */

    if (!inventory || inventory.length === 0) {
        return (
            <div className="inventory-empty">
                <div className="inventory-empty-icon">
                    <FaBarcode />
                </div>

                <h3>No inventory found</h3>

                <p>
                    There are no inventory items matching
                    your current search.
                </p>
            </div>
        );
    }


    /* =====================================================
       SELECTION
       ===================================================== */

    const visibleIds = sortedInventory.map(
        (item) => item.id
    );

    const allSelected =
        visibleIds.length > 0 &&
        visibleIds.every((id) =>
            selectedIds.includes(id)
        );

    const someSelected =
        visibleIds.some((id) =>
            selectedIds.includes(id)
        );


    /* =====================================================
       SORT ICON
       ===================================================== */

    const renderSortIcon = (key) => {
        if (sortConfig.key !== key) {
            return (
                <FaSort className="sort-icon sort-icon--inactive" />
            );
        }

        if (sortConfig.direction === "asc") {
            return (
                <FaSortUp className="sort-icon" />
            );
        }

        return (
            <FaSortDown className="sort-icon" />
        );
    };


    const ariaSort = (key) => {
        if (sortConfig.key !== key) return "none";
        return sortConfig.direction === "asc" ? "ascending" : "descending";
    };


    /* =====================================================
       TABLE
       ===================================================== */

    return (
        <table className="inventory-table">

            <colgroup>
                <col className="col-checkbox" />
                <col className="col-image" />
                <col className="col-item" />
                <col className="col-number" />
                <col className="col-available" />
                <col className="col-status" />
                <col className="col-actions" />
            </colgroup>


            {/* =================================================
                HEADER
                ================================================= */}

            <thead>
                <tr>

                    {/* CHECKBOX */}

                    <th className="col-checkbox">
                        <input
                            className="inventory-checkbox"
                            type="checkbox"
                            checked={allSelected}
                            ref={(input) => {
                                if (input) {
                                    input.indeterminate =
                                        !allSelected &&
                                        someSelected;
                                }
                            }}
                            onChange={onToggleSelectAll}
                            aria-label="Select all inventory items"
                        />
                    </th>


                    {/* IMAGE */}

                    <th className="col-image">
                        Image
                    </th>


                    {/* ITEM */}

                    <th
                        className="col-item sortable"
                        aria-sort={ariaSort("item_name")}
                    >
                        <button
                            type="button"
                            className="th-sort"
                            onClick={() =>
                                handleSort("item_name")
                            }
                        >
                            Tools / Item
                            {renderSortIcon("item_name")}
                        </button>
                    </th>


                    {/* QTY */}

                    <th
                        className="col-number sortable"
                        aria-sort={ariaSort("quantity")}
                    >
                        <button
                            type="button"
                            className="th-sort"
                            onClick={() =>
                                handleSort("quantity")
                            }
                        >
                            Qty
                            {renderSortIcon("quantity")}
                        </button>
                    </th>


                    {/* AVAILABLE */}

                    <th
                        className="col-available sortable"
                        aria-sort={ariaSort("available")}
                    >
                        <button
                            type="button"
                            className="th-sort"
                            onClick={() =>
                                handleSort("available")
                            }
                        >
                            Available
                            {renderSortIcon("available")}
                        </button>
                    </th>


                    {/* STATUS */}

                    <th
                        className="col-status sortable"
                        aria-sort={ariaSort("status")}
                    >
                        <button
                            type="button"
                            className="th-sort"
                            onClick={() =>
                                handleSort("status")
                            }
                        >
                            Status
                            {renderSortIcon("status")}
                        </button>
                    </th>


                    {/* ACTIONS */}

                    <th className="col-actions">
                        Actions
                    </th>

                </tr>
            </thead>


            {/* =================================================
                BODY
                ================================================= */}

            <tbody>

                {sortedInventory.map((item) => {
                    const totalInventory =
                        getTotalInventory(item);

                    const available =
                        getAvailable(item);

                    const status =
                        getStatus(item);

                    const image =
                        getImage(item);

                    return (
                        <tr key={item.id}>

                            {/* =====================================
                                CHECKBOX
                                ===================================== */}

                            <td className="col-checkbox">
                                <input
                                    className="inventory-checkbox"
                                    type="checkbox"
                                    checked={selectedIds.includes(
                                        item.id
                                    )}
                                    onChange={() =>
                                        onToggleSelection(
                                            item.id
                                        )
                                    }
                                    aria-label={`Select ${item.item_name}`}
                                />
                            </td>


                            {/* =====================================
                                IMAGE
                                ===================================== */}

                            <td className="col-image">
                                <div className="inventory-item-image">
                                    {image ? (
                                        <img
                                            src={image}
                                            alt={
                                                item.item_name ||
                                                "Inventory item"
                                            }
                                            loading="lazy"
                                            onError={(e) => {
                                                e.currentTarget.style.display =
                                                    "none";
                                            }}
                                        />
                                    ) : (
                                        <FaBoxOpen aria-hidden="true" />
                                    )}
                                </div>
                            </td>


                            {/* =====================================
                                ITEM
                                ===================================== */}

                            <td className="col-item">
                                <span className="item-name">
                                    {item.item_name ||
                                        "Unnamed Item"}
                                </span>
                            </td>


                            {/* =====================================
                                TOTAL QTY
                                ===================================== */}

                            <td className="col-number">
                                <span className="inventory-number">
                                    {totalInventory}
                                </span>
                            </td>


                            {/* =====================================
                                AVAILABLE
                                ===================================== */}

                            <td className="col-available">
                                <span
                                    className={
                                        available > 0
                                            ? "inventory-number"
                                            : "inventory-number unavailable"
                                    }
                                >
                                    {available}
                                </span>
                            </td>


                            {/* =====================================
                                STATUS
                                ===================================== */}

                            <td className="col-status">
                                <span
                                    className={`inventory-status ${status.className}`}
                                >
                                    {status.label}
                                </span>
                            </td>


                            {/* =====================================
                                ACTIONS
                                ===================================== */}

                            <td className="col-actions">
                                <div className="inventory-actions">

                                    {/* VIEW */}

                                    <button
                                        type="button"
                                        className="action-btn view"
                                        onClick={() =>
                                            onDetails(item)
                                        }
                                        title="View inventory details"
                                        aria-label={`View details for ${item.item_name}`}
                                    >
                                        <FaEye />
                                        <span>View</span>
                                    </button>


                                    {/* ASSETS */}

                                    {item.tracking_type ===
                                        "serialized" && (
                                        <button
                                            type="button"
                                            className="action-btn assets"
                                            onClick={() =>
                                                onAssets(item)
                                            }
                                            title="Manage serialized assets"
                                            aria-label={`Manage assets for ${item.item_name}`}
                                        >
                                            <FaBarcode />
                                            <span>Assets</span>
                                        </button>
                                    )}


                                    {/* AVAILABILITY */}

                                    <button
                                        type="button"
                                        className="action-btn availability"
                                        onClick={() =>
                                            onAvailability(item)
                                        }
                                        title="Manage unavailable dates"
                                        aria-label={`Manage availability for ${item.item_name}`}
                                    >
                                        <FaCalendarTimes />
                                        <span>
                                            Availability
                                        </span>
                                    </button>


                                    {/* EDIT */}

                                    <button
                                        type="button"
                                        className="action-btn edit"
                                        onClick={() =>
                                            onEdit(item)
                                        }
                                        title="Edit inventory item"
                                        aria-label={`Edit ${item.item_name}`}
                                    >
                                        <FaEdit />
                                        <span>Edit</span>
                                    </button>

                                </div>
                            </td>

                        </tr>
                    );
                })}

            </tbody>

        </table>
    );
}