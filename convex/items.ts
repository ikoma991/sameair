import { v } from "convex/values";

import { mutation } from "./_generated/server";
import { fail } from "./lib/errors";
import { requireSpace } from "./lib/space";

/**
 * Delete any item in the caller's space.
 *
 * There are no owners: the network is the trust boundary, so a device may
 * remove a note or file it did not create. Authorization is only that the item
 * belongs to the space named by the token — matching on `spaceId` rather than
 * trusting the client is what keeps one network out of another.
 *
 * This is also the cancel path for a pending upload: deleting the document is
 * enough to stop it being served, and the slot is recomputed from live rows.
 *
 * Cloud objects need one more step (release the ledger reservation and schedule
 * the B2 delete); that lands with uploads in Phase 4.
 */
export const remove = mutation({
  args: {
    token: v.string(),
    itemId: v.id("items"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { space } = await requireSpace(ctx, args.token);

    const item = await ctx.db.get(args.itemId);

    // A missing item and another space's item look the same on purpose: the
    // caller learns nothing about items outside its own network.
    if (!item || item.spaceId !== space._id) {
      fail("GONE");
    }

    await ctx.db.delete(item._id);

    return null;
  },
});
