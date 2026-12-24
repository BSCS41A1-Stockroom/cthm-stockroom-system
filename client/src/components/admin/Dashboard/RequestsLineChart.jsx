import {
    ResponsiveContainer,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
} from "recharts";

const COLORS = {
    gold: "#9A7D44", // darker than the UI gold so the bars reach 3:1 on white
    navy: "#17263C",
    muted: "#596372",
    grid: "#E5E0D6",
};

const SERIES = [
    { key: "approved", name: "Approved", color: COLORS.gold },
    { key: "returned", name: "Returned", color: COLORS.navy },
];

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

// "2026-12" -> "Dec 2026"; anything else is shown as it came.
function monthLabel(value) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(value ?? ""));
    return match ? MONTH.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1))) : value;
}

export default function RequestsLineChart({ data = [] }) {
    return (
        <>
        <ul className="chart-legend" aria-label="Chart legend">
            {SERIES.map((series) => (
                <li key={series.key}><span style={{ background: series.color }} aria-hidden="true" />{series.name}</li>
            ))}
        </ul>
        <div className="requests-chart">
        <ResponsiveContainer width="100%" height="100%">
            <BarChart
                data={data}
                margin={{
                    top: 10,
                    right: 10,
                    left: 0,
                    bottom: 5,
                }}
                barGap={6}
                barCategoryGap="24%"
            >
                <CartesianGrid
                    stroke={COLORS.grid}
                    strokeDasharray="3 3"
                    vertical={false}
                />

                <XAxis
                    dataKey="month"
                    tickFormatter={monthLabel}
                    stroke={COLORS.muted}
                    tick={{
                        fill: COLORS.muted,
                        fontSize: 11,
                    }}
                    axisLine={{
                        stroke: COLORS.grid,
                    }}
                    tickLine={false}
                />

                <YAxis
                    stroke={COLORS.muted}
                    tick={{
                        fill: COLORS.muted,
                        fontSize: 11,
                    }}
                    axisLine={false}
                    tickLine={false}
                    allowDecimals={false}
                />

                <Tooltip
                    labelFormatter={monthLabel}
                    cursor={{
                        fill: "rgba(23, 38, 60, 0.04)",
                    }}
                    contentStyle={{
                        background: "#FFFFFF",
                        border: `1px solid ${COLORS.grid}`,
                        borderRadius: "8px",
                        boxShadow:
                            "0 8px 24px rgba(16, 27, 45, 0.10)",
                        color: COLORS.navy,
                        fontSize: "12px",
                    }}
                    labelStyle={{
                        color: COLORS.navy,
                        fontWeight: 700,
                        marginBottom: "4px",
                    }}
                    itemStyle={{
                        color: COLORS.muted,
                    }}
                />

                <Bar
                    dataKey="approved"
                    name="Approved"
                    fill={COLORS.gold}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={28}
                />

                <Bar
                    dataKey="returned"
                    name="Returned"
                    fill={COLORS.navy}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={28}
                />
            </BarChart>
        </ResponsiveContainer>
        </div>
        </>
    );
}