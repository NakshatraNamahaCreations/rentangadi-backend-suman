const NodeCache = require("node-cache");

/**
 * In-memory cache for the big list endpoints.
 *
 * Those lists read 1,500-2,000 documents out of Atlas. Measured against the
 * live cluster, a cold refresh costs about 10.6s for enquiries (7.0s for the
 * read, 3.5s for the stage that is worked out on top of it), 8.2s for
 * quotations and 5.8s for orders. The documents change rarely compared with
 * how often the screens are opened, so the result is held in memory and the
 * slow read is kept off the request path.
 *
 * Only the default call is cached - no ?limit, ?page or ?full - because the
 * paginated calls already answer in around a tenth of a second.
 */

/* The refresh runs every two minutes; the entry outlives it so the cache never
   goes cold between refreshes. */
const REFRESH_MS = 120 * 1000;
const cache = new NodeCache({ stdTTL: 400, checkperiod: 60 });

const KEYS = {
  enquiries: "list:enquiries",
  orders: "list:orders",
  quotations: "list:quotations",
  clients: "list:clients",
  products: "list:products",
  /* The product documents as they are stored. Separate from `products`,
     which is the same catalogue with live stock worked out on top: the
     quotation and order screens want the plain documents. */
  quoteProducts: "list:quoteProducts",
};

const get = (key) => cache.get(key);
const set = (key, value) => cache.set(key, value);

/* Populated by index.js so this module does not have to know the models. */
const loaders = new Map();

/**
 * The same list, but only the documents written since a given moment.
 *
 * Optional, and registered alongside the full loader. A list that has one can
 * show a row the instant it is saved instead of waiting out the full refresh -
 * see `catchUp`. A list without one behaves exactly as before.
 */
const deltas = new Map();

/* When the full loader last started reading, per key. The start, not the
   finish: a write that lands while the read is in flight must still be inside
   the next delta window, or it would be the one row nothing picks up. */
const loadedAt = new Map();

const register = (key, loader, delta) => {
  loaders.set(key, loader);
  if (delta) deltas.set(key, delta);
};

/**
 * One refresh per list at a time.
 *
 * Saving an order invalidates four lists at once, and a run of saves - a
 * client working through a booking - used to mean a run of refreshes, each
 * one a fresh set of multi-second reads against Atlas. `inFlight` holds the
 * refresh that is already running so a second caller joins it instead of
 * starting another, and `again` remembers that something changed while it was
 * running, so the write that arrived mid-refresh is not the one that gets
 * lost.
 */
const inFlight = new Map();
const again = new Set();

const loadInto = (key, label) => {
  const loader = loaders.get(key);
  /* Nothing registered for this key, so there is nothing to refresh into and
     the old entry is the only thing that could be wrong. Drop it. */
  if (!loader) {
    cache.del(key);
    return Promise.resolve();
  }

  const running = inFlight.get(key);
  if (running) {
    again.add(key);
    return running;
  }

  /* Deferred by a microtask so this promise is in `inFlight` before the
     loader can reach the `finally` below - otherwise a loader that throws
     before its first await would clear the entry we are about to write, and
     the key would look busy for ever. */
  const started = Date.now();
  const startedAt = new Date();
  const run = Promise.resolve()
    .then(() => loader())
    .then((data) => {
      /* An empty result almost always means the loader is querying the wrong
         place; caching it would hide every row until the next refresh. */
      if (Array.isArray(data) && data.length === 0) {
        console.error(`[listCache] ${key}: loader returned 0 rows, not caching`);
        return;
      }
      cache.set(key, data);
      /* Everything written from here on is what the next delta has to find. */
      loadedAt.set(key, startedAt);
      console.log(
        `[listCache] ${label || "refresh"} ${key}: ` +
          `${Array.isArray(data) ? data.length : "?"} rows in ${Date.now() - started}ms`
      );
    })
    .catch((err) => {
      /* The previous copy is left in place. It is a few minutes old at worst,
         which is a better answer than making every screen wait for a read
         that has just failed. */
      console.error(`[listCache] ${key} refresh failed:`, err.message);
    })
    .finally(() => {
      inFlight.delete(key);
      if (again.delete(key)) loadInto(key, "recheck");
    });

  inFlight.set(key, run);
  return run;
};

/**
 * A write happened, so this list may have changed.
 *
 * This used to delete the entry. That made the next person to open the screen
 * pay for the cold read - six to eleven seconds - and because saving one order
 * invalidates four lists, the enquiry, quotation and order screens all went
 * slow together for whoever opened one next. It is the whole reason the
 * screens felt fast sometimes and took fifteen seconds other times.
 *
 * So the copy is kept and a refresh is started here instead, the moment the
 * write finishes rather than whenever somebody next looks. Screens are served
 * from memory without waiting, and the list is behind by however long the
 * refresh takes - a few seconds, once - rather than by two minutes.
 *
 * The trade is deliberate: for a few seconds after a save, a list can still
 * show the row as it was. Detail screens read their document directly and are
 * not affected, and the refresh that corrects the list is already running by
 * the time anyone has navigated to it.
 */
