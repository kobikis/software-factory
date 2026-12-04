import { toast } from "sonner";
import type { Toast } from "./toasts";

/** Shows a toast in the shell's Sonner toaster. Client code only. */
export function showToast({ kind, title, description }: Toast): void {
  toast[kind](title, description === undefined ? undefined : { description });
}
