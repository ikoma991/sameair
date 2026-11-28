"use client";

import { useMutation } from "convex/react";
import { Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/use-session";
import { toErrorMessage } from "@/lib/shared/errors";

export type DeleteItemButtonProps = {
  /** Board id. A string because that is what `board.items` returns. */
  itemId: string;
  /** Dialog heading, e.g. "Delete this note?". */
  title: string;
  /** One sentence saying what disappears. */
  description: ReactNode;
  /** Accessible name for the icon-only trigger. */
  ariaLabel: string;
};

/**
 * The delete affordance every card shares: icon button, confirmation modal, and
 * the mutation behind it.
 *
 * The dialog stays open while the mutation is in flight (`preventDefault`) so a
 * failure can be reported inside it. The error belongs here rather than in the
 * card body, which the modal overlay covers — a failed delete would otherwise
 * look like nothing happened.
 *
 * Any device in the space may delete any item, so there is no ownership check
 * to make on the client; the server authorizes by the token's space.
 */
export function DeleteItemButton({
  itemId,
  title,
  description,
  ariaLabel,
}: DeleteItemButtonProps) {
  const { token, identity, handleError } = useSession();
  const remove = useMutation(api.items.remove);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onDelete() {
    if (token === null || identity === null) {
      return;
    }

    setPending(true);
    setError(null);

    try {
      // The board query hands back a plain string; it is a Convex id by
      // construction, and the server re-checks the space anyway.
      await remove({
        token,
        deviceId: identity.deviceId,
        itemId: itemId as Id<"items">,
      });
    } catch (caught) {
      if (!handleError(caught)) {
        setError(toErrorMessage(caught));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={ariaLabel}
        >
          <Trash2 aria-hidden />
        </Button>
      </AlertDialogTrigger>

      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>

        {error ? (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              // Keep the dialog open while the mutation is in flight so a
              // failure can be shown instead of silently swallowed.
              event.preventDefault();
              void onDelete();
            }}
          >
            {pending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
