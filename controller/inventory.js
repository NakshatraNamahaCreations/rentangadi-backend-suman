const mongoose = require("mongoose");
const InventoryModel = require("../model/inventory");
const ProductManagementModel = require("../model/product");
const { parseDate } = require("../utils/dateString");
const {
  peakReservedQty,
  availableOverRange,
} = require("../utils/availability");
const moment = require("moment");
const Quotationmodel = require("../model/quotations")
const Ordermodel = require("../model/order")
class Inventory {
  async updateInventory(req, res) {
    const { startDate, endDate, products } = req.body;

    console.log("products", products);

    const start = new Date(startDate);
    const end = new Date(endDate);

    try {
      for (const product of products) {
        const { ProductId, qty } = product;

        const pData = await ProductManagementModel.findById(ProductId);

        if (!pData) {
          return res
            .status(404)
            .json({ error: `Product with ID ${ProductId} not found` });
        }

        for (
          let dt = new Date(start);
          dt <= end;
          dt.setDate(dt.getDate() + 1)
        ) {
          const dateKey = new Date(dt);

          const existingEntry = await InventoryModel.findOne({
            productId: ProductId,
            startDate: dateKey,
          });

          if (existingEntry) {
            existingEntry.qty += qty;
            existingEntry.remainingQty += qty;
            await existingEntry.save();
          } else {
            const remainingQty = pData.ProductStock - qty;

            const newOrder = new InventoryModel({
              productId: ProductId,
              startDate: dateKey,
              endDate: dateKey,
              qty: qty,
              remainingQty: remainingQty >= 0 ? remainingQty : 0,
            });

            await newOrder.save();
          }
        }
      }

      res.json({
        success: "Inventory updated successfully for each day in range",
      });
    } catch (error) {
      console.error("Error updating inventory:", error);
      res.status(500).json({ error: "Failed to update inventory" });
    }
  }

  async getInventoryByDate(req, res) {
    const { date } = req.query;

    try {
      const inventory = await InventoryModel.find({ date: new Date(date) });

      const products = await ProductManagementModel.find().lean();

      const stock = products.map((product) => {
        const inventoryEntry = inventory.find(
          (item) => item.productId.toString() === product._id.toString()
        );

        return {
          productId: product._id,
          productName: product.ProductName,
          totalStock: product.ProductStock,
          availableStock: inventoryEntry
            ? inventoryEntry.availableQty
            : product.ProductStock,
        };
      });

      res.status(200).json({ stock });
    } catch (error) {
      console.error("Error fetching inventory:", error);
      res
        .status(500)
        .json({ message: "Failed to fetch inventory.", error: error.message });
    }
  }

  // async getInventoryByDateSlotProducts(req, res) {
  //   console.log(`inside getInventoryByDateSlotProducts***********`);
  //   const { startDate, endDate, products } = req.query;

  //   console.log("Start Date:", startDate);
  //   console.log("End Date:", endDate);
  //   console.log("products:", products.slice(0, 5), "length: ", products.length);

  //   try {
  //     if (!startDate || !endDate || !products) {
  //       return res.status(400).json({
  //         message: "Start date, end date, and product IDs are required.",
  //       });
  //     }

  //     const productIds = Array.isArray(products)
  //       ? products
  //       : products.split(",");

  //     const start = parseDate(startDate.trim());
  //     const end = parseDate(endDate.trim());
  //     // Step 1: Fetch all inventory records for the given productId(s)
  //     const inventory = await InventoryModel.find({
  //       productId: { $in: productIds }
  //     });

  //     // Step 2: Check for overlapping date ranges
  //     const overlappingInventory = inventory.filter(item => {
  //       // Convert startdate and enddate from strings (e.g., 'DD-MM-YYYY') to Date objects
  //       const inventoryStartDate = parseDate(item.startdate);
  //       const inventoryEndDate = parseDate(item.enddate);

  //       // Check if there's an overlap
  //       return inventoryStartDate <= end && inventoryEndDate >= start;
  //     });

  //     // const inventory = await InventoryModel.find({
  //     //   startdate: { $lte: endDate },
  //     //   enddate: { $gte: startDate },
  //     //   // slot: slot.trim(),
  //     //   productId: { $in: productIds },
  //     // });

