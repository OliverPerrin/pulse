const formatter = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

// A local calendar date can only change on a 15-minute UTC boundary, because
// every real UTC offset is a multiple of 15 minutes. Bucketing by quarter hour
// is therefore exact, and avoids an Intl call for every usage record.
const dateKeys = new Map();

/** Local calendar date as YYYY-MM-DD. */
export function dateKey(timestamp) {
  const bucket = Math.floor(timestamp / 900_000);
  let key = dateKeys.get(bucket);
  if (key === undefined) {
    key = formatter.format(new Date(timestamp));
    if (dateKeys.size > 200_000) dateKeys.clear();
    dateKeys.set(bucket, key);
  }
  return key;
}

/** The last `days` local calendar dates, oldest first, ending today. */
export function buildDateRange(days) {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(noon);
    day.setDate(noon.getDate() - (days - 1 - index));
    return dateKey(day.getTime());
  });
}
