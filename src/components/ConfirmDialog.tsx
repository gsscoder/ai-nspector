import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useConfirmations } from "@/lib/confirmations";
import type { ConfirmationId } from "@/settingsApi";

export default function ConfirmDialog({
  title,
  description,
  action,
  variant = "destructive",
  confirmation,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  action: string; // label of the confirm button
  variant?: "destructive" | "default"; // of the confirm button
  confirmation?: ConfirmationId; // offers to turn this question off; the caller decides if the dialog opens
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { setConfirmation } = useConfirmations();
  const [stopAsking, setStopAsking] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <div>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
        {confirmation !== undefined && (
          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary"
              checked={stopAsking}
              onChange={(e) => setStopAsking(e.target.checked)}
            />
            Do not ask again
            <span className="text-xs text-muted-foreground">(change it in Settings)</span>
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={variant}
            onClick={() => {
              if (confirmation !== undefined && stopAsking) setConfirmation(confirmation, false);
              onClose();
              onConfirm();
            }}
          >
            {action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
