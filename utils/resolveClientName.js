const User = require("../model/user");

/*
 * `clientName` on an enquiry, quotation or order is a copy of the client's
 * name, taken when the record was raised. Every form is meant to send it, and
 * nothing downstream ever looks it up again - so when a form sends an empty
 * one the name is lost for good, and the record reads "Unnamed client"
 * forever after.
 *
 * That is not hypothetical. The public website's checkout fetches the company
 * name during login (fetchClientForExecutive in authApi.js); when that one
 * call fails it is swallowed, the stored user keeps its `clientId` but loses
 * its `clientName`, and the cart then posts an empty name while every other
 * field is correct. Enquiry 4354 was raised exactly that way.
 *
 * `clientId` is the one field every caller gets right, so it is what we fall
 * back to.
 *
 * Returns "" when there is nothing to go on. That is deliberate: this is a
 * repair for a name that went missing, not a new requirement, and it must
 * never be the reason a write fails. The caller decides what an empty result
 * means - see createEnquiry, which turns it into a 400 the user can act on.
 */
const resolveClientName = async (clientName, clientId) => {
  const given = typeof clientName === "string" ? clientName.trim() : clientName;
  if (given) return given;
  if (!clientId) return "";

  try {
    /* `clients` are User documents with role "client"; their display name
       lives in `name`, not `clientName` - the two spellings are a long-
       standing split in this schema. */
    const client = await User.findById(clientId).select("name").lean();
    const name = client && typeof client.name === "string" ? client.name.trim() : "";
    if (name) {
      console.log(`[resolveClientName] filled blank clientName from clientId ${clientId}: ${name}`);
    }
    return name;
  } catch (err) {
    /* An invalid ObjectId throws here. Nothing to recover, and nothing worth
       failing the write over. */
    console.error(`[resolveClientName] lookup failed for ${clientId}:`, err.message);
    return "";
  }
};

module.exports = { resolveClientName };
