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

const register = (key, loader) => loaders.set(key, loader);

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
const invalidate = (...keys) => keys.flat().forEach((key) => loadInto(key, "after write"));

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

module.exports = { KEYS, get, set, invalidate, invalidateOn, register, start };
