const mongoose = require("mongoose");
const Enquirymodel = require("../model/enquiry");
const listCache = require("../utils/listCache");
const listFields = require("../utils/listFields");
const monthFilter = require("../utils/monthFilter");
const { readPaging, tellPaging } = require("../utils/listPage");
const Counter = require("../model/getNextSequence");
const Inventory = require("../model/inventory");
const Clientmodel = require("../model/clients");
const Quotationmodel = require("../model/quotations");
const ProductManagementModel = require("../model/product");
const { compareDates } = require("../utils/dateString");
const { resolveClientName } = require("../utils/resolveClientName");
const { grownTotal } = require("../utils/propagateProduct");
const OrderModel = require("../model/order"); // ✅ update if your model file name is orders/orderModel
const moment = require("moment");
const Order = require("../model/order"); // ✅ adjust path to your Order model

/**
 * How far each of these enquiries got, as one word per enquiry.
 *
 * An enquiry's own `status` only says whether a quotation exists, so a job
 * that was confirmed and one that was called off both read as "sent". The
 * answer lives one and two documents further on - the quotation raised from
 * the enquiry, and the order raised from that quotation - so both are read
 * here and folded into a single stage.
 *
 * Returns a Map of enquiryId (as a string) -> "pending" | "sent" |
 * "confirmed" | "cancelled". An enquiry with no quotation is absent from the
 * map, which the caller reads as "pending".
 */
/* The stage rule moved to utils/enquiryStage.js, because the background
   refresh that keeps the list warm has to apply the same one - two copies of
   "is this enquiry confirmed" is exactly the pair that drifts. */
const {
  stageByEnquiry: pipelineStageByEnquiry,
  /* Named apart from the local `withStage` further down, which is a list of
     rows rather than the function that builds one. */
  withStage: attachStage,
} = require("../utils/enquiryStage");

class Enquiry {

