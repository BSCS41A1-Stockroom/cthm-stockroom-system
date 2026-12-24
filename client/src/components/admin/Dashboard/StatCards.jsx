import StatRow from "../../common/StatRow";

export default function StatCards({ summary = {} }) {
    return (
        <StatRow label="Overview" items={[
            { label: "Available inventory", value: (summary.available_inventory_units ?? 0).toLocaleString(), note: "Units in the stockroom" },
            { label: "Total requests", value: (summary.total_borrowings ?? 0).toLocaleString(), note: "In the selected period" },
            { label: "Pending requests", value: (summary.pending_requests ?? 0).toLocaleString(), note: "Waiting for approval" },
            { label: "Returned today", value: (summary.returned_today ?? 0).toLocaleString(), note: "Items" },
        ]} />
    );
}
