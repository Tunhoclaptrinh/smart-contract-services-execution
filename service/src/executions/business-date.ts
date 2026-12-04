const vietnamCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const businessDate = (date: Date) => vietnamCalendar.format(date);
