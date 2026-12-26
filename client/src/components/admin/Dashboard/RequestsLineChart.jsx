import { useLayoutEffect, useRef, useState } from "react";
import { axisTicks, bandLayout, barPath, boxPosition, labelPositions, MARGIN } from "./chartLayout";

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

let ruler;
function textWidths(labels, element) {
    ruler ??= document.createElement("canvas").getContext("2d");
    ruler.font = `11px ${getComputedStyle(element).fontFamily}`;
    return labels.map((label) => ruler.measureText(String(label ?? "")).width);
}

function Bars({ data, size }) {
    const labels = data.map((row) => monthLabel(row.month));
    const [active, setActive] = useState(null); // { index, y } of the month being pointed at
    const [boxSize, setBoxSize] = useState(null);
    const boxRef = useRef(null);

    const plotWidth = size.width - MARGIN.left - MARGIN.right;
    const plotHeight = size.height - MARGIN.top - MARGIN.bottom;
    const bottom = MARGIN.top + plotHeight;
    const ticks = axisTicks(Math.max(0, ...data.flatMap((row) => SERIES.map((series) => Number(row[series.key]) || 0))));
    const height = (value) => ((Number(value) || 0) / ticks[4]) * plotHeight;
    const { band, width, offset } = bandLayout(plotWidth, data.length || 1, SERIES.length);
    const left = (index) => MARGIN.left + band * index;
    const centers = data.map((_, index) => left(index) + band / 2);
    const positions = labelPositions(centers, size.measure(labels), size.width);
    const row = active && data[active.index];

    useLayoutEffect(() => {
        if (!row) return;
        const { width, height } = boxRef.current.getBoundingClientRect();
        setBoxSize((last) => last?.width === width && last.height === height ? last : { width, height });
    }, [row]);

    const point = (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const { clientX, clientY } = event.touches?.[0] ?? event;
        const x = clientX - box.left;
        const y = clientY - box.top;
        const inside = data.length && x >= MARGIN.left && x <= MARGIN.left + plotWidth && y >= MARGIN.top && y <= bottom;
        setActive(inside ? { index: Math.min(data.length - 1, Math.floor((x - MARGIN.left) / band)), y } : null);
    };
    const goTo = (index) => {
        if (index >= 0 && index < data.length) setActive({ index, y: (MARGIN.top + size.height) / 2 });
    };
    const onKeyDown = (event) => {
        if (event.key === "ArrowRight") goTo(active ? active.index + 1 : 0);
        if (event.key === "ArrowLeft") goTo(active ? active.index - 1 : data.length - 1);
    };

    return (
        <div className="chart-area" onMouseMove={point} onMouseLeave={() => setActive(null)} onTouchMove={point}>
            <svg
                width={size.width} height={size.height} viewBox={`0 0 ${size.width} ${size.height}`}
                role="application" aria-label="Approved and returned requests per month. Use the left and right arrow keys to read each month."
                tabIndex={0} onKeyDown={onKeyDown} onFocus={() => { if (!active) goTo(0); }} onBlur={() => setActive(null)}
            >
                {(data.length ? ticks : [ticks[0], ticks[4]]).map((tick) => (
                    <line key={tick} stroke={COLORS.grid} strokeDasharray="3 3" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={bottom - height(tick)} y2={bottom - height(tick)} />
                ))}
                {row && <rect fill="rgba(23, 38, 60, 0.04)" x={left(active.index)} y={MARGIN.top + 0.5} width={band} height={plotHeight - 1} />}
                {SERIES.map((series, order) => data.map((item, index) => height(item[series.key]) > 0 && (
                    <path key={`${series.key}-${index}`} className="chart-bar" fill={series.color}
                        d={barPath(left(index) + offset(order), bottom - height(item[series.key]), width, height(item[series.key]))} />
                )))}
                <line stroke={COLORS.grid} x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={bottom} y2={bottom} />
                <g className="chart-tick-value" fill={COLORS.muted} fontSize="11">
                    {labels.map((label, index) => positions[index] !== null && (
                        <text key={index} x={positions[index]} y={bottom + 8} dy="0.71em" textAnchor="middle">{label}</text>
                    ))}
                    {data.length > 0 && ticks.map((tick) => (
                        <text key={tick} x={MARGIN.left - 8} y={bottom - height(tick)} dy="0.355em" textAnchor="end">{tick}</text>
                    ))}
                </g>
            </svg>
            {row && (
                <div ref={boxRef} className="chart-details" role="status" aria-live="assertive"
                    style={boxSize ? { transform: `translate(${boxPosition(centers[active.index], boxSize.width, MARGIN.left, plotWidth)}px, ${boxPosition(active.y, boxSize.height, MARGIN.top, plotHeight)}px)` } : { visibility: "hidden" }}>
                    <p>{labels[active.index]}</p>
                    <ul>
                        {SERIES.map((series) => <li key={series.key}>{series.name} : <span className="chart-details-value">{row[series.key]}</span></li>)}
                    </ul>
                </div>
            )}
        </div>
    );
}

export default function RequestsLineChart({ data = [] }) {
    const frame = useRef(null);
    const [size, setSize] = useState(null);

    useLayoutEffect(() => {
        const element = frame.current;
        const measure = () => {
            const { clientWidth: width, clientHeight: height } = element;
            setSize((last) => last?.width === width && last.height === height ? last
                : { width, height, measure: (labels) => textWidths(labels, element) });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    return (
        <>
        <ul className="chart-legend" aria-label="Chart legend">
            {SERIES.map((series) => (
                <li key={series.key}><span style={{ background: series.color }} aria-hidden="true" />{series.name}</li>
            ))}
        </ul>
        <div className="requests-chart" ref={frame}>
            {size && size.width > MARGIN.left + MARGIN.right && size.height > MARGIN.top + MARGIN.bottom && <Bars data={data} size={size} />}
        </div>
        </>
    );
}
