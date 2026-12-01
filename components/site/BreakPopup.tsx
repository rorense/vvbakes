"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/Button";

/**
 * Remembers which message a visitor has already closed. The message itself is
 * the value, so rewording it in the admin (a firm return date, say) shows the
 * popup once more to everyone who dismissed the old one.
 */
const SEEN_KEY = "vvbakes:break-popup-seen";

/**
 * Says the shop is on a break the first time someone lands, on top of the band
 * under the header. A native `dialog` for the same reasons as the mobile nav:
 * Escape, the focus trap and locking the page behind it come free.
 *
 * Opened after hydration rather than rendered open, so the server markup and
 * the first client render agree, and a visitor who has closed it never sees
 * it flash.
 */
export function BreakPopup({
	message,
	instagramHandle,
	instagramHref,
}: {
	message: string;
	instagramHandle: string;
	instagramHref: string;
}) {
	const dialogRef = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;

		// A native listener rather than React's `onClose`, which did not fire
		// in testing. Covers every way out: the button, the backdrop, Escape.
		const remember = () => {
			try {
				localStorage.setItem(SEEN_KEY, message);
			} catch {
				// Nothing to do: it will simply show again next visit.
			}
		};
		dialog.addEventListener("close", remember);

		let seen = false;
		try {
			seen = localStorage.getItem(SEEN_KEY) === message;
		} catch {
			// Storage blocked (private mode, strict settings): show it every
			// visit rather than never.
		}
		if (!seen && !dialog.open) dialog.showModal();

		return () => dialog.removeEventListener("close", remember);
	}, [message]);

	const close = () => dialogRef.current?.close();

	return (
		<dialog
			ref={dialogRef}
			aria-labelledby="break-popup-title"
			// A click on the backdrop is reported against the dialog itself.
			onClick={(event) => {
				if (event.target === event.currentTarget) close();
			}}
			className="bg-paper text-cocoa backdrop:bg-cocoa/40 nav-sheet m-auto w-[calc(100%-2.5rem)] max-w-md rounded-lg p-0">
			<div className="flex flex-col gap-4 p-6 sm:p-8">
				<h2
					id="break-popup-title"
					className="font-display text-2xl">
					Taking a little break
				</h2>
				<p className="text-cocoa-soft">{message}</p>
				<p className="text-cocoa-soft text-sm">
					The menu is still here to browse. For news of when I&rsquo;m back, follow{" "}
					<a
						href={instagramHref}
						target="_blank"
						rel="noopener noreferrer"
						className="text-cocoa font-medium underline underline-offset-4">
						@{instagramHandle}
					</a>
					.
				</p>
				<Button
					// The dialog focuses its first focusable child, which would be
					// the Instagram link. Closing is what nearly everyone wants.
					autoFocus
					onClick={close}
					className="mt-2 w-fit self-center">
					Have a look around
				</Button>
			</div>
		</dialog>
	);
}
