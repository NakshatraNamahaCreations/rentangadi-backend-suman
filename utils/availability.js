const { parseDate } = require("./dateString");

/**
 * How much of a product is held on the single worst day of a date window.
 *
 * Stock is rented out and comes back, so two bookings on different days never
 * hold the same chairs at the same time: 8 chairs out on the 21st and 8 out on
 * the 22nd is 8 chairs held, not 16. What a booking across a range has to
 * clear is therefore the busiest single day inside that range, never the sum
 * of everything that touches it.
 *
 * Summing is what the per-product endpoint used to do, and on the live data it
 * was badly wrong: over 27-10 to 05-11-2026 it reported 0 of 300 Luxe Golden
 * Chairs free when 180 genuinely were, because bookings of 24, 120, 120 and 40
 * all fell on separate days. 18,244 windows in the current data disagreed
 * between the two rules, always with the sum under-reporting what was free.
 *
 * Only the days inside [start, end] are counted. That is not a shortcut: an
 * entry covering a day outside the window must, to overlap the window at all,
 * also cover one of its edges, so a day beyond the edges can never hold more
 * than an edge day already does. It also keeps the walk bounded by the length
 * of the window rather than by the length of the longest booking.
 *
 * @param {Array}  entries  inventory rows: { startdate, enddate, reservedQty }
 * @param {Date}   start    first day of the window
 * @param {Date}   end      last day of the window
 * @returns {number} the peak quantity reserved on any one day of the window
 */
const peakReservedQty = (entries, start, end) => {
  if (!start || !end || isNaN(start) || isNaN(end)) return 0;

  const perDay = new Map();

  for (const entry of entries || []) {
    const entryStart = parseDate(entry?.startdate);
    const entryEnd = parseDate(entry?.enddate);

    if (!entryStart || !entryEnd) continue;
    if (isNaN(entryStart) || isNaN(entryEnd)) continue;
    if (!(entryStart <= end && entryEnd >= start)) continue;

    const qty = Number(entry?.reservedQty) || 0;
    if (qty <= 0) continue;

    /* Clamped to the window, and walked on a copy so the caller's own dates
       are not moved along with the loop. */
    const from = entryStart > start ? new Date(entryStart) : new Date(start);
    const to = entryEnd < end ? entryEnd : end;

    for (let d = from; d <= to; d.setDate(d.getDate() + 1)) {
      const key = d.getTime();
      perDay.set(key, (perDay.get(key) || 0) + qty);
    }
  }

  return perDay.size ? Math.max(...perDay.values()) : 0;
};

/**
 * Free stock over a window: the total less the worst day's reservations.
 * Never negative - an oversold day reads as nothing free, not as a debt.
 */
const availableOverRange = (totalStock, entries, start, end) =>
  Math.max(
    (Number(totalStock) || 0) - peakReservedQty(entries, start, end),
    0
  );

module.exports = { peakReservedQty, availableOverRange };