  //     const productsData = await ProductManagementModel.find({
  //       _id: { $in: productIds },
  //     }).lean();

  //     const stock = productsData.map((product) => {
  //       const inventoryEntries = overlappingInventory.filter(
  //         (item) => item.productId.toString() === product._id.toString()
  //       );

  //       // const totalReserved = inventoryEntries.reduce(
  //       //   (sum, item) => sum + item.reservedQty,
  //       //   0
  //       // );

  //       // const minAvailableQty =
  //       //   inventoryEntries.length > 0
  //       //     ? Math.min(...inventoryEntries.map((item) => item.availableQty))
  //       //     : product.ProductStock;
  //       // return {
  //       //   productId: product._id,
  //       //   productName: product.ProductName,
  //       //   totalStock: product.ProductStock,
  //       //   reservedStock: totalReserved,
  //       //   availableStock: Math.max(minAvailableQty, 0),
  //       //   // slot: slot,
  //       //   price: product.ProductPrice || 0,
  //       //   StockAvailable: product.StockAvailable,
  //       // };

  //       // console.log("inventoryEntries: ", inventoryEntries)

  //       // Calculate total reserved quantity from the overlapping inventory
  //       const totalReserved = inventoryEntries.reduce(
  //         (sum, entry) => sum + (entry.reservedQty || 0),
  //         0
  //       );

  //       // If there are no overlapping reservations, use the product stock directly
  //       let availableStock = product.ProductStock;

  //       // If there are overlapping reservations, subtract the reserved quantity from the product stock
  //       if (inventoryEntries.length > 0) {
  //         availableStock = Math.max(product.ProductStock - totalReserved, 0); // Ensure no negative stock
  //       }

  //       // console.log(`totalReserved ${product}`, totalReserved)
  //       // console.log(`available stock ${product}`, availableStock )

  //       // Returning the product details with calculated available stock
  //       return {
  //         productId: product._id,
  //         productName: product.ProductName,
  //         totalStock: product.ProductStock,
  //         reservedStock: totalReserved,
  //         availableStock: Math.max(availableStock, 0),  // Ensure available stock doesn't go below 0
  //         price: product.ProductPrice || 0,
  //         StockAvailable: product.StockAvailable,
  //       };

  //     });

  //     res.status(200).json({ stock });
  //   } catch (error) {
  //     console.error("Error fetching inventory:", error);
  //     res
  //       .status(500)
  //       .json({ message: "Failed to fetch inventory.", error: error.message });
  //   }
  // }


