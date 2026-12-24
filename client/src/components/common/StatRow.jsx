// One row of numbers, used at the top of every overview page.
// items: [{ label, value, note, onClick }]
export default function StatRow({ items, label }) {
  return (
    <section className="stat-row" aria-label={label}>
      {items.map((item) => {
        const content = <><span>{item.label}</span><strong>{item.value}</strong>{item.note && <small>{item.note}</small>}</>;
        return item.onClick
          ? <button type="button" className="stat-tile" key={item.label} onClick={item.onClick}>{content}</button>
          : <div className="stat-tile" key={item.label}>{content}</div>;
      })}
    </section>
  );
}
