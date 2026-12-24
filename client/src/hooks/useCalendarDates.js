import { useMemo, useState } from "react";
import { dateInMonth } from "../utils/calendarUtils";

// The month a calendar shows and the date selected in it. The selected date follows the
// shown month, so the week and day views move with the month arrows.
export default function useCalendarDates() {
  const [pickedDate, setPickedDate] = useState(() => new Date());
  const [currentMonth, setCurrentMonth] = useState(pickedDate.getMonth());
  const [currentYear, setCurrentYear] = useState(pickedDate.getFullYear());

  const selectedDate = useMemo(
    () => dateInMonth(pickedDate, currentYear, currentMonth),
    [pickedDate, currentYear, currentMonth]
  );

  const setSelectedDate = (date) => {
    setPickedDate(date);
    setCurrentMonth(date.getMonth());
    setCurrentYear(date.getFullYear());
  };

  return {
    currentMonth,
    currentYear,
    setCurrentMonth,
    setCurrentYear,
    selectedDate,
    setSelectedDate,
    goToToday: () => setSelectedDate(new Date()),
  };
}
