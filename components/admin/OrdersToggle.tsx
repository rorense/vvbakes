"use client";

import { setOrdersOpen } from "@/app/admin/(dashboard)/actions";
import { Button } from "@/components/ui/Button";
import { useToastedTransition } from "@/components/ui/Toast";

/**
 * The one-tap pause switch on the dashboard.
 *
 * A button with a toast rather than a bare form, so a save that fails says so.
 * As a form the action's error had nowhere to go: there is no error boundary
 * in the admin, and before the action threw it failed without a word.
 */
export function OrdersToggle({ open }: { open: boolean }) {
	const [pending, run] = useToastedTransition();

	return (
		<Button
			variant={open ? "secondary" : "primary"}
			disabled={pending}
			onClick={() =>
				run(
					() => setOrdersOpen(!open),
					"That didn't save. Please try again.",
					open ? "Orders are paused." : "Taking orders again.",
				)
			}>
			{open ? "Pause orders" : "Start taking orders"}
		</Button>
	);
}
