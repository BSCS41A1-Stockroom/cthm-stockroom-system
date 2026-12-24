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
        <div className="view-dropdown">
          <button
            type="button"
            className={`view-btn ${showMenu ? "open" : ""}`}
            onClick={() => setShowMenu(!showMenu)}
            aria-expanded={showMenu}
          >
            <span>{calendarView}</span>
            <FaChevronDown className={showMenu ? "rotate" : ""} />
          </button>

          {showMenu && (
            <div className="view-menu show">
              {["Month", "Week", "Day", "Schedule"].map(
                (view) => (
                  <button
                    type="button"
                    key={view}
                    className={calendarView === view ? "active" : ""}
                    onClick={() => {
                      setCalendarView(view);
                      setShowMenu(false);
                    }}
                  >
                    <span>{view}</span>

                    {calendarView === view && (
                      <span className="view-menu-check">✓</span>
                    )}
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