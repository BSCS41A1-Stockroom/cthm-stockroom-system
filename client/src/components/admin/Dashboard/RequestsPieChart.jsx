// Requests by status as a ranked bar list. It replaced a donut whose up to eight
// statuses shared four repeating colours with no legend, so slices could not be
// told apart. One hue, every row labelled with its status, count and share.
export default function RequestsPieChart({ data = [] }) {
    const rows = data
        .filter((entry) => Number(entry?.value) > 0)
        .map((entry) => ({ name: String(entry.name ?? "Unknown"), value: Number(entry.value) }))
        .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    const max = rows[0]?.value || 1;

    if (!rows.length) {
        return <p className="status-bars-empty">No requests in this period.</p>;
    }

    return (
        <div className="status-bars">
            <p className="status-bars-total">
                <strong>{total.toLocaleString()}</strong> requests
            </p>
            <ul className="status-bars-list">
                {rows.map((row) => {
                    const share = Math.round((row.value / total) * 100);
                    return (
                        <li
                            key={row.name}
                            className="status-bars-row"
                            title={`${row.name}: ${row.value.toLocaleString()} request${row.value === 1 ? "" : "s"} (${share}%)`}
                        >
                            <span className="status-bars-name">{row.name}</span>
                            <span className="status-bars-value">
                                {row.value.toLocaleString()}
                                <small>{share}%</small>
                            </span>
                            <span className="status-bars-track" aria-hidden="true">
                                <span className="status-bars-fill" style={{ width: `${Math.max(2, (row.value / max) * 100)}%` }} />
                            </span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
