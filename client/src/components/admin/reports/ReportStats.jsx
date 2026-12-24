import StatRow from "../../common/StatRow";

export default function ReportStats({ summary = {} }) {
  const count = (key) => (summary[key] ?? 0).toLocaleString();
  return (
    <div className="report-stats">
      <h3>Borrowing</h3>
      <StatRow label="Borrowing" items={[
        { label: "Total borrowings", value: count("total_borrowings") },
        { label: "Borrowed units", value: count("borrowed_units") },
        { label: "Returned units", value: count("returned_units") },
        { label: "Active borrowers", value: count("active_borrowers") },
        { label: "Receipts generated", value: count("receipts_generated") },
      ]} />
      <h3>Maintenance and inspections</h3>
      <StatRow label="Maintenance and inspections" items={[
        { label: "Open maintenance", value: count("open_maintenance_cases") },
        { label: "Overdue maintenance", value: count("overdue_maintenance_cases") },
        { label: "Scheduled inspections", value: count("scheduled_inspection_assets") },
        { label: "Inspections due", value: count("overdue_inspection_assets") },
      ]} />
    </div>
  );
}