  // by sonali //
  async getInventoryByDateSlotProducts(req, res) {
    console.log(`inside getInventoryByDateSlotProducts***********`);
    const { startDate, endDate, products } = req.query;

    try {
      if (!startDate || !endDate || !products) {
        return res.status(400).json({
          message: "Start date, end date, and product IDs are required.",
        });
      }

      const productIds = Array.isArray(products) ? products : products.split(",");

      const start = parseDate(startDate.trim());
      const end = parseDate(endDate.trim());

      // -----------------------------
      // ✅ 1) Your existing confirmed reservation logic
      // -----------------------------
      /* Reading every inventory row for these products meant 8,400 rows off
         Atlas and about fifteen seconds whenever the whole catalogue was
         asked for. The dates are strings, in DD-MM-YYYY for most rows and
         YYYY-MM-DD for some legacy ones, so they are converted here to drop
         the rows that plainly fall outside the window.

         This pre-filter is deliberately wider than the check below: a row
         whose dates will not parse is kept, so the JavaScript filter stays
         the one that decides what overlaps and the figures do not move. */
      /* A DD-MM-YYYY string, or a YYYY-MM-DD legacy one, as a date the
         database can compare. `field` is the expression to read, so it
         takes "$startdate" at the top level and "$s.quoteDate" inside a
         $map over slots. Anything that will not parse becomes null, and
         every caller keeps nulls rather than dropping them - the JavaScript
         below stays the thing that decides what overlaps. */
      const asDate = (field) => ({
        $dateFromString: {
          dateString: field,
          format: "%d-%m-%Y",
          onError: {
            $dateFromString: {
              dateString: field,
              format: "%Y-%m-%d",
              onError: null,
            },
          },
        },
      });

      /* The four reads below do not depend on one another, so they go out
         together rather than one after the next. Against Atlas from here
         each costs more in latency than in server time, and run in sequence
         they simply added up. */
      const inventoryPromise = InventoryModel.aggregate([
        { $match: { productId: { $in: productIds } } },
        { $addFields: { _start: asDate("$startdate"), _end: asDate("$enddate") } },
        {
          $match: {
            $or: [
              { _start: null },
              { _end: null },
              { $and: [{ _start: { $lte: end } }, { _end: { $gte: start } }] },
            ],
          },
        },
        { $project: { _start: 0, _end: 0 } },
      ]);

      /* ✅ set this exactly as your DB "pending" value */
      const PENDING_STATUSES = ["pending"];

      const pendingQuotesPromise = Quotationmodel.find({
        status: { $in: PENDING_STATUSES },
        "slots.Products.productId": { $in: productIds },
      })
        .select("quoteId clientId clientName clientNo executivename slots status")
        /* clientNo is blank on a good number of quotations, so the client
           record supplies the phone number as a fallback. */
        .populate({ path: "clientId", select: "phoneNumber name" })
        .lean();

      /**
       * The confirmed orders behind the Blocked figure.
       *
       * This was a plain find, and it was the whole reason the inventory
       * card took five seconds: the index found the 175 matching orders in
       * a millisecond, and then 385KB came back down the wire - 1,175
       * products, when the screen asks about eight, over date ranges that
       * mostly have nothing to do with the window being looked at.
       *
       * The same filtering the JavaScript below does is now done in the
       * database, so what comes back is what is actually wanted: 3.2KB, nine
       * products. The loop below is unchanged and still decides what
       * overlaps - a slot whose dates will not parse is deliberately kept
       * here, exactly as the inventory pre-filter above keeps one, so the
       * figures cannot move.
       *
       * Measured on enquiry 6af6be5d…b468: 3,970ms to 93ms, same totals.
       */
      const idMatch = productIds.flatMap((id) =>
        mongoose.Types.ObjectId.isValid(id)
          ? [new mongoose.Types.ObjectId(String(id)), String(id)]
          : [String(id)]
      );

      const confirmedOrdersPromise = Ordermodel.aggregate([
        {
          $match: {
            orderStatus: "Confirm",
            "slots.products.productId": { $in: idMatch },
          },
        },
        /* Slots outside the window go first - that is what takes 175 orders
           down to 9. */
        {
          $set: {
            slots: {
              $filter: {
                input: { $ifNull: ["$slots", []] },
                as: "s",
                cond: {
                  $let: {
                    vars: {
                      ss: asDate("$$s.quoteDate"),
                      se: asDate("$$s.endDate"),
                    },
                    in: {
                      $or: [
                        { $eq: ["$$ss", null] },
                        { $eq: ["$$se", null] },
                        {
                          $and: [
                            { $lte: ["$$ss", end] },
                            { $gte: ["$$se", start] },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        /* Then the products nobody asked about, and every field of the ones
           that are left except the two the loop below reads. */
        {
          $project: {
            orderId: 1,
            quoteId: 1,
            clientName: 1,
            clientNo: 1,
            executivename: 1,
            orderStatus: 1,
            createdAt: 1,
            slots: {
              $map: {
                input: "$slots",
                as: "s",
                in: {
                  slotName: "$$s.slotName",
                  quoteDate: "$$s.quoteDate",
                  endDate: "$$s.endDate",
                  products: {
                    $map: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$$s.products", []] },
                          as: "p",
                          cond: { $in: ["$$p.productId", idMatch] },
                        },
                      },
                      as: "p",
                      in: {
                        productId: "$$p.productId",
                        quantity: "$$p.quantity",
                        qty: "$$p.qty",
                      },
                    },
                  },
                },
              },
            },
          },
        },
        {
          $set: {
            slots: {
              $filter: {
                input: "$slots",
                as: "s",
                cond: { $gt: [{ $size: "$$s.products" }, 0] },
              },
            },
          },
        },
        { $match: { "slots.0": { $exists: true } } },
      ]);

      /* Only these four fields reach the response; the rest, images above
         all, were a megabyte of nothing. */
      const productsPromise = ProductManagementModel.find({
        _id: { $in: productIds },
      })
        .select(
          "ProductName ProductStock ProductPrice StockAvailable " +
          /* The availability screen groups by subcategory, so it has to come
             back with the row; category alongside it is one short string and
             saves a second lookup when the screen wants to say where the
             product sits. */
          "ProductSubcategory ProductCategory"
        )
        .lean();

      const [inventory, pendingQuotes, confirmedOrders, productsData] =
        await Promise.all([
          inventoryPromise,
          pendingQuotesPromise,
          confirmedOrdersPromise,
          productsPromise,
        ]);

      const overlappingInventory = inventory.filter((item) => {
        const inventoryStartDate = parseDate(item.startdate);
        const inventoryEndDate = parseDate(item.enddate);
        return inventoryStartDate <= end && inventoryEndDate >= start;
      });

      // -----------------------------
      // ✅ 2) NEW: Pending quotation qty per product (ONLY THIS PART IS NEW)
      // -----------------------------

      /* Build map: productId -> pending qty held on the worst single day,
         and alongside it the list of quotations behind it, so the screens
         can show who is holding the stock and not only how much.

         The figure is a per-day peak for the same reason the reserved one
         is: three pending quotations on three different days of a week are
         not all holding the stock at once. Summed, it read as though they
         were, and the screens raise an over-committed warning whenever the
         pending figure passes what is available - so the sum produced that
         warning on windows where nothing was actually over-committed. */
      const pendingSlotsByProduct = {};
      const pendingQuoteDetails = {};

      for (const q of pendingQuotes || []) {
        for (const slot of q.slots || []) {
          const slotStart = parseDate(slot.quoteDate);
          const slotEnd = parseDate(slot.endDate);

          // check overlap with requested date range
          if (!slotStart || !slotEnd) continue;
          if (!(slotStart <= end && slotEnd >= start)) continue;

          for (const p of slot.Products || []) {
            const pid = String(p.productId);
            if (!productIds.includes(pid)) continue;

            const qty = Number(p.qty ?? p.quantity ?? 0);

            /* Shaped like an inventory row so the one availability helper
               can measure these the same way it measures reservations. */
            (pendingSlotsByProduct[pid] = pendingSlotsByProduct[pid] || []).push({
              startdate: slot.quoteDate,
              enddate: slot.endDate,
              reservedQty: qty,
            });

            // One entry per slot: the same quotation can hold a product over
            // two separate date ranges, and those are worth telling apart.
            (pendingQuoteDetails[pid] = pendingQuoteDetails[pid] || []).push({
              quotationId: String(q._id),
              quoteId: q.quoteId || "",
              clientName: q.clientName || (q.clientId && q.clientId.name) || "",
              clientNo: q.clientNo || (q.clientId && q.clientId.phoneNumber) || "",
              executivename: q.executivename || "",
              status: q.status || "",
              quoteDate: slot.quoteDate || "",
              endDate: slot.endDate || "",
              qty,
            });
          }
        }
      }

      // -----------------------------
      // Who is blocking the stock
      // -----------------------------
      /**
       * The blocked figure comes from the inventory rows above, which carry a
       * quantity and a date range and nothing else - no order id - so they
       * cannot say who the reservation is for. The confirmed orders can: an
       * inventory row exists because an order was confirmed, so the orders
       * whose slots overlap this window are the same reservations seen from
       * the other side. For the one checked by hand - White Cane Sofa over
       * 16-11 to 05-12 - the two inventory rows and the two confirmed orders
       * match exactly, quantity for quantity.
       *
       * Built the same way as the pending quotations above, one entry per
       * slot, so the two lists behave alike on screen.
       */
      const blockedOrderDetails = {};

      for (const o of confirmedOrders || []) {
        for (const slot of o.slots || []) {
          const slotStart = parseDate(slot.quoteDate);
          const slotEnd = parseDate(slot.endDate);

          if (!slotStart || !slotEnd) continue;
          if (!(slotStart <= end && slotEnd >= start)) continue;

          for (const p of slot.products || []) {
            const pid = String(p.productId);
            if (!productIds.includes(pid)) continue;

            const qty = Number(p.quantity ?? p.qty ?? 0);

            (blockedOrderDetails[pid] = blockedOrderDetails[pid] || []).push({
              orderDocId: String(o._id),
              /* A fair number of orders carry no orderId of their own; the
                 quotation they came from is what the screens show then. */
              orderId: o.orderId || "",
              quoteId: o.quoteId || "",
              clientName: o.clientName || "",
              clientNo: o.clientNo || "",
              executivename: o.executivename || "",
              status: o.orderStatus || "",
              slotName: slot.slotName || "",
              quoteDate: slot.quoteDate || "",
              endDate: slot.endDate || "",
              qty,
            });
          }
        }
      }

      // -----------------------------
      // ✅ 3) Your existing product stock calculation
      // -----------------------------
      const stock = productsData.map((product) => {
        const inventoryEntries = overlappingInventory.filter(
          (item) => String(item.productId) === String(product._id)
        );

        // const totalReserved = inventoryEntries.reduce(
        //   (sum, entry) => sum + (entry.reservedQty || 0),
        //   0
        // );

        // let availableStock = product.ProductStock;

        // if (inventoryEntries.length > 0) {
        //   availableStock = Math.max(product.ProductStock - totalReserved, 0);
        // }

        /* The worst single day of the window, not the sum across it. The
           rule lives in utils/availability so this screen and the
           per-product check below cannot drift apart again - they had,
           and the per-product one was the wrong half. */
        const maxReserved = peakReservedQty(inventoryEntries, start, end);
        const availableStock = Math.max(product.ProductStock - maxReserved, 0);

        const pendingQuotationQty = peakReservedQty(
          pendingSlotsByProduct[String(product._id)] || [],
          start,
          end
        );

        return {
          productId: product._id,
          productName: product.ProductName,
          productSubcategory: product.ProductSubcategory || "",
          productCategory: product.ProductCategory || "",
          totalStock: product.ProductStock,
          reservedStock: maxReserved,
          availableStock,
          pendingQuotationQty,
          pendingQuotations: pendingQuoteDetails[String(product._id)] || [],
          /* The orders behind reservedStock. Their quantities can add up to
             more than reservedStock, which is the worst single day rather
             than the total across the window - two bookings a fortnight
             apart never hold the stock at the same time. The screen says so
             rather than quietly reconciling them. */
          blockedOrders: blockedOrderDetails[String(product._id)] || [],
          price: product.ProductPrice || 0,
          StockAvailable: product.StockAvailable,
        };
      });

      return res.status(200).json({ stock });
    } catch (error) {
      console.error("Error fetching inventory:", error);
      return res
        .status(500)
        .json({ message: "Failed to fetch inventory.", error: error.message });
    }
  }


  async getAvailableStockByProductId(req, res) {
    console.log("➡️ Inside getAvailableStockByProductId");

    const { startDate, endDate, productId } = req.query;
    console.log("startdate: ", startDate)
    console.log("endDate: ", endDate)
    console.log("productId: ", productId)

    try {
      if (!startDate || !endDate || !productId) {
        return res.status(400).json({
          message: "Start date, end date, and productId are required.",
        });
      }

      // this works if startDate fromat is MM/DD/YYYY
      // const start = parseDate(startDate.trim());
      // const end = parseDate(endDate.trim());

      // // if date format is DD/MM/YYYY
      // const start = startDate.trim();
      // const end = endDate.trim();

      /* parseDate, not moment, so this agrees with /filter to the day. */
      const start = parseDate(startDate.trim());
      const end = parseDate(endDate.trim());

      if (!start || !end || isNaN(start) || isNaN(end)) {
        return res.status(400).json({
          message: "Start date and end date must be DD-MM-YYYY.",
        });
      }

      // Get the product details
      const product = await ProductManagementModel.findById(productId).lean();
      if (!product) {
        return res.status(404).json({ message: "Product not found." });
      }
      // Fetch all inventory for the product
      const inventory = await InventoryModel.find({ productId }).lean();

      // console.log("inventory: ", inventory)

      /* The overlap test and the per-day peak both live in the helper, so

      // console.log("overlappingInventory1: ", overlappingInventory1)

      // return

      // // Fetch inventory entries overlapping with the given date range
      // const overlappingInventory = await InventoryModel.find({
      //   productId,
      //   $or: [
      //     { startdate: { $lte: end }, enddate: { $gte: start } },
      //     { startdate: { $lte: start }, enddate: { $gte: start } },
      //   ],
      // });

      /* Summing every overlapping reservation was the bug this replaces.
         Stock comes back between bookings, so 8 chairs out on the 21st and 8
         out on the 22nd is 8 held over 21-23, not 16. Booking a range has to
         clear its busiest single day, which is what the helper returns. */
      const availableStock = availableOverRange(
        product.ProductStock,
        inventory,
        start,
        end
      );

      console.log("available stock: ", availableStock);

      return res.status(200).json({ productId, availableStock });

    } catch (error) {
      console.error("❌ Error in getAvailableStock:", error);
      return res.status(500).json({ message: "Internal server error", error: error.message });
    }
  }

  // async getinventorydataprroduct(req, res) {
  //   const { slot, startdate, enddate } = req.body;
  //   console.log(slot, startdate, enddate, "Request Data");

  //   try {
  //     const inventory = await InventoryModel.find({
  //       slot: slot,
  //       startdate: startdate,
  //       enddate: enddate,
  //     }).populate("productId", "ProductName");

  //     if (!inventory) {
  //       return res.status(404).json({ error: "No inventory found" });
  //     }

  //     res.status(200).json({ inventory });
  //   } catch (error) {
  //     console.error("Error fetching inventory by slot/date:", error);
  //     res.status(500).json({ error: "Internal server error" });
  //   }
  // }

  // async getinventorydataprroduct(req, res) {
  //   const { slot, startdate, enddate } = req.body;
  //   console.log(slot, startdate, enddate, "Request Data");

  //   try {
  //     const allProducts = await ProductManagementModel.find({});
  //     const inventoryList = await InventoryModel.find({
  //       slot,
  //       startdate,
  //       enddate,
  //     });

  //     const inventoryMap = {};
  //     inventoryList.forEach((inv) => {
  //       inventoryMap[inv.productId] = {
  //         reservedQty: inv.reservedQty,
  //         availableQty: inv.availableQty,
  //       };
  //     });

  //     const mergedData = allProducts.map((product) => {
  //       const inventoryData = inventoryMap[product._id.toString()];
  //       return {
  //         ...product._doc,
  //         reservedQty: inventoryData?.reservedQty || 0,
  //         availableQty: inventoryData?.availableQty || 0,
  //       };
  //     });

  //     return res.status(200).json({ inventory: mergedData });
  //   } catch (error) {
  //     console.error("Error merging inventory with products:", error);
  //     res.status(500).json({ error: "Internal Server Error" });
  //   }
  // }

  async getinventorydataprroduct(req, res) {
    const { slot, startdate, enddate } = req.body;
    console.log(slot, startdate, enddate, "Request Data");

    try {
      const allProducts = await ProductManagementModel.find({});
      const inventoryList = await InventoryModel.find({
        slot,
        startdate,
        enddate,
      });

      const inventoryMap = {};
      inventoryList.forEach((inv) => {
        inventoryMap[inv.productId] = {
          reservedQty: inv.reservedQty,
          availableQty: inv.availableQty,
        };
      });

      const mergedData = allProducts.map((product) => {
        const productIdStr = product._id.toString();
        const inventoryData = inventoryMap[productIdStr];

        return {
          ...product._doc,
          reservedQty: inventoryData?.reservedQty || 0,
          availableQty:
            (inventoryData?.availableQty ?? product.StockAvailable) || 0,
        };
      });

      return res.status(200).json({ inventory: mergedData });
    } catch (error) {
      console.error("Error merging inventory with products:", error);
      res.status(500).json({ error: "Internal Server Error" });
    }
  }
}

const inventoryController = new Inventory();
module.exports = inventoryController;