/**
 * Put the rows that have just been written into the cached list, now.
 *
 * The full refresh above is correct but slow - about ten seconds for the
 * enquiry list - and for those ten seconds the screens were still being served
 * the copy from before the save. Creating an enquiry and landing on the
 * enquiry list, which is exactly what the Create screen does next, showed a
 * list without it.
 *
 * So before waiting for that, ask only for what changed: the documents whose
 * `updatedAt` is newer than the moment the last full read began. That is one
 * or two documents, and it costs about a tenth of what it costs to count them
 * (1ms of server time, measured; the collection scan is unindexed but it only
 * carries the matches back). Those rows are merged into the copy in memory and
 * the screen has them immediately.
 *
 * It cannot see a deletion - a document that is gone matches nothing - so the
 * full refresh still runs behind it and is what removes deleted rows. This is
 * a head start, not a replacement.
 */
const catchUp = async (key) => {
  const delta = deltas.get(key);
  const since = loadedAt.get(key);
  if (!delta || !since || !Array.isArray(cache.get(key))) return;

  const started = Date.now();
  let rows;
  try {
    rows = await delta(since);
  } catch (err) {
    /* The full refresh is already on its way; losing the head start costs a
       few seconds of staleness, not correctness. */
    console.error(`[listCache] ${key} catch-up failed:`, err.message);
    return;
  }
  if (!Array.isArray(rows) || rows.length === 0) return;

  /* Read the cache only now. The await above is the one place another refresh
     could have replaced the list, and merging into the copy we read before it
     would put the stale rows back. From here down there is no await, so what
     we read is what we write. */
  const list = cache.get(key);
  if (!Array.isArray(list)) return;

  const at = new Map(list.map((row, i) => [String(row._id), i]));
  const next = list.slice();
  const fresh = [];
  rows.forEach((row) => {
    const i = at.get(String(row._id));
    if (i === undefined) fresh.push(row);
    else next[i] = row;
  });

  /* Every list is newest first, and an ObjectId written after the last read is
     larger than every id already in the list, so anything genuinely new
     belongs at the front - in id order among themselves. */
  if (fresh.length) {
    fresh.sort((a, b) => String(b._id).localeCompare(String(a._id)));
    next.unshift(...fresh);
  }

  cache.set(key, next);
  console.log(
    `[listCache] catch-up ${key}: ${fresh.length} new, ` +
      `${rows.length - fresh.length} updated in ${Date.now() - started}ms`
  );
};

/**
 * Take rows out of a cached list, now.
 *
 * The catch-up above is the other half of this and cannot do it: a document
 * that has been deleted matches no query, so nothing brings back the news
 * that it is gone. Without this the list keeps serving the deleted row until
 * the full refresh lands ten or more seconds later - which is the same
 * complaint as a new row not appearing, seen from the other side.
 *
 * Called by the delete handlers, which are the only place that knows what was
 * deleted. Safe to call with ids that are not in the list.
 */
const remove = (key, ...ids) => {
  const list = cache.get(key);
  if (!Array.isArray(list)) return;

  const gone = new Set(ids.flat().filter(Boolean).map(String));
  if (!gone.size) return;

  const next = list.filter((row) => !gone.has(String(row._id)));
  if (next.length === list.length) return;

  cache.set(key, next);
  console.log(`[listCache] removed ${list.length - next.length} row(s) from ${key}`);
};

/* The catch-up currently running for each list, so a request that arrives
   while one is in flight can wait the few milliseconds for it. */
const catchingUp = new Map();

const startCatchUp = (key) => {
  const run = catchUp(key).finally(() => {
    if (catchingUp.get(key) === run) catchingUp.delete(key);
  });
  catchingUp.set(key, run);
  return run;
};

/**
 * Wait for a catch-up already running for this list.
 *
 * The Create screen sends the user to the list screen the moment the save
 * answers, and the browser's request for the list can beat the catch-up that
 * the save started - a few tens of milliseconds either way. Without this the
 * row would be missing again, which is the whole bug. List handlers call it
 * before reading the cache; when nothing is running it returns at once.
 *
 * Capped, because a screen must never hang on this: a catch-up that has not
 * answered in a second is already slower than it is worth, and the full
 * refresh behind it will put the list right regardless.
 */
const settled = (key, timeoutMs = 1000) => {
  const run = catchingUp.get(key);
  if (!run) return Promise.resolve();
  return Promise.race([
    run,
    new Promise((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      if (t.unref) t.unref();
    }),
  ]);
};

/* The head start first, the full refresh behind it. Neither waits for the
   other: `catchUp` finishes in milliseconds and makes the list right for the
   screen that is about to open, and `loadInto` replaces it wholesale a few
   seconds later. */
const invalidate = (...keys) =>
  keys.flat().forEach((key) => {
    startCatchUp(key);
    loadInto(key, "after write");
  });

/* OPTIONS and HEAD change nothing; OPTIONS in particular is the CORS
   preflight, which would otherwise refresh before every write. */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Express middleware. A write on this router means the collection may have
 * changed, so the cached list is refreshed once the response is on its way.
 * Hooking the router rather than each handler means new mutations are covered
 * without having to remember this file.
 */
const invalidateOn = (...keys) => (req, res, next) => {
  if (WRITE_METHODS.has(req.method)) {
    res.on("finish", () => invalidate(keys));
  }
  next();
};

const refreshAll = (label) =>
  Promise.all([...loaders.keys()].map((key) => loadInto(key, label)));

/* Warms every list on boot, then keeps them warm. */
const start = () => {
  refreshAll("warm");
  const timer = setInterval(() => refreshAll("refresh"), REFRESH_MS);
  if (timer.unref) timer.unref();
};

module.exports = { KEYS, get, set, remove, settled, invalidate, invalidateOn, register, start };