  async createEnquiry(req, res) {
    const {
      clientId,
      executiveId,
      enquiryDate,
      enquiryTime,
      endDate,
      clientName,
      executivename,
      clientNo,
      address,
      products,
      category,
      status,
      GrandTotal,
      adjustments,
      discount,
      termsandCondition,
      GST,
      placeaddress,
    } = req.body;

    console.log(`createEnquiry clientId: `, clientId);

    console.log(placeaddress);

    const areDatesValid = compareDates(endDate, enquiryDate)
    if (!areDatesValid) {
      return res.status(400).json({ message: "Dismantle Date must be same or less than Delivery Date" })
    }

    try {

      /* Before anything else, and before the enquiryId counter is spent: a
         caller that sends no client name gets it looked up from clientId.
         Without this the enquiry is saved nameless and reads "Unnamed client"
         on every screen from then on. */
      const resolvedClientName = await resolveClientName(clientName, clientId);
      if (!resolvedClientName) {
        return res.status(400).json({
          message:
            "Client name is missing and could not be found from the selected client. Please log out, log in again and retry.",
        });
      }

      const processedProducts = products.map((product, index) => {
        console.log(`product: `, product);
        const qty = parseInt(product.qty, 10);
        const price = parseInt(product.price, 10);
        const total = parseInt(product.total, 10);

        // Validate qty
        if (isNaN(qty) || qty <= 0) {
          // return res.status(400).json({ message: `Invalid quantity in ${product.ProductName}. Must be a number greater than 0.` });
          // throw new Error(`Invalid quantity in ${product.name}. Qty Must be > 0.`);
          throw new Error(`Each product must have quantity of at least 1`);
        }

        return {
          ...product,
          qty,
          price,
          total,
        };
      });


      // console.log(`processedProducts products: `, processedProducts);

      // const latestCustomer = await Enquirymodel.findOne()
      //   .sort({ enquiryId: -1 })
      //   .exec();
      // const latestEquiry = latestCustomer ? latestCustomer.enquiryId : 0;
      // const newEquiry = latestEquiry + 1;
      const enquiryId = await Counter?.getNextSequence("enquiryId");

      let updatedExecutiveId = executiveId;
      if (executiveId === "") {
        updatedExecutiveId = null;
      }

      const clientIdObj = new mongoose.Types.ObjectId(clientId);
      console.log(`clientIdObj: `, clientIdObj);



      // return res.status(400).json({ message: 'working on enquiry' })

      // Create a new Enquiry with the incremented enquiryId
      const newEnquiry = new Enquirymodel({
        clientId,
        executiveId: updatedExecutiveId,
        enquiryId,
        clientName: resolvedClientName,
        executivename,
        endDate,
        products: processedProducts,
        clientNo,
        address,
        category,
        enquiryDate,
        enquiryTime,
        termsandCondition,
        GrandTotal,
        adjustments,
        discount,
        GST,
        status,
        placeaddress,
      });

      // Save the new Enquiry to the database
      const savedEnquiry = await newEnquiry.save();
      // console.log(`savedEnquiry: `, savedEnquiry);

      if (savedEnquiry) {
        return res.json({ success: "Enquiry created successfully" });
      }
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: error.message || "Failed to create Enquiry" });
    }
  }

  /**
   * Correct the enquiry address in place.
   *
   * The address is typed once when the enquiry is raised and is wrong
   * often enough - a venue changes, or it was entered in a hurry - that
   * reopening the whole update form to fix one line was the slow way round.
   * This writes that one field and nothing else.
   */
  async updateAddress(req, res) {
    try {
      const { enquiryId, address } = req.body;

      if (!enquiryId) {
        return res.status(400).json({ message: "enquiryId is required" });
      }

      const clean = String(address ?? "").trim();

      /* Blank is refused rather than stored: every screen, the invoice and
         the order sheet print this, and an address cleared by accident is
         worse than one left wrong. */
      if (!clean) {
        return res.status(400).json({ message: "Address cannot be empty" });
      }
      if (clean.length > 500) {
        return res.status(400).json({ message: "Address is too long" });
      }

      const updated = await Enquirymodel.findByIdAndUpdate(
        enquiryId,
        { $set: { address: clean } },
        { new: true }
      );

      if (!updated) {
        return res.status(404).json({ message: "Enquiry not found" });
      }

      return res.status(200).json({
        message: "Address updated successfully",
        address: clean,
        updatedEnquiry: updated,
      });
    } catch (err) {
      console.error("updateAddress error:", err);
      return res.status(500).json({ message: "Server error" });
    }
  }

  async updateEnquiries(req, res) {
    let { id } = req.params;
    let { GrandTotal, adjustments, discount, GST, hasBeenUpdated } = req.body;
    console.log(GrandTotal, adjustments, discount, GST);
    try {
      const enquiry = await Enquirymodel.findByIdAndUpdate({ _id: id });
      if (GrandTotal !== undefined) enquiry.GrandTotal = GrandTotal;
      if (adjustments !== undefined) enquiry.adjustments = adjustments;
      if (discount !== undefined) enquiry.discount = discount;
      if (GST !== undefined) enquiry.GST = GST;
      if (hasBeenUpdated !== undefined) enquiry.hasBeenUpdated = true;

      const updatedEnquiry = await enquiry.save();
      console.log(updatedEnquiry, "wrwwy9");
      return res
        .status(200)
        .json({ success: "Enquiry updated successfully", updatedEnquiry });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: "Failed to update Enquiry" });
    }
  }

  async getTotalAndTodayEnquiryCount(req, res) {
    try {
      // Get the current date and set the time to the start of the day
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);

      // Get the current date and set the time to the end of the day
      const endOfDay = new Date();
      endOfDay.setHours(23, 59, 59, 999);

      // Count the total number of documents
      let totalEnquiryCount = await Enquirymodel.countDocuments({});

      // Count the number of documents created today
      let todayEnquiryCount = await Enquirymodel.countDocuments({
        createdAt: {
          $gte: startOfDay,
          $lt: endOfDay,
        },
      });

      return res.json({
        totalEnquiryCount: totalEnquiryCount,
        todayEnquiryCount: todayEnquiryCount,
      });
    } catch (error) {
      return res
        .status(500)
        .json({ error: "Failed to retrieve Enquiry counts" });
    }
  }

  async updateenquiryfollowup(req, res) {
    let { followupStatus } = req.body;
    let enquiryId = req.params.id;

    try {
      const enquiryData = await Enquirymodel.findOneAndUpdate(
        { _id: enquiryId },
        { followupStatus: followupStatus }
      );

      if (enquiryData) {
        return res.status(200).json({ success: "updated succesfully" });
      }
    } catch (error) {
      console.error("Something went wrong", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }

  async getEnquiryaggredata(req, res) {
    const id = req.params.id;

    try {
      const Data = await Enquirymodel.find({ _id: id });

      if (Data.length > 0) {
        return res.json({ EnquiryData: Data });
      } else {
        return res.status(404).json({ error: "No data found" });
      }
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: "Failed to retrieve data" });
    }
  }

  /* ?limit and ?page paginate; ?full=1 returns every field. With neither,
     the response is the same bare array it always was. */
  async allEnquiry(req, res) {
    try {
      /* limit is capped - see utils/listPage.js - so ?limit=100000 can no
         longer ask the database for everything it has. */
      const { limit, page } = readPaging(req);
      const full = String(req.query.full || "") === "1";
      const LIST_FIELDS = listFields.ENQUIRIES;

      /* The calendar has always sent ?month=2026-11 and this has always
         ignored it, so every month drew the same 1,800 enquiries and the
         cards headed "November 2026" counted all time. */
      const month = monthFilter("enquiryDate", req.query.month);

      /* A save that is still being folded into the cached list finishes in a
         few milliseconds; wait for it, so the screen the Create page sends the
         user to shows the row it has just saved. Returns at once when nothing
         is in flight. */
      await listCache.settled(listCache.KEYS.enquiries);

      const isDefaultCall = !limit && !full && !month;
      const hit = !limit && !full ? listCache.get(listCache.KEYS.enquiries) : null;

      if (isDefaultCall && hit) {
        tellPaging(res, { total: hit.length, page: 1, limit: 0 });
        return res.status(200).json(hit);
      }

      /* A month is answered from that same cached list rather than by asking
         Mongo again: the query cannot use an index and takes about 1.3s,
         where narrowing the copy already in memory takes about a
         millisecond - and is exactly as fresh as the list screens, which
         read the same copy. */
      if (month && hit) {
        const matches = monthFilter.monthMatcher("enquiryDate", req.query.month);
        const rows = hit.filter(matches);
        tellPaging(res, { total: rows.length, page: 1, limit: 0 });
        return res.status(200).json(rows);
      }

      const q = Enquirymodel.find(month || {})
        .populate("executiveId", "name")
        .sort({ _id: -1 });
      if (!full) q.select(LIST_FIELDS);
      if (limit > 0) q.skip((page - 1) * limit).limit(limit);
      const rows = await q.lean();

      /* Each row carries how far it got, so the screens do not have to work
         it out by downloading every quotation and every order first - which
         is why the status filters used to read zero for several seconds
         after the page opened. */
      const enquiryData = await attachStage(rows);

      if (isDefaultCall) listCache.set(listCache.KEYS.enquiries, enquiryData);

      /* With a limit the page cannot say how many there are, so it is
         counted - an indexed count, not a second read of the rows. */
      const total = limit > 0
        ? await Enquirymodel.countDocuments(month || {})
        : enquiryData.length;
      tellPaging(res, { total, page, limit });

      return res.status(200).json(enquiryData);
    } catch (error) {
      console.error("Something went wrong", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }

  async getMyEnquiries(req, res) {
    const { id } = req.params;
    try {
     const enquiryData = await Enquirymodel.find({ clientId: id })
  .sort({ createdAt: -1 })
  .lean();
      console.log("getMyEnquiries enquiryData: ", enquiryData.map(item => item.enquiryId));

      if (enquiryData) {
        /* The client's own screens show how far each enquiry got, which the
           enquiry document alone cannot say. Two indexed reads, scoped to
           the enquiries just fetched. */
        const stages = await pipelineStageByEnquiry(
          enquiryData.map((e) => e.enquiryId).filter((x) => x != null)
        );

        const withStage = enquiryData.map((e) => ({
          ...e,
          pipelineStatus: stages.get(String(e.enquiryId ?? "")) || "pending",
        }));

        return res.status(200).json({ enquiryData: withStage });
      }

      res.json(enquiryData)
    } catch (error) {
      console.error("Something went wrong", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }

  // async getEnquiryById(req, res) {
  //   const { id } = req.params;
  //   try {
  //     const enquiryData = await Enquirymodel.findOne({ _id: id });
  //     // console.log("enquirydata: ", enquiryData)

  //     const enrichedWithProducts = await Promise.all(
  //       enquiryData.products.map(async (product) => {
  //         // Fetch the product from ProductManagementModel using the productId
  //         const productData = await ProductManagementModel.findOne({ _id: product.productId });

  //         // Log the productData to debug
  //         // console.log("Product Data: ", productData);

  //         // If the product exists, extract the stock; otherwise, default to 0 stock
  //         const productStock = productData ? productData.ProductStock : 0;

  //         // Return the enriched product with updated stock
  //         return {
  //           ...product,          // Spread the existing product data
  //           stock: productStock, // Inject the stock value into the product
  //         };
  //       })
  //     );

  //     enquiryData.products = enrichedWithProducts;

  //     // console.log("enquirudata*********************: ", enquiryData)




  //     if (enquiryData.clientId) {
  //       // Fetch client info using clientId from enquiryData
  //       const clientDetails = await Clientmodel.findById(enquiryData.clientId);
  //       // console.log("clientData: ", clientData)

  //       // Add client info to response
  //       const enrichedResponse = {
  //         ...enquiryData.toObject(),  // convert Mongoose doc to plain object
  //         clientDetails   // add full client object or select fields
  //       };
  //       // console.log("enquiry client enrichedResponse: ", enrichedResponse)

  //       if (enquiryData.status === "sent") {
  //         const quotationData = await Quotationmodel.findOne({ enquiryId: enquiryData.enquiryId });
  //         console.log(`quotationData: `, quotationData);

  //         const quotationEnrichedResponse = {
  //           ...enquiryData.toObject(),  // convert Mongoose doc to plain object
  //           clientDetails,   // add full client object or select fields
  //           quotationData
  //         };
  //         // console.log("enquiry quotation enriched: ", quotationEnrichedResponse)
  //         return res.status(200).json({ enrichedResponse: quotationEnrichedResponse });
  //       }

  //       if (enquiryData && clientDetails) {
  //         return res.status(200).json({ enrichedResponse });
  //       }
  //     }


  //     if (enquiryData) {
  //       return res.status(200).json({ enrichedResponse: enquiryData });
  //     }
  //   } catch (error) {
  //     console.error("Something went wrong", error);
  //     return res.status(500).json({ error: "Internal server error" });
  //   }
  // }

  async getEnquiryById(req, res) {
    const { id } = req.params;

    try {
      const enquiryData = await Enquirymodel.findById(id)
        .populate({
          path: "clientId",
          select: "_id phoneNumber name email", // ✅ only these fields
        })
        .populate({
          path: "executiveId",
          select: "-password",
        });

      if (!enquiryData) {
        return res.status(404).json({ error: "Enquiry not found" });
      }

      // ✅ Enrich enquiry products with latest ProductStock
      const enrichedWithProducts = await Promise.all(
        (enquiryData.products || []).map(async (product) => {
          try {
            const productData = await ProductManagementModel.findById(product.productId).lean();
            const productStock = productData ? Number(productData.ProductStock || 0) : 0;
            return { ...product, stock: productStock };
          } catch (e) {
            return { ...product, stock: 0 };
          }
        })
      );

      enquiryData.products = enrichedWithProducts;

      // ✅ quotationData full (keep)
      let quotationData = null;

      // ✅ only return orderSlots
      let orderSlots = [];
      let hasConfirmedOrder = false;
      /* The order's own state, so the screen can tell a quote that was
         cancelled from one still waiting for an answer. */
      let orderStatus = null;

      /* The quotation this enquiry raised, if there is one. The enquiry's
         own `status` is not consulted: it stays "sent" after a quotation is
         deleted, so it over-claims. */
      quotationData = await Quotationmodel.findOne({
        enquiryId: enquiryData.enquiryId,
      }).lean();

      if (quotationData?.quoteId) {
        /* Every order on this quote, newest first. A confirmed one wins over
           a cancelled one, so a quote re-confirmed after being called off
           reads as confirmed. */
        const orderDocs = await Order.find({
          quoteId: quotationData.quoteId,
        })
          .select("slots orderStatus")
          .sort({ _id: -1 })
          .lean();

        const DONE = ["confirm", "approved", "completed"];
        const confirmed = orderDocs.find((o) =>
          DONE.includes(String(o.orderStatus || "").toLowerCase())
        );

        if (confirmed) {
          orderSlots = confirmed.slots || [];
          hasConfirmedOrder = true;
          orderStatus = confirmed.orderStatus;
        } else if (orderDocs.length) {
          orderStatus = orderDocs[0].orderStatus;
        }
      }

      const enrichedResponse = {
        ...enquiryData.toObject(),

        // ✅ IMPORTANT: use populated objects here
        clientDetails: enquiryData.clientId || null,
        executiveDetails: enquiryData.executiveId || null,

        quotationData,
        orderSlots,
        orderStatus,
        hasConfirmedOrder,
      };

      return res.status(200).json({ enrichedResponse });
    } catch (error) {
      console.error("Something went wrong", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }



  async postdeleteEnquiry(req, res) {
    const { id } = req.params;
    try {
      const data = await Enquirymodel.deleteOne({ _id: id });
      if (data.deletedCount > 0) {
        /* Out of the cached list straight away. The refresh the route starts
           when this response finishes would get there too, but twelve seconds
           later - long enough to open the list and see the row still on it. */
        listCache.remove(listCache.KEYS.enquiries, id);
        return res.json({ success: "Successfully deleted" });
      } else {
        return res.status(404).json({ error: "Enquiry not found" });
      }
    } catch (error) {
      return res.status(500).json({ error: "Failed to delete Enquiry" });
    }
  }

  // async updateEnquiry(req, res) {
  //   try {
  //     const id = req.params.id; // Extract enquiry ID from the URL
  //     const updateData = req.body; // Extract fields to update from the request body

  //     // Log received data for debugging
  //     console.log("Enquiry ID:", id);
  //     console.log("Update Data:", updateData);

  //     // Validate required fields
  //     if (!id) {
  //       return res.status(400).json({ error: "Enquiry ID is required" });
  //     }

  //     // Perform the update operation
  //     const updatedEnquiry = await Enquirymodel.findOneAndUpdate(
  //       { _id: id }, // Query condition: Match by ID
  //       updateData, // Update operation: Use the received fields to update
  //       { new: true } // Return the updated document
  //     );

  //     if (updatedEnquiry) {
  //       return res.status(200).json({
  //         success: true,
  //         message: "Enquiry updated successfully",
  //         enquiry: updatedEnquiry,
  //       });
  //     } else {
  //       return res.status(404).json({ error: "Enquiry not found" });
  //     }
  //   } catch (error) {
  //     console.error("Error in updateEnquiry:", error);
  //     return res.status(500).json({ error: "Internal Server Error" });
  //   }
  // }


  async updateEnquiry(req, res) {
    try {
      const id = req.params.id;
      const updateData = { ...req.body };

      if (!id) return res.status(400).json({ error: "Enquiry ID is required" });

      // ✅ executiveId optional: if empty => remove it
      if (updateData.executiveId === "" || updateData.executiveId === null || updateData.executiveId === undefined) {
        delete updateData.executiveId;
      } else {
        // if provided => must be valid ObjectId
        if (!mongoose.Types.ObjectId.isValid(updateData.executiveId)) {
          return res.status(400).json({ error: "Invalid executiveId" });
        }
      }

      // Optional: if you allow clientId update, validate it too
      if (updateData.clientId && !mongoose.Types.ObjectId.isValid(updateData.clientId)) {
        return res.status(400).json({ error: "Invalid clientId" });
      }

      /* This handler $sets whatever it is given, so an edit form that sends a
         blank client name would wipe the one already on the record. Look it
         up instead, and if even that comes back empty, drop the key so the
         stored name survives untouched - an edit should never be able to
         leave an enquiry nameless. */
      if ("clientName" in updateData) {
        const resolved = await resolveClientName(
          updateData.clientName,
          updateData.clientId || (await Enquirymodel.findById(id).select("clientId").lean())?.clientId
        );
        if (resolved) updateData.clientName = resolved;
        else delete updateData.clientName;
      }

      const updatedEnquiry = await Enquirymodel.findOneAndUpdate(
        { _id: id },
        { $set: updateData },
        { new: true, runValidators: true }
      );

      if (!updatedEnquiry) return res.status(404).json({ error: "Enquiry not found" });

      return res.status(200).json({
        success: true,
        message: "Enquiry updated successfully",
        enquiry: updatedEnquiry,
      });
    } catch (error) {
      console.error("Error in updateEnquiry:", error);
      return res.status(500).json({ error: "Internal Server Error" });
    }
  }
  async addProductsToEnquiry(req, res) {
    const { id, products, adjustment = 0 } = req.body;
    // console.log("Request Body: ", req.body);
    console.log("products: ", products);

    try {
      // Find the enquiry by clientId
      const enquiry = await Enquirymodel.findOne({ _id: id });

      if (!enquiry) {
        return res.status(404).json({ error: "Enquiry not found" });
      }

      // Validate products array
      if (!Array.isArray(products) || products.length === 0) {
        return res
          .status(400)
          .json({ error: "Products must be a non-empty array" });
      }

      // Merge or add products
      // Merge or add products
      products.forEach((newProduct) => {
        const existingIndex = enquiry.products.findIndex(
          (p) => String(p.productId) === String(newProduct.productId)
        );

        if (existingIndex !== -1) {
          const existing = enquiry.products[existingIndex];
          existing.qty += newProduct.qty;
          existing.total = existing.qty * existing.price;
        } else {
          enquiry.products.push(newProduct);
        }
      });


      // Recalculate grand total
      const productTotal = enquiry.products.reduce(
        (sum, product) => sum + product.price * product.qty,
        0
      );

      // // Append new products to the existing products array
      // enquiry.products = [...(enquiry.products || []), ...products];

      // // Calculate the new grand total
      // const productTotal = enquiry.products.reduce(
      //   (sum, product) => sum + product.price * product.quantity,
      //   0
      // );
      const updatedGrandTotal = Math.max(0, productTotal - adjustment || 0);

      // Update enquiry fields
      enquiry.grandTotal = updatedGrandTotal;
      enquiry.adjustment = adjustment;

      // Save the updated enquiry
      const updatedEnquiry = await enquiry.save();
      console.log("Updated Enquiry: ", updatedEnquiry?.products.map((p) => p.name));

      return res.status(200).json({
        success: "Products added successfully",
        data: updatedEnquiry,
      });
    } catch (error) {
      console.error("Error adding products to enquiry:", error.message);
      return res
        .status(500)
        .json({ error: "Failed to add products to Enquiry" });
    }
  }

  async updateProductData(req, res) {
    const { id } = req.params; // Enquiry ID
    const { productId, quantity, price, productName } = req.body; // Product ID and updated quantity

    try {
      // Find the enquiry document
      // const enquiry = await Enquirymodel.findOne({ _id: id });
      const enquiry = await Enquirymodel.findOne({ enquiryId: id });

      console.log("enquiry productId, quantity,price: ", productId, quantity, price, productName)

      if (!enquiry) {
        return res.status(404).json({ error: "Enquiry not found" });
      }

      // Find the product in the products array
      const productIndex = enquiry.products.findIndex(
        (product) => product.productId === productId
      );

      if (productIndex === -1) {
        const newProduct = {
          productId: productId,
          name: productName,
          qty: quantity,
          price: price || 0, // Default to 0 if price is not provided
          total: quantity * (price || 0), // Calculate total based on quantity and price
        };

        // Add the new product to the products array
        enquiry.products.push(newProduct);

        // Recalculate GrandTotal (sum of all product totals)
        const newGrandTotal = enquiry.products.reduce(
          (sum, product) => sum + product.total,
          0
        );

        // Save the updated enquiry document
        const updatedEnquiry = await Enquirymodel.findOneAndUpdate(
          { enquiryId: id },
          {
            $push: { products: newProduct },
            $set: { GrandTotal: newGrandTotal },
          },
          { new: true } // Return the updated document
        );

        console.log("Updated Enquiry: ", updatedEnquiry);

        return res.status(200).json({
          success: "Product created and GrandTotal updated successfully",
          data: updatedEnquiry,
        });
      }


      // Update quantity and total for the selected product
      enquiry.products[productIndex].qty = quantity;
      enquiry.products[productIndex].total =
        quantity * enquiry.products[productIndex].price;

      console.log("enquiry: ", enquiry)

      // Recalculate GrandTotal (sum of all product totals)
      const newGrandTotal = enquiry.products.reduce(
        (sum, product) => sum + product.total,
        0
      );

      // Update the document in the database
      const updatedEnquiry = await Enquirymodel.findOneAndUpdate(
        { enquiryId: id, "products.productId": productId },
        {
          $set: {
            "products.$.qty": quantity,
            "products.$.total": quantity * enquiry.products[productIndex].price,
            "GrandTotal": newGrandTotal
          }
        },
        { new: true } // Return the updated document
      );

      console.log("updatedEnquiry: ", updatedEnquiry)

      return res.status(200).json({
        success: "Product quantity and GrandTotal updated successfully",
        data: updatedEnquiry,
      });

    } catch (error) {
      console.error("Error updating products in enquiry:", error.message);
      return res
        .status(500)
        .json({ error: "Failed to update product in Enquiry" });
    }
  }

  async deleteProductFromEnquiry(req, res) {
    const { id } = req.params;
    const { productId } = req.body;
    console.log("productId: ", productId)

    try {
      // Find the enquiry document
      const enquiry = await Enquirymodel.findOne({ enquiryId: id });

      if (!enquiry) {
        return res.status(404).json({ error: "Enquiry not found" });
      }

      const updatedProducts = enquiry.products.filter(
        (product) => product.productId !== productId
      );

      if (updatedProducts.length === enquiry.products.length) {
        return res.status(404).json({ error: "Product not found in enquiry" });
      }

      /**
       * The total shrinks by what the removed line was worth; it is not
       * re-added from scratch.
       *
       * Setting GrandTotal to the sum of the remaining lines, which is what
       * this did, throws the GST away. On an enquiry GST is held as a rupee
       * amount that sits inside GrandTotal - 4,000 of lines plus 720 of GST
       * is stored as 4,720 - and 572 of the 1,906 enquiries carry one. For
       * every one of those, deleting any product also quietly deleted the
       * tax off the whole enquiry.
       *
       * So the line is taken off at the rate this enquiry already charges,
       * and the GST figure is reduced by that line's share of it.
       */
      const num = (v) => Number(v) || 0;

      const removed = enquiry.products
        .filter((product) => product.productId === productId)
        .reduce((sum, product) => sum + num(product.total), 0);

      const linesBefore = enquiry.products.reduce(
        (sum, product) => sum + num(product.total),
        0
      );

      const gstRate = linesBefore > 0 ? num(enquiry.GST) / linesBefore : 0;
      const newGST = gstRate > 0 ? Math.round(num(enquiry.GST) - removed * gstRate) : num(enquiry.GST);

      /* grownTotal with a negative line is the same arithmetic in reverse:
         the GST already in the total is the part that must not scale. */
      let newGrandTotal = grownTotal(enquiry.GrandTotal, linesBefore, -removed, {
        fixed: num(enquiry.GST),
        discountPercent: num(enquiry.discount),
        gstPercent: 0,
      });
      newGrandTotal = Math.round(newGrandTotal - removed * gstRate);

      /* Never below what is left on the enquiry plus its tax. */
      const floor = updatedProducts.reduce((sum, p) => sum + num(p.total), 0);
      if (newGrandTotal < floor) newGrandTotal = Math.round(floor + newGST);

      // Update the enquiry document
      const updatedEnquiry = await Enquirymodel.findOneAndUpdate(
        { enquiryId: id },
        {
          $set: {
            products: updatedProducts,
            GrandTotal: newGrandTotal,
            GST: newGST,
          }
        },
        { new: true } // Return the updated document
      );

      return res.status(200).json({
        success: "Product removed successfully",
        data: updatedEnquiry,
      });

    } catch (error) {
      console.error("Error removing product from enquiry:", error.message);
      return res
        .status(500)
        .json({ error: "Failed to remove product from enquiry" });
    }
  }

  async addProductToEnquiry(req, res) {
    const { id } = req.params;
    const { productId, productName, quantity, price, StockAvailable } = req.body;
    console.log(price, "price")
    console.log("id not fount");
    try {
      const enquiry = await Enquirymodel.findOne({ _id: id });

      if (!enquiry) {
        return res.status(404).json({ error: "Enquiry not found" });
      }

      const existingProduct = enquiry.products.find(
        (product) => product.productId === productId
      );

      if (existingProduct) {
        return res.status(400).json({ error: "Product already exists in enquiry" });
      }
      const numericPrice = Number(price) || 0;
      const numericQuantity = Number(quantity) || 0;
      const totalPrice = numericPrice * numericQuantity;

      const newProduct = {
        productId,
        productName,
        quantity: numericQuantity, // ✅ Ensure numeric value
        price: numericPrice,
        total: totalPrice,
        StockAvailable,
      };

      // Push the new product into the products array
      enquiry.products.push(newProduct);

      // Recalculate GrandTotal (sum of all product totals)
      const newGrandTotal = enquiry.products.reduce(
        (sum, product) => sum + product.total,
        0
      );

      // Update the enquiry document
      const updatedEnquiry = await Enquirymodel.findOneAndUpdate(
        { _id: id },
        {
          $set: { GrandTotal: newGrandTotal },
          $push: { products: newProduct }, // Add the new product to the array
        },
        { new: true } // Return the updated document
      );

      return res.status(200).json({
        success: "New product added successfully and GrandTotal updated",
        data: updatedEnquiry,
      });

    } catch (error) {
      console.error("Error adding product to enquiry:", error.message);
      return res.status(500).json({ error: "Failed to add product to enquiry" });
    }
  }

  // by sonali
 async getRelatedEnquiriesByQuotationId(req, res) {
  try {
    const quotationId = req.query.quotationId;

    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(5, Number(req.query.limit || 20)));
    const skip = (page - 1) * limit;

    if (!quotationId || !mongoose.Types.ObjectId.isValid(quotationId)) {
      return res.status(400).json({ message: "Valid quotationId (Mongo ObjectId) is required" });
    }

    // 1) Find quotation by mongo _id
    const quotation = await Quotationmodel.findById(quotationId).lean();
    if (!quotation) return res.status(404).json({ message: "Quotation not found" });

    // ✅ this enquiry must be skipped
    const skipEnquiryId = quotation.enquiryId; // Number
    // If your quotation sometimes doesn't have enquiryId, keep it null-safe
    const shouldSkip = typeof skipEnquiryId === "number" && !Number.isNaN(skipEnquiryId);

    const slots = Array.isArray(quotation.slots) ? quotation.slots : [];
    if (slots.length === 0) {
      return res.status(200).json({
        quotationId,
        total: 0,
        page,
        limit,
        data: [],
        message: "Quotation has no slots to match",
      });
    }

    // 2) Collect unique (quoteDate,endDate) pairs from slots
    const slotPairs = slots
      .map((s) => ({
        quoteDate: s?.quoteDate ? String(s.quoteDate) : null,
        endDate: s?.endDate ? String(s.endDate) : null,
      }))
      .filter((x) => x.quoteDate && x.endDate);

    if (slotPairs.length === 0) {
      return res.status(200).json({
        quotationId,
        total: 0,
        page,
        limit,
        data: [],
        message: "Quotation slots missing quoteDate/endDate",
      });
    }

    // 3) Collect all productIds from slots.Products[]
    const slotProductIds = slots
      .flatMap((s) => (Array.isArray(s.Products) ? s.Products : []))
      .map((p) => (p?.productId != null ? String(p.productId) : null))
      .filter(Boolean);

    const uniqueProductIds = [...new Set(slotProductIds)];

    if (uniqueProductIds.length === 0) {
      return res.status(200).json({
        quotationId,
        total: 0,
        page,
        limit,
        data: [],
        message: "Quotation slots have no products to match",
      });
    }

    // 4) Build $or for matching enquiry date pairs
    const dateOr = slotPairs.map((p) => ({
      enquiryDate: p.quoteDate,
      endDate: p.endDate,
    }));

    // 5) Aggregate enquiries: match dates + overlap products + paginate
    const pipeline = [
      {
        $match: {
          $or: dateOr,
          ...(shouldSkip ? { enquiryId: { $ne: skipEnquiryId } } : {}),
        },
      },
      {
        $addFields: {
          matchedProducts: {
            $filter: {
              input: "$products",
              as: "p",
              cond: { $in: [{ $toString: "$$p.productId" }, uniqueProductIds] },
            },
          },
        },
      },
      {
        $match: {
          $expr: { $gt: [{ $size: "$matchedProducts" }, 0] },
        },
      },

      { $set: { products: "$matchedProducts" } },
      { $unset: "matchedProducts" },

      { $sort: { createdAt: -1 } },

      {
        $facet: {
          data: [{ $skip: skip }, { $limit: limit }],
          meta: [{ $count: "total" }],
        },
      },
      {
        $addFields: {
          total: { $ifNull: [{ $arrayElemAt: ["$meta.total", 0] }, 0] },
        },
      },
      { $project: { meta: 0 } },
    ];

    const aggRes = await Enquirymodel.aggregate(pipeline);
    const result = aggRes?.[0] || { data: [], total: 0 };

    return res.status(200).json({
      quotationId,
      skippedEnquiryId: shouldSkip ? skipEnquiryId : null, // ✅ for debugging
      slotCount: slots.length,
      matchPairs: dateOr,
      baseProductsCount: uniqueProductIds.length,
      total: result.total,
      page,
      limit,
      data: result.data,
      hasMore: skip + result.data.length < result.total,
    });
  } catch (err) {
    console.error("getRelatedEnquiriesByQuotationId error:", err);
    return res.status(500).json({ message: "Server error", error: err.message });
  }
}
}

const EnquiryController = new Enquiry();
module.exports = EnquiryController;

