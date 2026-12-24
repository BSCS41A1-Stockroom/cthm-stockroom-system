import { useState } from "react";
import { FaChevronDown } from "react-icons/fa";

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export default function CalendarToolbar({
  currentMonth,
  currentYear,
  setCurrentMonth,
  setCurrentYear,
  onToday,
  calendarView,
  setCalendarView,
}) {
  const [showMenu, setShowMenu] = useState(false);

  const previousMonth = () => {
    if (currentMonth === 0) {
      setCurrentMonth(11);
      setCurrentYear(currentYear - 1);
    } else {
      setCurrentMonth(currentMonth - 1);
    }
  };

  const nextMonth = () => {
    if (currentMonth === 11) {
      setCurrentMonth(0);
      setCurrentYear(currentYear + 1);
    } else {
      setCurrentMonth(currentMonth + 1);
    }
  };

  return (
    <header className="calendar-toolbar">
      <div className="toolbar-left">
        <button className="toolbar-btn">☰</button>

        <button
          className="toolbar-btn"
          onClick={previousMonth}
        >
          ❮
        </button>

        <button
          className="toolbar-btn"
          onClick={nextMonth}
        >
          ❯
        </button>

        <button
          className="today-btn"
          onClick={onToday}
        >
          Today
        </button>

        <h2>
          {months[currentMonth]} {currentYear}
        </h2>
      </div>

      <div className="toolbar-right">
        <div
          className="view-dropdown"
          style={{ position: "relative" }}
        >
          <button
            className="view-btn"
            onClick={() => setShowMenu(!showMenu)}
          >
            {calendarView}
            <FaChevronDown />
          </button>

          {showMenu && (
            <div
                style={{
                    position: "fixed",
                    top: 120,
                    left: 400,
                    width: 180,
                    background: "red",
                    color: "white",
                    zIndex: 999999999,
                    padding: 20,
                }}
            >
              {["Month", "Week", "Day", "Schedule"].map(
                (view) => (
                  <button
                    key={view}
                    style={{
                      width: "100%",
                      padding: "12px 16px",
                      border: "none",
                      background: "#fff",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                    onClick={() => {
                      setCalendarView(view);
                      setShowMenu(false);
                    }}
                  >
                    {view}
                  </button>
                )
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}